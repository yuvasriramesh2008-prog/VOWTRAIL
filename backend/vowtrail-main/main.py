import json
import os
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

try:
    from google import genai
    from google.genai import types
except ImportError:
    genai = None
    types = None

app = FastAPI(title="VowTrail API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ============================================================
# EXISTING PHRASE-TO-PROOF & SCENARIO LOGIC (PRESERVED)
# ============================================================

class RequestIn(BaseModel):
    text: str


CHECKS = {
    "pages": ["page", "pages", "home", "about", "contact", "landing"],
    "features": ["login", "payment", "cart", "chat", "search", "form", "blog", "booking"],
    "content": ["content", "logo", "images", "photos", "text", "copy"],
    "deadline": ["deadline", "days", "week", "month", "asap", "quickly", "urgent", "by"],
    "definition_of_done": ["approved", "launch", "complete", "tested", "sign off"],
}

VAGUE_WORDS = ["modern", "quickly", "asap", "simple", "nice", "good", "soon", "clean"]

RIPPLE = {
    "pages": ["Design effort", "Cost", "Timeline"],
    "features": ["Backend work", "Database", "Cost", "Testing"],
    "content": ["Who writes text/images", "Launch date"],
    "deadline": ["Team workload", "Feature scope", "Cost"],
    "definition_of_done": ["Final payment", "Revision count"],
}

QUESTIONS = {
    "pages": "How many pages do you need, and which ones?",
    "features": "What must the website do (login, payments, search...)?",
    "content": "Who will provide the text, images and logo?",
    "deadline": "What is the exact deadline date?",
    "definition_of_done": "How will we know the project is finished?",
}

SCENARIOS = {
    "pages": [
        {"name": "Basic", "features": "3 pages: Home, About, Contact", "deliverables": "Static pages, contact form", "effort": "2-3 days"},
        {"name": "Standard", "features": "5-7 pages with blog", "deliverables": "Pages, blog, SEO setup", "effort": "1-2 weeks"},
        {"name": "Advanced", "features": "10+ pages with admin panel", "deliverables": "Pages, CMS, analytics", "effort": "3-4 weeks"},
    ],
    "features": [
        {"name": "Basic", "features": "Contact form only", "deliverables": "Working form, email alert", "effort": "1-2 days"},
        {"name": "Standard", "features": "Login and search", "deliverables": "User accounts, search page", "effort": "1-2 weeks"},
        {"name": "Advanced", "features": "Login, payment, cart", "deliverables": "Online store, payment gateway", "effort": "4-6 weeks"},
    ],
    "deadline": [
        {"name": "Fast", "features": "Core pages only", "deliverables": "Minimum working site", "effort": "1 week"},
        {"name": "Balanced", "features": "Core pages and key features", "deliverables": "Tested site", "effort": "3 weeks"},
        {"name": "Relaxed", "features": "Full feature set", "deliverables": "Polished, tested site", "effort": "6 weeks"},
    ],
}

MODELS = ["gemini-4-hydrogen", "gemini-3.5-flash-lite"]

AI_PROMPT = """You analyse a client's project request for a freelancer.
Check these 5 requirements: pages, features, content, deadline, definition_of_done.
For each one return:
- "requirement": the name
- "status": "confirmed" if the client clearly said it, "unclear" if it is vague
  (example: "quickly", "modern"), "missing" if never mentioned
- "evidence": the exact sentence copied from the client's request, or null if missing
Return ONLY a JSON list of 5 objects. No extra text."""


def split_sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def find_evidence(sentences, keywords):
    for s in sentences:
        low = s.lower()
        if any(re.search(rf"\b{re.escape(k)}\b", low) for k in keywords):
            return s
    return None


def is_vague(sentence: str) -> bool:
    low = sentence.lower()
    has_vague = any(w in low for w in VAGUE_WORDS)
    has_number = bool(re.search(r"\d", low))
    return has_vague and not has_number


@app.post("/analyze")
def analyze(req: RequestIn):
    sentences = split_sentences(req.text)
    results = []

    for name, keywords in CHECKS.items():
        proof = find_evidence(sentences, keywords)
        if proof is None:
            status = "missing"
        elif is_vague(proof):
            status = "unclear"
        else:
            status = "confirmed"

        results.append({
            "requirement": name,
            "status": status,
            "evidence": proof,
            "ripple": RIPPLE[name] if status != "confirmed" else [],
        })

    questions = [QUESTIONS[r["requirement"]] for r in results if r["status"] != "confirmed"]

    brief = {
        "confirmed": [r for r in results if r["status"] == "confirmed"],
        "needs_clarification": [r for r in results if r["status"] != "confirmed"],
        "client_questions": questions,
    }
    return {"analysis": results, "brief": brief}


@app.get("/")
def home():
    return {"message": "VowTrail API is running"}


class ScenarioIn(BaseModel):
    requirement: str


@app.post("/scenarios")
def scenarios(req: ScenarioIn):
    options = SCENARIOS.get(req.requirement)
    if options is None:
        return {"error": "No scenarios for this requirement"}
    return {"requirement": req.requirement, "options": options}


@app.post("/analyze-ai")
def analyze_ai(req: RequestIn):
    if genai is None or types is None:
        return {"error": "google-genai package is not installed. Run: pip install google-genai python-dotenv"}
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        return {"error": "GEMINI_API_KEY is not set in environment or .env"}
    client = genai.Client(api_key=api_key)
    prompt = AI_PROMPT + "\n\nClient request:\n" + req.text

    items = None
    last_error = None
    for model in MODELS:
        try:
            resp = client.models.generate_content(
                model=model,
                contents=prompt,
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            items = json.loads(resp.text)
            break
        except Exception as e:
            last_error = str(e)

    if items is None:
        return {"error": last_error}

    results = []
    for item in items:
        name = item.get("requirement")
        if name not in CHECKS:
            continue
        status = item.get("status")
        if status not in ("confirmed", "unclear", "missing"):
            status = "missing"

        evidence = item.get("evidence")
        if evidence and evidence not in req.text:
            evidence = None

        results.append({
            "requirement": name,
            "status": status,
            "evidence": evidence,
            "ripple": RIPPLE[name] if status != "confirmed" else [],
        })

    questions = [QUESTIONS[r["requirement"]] for r in results if r["status"] != "confirmed"]
    brief = {
        "confirmed": [r for r in results if r["status"] == "confirmed"],
        "needs_clarification": [r for r in results if r["status"] != "confirmed"],
        "client_questions": questions,
    }
    return {"analysis": results, "brief": brief}


# ============================================================
# SQLITE DATABASE & MIGRATION-SAFE SCHEMA
# ============================================================

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "briefs.db")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_connection() -> sqlite3.Connection:
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    return con


def run_db(sql: str, args: tuple = ()) -> list[sqlite3.Row]:
    con = get_connection()
    with con:
        rows = con.execute(sql, args).fetchall()
    con.close()
    return rows


def init_db():
    con = get_connection()
    with con:
        # Existing table preserved intact
        con.execute(
            "CREATE TABLE IF NOT EXISTS briefs (id INTEGER PRIMARY KEY, message TEXT, brief TEXT, created TEXT)"
        )
        # Extended tables for persistent project briefs, immutable baseline versions, and scope monitoring
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                client_name TEXT NOT NULL,
                raw_request TEXT NOT NULL,
                analysis_engine TEXT DEFAULT 'rule',
                clarity_score INTEGER DEFAULT 0,
                baseline_locked INTEGER DEFAULT 0,
                current_baseline_version INTEGER DEFAULT 0,
                locked_at TEXT,
                requirements_json TEXT DEFAULT '[]',
                ripples_json TEXT DEFAULT '[]',
                questions_json TEXT DEFAULT '[]',
                brief_json TEXT DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS baselines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id TEXT NOT NULL,
                version_number INTEGER NOT NULL,
                title TEXT NOT NULL,
                client_name TEXT NOT NULL,
                summary TEXT NOT NULL,
                deadline TEXT NOT NULL,
                definition_of_done TEXT NOT NULL,
                deliverables_json TEXT NOT NULL,
                requirements_json TEXT NOT NULL,
                snapshot_json TEXT NOT NULL,
                is_current INTEGER DEFAULT 1,
                approved_by TEXT DEFAULT 'User',
                change_request_id TEXT,
                created_at TEXT NOT NULL,
                UNIQUE(project_id, version_number)
            )
            """
        )
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS scope_change_requests (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                client_message TEXT NOT NULL,
                previous_baseline_version INTEGER NOT NULL,
                updated_baseline_version INTEGER,
                baseline_snapshot_json TEXT NOT NULL,
                analysis_engine TEXT NOT NULL,
                has_scope_change INTEGER NOT NULL,
                summary TEXT NOT NULL,
                overall_impact_json TEXT NOT NULL,
                unchanged_requirements_json TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS scope_change_items (
                id TEXT PRIMARY KEY,
                change_request_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                category TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                baseline_reference TEXT,
                client_evidence TEXT,
                effort_impact TEXT NOT NULL,
                timeline_impact TEXT NOT NULL,
                cost_impact TEXT NOT NULL,
                complexity_impact TEXT NOT NULL,
                modules_impact TEXT NOT NULL,
                why_it_affects TEXT NOT NULL,
                manual_estimation_required INTEGER DEFAULT 1,
                estimation_note TEXT,
                decision TEXT NOT NULL DEFAULT 'pending',
                decision_note TEXT,
                clarification_question TEXT,
                clarification_response TEXT,
                applied_baseline_version INTEGER,
                decided_at TEXT,
                created_at TEXT NOT NULL
            )
            """
        )
    con.close()


init_db()


@app.post("/briefs")
def save_brief(data: dict):
    run_db(
        "INSERT INTO briefs (message, brief, created) VALUES (?, ?, ?)",
        (data.get("message", ""), data.get("brief", ""), datetime.now().strftime("%d-%m-%Y %H:%M")),
    )
    return {"saved": True}


@app.get("/briefs")
def list_briefs():
    rows = run_db("SELECT message, brief, created FROM briefs ORDER BY id DESC")
    return [{"message": r["message"], "brief": r["brief"], "created": r["created"]} for r in rows]


# ============================================================
# SCOPE MONITORING PYDANTIC MODELS
# ============================================================

class DeliverableItem(BaseModel):
    id: str
    text: str
    done: bool = False
    source: Optional[str] = None
    addedInVersion: Optional[int] = None


class BriefPayload(BaseModel):
    summary: str = ""
    deadline: str = "Pending client confirmation"
    definitionOfDone: str = ""
    checklist: list[dict[str, Any]] = Field(default_factory=list)


class ProjectSyncIn(BaseModel):
    id: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    clientName: str = "Client"
    rawRequest: str = ""
    analysisEngine: str = "rule"
    clarityScore: int = 0
    requirements: list[dict[str, Any]] = Field(default_factory=list)
    ripples: list[dict[str, Any]] = Field(default_factory=list)
    questions: list[dict[str, Any]] = Field(default_factory=list)
    brief: BriefPayload = Field(default_factory=BriefPayload)


class ApproveBaselineIn(BaseModel):
    projectId: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    clientName: str = "Client"
    rawRequest: str = ""
    analysisEngine: str = "rule"
    clarityScore: int = 0
    requirements: list[dict[str, Any]] = Field(default_factory=list)
    ripples: list[dict[str, Any]] = Field(default_factory=list)
    questions: list[dict[str, Any]] = Field(default_factory=list)
    brief: BriefPayload
    approvedBy: str = "Project Owner"


class ScopeCompareIn(BaseModel):
    projectId: str = Field(..., min_length=1)
    clientMessage: str = Field(..., min_length=1)
    mode: str = "auto"  # "auto" | "ai" | "rule"


class ScopeDecisionIn(BaseModel):
    projectId: str = Field(..., min_length=1)
    changeRequestId: str = Field(..., min_length=1)
    itemId: str = Field(..., min_length=1)
    decision: str = Field(..., pattern="^(approve|reject|request_clarification)$")
    note: str = ""
    clarificationQuestion: str = ""


class ScopeClarifyIn(BaseModel):
    projectId: str = Field(..., min_length=1)
    changeRequestId: str = Field(..., min_length=1)
    itemId: str = Field(..., min_length=1)
    clarificationResponse: str = Field(..., min_length=1)


# ============================================================
# SERIALIZATION & BASELINE HELPERS
# ============================================================

def _safe_json_loads(raw: Optional[str], default: Any):
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def _format_baseline_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "versionNumber": row["version_number"],
        "title": row["title"],
        "clientName": row["client_name"],
        "summary": row["summary"],
        "deadline": row["deadline"],
        "definitionOfDone": row["definition_of_done"],
        "deliverables": _safe_json_loads(row["deliverables_json"], []),
        "requirements": _safe_json_loads(row["requirements_json"], []),
        "snapshot": _safe_json_loads(row["snapshot_json"], {}),
        "isCurrent": bool(row["is_current"]),
        "approvedBy": row["approved_by"],
        "changeRequestId": row["change_request_id"],
        "createdAt": row["created_at"],
    }


def _format_item_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "changeRequestId": row["change_request_id"],
        "projectId": row["project_id"],
        "category": row["category"],
        "title": row["title"],
        "description": row["description"],
        "baselineReference": row["baseline_reference"],
        "clientEvidence": row["client_evidence"],
        "impact": {
            "effortImpact": row["effort_impact"],
            "timelineImpact": row["timeline_impact"],
            "costImpact": row["cost_impact"],
            "complexityImpact": row["complexity_impact"],
            "modulesImpact": row["modules_impact"],
            "whyItAffects": row["why_it_affects"],
            "manualEstimationRequired": bool(row["manual_estimation_required"]),
            "estimationNote": row["estimation_note"] or "",
        },
        "decision": row["decision"],
        "decisionNote": row["decision_note"] or "",
        "clarificationQuestion": row["clarification_question"] or "",
        "clarificationResponse": row["clarification_response"] or "",
        "appliedBaselineVersion": row["applied_baseline_version"],
        "decidedAt": row["decided_at"],
        "createdAt": row["created_at"],
    }


def _get_current_baseline(con: sqlite3.Connection, project_id: str) -> Optional[dict[str, Any]]:
    row = con.execute(
        "SELECT * FROM baselines WHERE project_id = ? AND is_current = 1 ORDER BY version_number DESC LIMIT 1",
        (project_id,),
    ).fetchone()
    return _format_baseline_row(row) if row else None


def _get_all_baselines(con: sqlite3.Connection, project_id: str) -> list[dict[str, Any]]:
    rows = con.execute(
        "SELECT * FROM baselines WHERE project_id = ? ORDER BY version_number DESC",
        (project_id,),
    ).fetchall()
    return [_format_baseline_row(r) for r in rows]


def _get_scope_history(con: sqlite3.Connection, project_id: str) -> list[dict[str, Any]]:
    req_rows = con.execute(
        "SELECT * FROM scope_change_requests WHERE project_id = ? ORDER BY created_at DESC",
        (project_id,),
    ).fetchall()
    history = []
    for req in req_rows:
        item_rows = con.execute(
            "SELECT * FROM scope_change_items WHERE change_request_id = ? ORDER BY created_at ASC",
            (req["id"],),
        ).fetchall()
        items = [_format_item_row(ir) for ir in item_rows]
        history.append({
            "id": req["id"],
            "projectId": req["project_id"],
            "clientMessage": req["client_message"],
            "previousBaselineVersion": req["previous_baseline_version"],
            "updatedBaselineVersion": req["updated_baseline_version"],
            "baselineSnapshot": _safe_json_loads(req["baseline_snapshot_json"], {}),
            "analysisEngine": req["analysis_engine"],
            "hasScopeChange": bool(req["has_scope_change"]),
            "summary": req["summary"],
            "overallImpact": _safe_json_loads(req["overall_impact_json"], {}),
            "unchangedRequirements": _safe_json_loads(req["unchanged_requirements_json"], []),
            "items": items,
            "added": [i for i in items if i["category"] == "added"],
            "modified": [i for i in items if i["category"] == "modified"],
            "removed": [i for i in items if i["category"] == "removed"],
            "status": req["status"],
            "createdAt": req["created_at"],
            "updatedAt": req["updated_at"],
        })
    return history


def _build_full_project(con: sqlite3.Connection, project_row: sqlite3.Row) -> dict[str, Any]:
    pid = project_row["id"]
    baselines = _get_all_baselines(con, pid)
    current_baseline = next((b for b in baselines if b["isCurrent"]), baselines[0] if baselines else None)
    history = _get_scope_history(con, pid)
    return {
        "id": pid,
        "title": project_row["title"],
        "clientName": project_row["client_name"],
        "rawRequest": project_row["raw_request"],
        "analysisEngine": project_row["analysis_engine"],
        "clarityScore": project_row["clarity_score"],
        "baselineLocked": bool(project_row["baseline_locked"]),
        "currentBaselineVersion": project_row["current_baseline_version"],
        "lockedAt": project_row["locked_at"],
        "requirements": _safe_json_loads(project_row["requirements_json"], []),
        "ripples": _safe_json_loads(project_row["ripples_json"], []),
        "questions": _safe_json_loads(project_row["questions_json"], []),
        "brief": _safe_json_loads(project_row["brief_json"], {}),
        "currentBaseline": current_baseline,
        "baselines": baselines,
        "scopeChanges": history,
        "createdAt": project_row["created_at"],
        "updatedAt": project_row["updated_at"],
    }


def _baseline_text_summary(baseline: dict[str, Any]) -> str:
    deliverables = baseline.get("deliverables", [])
    deliv_lines = "\n".join(
        f"- {d.get('text') if isinstance(d, dict) else str(d)}"
        for d in deliverables
    ) or "- None specified"
    reqs = baseline.get("requirements", [])
    req_lines = "\n".join(
        f"- {r.get('title', r.get('key', 'Requirement'))} ({r.get('status', 'confirmed')}): "
        f"{r.get('proofQuote') or r.get('description', '')}"
        for r in reqs
    ) or "- None specified"
    return (
        f"Baseline Version: v{baseline.get('versionNumber', 1)}\n"
        f"Project Title: {baseline.get('title', '')}\n"
        f"Client: {baseline.get('clientName', '')}\n"
        f"Summary: {baseline.get('summary', '')}\n"
        f"Agreed Deadline: {baseline.get('deadline', '')}\n"
        f"Definition of Done: {baseline.get('definitionOfDone', '')}\n"
        f"Approved Deliverables:\n{deliv_lines}\n"
        f"Baseline Requirements:\n{req_lines}"
    )


# ============================================================
# INTELLIGENT SCOPE COMPARISON & IMPACT ANALYSIS
# ============================================================

SCOPE_COMPARE_PROMPT = """You are VOWTRAIL's senior technical scope auditor.
Your job is to compare a NEW CLIENT MESSAGE against the CURRENT APPROVED PROJECT BASELINE (NOT just a raw initial prompt).

STRICT RULES:
1. Understand semantic meaning and context — do NOT rely on naive keyword matching.
2. AVOID FALSE POSITIVES:
   - If the client message is a greeting, thank-you, scheduling note, status check, or simply re-confirms / asks a clarifying question about an item ALREADY covered by the Approved Baseline without adding, altering, or removing scope, you MUST return:
     "has_scope_change": false, "added": [], "modified": [], "removed": []
     and list all existing baseline deliverables in "unchanged".
3. Classify changes into exactly four categories:
   - "added": genuinely new features, pages, platforms, integrations, or tasks NOT covered by the approved baseline.
   - "modified": existing baseline requirements, page counts, deadlines, or acceptance criteria whose scope, behavior, technology, or timeline is altered. Must include "baseline_reference" naming the existing baseline item or field being modified.
   - "removed": existing baseline requirements or deliverables the client explicitly asks to remove, drop, skip, or cancel. Must include "baseline_reference" naming the existing baseline item being removed.
   - "unchanged": list of existing approved baseline deliverables/requirements that remain unaffected.
4. IMPACT ANALYSIS FOR EVERY DETECTED CHANGE:
   For every item in added, modified, or removed, provide grounded, realistic engineering analysis:
   - "effort_impact": Explain the engineering/design/QA work involved. NEVER use arbitrary hardcoded numbers like "4 days" for every feature. If exact effort depends on missing specs, state "Manual estimation required" and explain why.
   - "timeline_impact": Explain how it affects the agreed deadline or critical path (or state "Manual estimation required" if dependent on team capacity/specs).
   - "cost_impact": Explain whether budget/pricing impact applies and explicitly state "Manual estimation required" when exact rates, third-party pricing, or detailed specs are unknown.
   - "complexity_impact": State Low / Medium / High with technical reasoning (integrations, auth, data model, UI states, QA).
   - "modules_impact": Specific existing modules/deliverables in the baseline affected by this change.
   - "why_it_affects": Clear explanation of why this change affects the approved project.
   - "manual_estimation_required": boolean (true if accurate numerical sizing/costing cannot be determined from the request alone).
   - "estimation_note": What specific details or developer review are needed for final sizing.

Return ONLY valid JSON matching this exact structure:
{
  "has_scope_change": boolean,
  "summary": "1-2 sentence objective summary of comparison outcome",
  "overall_impact": {
    "effort_summary": "...",
    "timeline_summary": "...",
    "cost_summary": "...",
    "complexity_level": "None | Low | Medium | High",
    "manual_estimation_required": boolean,
    "rationale": "..."
  },
  "added": [
    {
      "title": "...",
      "description": "...",
      "client_evidence": "exact quote from client message",
      "effort_impact": "...",
      "timeline_impact": "...",
      "cost_impact": "...",
      "complexity_impact": "...",
      "modules_impact": "...",
      "why_it_affects": "...",
      "manual_estimation_required": true,
      "estimation_note": "..."
    }
  ],
  "modified": [
    {
      "title": "...",
      "description": "...",
      "baseline_reference": "exact baseline deliverable/deadline/field being modified",
      "client_evidence": "exact quote from client message",
      "effort_impact": "...",
      "timeline_impact": "...",
      "cost_impact": "...",
      "complexity_impact": "...",
      "modules_impact": "...",
      "why_it_affects": "...",
      "manual_estimation_required": true,
      "estimation_note": "..."
    }
  ],
  "removed": [
    {
      "title": "...",
      "description": "...",
      "baseline_reference": "exact baseline deliverable/requirement being removed",
      "client_evidence": "exact quote from client message",
      "effort_impact": "...",
      "timeline_impact": "...",
      "cost_impact": "...",
      "complexity_impact": "...",
      "modules_impact": "...",
      "why_it_affects": "...",
      "manual_estimation_required": true,
      "estimation_note": "..."
    }
  ],
  "unchanged": ["list of unchanged baseline deliverable strings"]
}"""


def _normalize_tokens(text: str) -> set[str]:
    stop = {
        "the", "a", "an", "and", "or", "to", "for", "of", "in", "on", "with",
        "is", "are", "be", "we", "our", "you", "can", "could", "would", "please",
        "this", "that", "it", "as", "by", "from", "all", "will", "should", "need",
        "want", "just", "also", "hey", "hi", "hello", "team", "thanks", "thank",
    }
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return {w for w in words if len(w) > 2 and w not in stop}


def _find_best_baseline_match(clause: str, baseline_items: list[str], baseline: dict[str, Any]) -> Optional[str]:
    clause_tokens = _normalize_tokens(clause)
    if not clause_tokens:
        return None
    best_item = None
    best_score = 0.0

    candidates = list(baseline_items)
    if baseline.get("deadline"):
        candidates.append(f"Target Deadline: {baseline['deadline']}")
    if baseline.get("definitionOfDone"):
        candidates.append(f"Definition of Done: {baseline['definitionOfDone']}")

    for item in candidates:
        item_tokens = _normalize_tokens(item)
        if not item_tokens:
            continue
        overlap = len(clause_tokens & item_tokens)
        score = overlap / max(1, min(len(clause_tokens), len(item_tokens)))
        if overlap >= 1 and score > best_score:
            best_score = score
            best_item = item

    # Domain alias checks for deadline/pages/payments/auth/blog
    low = clause.lower()
    if any(k in low for k in ["deadline", "launch date", "delivery date", "timeline", "by ", "week", "month"]):
        for item in candidates:
            if "deadline" in item.lower() or "timeline" in item.lower():
                return item
    if any(k in low for k in ["page", "pages", "sitemap"]):
        for item in candidates:
            if "page" in item.lower() or "sitemap" in item.lower():
                return item
    if any(k in low for k in ["payment", "stripe", "checkout", "paypal"]):
        for item in candidates:
            if any(p in item.lower() for p in ["payment", "stripe", "checkout"]):
                return item

    return best_item if best_score >= 0.34 else None


def _build_impact_profile(category: str, title: str, baseline: dict[str, Any], baseline_ref: Optional[str] = None) -> dict[str, Any]:
    low = f"{title} {baseline_ref or ''}".lower()
    deadline = baseline.get("deadline") or "agreed project timeline"

    if category == "removed":
        return {
            "effort_impact": "Reduces implementation effort for the removed feature, though minor cleanup or decoupling work may be needed if dependent UI/API wiring was planned. Manual estimation required for exact net hour reduction.",
            "timeline_impact": f"May free capacity within the current timeline ({deadline}) unless dependent modules require re-sequencing. Manual estimation required to confirm schedule adjustment.",
            "cost_impact": "Potential scope/budget reduction depending on contract terms and any already-completed design or setup work. Manual estimation required for exact fee adjustment.",
            "complexity_impact": "Low to Moderate — reduces feature surface area, provided navigation, data flows, and QA checklists are updated cleanly.",
            "modules_impact": f"Impacts baseline item '{baseline_ref or title}', navigation/information architecture, and final QA sign-off checklist.",
            "why_it_affects": "Removing an approved requirement alters the agreed deliverable list, acceptance criteria, and effort allocation in the locked baseline.",
            "manual_estimation_required": True,
            "estimation_note": "Manual estimation required to quantify net effort savings and confirm whether any shared components remain needed.",
        }

    if category == "modified":
        is_deadline = "deadline" in low or "timeline" in low or "launch" in low
        return {
            "effort_impact": (
                "Shifts team workload and sprint pacing without changing feature count directly, or requires scope trade-offs to meet the revised date. Manual estimation required."
                if is_deadline
                else f"Requires revising previously agreed design, architecture, or acceptance logic for '{baseline_ref or title}'. Manual estimation required based on delta complexity."
            ),
            "timeline_impact": (
                f"Directly alters the agreed delivery milestone ({deadline}) and downstream QA/sign-off windows. Manual estimation required to re-baseline sprint dates."
                if is_deadline
                else f"May extend or shift the '{deadline}' milestone depending on rework and re-testing required. Manual estimation required."
            ),
            "cost_impact": "May affect project cost due to rework, accelerated delivery (rush capacity), or altered integration scope. Manual estimation required.",
            "complexity_impact": "Medium — modifying an already-scoped deliverable requires verifying backward compatibility with linked pages, APIs, and acceptance criteria.",
            "modules_impact": f"Directly affects '{baseline_ref or title}', dependent UX flows, and Definition of Done verification.",
            "why_it_affects": "Modifying an approved baseline item changes the contractual acceptance criteria and can trigger ripple effects across timeline, workload, and QA.",
            "manual_estimation_required": True,
            "estimation_note": "Manual estimation required once exact revised specifications or target dates are confirmed.",
        }

    # Added requirement
    high_complexity_terms = ["marketplace", "multi-vendor", "mobile app", "ios", "android", "subscription", "billing", "payment", "ai", "chatbot", "sso", "oauth", "erp", "crm", "real-time"]
    is_high = any(t in low for t in high_complexity_terms)
    modules = ["Core application architecture", "Navigation & UI layout", "End-to-end QA & Definition of Done"]
    if any(t in low for t in ["payment", "subscription", "billing", "stripe"]):
        modules = ["Checkout & Billing flow", "Webhook & database schema", "Security & QA testing"]
    elif any(t in low for t in ["mobile", "ios", "android"]):
        modules = ["Separate native/cross-platform build pipeline", "Shared API backend", "App store release & QA"]
    elif any(t in low for t in ["marketplace", "vendor", "admin", "dashboard", "portal"]):
        modules = ["Role-based access control", "Database schema & API endpoints", "Admin/vendor UI & QA"]
    elif any(t in low for t in ["ai", "chatbot", "recommendation"]):
        modules = ["Server-side AI integration & prompt/safety layer", "Latency/error handling", "UI & QA"]

    return {
        "effort_impact": "Adds net-new design, backend/frontend implementation, and QA testing work beyond the approved baseline. Manual estimation required — exact effort depends on detailed functional specifications.",
        "timeline_impact": f"Introduces unbudgeted work that puts the agreed target deadline ({deadline}) at risk unless timeline is extended or other deliverables are reprioritized. Manual estimation required.",
        "cost_impact": "Increases project cost beyond the approved baseline quote (plus any third-party service/API fees). Manual estimation required based on finalized technical scope and rates.",
        "complexity_impact": f"{'High' if is_high else 'Medium'} — introduces new functional boundaries, edge cases, and integration/testing dependencies not accounted for in the current baseline.",
        "modules_impact": ", ".join(modules),
        "why_it_affects": "This request introduces deliverables outside the approved baseline, increasing total engineering surface area, testing scope, and delivery risk.",
        "manual_estimation_required": True,
        "estimation_note": "Manual estimation required — break down user flows, third-party dependencies, and acceptance criteria with the client before committing to hours or cost.",
    }


def _heuristic_scope_compare(client_message: str, baseline: dict[str, Any]) -> dict[str, Any]:
    deliverables = [
        d.get("text") if isinstance(d, dict) else str(d)
        for d in (baseline.get("deliverables") or [])
    ]
    baseline_corpus = " ".join([
        baseline.get("title", ""),
        baseline.get("summary", ""),
        baseline.get("deadline", ""),
        baseline.get("definitionOfDone", ""),
        *deliverables,
    ]).lower()

    # Check pure conversational / confirmation / status check messages first (avoid false positives!)
    msg_clean = client_message.strip()
    non_change_patterns = [
        r"^(hi|hello|hey|thanks|thank you|got it|sounds good|looks good|perfect|great|awesome)[!.,\s]*$",
        r"\b(just checking|checking in|when do we start|kickoff|status update|looks great|all good|confirmed as agreed|matches what we discussed)\b",
    ]
    has_change_verbs = bool(re.search(
        r"\b(add|also|plus|include|new|remove|drop|skip|cancel|exclude|without|change|switch|replace|instead|modify|update|extend|move|push|earlier|later|multi-vendor|marketplace|subscription|mobile app|ios|android|chatbot|dashboard|analytics|crm|blog|multilingual)\b",
        msg_clean.lower(),
    ))

    if not has_change_verbs and (
        any(re.search(p, msg_clean.lower()) for p in non_change_patterns)
        or len(_normalize_tokens(msg_clean)) <= 4
    ):
        return {
            "has_scope_change": False,
            "summary": "No scope change detected. The client message appears to be a confirmation, greeting, or status inquiry aligned with the approved baseline.",
            "overall_impact": {
                "effort_summary": "No additional development effort required.",
                "timeline_summary": "No impact on the agreed project timeline.",
                "cost_summary": "No cost adjustment required.",
                "complexity_level": "None",
                "manual_estimation_required": False,
                "rationale": "Message does not introduce new requirements, alter existing deliverables, or remove approved scope.",
            },
            "added": [],
            "modified": [],
            "removed": [],
            "unchanged": deliverables,
        }

    # Split into clauses (sentences and ", and " / "also " boundaries for multi-request messages)
    raw_sentences = split_sentences(msg_clean)
    clauses: list[str] = []
    for s in raw_sentences:
        # Further split explicit multi-item conjunctions only when each side is substantial
        parts = re.split(r";\s*", s)
        for p in parts:
            if p.strip():
                clauses.append(p.strip())

    added: list[dict[str, Any]] = []
    modified: list[dict[str, Any]] = []
    removed: list[dict[str, Any]] = []
    touched_baseline: set[str] = set()

    removal_re = re.compile(r"\b(remove|drop|skip|cancel|don't need|do not need|no longer need|take out|exclude|cut)\b", re.I)
    modify_re = re.compile(r"\b(change|switch|replace|instead of|modify|update|move|push|extend|shorten|accelerate|increase|decrease|expand|reduce|make it|rather than)\b", re.I)
    add_re = re.compile(r"\b(add|also|plus|include|integrate|support for|want a|need a|need an|can we have|could we have|build a|create a)\b", re.I)
    question_only_re = re.compile(r"^\s*(is|are|will|does|do|what|when|how|confirming)\b", re.I)

    KNOWN_ADDITIONS = [
        (r"\b(mobile app|ios|android)\b", "Native / Cross-Platform Mobile App (iOS & Android)"),
        (r"\b(marketplace|multi-vendor|vendor)\b", "Multi-Vendor Marketplace System"),
        (r"\b(subscription|recurring billing|recurring payment)\b", "Recurring Subscription Billing"),
        (r"\b(stripe|paypal|payment gateway|checkout)\b", "Payment Gateway / Checkout Integration"),
        (r"\b(ai|chatbot|assistant|recommendation)\b", "AI Assistant / Automated Recommendations"),
        (r"\b(admin panel|admin dashboard|analytics dashboard|reporting dashboard)\b", "Admin & Analytics Reporting Dashboard"),
        (r"\b(multilingual|multi-language|translation|i18n)\b", "Multi-Language / Localization Support"),
        (r"\b(crm|hubspot|salesforce|zapier)\b", "Third-Party CRM / Workflow Integration"),
        (r"\b(booking|appointment|calendar)\b", "Booking & Calendar Scheduling Module"),
        (r"\b(blog|cms)\b", "Blog / Content Management System"),
    ]

    for clause in clauses:
        low = clause.lower()
        matched_ref = _find_best_baseline_match(clause, deliverables, baseline)

        # Pure question about an existing baseline item with no change verbs -> no scope change
        if question_only_re.search(low) and matched_ref and not (removal_re.search(low) or modify_re.search(low) or add_re.search(low)):
            continue

        if removal_re.search(low):
            ref = matched_ref or "Matched Baseline Deliverable (verify exact item)"
            if matched_ref:
                touched_baseline.add(matched_ref)
            title = f"Remove: {matched_ref}" if matched_ref else f"Remove Scope Item ({clause[:60]})"
            impact = _build_impact_profile("removed", title, baseline, ref)
            removed.append({
                "title": title,
                "description": f"Client requested removing or excluding '{ref}' from the approved scope.",
                "baseline_reference": ref,
                "client_evidence": clause,
                **impact,
            })
            continue

        if modify_re.search(low):
            ref = matched_ref or "Existing Approved Specification"
            if matched_ref:
                touched_baseline.add(matched_ref)
            title = f"Modify: {clause[:75]}" + ("..." if len(clause) > 75 else "")
            impact = _build_impact_profile("modified", title, baseline, ref)
            modified.append({
                "title": title,
                "description": f"Client requested modifying existing baseline item ({ref}).",
                "baseline_reference": ref,
                "client_evidence": clause,
                **impact,
            })
            continue

        # Check known feature domains that aren't already in baseline
        detected_known = []
        for pattern, label in KNOWN_ADDITIONS:
            if re.search(pattern, low):
                # Avoid flagging if the exact feature concept is already in baseline deliverables
                label_tokens = _normalize_tokens(label)
                already_covered = any(
                    len(label_tokens & _normalize_tokens(d)) >= 2
                    for d in deliverables
                ) or (re.search(pattern, baseline_corpus) is not None and not add_re.search(low))
                if not already_covered:
                    detected_known.append(label)

        if detected_known:
            for feat in detected_known:
                impact = _build_impact_profile("added", feat, baseline)
                added.append({
                    "title": feat,
                    "description": f"Client requested adding '{feat}', which is not present in the approved baseline.",
                    "client_evidence": clause,
                    **impact,
                })
            continue

        if add_re.search(low):
            # Only flag as added if tokens are genuinely new compared to baseline
            clause_tokens = _normalize_tokens(clause)
            baseline_tokens = _normalize_tokens(baseline_corpus)
            novel_tokens = clause_tokens - baseline_tokens
            if len(novel_tokens) >= 2:
                title = clause[:75] + ("..." if len(clause) > 75 else "")
                impact = _build_impact_profile("added", title, baseline)
                added.append({
                    "title": title,
                    "description": "Client requested an additional capability not covered by the approved baseline.",
                    "client_evidence": clause,
                    **impact,
                })

    unchanged = [d for d in deliverables if d not in touched_baseline]
    total_changes = len(added) + len(modified) + len(removed)
    has_scope_change = total_changes > 0

    if not has_scope_change:
        return {
            "has_scope_change": False,
            "summary": "No scope change detected. All items mentioned align with the existing approved baseline.",
            "overall_impact": {
                "effort_summary": "No additional effort detected.",
                "timeline_summary": "Approved deadline remains intact.",
                "cost_summary": "No pricing impact.",
                "complexity_level": "None",
                "manual_estimation_required": False,
                "rationale": "The new client message does not add, modify, or remove approved baseline requirements.",
            },
            "added": [],
            "modified": [],
            "removed": [],
            "unchanged": unchanged,
        }

    return {
        "has_scope_change": True,
        "summary": (
            f"Detected {total_changes} scope change(s) against Baseline v{baseline.get('versionNumber', 1)}: "
            f"{len(added)} added, {len(modified)} modified, {len(removed)} removed."
        ),
        "overall_impact": {
            "effort_summary": f"{total_changes} baseline delta item(s) identified. Manual estimation required to size exact engineering and QA hours.",
            "timeline_summary": f"Current baseline deadline ({baseline.get('deadline', 'TBD')}) requires review before approving changes.",
            "cost_summary": "Manual estimation required — scope adjustments must be quoted against agreed rates and third-party costs.",
            "complexity_level": "High" if len(added) >= 2 else "Medium",
            "manual_estimation_required": True,
            "rationale": "Any post-approval additions, modifications, or removals alter the locked deliverables and acceptance criteria.",
        },
        "added": added,
        "modified": modified,
        "removed": removed,
        "unchanged": unchanged,
    }


def _gemini_scope_compare(client_message: str, baseline: dict[str, Any]) -> dict[str, Any]:
    if genai is None or types is None:
        raise RuntimeError("google-genai package is not installed")
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set")

    client = genai.Client(api_key=api_key)
    prompt = (
        f"{SCOPE_COMPARE_PROMPT}\n\n"
        f"=== APPROVED PROJECT BASELINE ===\n{_baseline_text_summary(baseline)}\n\n"
        f"=== NEW CLIENT MESSAGE ===\n{client_message}"
    )

    last_error = None
    parsed = None
    for model in MODELS:
        try:
            resp = client.models.generate_content(
                model=model,
                contents=prompt,
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            parsed = json.loads(resp.text)
            break
        except Exception as e:
            last_error = str(e)

    if parsed is None:
        raise RuntimeError(last_error or "Gemini scope comparison failed")

    # Normalize & validate structure
    deliverables = [
        d.get("text") if isinstance(d, dict) else str(d)
        for d in (baseline.get("deliverables") or [])
    ]
    added = parsed.get("added") if isinstance(parsed.get("added"), list) else []
    modified = parsed.get("modified") if isinstance(parsed.get("modified"), list) else []
    removed = parsed.get("removed") if isinstance(parsed.get("removed"), list) else []
    unchanged = parsed.get("unchanged") if isinstance(parsed.get("unchanged"), list) else deliverables
    has_change = bool(parsed.get("has_scope_change")) and (len(added) + len(modified) + len(removed) > 0)

    return {
        "has_scope_change": has_change,
        "summary": parsed.get("summary") or ("Scope changes detected against approved baseline." if has_change else "No scope change detected."),
        "overall_impact": parsed.get("overall_impact") or {
            "effort_summary": "Manual estimation required." if has_change else "No additional effort.",
            "timeline_summary": "Review against target deadline." if has_change else "Timeline unchanged.",
            "cost_summary": "Manual estimation required." if has_change else "No cost change.",
            "complexity_level": "Medium" if has_change else "None",
            "manual_estimation_required": has_change,
            "rationale": parsed.get("summary") or "",
        },
        "added": added,
        "modified": modified,
        "removed": removed,
        "unchanged": unchanged,
    }


def _recompute_request_status(con: sqlite3.Connection, change_request_id: str):
    items = con.execute(
        "SELECT decision, applied_baseline_version FROM scope_change_items WHERE change_request_id = ?",
        (change_request_id,),
    ).fetchall()
    if not items:
        return
    decisions = [r["decision"] for r in items]
    applied_versions = [r["applied_baseline_version"] for r in items if r["applied_baseline_version"] is not None]
    latest_applied = max(applied_versions) if applied_versions else None

    if all(d == "approved" for d in decisions):
        status = "Approved"
    elif all(d == "rejected" for d in decisions):
        status = "Rejected"
    elif any(d == "clarification_requested" for d in decisions):
        status = "Clarification Requested"
    elif any(d == "approved" for d in decisions) and any(d in ("rejected", "pending", "clarification_requested") for d in decisions):
        status = "Partially Approved"
    else:
        status = "Pending Review"

    con.execute(
        "UPDATE scope_change_requests SET status = ?, updated_baseline_version = ?, updated_at = ? WHERE id = ?",
        (status, latest_applied, now_iso(), change_request_id),
    )


def _apply_item_to_new_baseline(
    con: sqlite3.Connection,
    project_row: sqlite3.Row,
    current_baseline: dict[str, Any],
    item_row: sqlite3.Row,
    change_request_id: str,
) -> int:
    next_version = int(current_baseline["versionNumber"]) + 1
    deliverables = list(current_baseline.get("deliverables") or [])
    requirements = list(current_baseline.get("requirements") or [])
    deadline = current_baseline.get("deadline") or "Pending client confirmation"
    summary = current_baseline.get("summary") or ""
    dod = current_baseline.get("definitionOfDone") or ""

    category = item_row["category"]
    title = item_row["title"]
    ref = item_row["baseline_reference"] or ""

    if category == "added":
        new_text = f"{title} [Added in v{next_version}]"
        if not any(
            (isinstance(d, dict) and d.get("changeItemId") == item_row["id"])
            or (isinstance(d, dict) and d.get("text", "").lower() == new_text.lower())
            for d in deliverables
        ):
            deliverables.append({
                "id": f"chk-v{next_version}-{uuid.uuid4().hex[:6]}",
                "text": new_text,
                "done": False,
                "source": "scope-change",
                "changeItemId": item_row["id"],
                "addedInVersion": next_version,
            })
        requirements.append({
            "id": f"req-scope-{item_row['id']}",
            "key": "scope_addition",
            "title": title,
            "status": "confirmed",
            "description": item_row["description"],
            "proofQuote": item_row["client_evidence"] or item_row["description"],
            "impactArea": item_row["modules_impact"],
        })

    elif category == "modified":
        ref_lower = ref.lower()
        title_lower = title.lower()
        if "deadline" in ref_lower or "timeline" in ref_lower or "deadline" in title_lower:
            deadline = f"{deadline} → Revised in v{next_version}: {item_row['client_evidence'] or title}"
        elif "definition of done" in ref_lower:
            dod = f"{dod} [Updated v{next_version}: {item_row['client_evidence'] or title}]"
        else:
            ref_tokens = _normalize_tokens(ref or title)
            updated_match = False
            for idx, d in enumerate(deliverables):
                d_text = d.get("text") if isinstance(d, dict) else str(d)
                if ref and ref.lower() in d_text.lower():
                    if isinstance(d, dict):
                        deliverables[idx] = {**d, "text": f"{d_text} [Modified in v{next_version}: {title}]"}
                    else:
                        deliverables[idx] = {"id": f"chk-v{next_version}-{idx}", "text": f"{d_text} [Modified in v{next_version}: {title}]", "done": False}
                    updated_match = True
                    break
            if not updated_match and ref_tokens:
                for idx, d in enumerate(deliverables):
                    d_text = d.get("text") if isinstance(d, dict) else str(d)
                    if len(ref_tokens & _normalize_tokens(d_text)) >= 1:
                        if isinstance(d, dict):
                            deliverables[idx] = {**d, "text": f"{d_text} [Modified in v{next_version}: {title}]"}
                        else:
                            deliverables[idx] = {"id": f"chk-v{next_version}-{idx}", "text": f"{d_text} [Modified in v{next_version}: {title}]", "done": False}
                        updated_match = True
                        break
            if not updated_match:
                deliverables.append({
                    "id": f"chk-v{next_version}-{uuid.uuid4().hex[:6]}",
                    "text": f"Modification ({title}) [v{next_version}]",
                    "done": False,
                    "source": "scope-change",
                    "changeItemId": item_row["id"],
                })

    elif category == "removed":
        ref_tokens = _normalize_tokens(ref or title)
        filtered = []
        removed_any = False
        for d in deliverables:
            d_text = d.get("text") if isinstance(d, dict) else str(d)
            is_exact = bool(ref and ref.lower() in d_text.lower())
            is_token_match = bool(ref_tokens and len(ref_tokens & _normalize_tokens(d_text)) >= max(1, min(2, len(ref_tokens))))
            if not removed_any and (is_exact or is_token_match):
                removed_any = True
                continue
            filtered.append(d)
        deliverables = filtered

    created_ts = now_iso()
    snapshot = {
        "versionNumber": next_version,
        "title": project_row["title"],
        "clientName": project_row["client_name"],
        "summary": summary,
        "deadline": deadline,
        "definitionOfDone": dod,
        "deliverables": deliverables,
        "requirements": requirements,
        "approvedChangeItemId": item_row["id"],
        "approvedChangeTitle": title,
        "createdAt": created_ts,
    }

    con.execute("UPDATE baselines SET is_current = 0 WHERE project_id = ?", (project_row["id"],))
    con.execute(
        """
        INSERT INTO baselines (
            project_id, version_number, title, client_name, summary, deadline,
            definition_of_done, deliverables_json, requirements_json, snapshot_json,
            is_current, approved_by, change_request_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        """,
        (
            project_row["id"],
            next_version,
            project_row["title"],
            project_row["client_name"],
            summary,
            deadline,
            dod,
            json.dumps(deliverables),
            json.dumps(requirements),
            json.dumps(snapshot),
            "User (Approved Scope Change)",
            change_request_id,
            created_ts,
        ),
    )

    brief_obj = _safe_json_loads(project_row["brief_json"], {})
    brief_obj["summary"] = summary
    brief_obj["deadline"] = deadline
    brief_obj["definitionOfDone"] = dod
    brief_obj["checklist"] = deliverables

    con.execute(
        """
        UPDATE projects
        SET current_baseline_version = ?, requirements_json = ?, brief_json = ?, updated_at = ?
        WHERE id = ?
        """,
        (next_version, json.dumps(requirements), json.dumps(brief_obj), created_ts, project_row["id"]),
    )
    return next_version


# ============================================================
# SCOPE MONITORING & BASELINE API ENDPOINTS
# ============================================================

@app.get("/projects")
def list_projects():
    con = get_connection()
    rows = con.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
    result = [_build_full_project(con, r) for r in rows]
    con.close()
    return {"projects": result}


@app.get("/projects/{project_id}")
def get_project(project_id: str):
    con = get_connection()
    row = con.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        con.close()
        raise HTTPException(status_code=404, detail="Project not found")
    data = _build_full_project(con, row)
    con.close()
    return data


@app.delete("/projects/{project_id}")
def delete_project(project_id: str):
    con = get_connection()
    with con:
        con.execute("DELETE FROM scope_change_items WHERE project_id = ?", (project_id,))
        con.execute("DELETE FROM scope_change_requests WHERE project_id = ?", (project_id,))
        con.execute("DELETE FROM baselines WHERE project_id = ?", (project_id,))
        con.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    con.close()
    return {"deleted": True, "projectId": project_id}


@app.post("/projects/sync")
def sync_project(payload: ProjectSyncIn):
    con = get_connection()
    ts = now_iso()
    existing = con.execute("SELECT * FROM projects WHERE id = ?", (payload.id,)).fetchone()

    protected_baseline = False
    with con:
        if existing and existing["baseline_locked"]:
            # Prevent accidental modification of locked baseline fields!
            # Only allow ticking checklist items' `done` boolean without altering approved text/deadline/summary
            existing_brief = _safe_json_loads(existing["brief_json"], {})
            incoming_done = {
                c.get("id"): bool(c.get("done"))
                for c in payload.brief.checklist
                if isinstance(c, dict) and c.get("id")
            }
            protected_checklist = existing_brief.get("checklist") or []
            for item in protected_checklist:
                if isinstance(item, dict) and item.get("id") in incoming_done:
                    item["done"] = incoming_done[item["id"]]
            existing_brief["checklist"] = protected_checklist
            con.execute(
                "UPDATE projects SET brief_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(existing_brief), ts, payload.id),
            )
            protected_baseline = True

        if not protected_baseline:
            brief_dict = payload.brief.model_dump()
            if existing:
                con.execute(
                    """
                    UPDATE projects
                    SET title = ?, client_name = ?, raw_request = ?, analysis_engine = ?,
                        clarity_score = ?, requirements_json = ?, ripples_json = ?,
                        questions_json = ?, brief_json = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        payload.title,
                        payload.clientName,
                        payload.rawRequest,
                        payload.analysisEngine,
                        payload.clarityScore,
                        json.dumps(payload.requirements),
                        json.dumps(payload.ripples),
                        json.dumps(payload.questions),
                        json.dumps(brief_dict),
                        ts,
                        payload.id,
                    ),
                )
            else:
                con.execute(
                    """
                    INSERT INTO projects (
                        id, title, client_name, raw_request, analysis_engine, clarity_score,
                        baseline_locked, current_baseline_version, locked_at,
                        requirements_json, ripples_json, questions_json, brief_json,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        payload.id,
                        payload.title,
                        payload.clientName,
                        payload.rawRequest,
                        payload.analysisEngine,
                        payload.clarityScore,
                        json.dumps(payload.requirements),
                        json.dumps(payload.ripples),
                        json.dumps(payload.questions),
                        json.dumps(brief_dict),
                        ts,
                        ts,
                    ),
                )
    row = con.execute("SELECT * FROM projects WHERE id = ?", (payload.id,)).fetchone()
    out = _build_full_project(con, row)
    con.close()
    return {"project": out, "protectedBaseline": protected_baseline}


@app.post("/baselines/approve")
def approve_baseline(payload: ApproveBaselineIn):
    con = get_connection()
    ts = now_iso()
    existing_baseline = _get_current_baseline(con, payload.projectId)
    if existing_baseline is not None:
        con.close()
        raise HTTPException(
            status_code=409,
            detail=f"Approved Baseline v{existing_baseline['versionNumber']} is already locked and immutable. Submit changes through Scope Monitor so new versions are tracked.",
        )

    deliverables = payload.brief.checklist or []
    if not deliverables and not payload.brief.summary.strip():
        con.close()
        raise HTTPException(status_code=400, detail="Cannot approve an empty brief. Add a summary or deliverable items first.")

    version_number = 1
    snapshot = {
        "versionNumber": version_number,
        "title": payload.title,
        "clientName": payload.clientName,
        "summary": payload.brief.summary.strip(),
        "deadline": payload.brief.deadline.strip() or "Pending client confirmation",
        "definitionOfDone": payload.brief.definitionOfDone.strip(),
        "deliverables": deliverables,
        "requirements": payload.requirements,
        "createdAt": ts,
    }

    with con:
        existing_proj = con.execute("SELECT id FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
        brief_dict = payload.brief.model_dump()
        if existing_proj:
            con.execute(
                """
                UPDATE projects
                SET title = ?, client_name = ?, raw_request = ?, analysis_engine = ?,
                    clarity_score = ?, baseline_locked = 1, current_baseline_version = ?,
                    locked_at = ?, requirements_json = ?, ripples_json = ?,
                    questions_json = ?, brief_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    payload.title,
                    payload.clientName,
                    payload.rawRequest,
                    payload.analysisEngine,
                    payload.clarityScore,
                    version_number,
                    ts,
                    json.dumps(payload.requirements),
                    json.dumps(payload.ripples),
                    json.dumps(payload.questions),
                    json.dumps(brief_dict),
                    ts,
                    payload.projectId,
                ),
            )
        else:
            con.execute(
                """
                INSERT INTO projects (
                    id, title, client_name, raw_request, analysis_engine, clarity_score,
                    baseline_locked, current_baseline_version, locked_at,
                    requirements_json, ripples_json, questions_json, brief_json,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.projectId,
                    payload.title,
                    payload.clientName,
                    payload.rawRequest,
                    payload.analysisEngine,
                    payload.clarityScore,
                    version_number,
                    ts,
                    json.dumps(payload.requirements),
                    json.dumps(payload.ripples),
                    json.dumps(payload.questions),
                    json.dumps(brief_dict),
                    ts,
                    ts,
                ),
            )

        con.execute(
            """
            INSERT INTO baselines (
                project_id, version_number, title, client_name, summary, deadline,
                definition_of_done, deliverables_json, requirements_json, snapshot_json,
                is_current, approved_by, change_request_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?)
            """,
            (
                payload.projectId,
                version_number,
                payload.title,
                payload.clientName,
                snapshot["summary"],
                snapshot["deadline"],
                snapshot["definitionOfDone"],
                json.dumps(deliverables),
                json.dumps(payload.requirements),
                json.dumps(snapshot),
                payload.approvedBy,
                ts,
            ),
        )

        # Backwards compatibility with legacy briefs table
        con.execute(
            "INSERT INTO briefs (message, brief, created) VALUES (?, ?, ?)",
            (
                payload.rawRequest,
                f"[Baseline v{version_number}] {payload.title} ({payload.clientName}): {snapshot['summary']}",
                datetime.now().strftime("%d-%m-%Y %H:%M"),
            ),
        )

    row = con.execute("SELECT * FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
    project_out = _build_full_project(con, row)
    con.close()
    return {"approved": True, "baseline": project_out["currentBaseline"], "project": project_out}


@app.get("/projects/{project_id}/baselines")
def get_project_baselines(project_id: str):
    con = get_connection()
    baselines = _get_all_baselines(con, project_id)
    con.close()
    return {"projectId": project_id, "baselines": baselines}


@app.post("/scope/compare")
def compare_scope(payload: ScopeCompareIn):
    msg = payload.clientMessage.strip()
    if not msg:
        raise HTTPException(status_code=400, detail="Client message cannot be empty.")

    con = get_connection()
    proj_row = con.execute("SELECT * FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
    if not proj_row:
        con.close()
        raise HTTPException(status_code=404, detail="Project not found. Save or approve the project brief first.")

    current_baseline = _get_current_baseline(con, payload.projectId)
    if not current_baseline:
        con.close()
        raise HTTPException(
            status_code=400,
            detail="No approved baseline found. Approve & lock the project brief before running Scope Monitor.",
        )

    mode = (payload.mode or "auto").lower()
    engine_used = "rule"
    comparison = None

    if mode == "ai":
        try:
            comparison = _gemini_scope_compare(msg, current_baseline)
            engine_used = "ai"
        except Exception as e:
            con.close()
            raise HTTPException(status_code=502, detail=f"Gemini AI comparison failed: {e}")
    elif mode == "auto":
        try:
            comparison = _gemini_scope_compare(msg, current_baseline)
            engine_used = "ai"
        except Exception:
            comparison = _heuristic_scope_compare(msg, current_baseline)
            engine_used = "rule"
    else:
        comparison = _heuristic_scope_compare(msg, current_baseline)
        engine_used = "rule"

    ts = now_iso()
    change_req_id = f"chg-{uuid.uuid4().hex[:10]}"
    has_change = bool(comparison.get("has_scope_change"))
    initial_status = "Pending Review" if has_change else "No Scope Change"

    with con:
        con.execute(
            """
            INSERT INTO scope_change_requests (
                id, project_id, client_message, previous_baseline_version,
                updated_baseline_version, baseline_snapshot_json, analysis_engine,
                has_scope_change, summary, overall_impact_json,
                unchanged_requirements_json, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                change_req_id,
                payload.projectId,
                msg,
                current_baseline["versionNumber"],
                json.dumps(current_baseline),
                engine_used,
                1 if has_change else 0,
                comparison.get("summary", ""),
                json.dumps(comparison.get("overall_impact", {})),
                json.dumps(comparison.get("unchanged", [])),
                initial_status,
                ts,
                ts,
            ),
        )

        for cat in ("added", "modified", "removed"):
            for entry in comparison.get(cat, []):
                item_id = f"item-{uuid.uuid4().hex[:10]}"
                con.execute(
                    """
                    INSERT INTO scope_change_items (
                        id, change_request_id, project_id, category, title, description,
                        baseline_reference, client_evidence, effort_impact, timeline_impact,
                        cost_impact, complexity_impact, modules_impact, why_it_affects,
                        manual_estimation_required, estimation_note, decision,
                        created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                    """,
                    (
                        item_id,
                        change_req_id,
                        payload.projectId,
                        cat,
                        entry.get("title") or f"{cat.title()} Requirement",
                        entry.get("description") or "",
                        entry.get("baseline_reference"),
                        entry.get("client_evidence") or msg,
                        entry.get("effort_impact") or "Manual estimation required.",
                        entry.get("timeline_impact") or "Manual estimation required.",
                        entry.get("cost_impact") or "Manual estimation required.",
                        entry.get("complexity_impact") or "Medium — requires technical assessment.",
                        entry.get("modules_impact") or "Core deliverables and QA.",
                        entry.get("why_it_affects") or "Alters approved project baseline scope.",
                        1 if entry.get("manual_estimation_required", True) else 0,
                        entry.get("estimation_note") or "",
                        ts,
                    ),
                )

    updated_proj = con.execute("SELECT * FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
    project_out = _build_full_project(con, updated_proj)
    latest_request = next((c for c in project_out["scopeChanges"] if c["id"] == change_req_id), None)
    con.close()
    return {
        "changeRequest": latest_request,
        "project": project_out,
    }


@app.post("/scope/decision")
def decide_scope_change(payload: ScopeDecisionIn):
    con = get_connection()
    proj_row = con.execute("SELECT * FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
    if not proj_row:
        con.close()
        raise HTTPException(status_code=404, detail="Project not found")

    item_row = con.execute(
        "SELECT * FROM scope_change_items WHERE id = ? AND change_request_id = ? AND project_id = ?",
        (payload.itemId, payload.changeRequestId, payload.projectId),
    ).fetchone()
    if not item_row:
        con.close()
        raise HTTPException(status_code=404, detail="Scope change item not found")

    if item_row["decision"] in ("approved", "rejected"):
        con.close()
        raise HTTPException(
            status_code=409,
            detail=f"This change item has already been finalized as '{item_row['decision']}'.",
        )

    ts = now_iso()
    new_version = None

    current_baseline = None
    if payload.decision == "approve":
        current_baseline = _get_current_baseline(con, payload.projectId)
        if not current_baseline:
            con.close()
            raise HTTPException(status_code=400, detail="No approved baseline found to update.")

    with con:
        if payload.decision == "approve" and current_baseline is not None:
            new_version = _apply_item_to_new_baseline(
                con, proj_row, current_baseline, item_row, payload.changeRequestId
            )
            con.execute(
                """
                UPDATE scope_change_items
                SET decision = 'approved', decision_note = ?, applied_baseline_version = ?, decided_at = ?
                WHERE id = ?
                """,
                (payload.note.strip(), new_version, ts, payload.itemId),
            )
        elif payload.decision == "reject":
            con.execute(
                """
                UPDATE scope_change_items
                SET decision = 'rejected', decision_note = ?, decided_at = ?
                WHERE id = ?
                """,
                (payload.note.strip(), ts, payload.itemId),
            )
        elif payload.decision == "request_clarification":
            question = payload.clarificationQuestion.strip() or (
                f"Please clarify exact specifications, priority, and timeline expectations for: {item_row['title']}"
            )
            con.execute(
                """
                UPDATE scope_change_items
                SET decision = 'clarification_requested', decision_note = ?, clarification_question = ?, decided_at = ?
                WHERE id = ?
                """,
                (payload.note.strip(), question, ts, payload.itemId),
            )

        _recompute_request_status(con, payload.changeRequestId)

    updated_proj = con.execute("SELECT * FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
    project_out = _build_full_project(con, updated_proj)
    con.close()
    return {
        "decision": payload.decision,
        "updatedBaselineVersion": new_version,
        "project": project_out,
    }


@app.post("/scope/clarify")
def provide_clarification(payload: ScopeClarifyIn):
    con = get_connection()
    item_row = con.execute(
        "SELECT * FROM scope_change_items WHERE id = ? AND change_request_id = ? AND project_id = ?",
        (payload.itemId, payload.changeRequestId, payload.projectId),
    ).fetchone()
    if not item_row:
        con.close()
        raise HTTPException(status_code=404, detail="Scope change item not found")

    if item_row["decision"] in ("approved", "rejected"):
        con.close()
        raise HTTPException(status_code=409, detail="Item already finalized.")

    ts = now_iso()
    with con:
        con.execute(
            """
            UPDATE scope_change_items
            SET clarification_response = ?, decision = 'pending', decided_at = ?
            WHERE id = ?
            """,
            (payload.clarificationResponse.strip(), ts, payload.itemId),
        )
        _recompute_request_status(con, payload.changeRequestId)

    updated_proj = con.execute("SELECT * FROM projects WHERE id = ?", (payload.projectId,)).fetchone()
    project_out = _build_full_project(con, updated_proj)
    con.close()
    return {"clarified": True, "project": project_out}


@app.get("/scope/history/{project_id}")
def get_scope_history(project_id: str):
    con = get_connection()
    proj_row = con.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not proj_row:
        con.close()
        raise HTTPException(status_code=404, detail="Project not found")
    data = _build_full_project(con, proj_row)
    con.close()
    return {
        "projectId": project_id,
        "currentBaseline": data["currentBaseline"],
        "baselines": data["baselines"],
        "history": data["scopeChanges"],
    }


# Serve the connected frontend at /app when available
_FRONTEND_DIR = os.path.abspath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "frontend")
)
if os.path.isdir(_FRONTEND_DIR):
    app.mount("/app", StaticFiles(directory=_FRONTEND_DIR, html=True), name="frontend")