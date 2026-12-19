import "dotenv/config";
import express, { Request, Response } from "express";
import path from "path";
import crypto from "crypto";
import { DatabaseSync } from "node:sqlite";
import { GoogleGenAI } from "@google/genai";

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "2mb" }));
app.use((_req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (_req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    })
  : null;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

// ============================================================
// SQLITE DATABASE (SHARED WITH backend/vowtrail-main/main.py)
// ============================================================

const DB_PATH = path.resolve(process.cwd(), "backend", "vowtrail-main", "briefs.db");
const db = new DatabaseSync(DB_PATH);

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS briefs (
      id INTEGER PRIMARY KEY,
      message TEXT,
      brief TEXT,
      created TEXT
    );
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
    );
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
    );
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
    );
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
    );
  `);
}

initDb();

function nowIso(): string {
  return new Date().toISOString();
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ============================================================
// EXISTING PHRASE-TO-PROOF & SCENARIO LOGIC
// ============================================================

const CHECKS: Record<string, string[]> = {
  pages: ["page", "pages", "home", "about", "contact", "landing"],
  features: ["login", "payment", "cart", "chat", "search", "form", "blog", "booking"],
  content: ["content", "logo", "images", "photos", "text", "copy"],
  deadline: ["deadline", "days", "week", "month", "asap", "quickly", "urgent", "by"],
  definition_of_done: ["approved", "launch", "complete", "tested", "sign off"],
};

const VAGUE_WORDS = ["modern", "quickly", "asap", "simple", "nice", "good", "soon", "clean"];

const RIPPLE: Record<string, string[]> = {
  pages: ["Design effort", "Cost", "Timeline"],
  features: ["Backend work", "Database", "Cost", "Testing"],
  content: ["Who writes text/images", "Launch date"],
  deadline: ["Team workload", "Feature scope", "Cost"],
  definition_of_done: ["Final payment", "Revision count"],
};

const QUESTIONS: Record<string, string> = {
  pages: "How many pages do you need, and which ones?",
  features: "What must the website do (login, payments, search...)?",
  content: "Who will provide the text, images and logo?",
  deadline: "What is the exact deadline date?",
  definition_of_done: "How will we know the project is finished?",
};

const SCENARIOS: Record<string, Array<{ name: string; features: string; deliverables: string; effort: string }>> = {
  pages: [
    { name: "Basic", features: "3 pages: Home, About, Contact", deliverables: "Static pages, contact form", effort: "2-3 days" },
    { name: "Standard", features: "5-7 pages with blog", deliverables: "Pages, blog, SEO setup", effort: "1-2 weeks" },
    { name: "Advanced", features: "10+ pages with admin panel", deliverables: "Pages, CMS, analytics", effort: "3-4 weeks" },
  ],
  features: [
    { name: "Basic", features: "Contact form only", deliverables: "Working form, email alert", effort: "1-2 days" },
    { name: "Standard", features: "Login and search", deliverables: "User accounts, search page", effort: "1-2 weeks" },
    { name: "Advanced", features: "Login, payment, cart", deliverables: "Online store, payment gateway", effort: "4-6 weeks" },
  ],
  deadline: [
    { name: "Fast", features: "Core pages only", deliverables: "Minimum working site", effort: "1 week" },
    { name: "Balanced", features: "Core pages and key features", deliverables: "Tested site", effort: "3 weeks" },
    { name: "Relaxed", features: "Full feature set", deliverables: "Polished, tested site", effort: "6 weeks" },
  ],
};

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function findEvidence(sentences: string[], keywords: string[]): string | null {
  for (const s of sentences) {
    const low = s.toLowerCase();
    for (const k of keywords) {
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`, "i").test(low)) {
        return s;
      }
    }
  }
  return null;
}

function isVague(sentence: string): boolean {
  const low = sentence.toLowerCase();
  const hasVague = VAGUE_WORDS.some((w) => low.includes(w));
  const hasNumber = /\d/.test(low);
  return hasVague && !hasNumber;
}

// ============================================================
// SERIALIZATION & BASELINE HELPERS
// ============================================================

interface BaselineRecord {
  id: number;
  projectId: string;
  versionNumber: number;
  title: string;
  clientName: string;
  summary: string;
  deadline: string;
  definitionOfDone: string;
  deliverables: Array<Record<string, unknown> | string>;
  requirements: Array<Record<string, unknown>>;
  snapshot: Record<string, unknown>;
  isCurrent: boolean;
  approvedBy: string;
  changeRequestId: string | null;
  createdAt: string;
}

function formatBaselineRow(row: Record<string, unknown>): BaselineRecord {
  return {
    id: Number(row.id),
    projectId: String(row.project_id),
    versionNumber: Number(row.version_number),
    title: String(row.title),
    clientName: String(row.client_name),
    summary: String(row.summary),
    deadline: String(row.deadline),
    definitionOfDone: String(row.definition_of_done),
    deliverables: safeJsonParse(row.deliverables_json, []),
    requirements: safeJsonParse(row.requirements_json, []),
    snapshot: safeJsonParse(row.snapshot_json, {}),
    isCurrent: Boolean(row.is_current),
    approvedBy: String(row.approved_by || "User"),
    changeRequestId: row.change_request_id ? String(row.change_request_id) : null,
    createdAt: String(row.created_at),
  };
}

function formatItemRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    changeRequestId: String(row.change_request_id),
    projectId: String(row.project_id),
    category: String(row.category),
    title: String(row.title),
    description: String(row.description),
    baselineReference: row.baseline_reference ? String(row.baseline_reference) : null,
    clientEvidence: row.client_evidence ? String(row.client_evidence) : null,
    impact: {
      effortImpact: String(row.effort_impact),
      timelineImpact: String(row.timeline_impact),
      costImpact: String(row.cost_impact),
      complexityImpact: String(row.complexity_impact),
      modulesImpact: String(row.modules_impact),
      whyItAffects: String(row.why_it_affects),
      manualEstimationRequired: Boolean(row.manual_estimation_required),
      estimationNote: String(row.estimation_note || ""),
    },
    decision: String(row.decision),
    decisionNote: String(row.decision_note || ""),
    clarificationQuestion: String(row.clarification_question || ""),
    clarificationResponse: String(row.clarification_response || ""),
    appliedBaselineVersion: row.applied_baseline_version != null ? Number(row.applied_baseline_version) : null,
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    createdAt: String(row.created_at),
  };
}

function getCurrentBaseline(projectId: string): BaselineRecord | null {
  const row = db
    .prepare("SELECT * FROM baselines WHERE project_id = ? AND is_current = 1 ORDER BY version_number DESC LIMIT 1")
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? formatBaselineRow(row) : null;
}

function getAllBaselines(projectId: string): BaselineRecord[] {
  const rows = db
    .prepare("SELECT * FROM baselines WHERE project_id = ? ORDER BY version_number DESC")
    .all(projectId) as Array<Record<string, unknown>>;
  return rows.map(formatBaselineRow);
}

function getScopeHistory(projectId: string) {
  const reqRows = db
    .prepare("SELECT * FROM scope_change_requests WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId) as Array<Record<string, unknown>>;

  return reqRows.map((req) => {
    const itemRows = db
      .prepare("SELECT * FROM scope_change_items WHERE change_request_id = ? ORDER BY created_at ASC")
      .all(String(req.id)) as Array<Record<string, unknown>>;
    const items = itemRows.map(formatItemRow);
    return {
      id: String(req.id),
      projectId: String(req.project_id),
      clientMessage: String(req.client_message),
      previousBaselineVersion: Number(req.previous_baseline_version),
      updatedBaselineVersion: req.updated_baseline_version != null ? Number(req.updated_baseline_version) : null,
      baselineSnapshot: safeJsonParse(req.baseline_snapshot_json, {}),
      analysisEngine: String(req.analysis_engine),
      hasScopeChange: Boolean(req.has_scope_change),
      summary: String(req.summary),
      overallImpact: safeJsonParse(req.overall_impact_json, {}),
      unchangedRequirements: safeJsonParse<string[]>(req.unchanged_requirements_json, []),
      items,
      added: items.filter((i) => i.category === "added"),
      modified: items.filter((i) => i.category === "modified"),
      removed: items.filter((i) => i.category === "removed"),
      status: String(req.status),
      createdAt: String(req.created_at),
      updatedAt: String(req.updated_at),
    };
  });
}

function buildFullProject(row: Record<string, unknown>) {
  const pid = String(row.id);
  const baselines = getAllBaselines(pid);
  const currentBaseline = baselines.find((b) => b.isCurrent) || baselines[0] || null;
  const scopeChanges = getScopeHistory(pid);

  return {
    id: pid,
    title: String(row.title),
    clientName: String(row.client_name),
    rawRequest: String(row.raw_request),
    analysisEngine: String(row.analysis_engine || "rule"),
    clarityScore: Number(row.clarity_score || 0),
    baselineLocked: Boolean(row.baseline_locked),
    currentBaselineVersion: Number(row.current_baseline_version || 0),
    lockedAt: row.locked_at ? String(row.locked_at) : null,
    requirements: safeJsonParse(row.requirements_json, []),
    ripples: safeJsonParse(row.ripples_json, []),
    questions: safeJsonParse(row.questions_json, []),
    brief: safeJsonParse(row.brief_json, {}),
    currentBaseline,
    baselines,
    scopeChanges,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function normalizeTokens(text: string): Set<string> {
  const stop = new Set([
    "the", "a", "an", "and", "or", "to", "for", "of", "in", "on", "with",
    "is", "are", "be", "we", "our", "you", "can", "could", "would", "please",
    "this", "that", "it", "as", "by", "from", "all", "will", "should", "need",
    "want", "just", "also", "hey", "hi", "hello", "team", "thanks", "thank",
  ]);
  const words = (text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  return new Set(words.filter((w) => w.length > 2 && !stop.has(w)));
}

function findBestBaselineMatch(clause: string, baselineItems: string[], baseline: BaselineRecord): string | null {
  const clauseTokens = normalizeTokens(clause);
  if (clauseTokens.size === 0) return null;

  const candidates = [...baselineItems];
  if (baseline.deadline) candidates.push(`Target Deadline: ${baseline.deadline}`);
  if (baseline.definitionOfDone) candidates.push(`Definition of Done: ${baseline.definitionOfDone}`);

  let bestItem: string | null = null;
  let bestScore = 0;

  for (const item of candidates) {
    const itemTokens = normalizeTokens(item);
    if (itemTokens.size === 0) continue;
    let overlap = 0;
    for (const t of clauseTokens) {
      if (itemTokens.has(t)) overlap++;
    }
    const score = overlap / Math.max(1, Math.min(clauseTokens.size, itemTokens.size));
    if (overlap >= 1 && score > bestScore) {
      bestScore = score;
      bestItem = item;
    }
  }

  const low = clause.toLowerCase();
  if (/\b(deadline|launch date|delivery date|timeline|week|month)\b/.test(low)) {
    const found = candidates.find((c) => /deadline|timeline/i.test(c));
    if (found) return found;
  }
  if (/\b(page|pages|sitemap)\b/.test(low)) {
    const found = candidates.find((c) => /page|sitemap/i.test(c));
    if (found) return found;
  }
  if (/\b(payment|stripe|checkout|paypal)\b/.test(low)) {
    const found = candidates.find((c) => /payment|stripe|checkout/i.test(c));
    if (found) return found;
  }

  return bestScore >= 0.34 ? bestItem : null;
}

function buildImpactProfile(category: string, title: string, baseline: BaselineRecord, baselineRef?: string | null) {
  const low = `${title} ${baselineRef || ""}`.toLowerCase();
  const deadline = baseline.deadline || "agreed project timeline";

  if (category === "removed") {
    return {
      effort_impact: "Reduces implementation effort for the removed feature, though minor cleanup or decoupling work may be needed if dependent UI/API wiring was planned. Manual estimation required for exact net hour reduction.",
      timeline_impact: `May free capacity within the current timeline (${deadline}) unless dependent modules require re-sequencing. Manual estimation required to confirm schedule adjustment.`,
      cost_impact: "Potential scope/budget reduction depending on contract terms and any already-completed design or setup work. Manual estimation required for exact fee adjustment.",
      complexity_impact: "Low to Moderate — reduces feature surface area, provided navigation, data flows, and QA checklists are updated cleanly.",
      modules_impact: `Impacts baseline item '${baselineRef || title}', navigation/information architecture, and final QA sign-off checklist.`,
      why_it_affects: "Removing an approved requirement alters the agreed deliverable list, acceptance criteria, and effort allocation in the locked baseline.",
      manual_estimation_required: true,
      estimation_note: "Manual estimation required to quantify net effort savings and confirm whether any shared components remain needed.",
    };
  }

  if (category === "modified") {
    const isDeadline = /deadline|timeline|launch/.test(low);
    return {
      effort_impact: isDeadline
        ? "Shifts team workload and sprint pacing without changing feature count directly, or requires scope trade-offs to meet the revised date. Manual estimation required."
        : `Requires revising previously agreed design, architecture, or acceptance logic for '${baselineRef || title}'. Manual estimation required based on delta complexity.`,
      timeline_impact: isDeadline
        ? `Directly alters the agreed delivery milestone (${deadline}) and downstream QA/sign-off windows. Manual estimation required to re-baseline sprint dates.`
        : `May extend or shift the '${deadline}' milestone depending on rework and re-testing required. Manual estimation required.`,
      cost_impact: "May affect project cost due to rework, accelerated delivery (rush capacity), or altered integration scope. Manual estimation required.",
      complexity_impact: "Medium — modifying an already-scoped deliverable requires verifying backward compatibility with linked pages, APIs, and acceptance criteria.",
      modules_impact: `Directly affects '${baselineRef || title}', dependent UX flows, and Definition of Done verification.`,
      why_it_affects: "Modifying an approved baseline item changes the contractual acceptance criteria and can trigger ripple effects across timeline, workload, and QA.",
      manual_estimation_required: true,
      estimation_note: "Manual estimation required once exact revised specifications or target dates are confirmed.",
    };
  }

  const isHigh = /(marketplace|multi-vendor|mobile app|ios|android|subscription|billing|payment|ai|chatbot|sso|oauth|erp|crm|real-time)/.test(low);
  let modules = ["Core application architecture", "Navigation & UI layout", "End-to-end QA & Definition of Done"];
  if (/(payment|subscription|billing|stripe)/.test(low)) {
    modules = ["Checkout & Billing flow", "Webhook & database schema", "Security & QA testing"];
  } else if (/(mobile|ios|android)/.test(low)) {
    modules = ["Separate native/cross-platform build pipeline", "Shared API backend", "App store release & QA"];
  } else if (/(marketplace|vendor|admin|dashboard|portal)/.test(low)) {
    modules = ["Role-based access control", "Database schema & API endpoints", "Admin/vendor UI & QA"];
  } else if (/(ai|chatbot|recommendation)/.test(low)) {
    modules = ["Server-side AI integration & prompt/safety layer", "Latency/error handling", "UI & QA"];
  }

  return {
    effort_impact: "Adds net-new design, backend/frontend implementation, and QA testing work beyond the approved baseline. Manual estimation required — exact effort depends on detailed functional specifications.",
    timeline_impact: `Introduces unbudgeted work that puts the agreed target deadline (${deadline}) at risk unless timeline is extended or other deliverables are reprioritized. Manual estimation required.`,
    cost_impact: "Increases project cost beyond the approved baseline quote (plus any third-party service/API fees). Manual estimation required based on finalized technical scope and rates.",
    complexity_impact: `${isHigh ? "High" : "Medium"} — introduces new functional boundaries, edge cases, and integration/testing dependencies not accounted for in the current baseline.`,
    modules_impact: modules.join(", "),
    why_it_affects: "This request introduces deliverables outside the approved baseline, increasing total engineering surface area, testing scope, and delivery risk.",
    manual_estimation_required: true,
    estimation_note: "Manual estimation required — break down user flows, third-party dependencies, and acceptance criteria with the client before committing to hours or cost.",
  };
}

function heuristicScopeCompare(clientMessage: string, baseline: BaselineRecord) {
  const deliverables = (baseline.deliverables || []).map((d) =>
    typeof d === "object" && d !== null ? String((d as Record<string, unknown>).text || "") : String(d)
  ).filter(Boolean);

  const baselineCorpus = [
    baseline.title,
    baseline.summary,
    baseline.deadline,
    baseline.definitionOfDone,
    ...deliverables,
  ].join(" ").toLowerCase();

  const msgClean = clientMessage.trim();
  const hasChangeVerbs = /\b(add|also|plus|include|new|remove|drop|skip|cancel|exclude|without|change|switch|replace|instead|modify|update|extend|move|push|earlier|later|multi-vendor|marketplace|subscription|mobile app|ios|android|chatbot|dashboard|analytics|crm|blog|multilingual)\b/i.test(msgClean);
  const nonChangeGreeting = /^(hi|hello|hey|thanks|thank you|got it|sounds good|looks good|perfect|great|awesome)[!.,\s]*$/i.test(msgClean) ||
    /\b(just checking|checking in|when do we start|kickoff|status update|looks great|all good|confirmed as agreed|matches what we discussed)\b/i.test(msgClean);

  if (!hasChangeVerbs && (nonChangeGreeting || normalizeTokens(msgClean).size <= 4)) {
    return {
      has_scope_change: false,
      summary: "No scope change detected. The client message appears to be a confirmation, greeting, or status inquiry aligned with the approved baseline.",
      overall_impact: {
        effort_summary: "No additional development effort required.",
        timeline_summary: "No impact on the agreed project timeline.",
        cost_summary: "No cost adjustment required.",
        complexity_level: "None",
        manual_estimation_required: false,
        rationale: "Message does not introduce new requirements, alter existing deliverables, or remove approved scope.",
      },
      added: [] as Array<Record<string, unknown>>,
      modified: [] as Array<Record<string, unknown>>,
      removed: [] as Array<Record<string, unknown>>,
      unchanged: deliverables,
    };
  }

  const clauses: string[] = [];
  for (const s of splitSentences(msgClean)) {
    for (const part of s.split(/;\s*/)) {
      if (part.trim()) clauses.push(part.trim());
    }
  }

  const added: Array<Record<string, unknown>> = [];
  const modified: Array<Record<string, unknown>> = [];
  const removed: Array<Record<string, unknown>> = [];
  const touchedBaseline = new Set<string>();

  const removalRe = /\b(remove|drop|skip|cancel|don't need|do not need|no longer need|take out|exclude|cut)\b/i;
  const modifyRe = /\b(change|switch|replace|instead of|modify|update|move|push|extend|shorten|accelerate|increase|decrease|expand|reduce|make it|rather than)\b/i;
  const addRe = /\b(add|also|plus|include|integrate|support for|want a|need a|need an|can we have|could we have|build a|create a)\b/i;
  const questionOnlyRe = /^\s*(is|are|will|does|do|what|when|how|confirming)\b/i;

  const knownAdditions: Array<[RegExp, string]> = [
    [/\b(mobile app|ios|android)\b/i, "Native / Cross-Platform Mobile App (iOS & Android)"],
    [/\b(marketplace|multi-vendor|vendor)\b/i, "Multi-Vendor Marketplace System"],
    [/\b(subscription|recurring billing|recurring payment)\b/i, "Recurring Subscription Billing"],
    [/\b(stripe|paypal|payment gateway|checkout)\b/i, "Payment Gateway / Checkout Integration"],
    [/\b(ai|chatbot|assistant|recommendation)\b/i, "AI Assistant / Automated Recommendations"],
    [/\b(admin panel|admin dashboard|analytics dashboard|reporting dashboard)\b/i, "Admin & Analytics Reporting Dashboard"],
    [/\b(multilingual|multi-language|translation|i18n)\b/i, "Multi-Language / Localization Support"],
    [/\b(crm|hubspot|salesforce|zapier)\b/i, "Third-Party CRM / Workflow Integration"],
    [/\b(booking|appointment|calendar)\b/i, "Booking & Calendar Scheduling Module"],
    [/\b(blog|cms)\b/i, "Blog / Content Management System"],
  ];

  for (const clause of clauses) {
    const matchedRef = findBestBaselineMatch(clause, deliverables, baseline);

    if (questionOnlyRe.test(clause) && matchedRef && !removalRe.test(clause) && !modifyRe.test(clause) && !addRe.test(clause)) {
      continue;
    }

    if (removalRe.test(clause)) {
      const ref = matchedRef || "Matched Baseline Deliverable (verify exact item)";
      if (matchedRef) touchedBaseline.add(matchedRef);
      const title = matchedRef ? `Remove: ${matchedRef}` : `Remove Scope Item (${clause.slice(0, 60)})`;
      removed.push({
        title,
        description: `Client requested removing or excluding '${ref}' from the approved scope.`,
        baseline_reference: ref,
        client_evidence: clause,
        ...buildImpactProfile("removed", title, baseline, ref),
      });
      continue;
    }

    if (modifyRe.test(clause)) {
      const ref = matchedRef || "Existing Approved Specification";
      if (matchedRef) touchedBaseline.add(matchedRef);
      const title = `Modify: ${clause.slice(0, 75)}${clause.length > 75 ? "..." : ""}`;
      modified.push({
        title,
        description: `Client requested modifying existing baseline item (${ref}).`,
        baseline_reference: ref,
        client_evidence: clause,
        ...buildImpactProfile("modified", title, baseline, ref),
      });
      continue;
    }

    const detectedKnown: string[] = [];
    for (const [pattern, label] of knownAdditions) {
      if (pattern.test(clause)) {
        const labelTokens = normalizeTokens(label);
        const alreadyCovered =
          deliverables.some((d) => {
            const dTokens = normalizeTokens(d);
            let overlap = 0;
            for (const t of labelTokens) if (dTokens.has(t)) overlap++;
            return overlap >= 2;
          }) || (pattern.test(baselineCorpus) && !addRe.test(clause));

        if (!alreadyCovered) {
          detectedKnown.push(label);
        }
      }
    }

    if (detectedKnown.length > 0) {
      for (const feat of detectedKnown) {
        added.push({
          title: feat,
          description: `Client requested adding '${feat}', which is not present in the approved baseline.`,
          client_evidence: clause,
          ...buildImpactProfile("added", feat, baseline),
        });
      }
      continue;
    }

    if (addRe.test(clause)) {
      const clauseTokens = normalizeTokens(clause);
      const baseTokens = normalizeTokens(baselineCorpus);
      let novelCount = 0;
      for (const t of clauseTokens) if (!baseTokens.has(t)) novelCount++;
      if (novelCount >= 2) {
        const title = `${clause.slice(0, 75)}${clause.length > 75 ? "..." : ""}`;
        added.push({
          title,
          description: "Client requested an additional capability not covered by the approved baseline.",
          client_evidence: clause,
          ...buildImpactProfile("added", title, baseline),
        });
      }
    }
  }

  const unchanged = deliverables.filter((d) => !touchedBaseline.has(d));
  const totalChanges = added.length + modified.length + removed.length;
  const hasScopeChange = totalChanges > 0;

  if (!hasScopeChange) {
    return {
      has_scope_change: false,
      summary: "No scope change detected. All items mentioned align with the existing approved baseline.",
      overall_impact: {
        effort_summary: "No additional effort detected.",
        timeline_summary: "Approved deadline remains intact.",
        cost_summary: "No pricing impact.",
        complexity_level: "None",
        manual_estimation_required: false,
        rationale: "The new client message does not add, modify, or remove approved baseline requirements.",
      },
      added: [],
      modified: [],
      removed: [],
      unchanged,
    };
  }

  return {
    has_scope_change: true,
    summary: `Detected ${totalChanges} scope change(s) against Baseline v${baseline.versionNumber}: ${added.length} added, ${modified.length} modified, ${removed.length} removed.`,
    overall_impact: {
      effort_summary: `${totalChanges} baseline delta item(s) identified. Manual estimation required to size exact engineering and QA hours.`,
      timeline_summary: `Current baseline deadline (${baseline.deadline || "TBD"}) requires review before approving changes.`,
      cost_summary: "Manual estimation required — scope adjustments must be quoted against agreed rates and third-party costs.",
      complexity_level: added.length >= 2 ? "High" : "Medium",
      manual_estimation_required: true,
      rationale: "Any post-approval additions, modifications, or removals alter the locked deliverables and acceptance criteria.",
    },
    added,
    modified,
    removed,
    unchanged,
  };
}

function baselineTextSummary(baseline: BaselineRecord): string {
  const deliverables = (baseline.deliverables || [])
    .map((d) => `- ${typeof d === "object" && d !== null ? String((d as Record<string, unknown>).text || "") : String(d)}`)
    .join("\n") || "- None specified";

  const reqs = (baseline.requirements || [])
    .map((r) => `- ${String(r.title || r.key || "Requirement")} (${String(r.status || "confirmed")}): ${String(r.proofQuote || r.description || "")}`)
    .join("\n") || "- None specified";

  return [
    `Baseline Version: v${baseline.versionNumber}`,
    `Project Title: ${baseline.title}`,
    `Client: ${baseline.clientName}`,
    `Summary: ${baseline.summary}`,
    `Agreed Deadline: ${baseline.deadline}`,
    `Definition of Done: ${baseline.definitionOfDone}`,
    `Approved Deliverables:\n${deliverables}`,
    `Baseline Requirements:\n${reqs}`,
  ].join("\n");
}

async function geminiScopeCompare(clientMessage: string, baseline: BaselineRecord) {
  if (!ai) throw new Error("GEMINI_API_KEY is not configured");

  const systemInstruction = `You are VOWTRAIL's senior technical scope auditor.
Compare a NEW CLIENT MESSAGE against the CURRENT APPROVED PROJECT BASELINE (not just a raw initial prompt).
Rules:
1. Understand semantic meaning and context — do NOT rely only on keyword matching.
2. AVOID FALSE POSITIVES: Greetings, thank-yous, scheduling checks, or confirming/asking about items ALREADY in the Approved Baseline must return has_scope_change: false, empty added/modified/removed arrays, and all baseline items in unchanged.
3. Classify into: added, modified (with baseline_reference), removed (with baseline_reference), and unchanged.
4. For every change in added/modified/removed, explain impact on: effort_impact, timeline_impact, cost_impact, complexity_impact, modules_impact, and why_it_affects.
5. NEVER invent arbitrary hardcoded estimates like "4 days" for every feature. If exact effort/cost/timeline cannot be determined from the message, explicitly state "Manual estimation required" and set manual_estimation_required: true.`;

  const changeItemSchema = {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      baseline_reference: { type: "string" },
      client_evidence: { type: "string" },
      effort_impact: { type: "string" },
      timeline_impact: { type: "string" },
      cost_impact: { type: "string" },
      complexity_impact: { type: "string" },
      modules_impact: { type: "string" },
      why_it_affects: { type: "string" },
      manual_estimation_required: { type: "boolean" },
      estimation_note: { type: "string" },
    },
    required: [
      "title",
      "description",
      "client_evidence",
      "effort_impact",
      "timeline_impact",
      "cost_impact",
      "complexity_impact",
      "modules_impact",
      "why_it_affects",
      "manual_estimation_required",
    ],
  };

  const interaction = await withTimeout(
    ai.interactions.create({
      model: "gemini-4-hydrogen",
      system_instruction: systemInstruction,
      input: `=== APPROVED PROJECT BASELINE ===\n${baselineTextSummary(baseline)}\n\n=== NEW CLIENT MESSAGE ===\n${clientMessage}`,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            has_scope_change: { type: "boolean" },
            summary: { type: "string" },
            overall_impact: {
              type: "object",
              properties: {
                effort_summary: { type: "string" },
                timeline_summary: { type: "string" },
                cost_summary: { type: "string" },
                complexity_level: { type: "string" },
                manual_estimation_required: { type: "boolean" },
                rationale: { type: "string" },
              },
              required: ["effort_summary", "timeline_summary", "cost_summary", "complexity_level", "manual_estimation_required", "rationale"],
            },
            added: { type: "array", items: changeItemSchema },
            modified: { type: "array", items: changeItemSchema },
            removed: { type: "array", items: changeItemSchema },
            unchanged: { type: "array", items: { type: "string" } },
          },
          required: ["has_scope_change", "summary", "overall_impact", "added", "modified", "removed", "unchanged"],
        },
      },
    }),
    12000,
    "Gemini scope comparison"
  );

  const parsed = JSON.parse((interaction.output_text || "{}").trim());
  const added = Array.isArray(parsed.added) ? parsed.added : [];
  const modified = Array.isArray(parsed.modified) ? parsed.modified : [];
  const removed = Array.isArray(parsed.removed) ? parsed.removed : [];
  const deliverables = (baseline.deliverables || []).map((d) =>
    typeof d === "object" && d !== null ? String((d as Record<string, unknown>).text || "") : String(d)
  );
  const unchanged = Array.isArray(parsed.unchanged) ? parsed.unchanged : deliverables;
  const hasChange = Boolean(parsed.has_scope_change) && added.length + modified.length + removed.length > 0;

  return {
    has_scope_change: hasChange,
    summary: String(parsed.summary || (hasChange ? "Scope changes detected." : "No scope change detected.")),
    overall_impact: parsed.overall_impact || {
      effort_summary: hasChange ? "Manual estimation required." : "No additional effort.",
      timeline_summary: hasChange ? "Review against target deadline." : "Timeline unchanged.",
      cost_summary: hasChange ? "Manual estimation required." : "No cost change.",
      complexity_level: hasChange ? "Medium" : "None",
      manual_estimation_required: hasChange,
      rationale: String(parsed.summary || ""),
    },
    added,
    modified,
    removed,
    unchanged,
  };
}

function recomputeRequestStatus(changeRequestId: string) {
  const items = db
    .prepare("SELECT decision, applied_baseline_version FROM scope_change_items WHERE change_request_id = ?")
    .all(changeRequestId) as Array<Record<string, unknown>>;
  if (!items.length) return;

  const decisions = items.map((i) => String(i.decision));
  const applied = items
    .map((i) => i.applied_baseline_version)
    .filter((v): v is number => v !== null && v !== undefined)
    .map(Number);
  const latestApplied = applied.length > 0 ? Math.max(...applied) : null;

  let status = "Pending Review";
  if (decisions.every((d) => d === "approved")) {
    status = "Approved";
  } else if (decisions.every((d) => d === "rejected")) {
    status = "Rejected";
  } else if (decisions.some((d) => d === "clarification_requested")) {
    status = "Clarification Requested";
  } else if (decisions.some((d) => d === "approved")) {
    status = "Partially Approved";
  }

  db.prepare("UPDATE scope_change_requests SET status = ?, updated_baseline_version = ?, updated_at = ? WHERE id = ?")
    .run(status, latestApplied, nowIso(), changeRequestId);
}

function applyItemToNewBaseline(
  projectRow: Record<string, unknown>,
  currentBaseline: BaselineRecord,
  itemRow: Record<string, unknown>,
  changeRequestId: string
): number {
  const nextVersion = currentBaseline.versionNumber + 1;
  let deliverables = [...(currentBaseline.deliverables || [])];
  const requirements = [...(currentBaseline.requirements || [])];
  let deadline = currentBaseline.deadline || "Pending client confirmation";
  const summary = currentBaseline.summary || "";
  let dod = currentBaseline.definitionOfDone || "";

  const category = String(itemRow.category);
  const title = String(itemRow.title);
  const ref = String(itemRow.baseline_reference || "");
  const itemId = String(itemRow.id);

  if (category === "added") {
    const newText = `${title} [Added in v${nextVersion}]`;
    const exists = deliverables.some(
      (d) =>
        typeof d === "object" &&
        d !== null &&
        ((d as Record<string, unknown>).changeItemId === itemId ||
          String((d as Record<string, unknown>).text || "").toLowerCase() === newText.toLowerCase())
    );
    if (!exists) {
      deliverables.push({
        id: `chk-v${nextVersion}-${crypto.randomUUID().slice(0, 6)}`,
        text: newText,
        done: false,
        source: "scope-change",
        changeItemId: itemId,
        addedInVersion: nextVersion,
      });
    }
    requirements.push({
      id: `req-scope-${itemId}`,
      key: "scope_addition",
      title,
      status: "confirmed",
      description: String(itemRow.description || ""),
      proofQuote: String(itemRow.client_evidence || itemRow.description || ""),
      impactArea: String(itemRow.modules_impact || ""),
    });
  } else if (category === "modified") {
    const refLow = ref.toLowerCase();
    const titleLow = title.toLowerCase();
    if (refLow.includes("deadline") || refLow.includes("timeline") || titleLow.includes("deadline")) {
      deadline = `${deadline} → Revised in v${nextVersion}: ${String(itemRow.client_evidence || title)}`;
    } else if (refLow.includes("definition of done")) {
      dod = `${dod} [Updated v${nextVersion}: ${String(itemRow.client_evidence || title)}]`;
    } else {
      const refTokens = normalizeTokens(ref || title);
      let matched = false;
      deliverables = deliverables.map((d, idx) => {
        if (matched) return d;
        const dText = typeof d === "object" && d !== null ? String((d as Record<string, unknown>).text || "") : String(d);
        const exact = Boolean(ref && dText.toLowerCase().includes(refLow));
        let tokenMatch = false;
        if (!exact && refTokens.size > 0) {
          const dTokens = normalizeTokens(dText);
          for (const t of refTokens) if (dTokens.has(t)) tokenMatch = true;
        }
        if (exact || tokenMatch) {
          matched = true;
          const updatedText = `${dText} [Modified in v${nextVersion}: ${title}]`;
          return typeof d === "object" && d !== null
            ? { ...(d as Record<string, unknown>), text: updatedText }
            : { id: `chk-v${nextVersion}-${idx}`, text: updatedText, done: false };
        }
        return d;
      });
      if (!matched) {
        deliverables.push({
          id: `chk-v${nextVersion}-${crypto.randomUUID().slice(0, 6)}`,
          text: `Modification (${title}) [v${nextVersion}]`,
          done: false,
          source: "scope-change",
          changeItemId: itemId,
        });
      }
    }
  } else if (category === "removed") {
    const refTokens = normalizeTokens(ref || title);
    let removedAny = false;
    deliverables = deliverables.filter((d) => {
      if (removedAny) return true;
      const dText = typeof d === "object" && d !== null ? String((d as Record<string, unknown>).text || "") : String(d);
      const exact = Boolean(ref && dText.toLowerCase().includes(ref.toLowerCase()));
      let overlap = 0;
      const dTokens = normalizeTokens(dText);
      for (const t of refTokens) if (dTokens.has(t)) overlap++;
      const tokenMatch = refTokens.size > 0 && overlap >= Math.max(1, Math.min(2, refTokens.size));
      if (exact || tokenMatch) {
        removedAny = true;
        return false;
      }
      return true;
    });
  }

  const createdTs = nowIso();
  const snapshot = {
    versionNumber: nextVersion,
    title: String(projectRow.title),
    clientName: String(projectRow.client_name),
    summary,
    deadline,
    definitionOfDone: dod,
    deliverables,
    requirements,
    approvedChangeItemId: itemId,
    approvedChangeTitle: title,
    createdAt: createdTs,
  };

  db.prepare("UPDATE baselines SET is_current = 0 WHERE project_id = ?").run(String(projectRow.id));
  db.prepare(`
    INSERT INTO baselines (
      project_id, version_number, title, client_name, summary, deadline,
      definition_of_done, deliverables_json, requirements_json, snapshot_json,
      is_current, approved_by, change_request_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    String(projectRow.id),
    nextVersion,
    String(projectRow.title),
    String(projectRow.client_name),
    summary,
    deadline,
    dod,
    JSON.stringify(deliverables),
    JSON.stringify(requirements),
    JSON.stringify(snapshot),
    "User (Approved Scope Change)",
    changeRequestId,
    createdTs
  );

  const briefObj = safeJsonParse<Record<string, unknown>>(projectRow.brief_json, {});
  briefObj.summary = summary;
  briefObj.deadline = deadline;
  briefObj.definitionOfDone = dod;
  briefObj.checklist = deliverables;

  db.prepare("UPDATE projects SET current_baseline_version = ?, requirements_json = ?, brief_json = ?, updated_at = ? WHERE id = ?")
    .run(nextVersion, JSON.stringify(requirements), JSON.stringify(briefObj), createdTs, String(projectRow.id));

  return nextVersion;
}

// ============================================================
// API ROUTES (MIRRORING backend/vowtrail-main/main.py)
// ============================================================

const FRONTEND_DIR = path.resolve(process.cwd(), "frontend");

app.get("/", (req: Request, res: Response) => {
  const accept = req.headers.accept || "";
  if (accept.includes("text/html")) {
    res.sendFile(path.join(FRONTEND_DIR, "index.html"));
    return;
  }
  res.json({ message: "VowTrail API is running" });
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({ message: "VowTrail API is running" });
});

app.post("/analyze", (req: Request, res: Response) => {
  const text = String(req.body?.text || "");
  const sentences = splitSentences(text);
  const results = Object.entries(CHECKS).map(([name, keywords]) => {
    const proof = findEvidence(sentences, keywords);
    const status = proof === null ? "missing" : isVague(proof) ? "unclear" : "confirmed";
    return {
      requirement: name,
      status,
      evidence: proof,
      ripple: status !== "confirmed" ? RIPPLE[name] : [],
    };
  });

  const questions = results.filter((r) => r.status !== "confirmed").map((r) => QUESTIONS[r.requirement]);
  res.json({
    analysis: results,
    brief: {
      confirmed: results.filter((r) => r.status === "confirmed"),
      needs_clarification: results.filter((r) => r.status !== "confirmed"),
      client_questions: questions,
    },
  });
});

app.post("/analyze-ai", async (req: Request, res: Response) => {
  const text = String(req.body?.text || "");
  if (!ai) {
    res.json({ error: "GEMINI_API_KEY is not set in environment" });
    return;
  }
  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: "gemini-4-hydrogen",
        input: `You analyse a client's project request for a freelancer.\nCheck these 5 requirements: pages, features, content, deadline, definition_of_done.\nFor each one return requirement, status ("confirmed", "unclear", or "missing"), and evidence (exact sentence copied from the client's request, or null if missing).\n\nClient request:\n${text}`,
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "array",
            items: {
              type: "object",
              properties: {
                requirement: { type: "string" },
                status: { type: "string" },
                evidence: { type: "string" },
              },
              required: ["requirement", "status"],
            },
          },
        },
      }),
      12000,
      "Gemini request analysis"
    );
    const items = JSON.parse((interaction.output_text || "[]").trim()) as Array<Record<string, unknown>>;
    const results = [];
    for (const item of items) {
      const name = String(item.requirement || "");
      if (!(name in CHECKS)) continue;
      let status = String(item.status || "missing");
      if (!["confirmed", "unclear", "missing"].includes(status)) status = "missing";
      let evidence = item.evidence ? String(item.evidence) : null;
      if (evidence && !text.includes(evidence)) evidence = null;
      results.push({
        requirement: name,
        status,
        evidence,
        ripple: status !== "confirmed" ? RIPPLE[name] : [],
      });
    }
    const questions = results.filter((r) => r.status !== "confirmed").map((r) => QUESTIONS[r.requirement]);
    res.json({
      analysis: results,
      brief: {
        confirmed: results.filter((r) => r.status === "confirmed"),
        needs_clarification: results.filter((r) => r.status !== "confirmed"),
        client_questions: questions,
      },
    });
  } catch (err) {
    res.json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/scenarios", (req: Request, res: Response) => {
  const requirement = String(req.body?.requirement || "");
  const options = SCENARIOS[requirement];
  if (!options) {
    res.json({ error: "No scenarios for this requirement" });
    return;
  }
  res.json({ requirement, options });
});

app.post("/briefs", (req: Request, res: Response) => {
  const now = new Date();
  const formatted = `${String(now.getDate()).padStart(2, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  db.prepare("INSERT INTO briefs (message, brief, created) VALUES (?, ?, ?)").run(
    String(req.body?.message || ""),
    String(req.body?.brief || ""),
    formatted
  );
  res.json({ saved: true });
});

app.get("/briefs", (_req: Request, res: Response) => {
  const rows = db.prepare("SELECT message, brief, created FROM briefs ORDER BY id DESC").all() as Array<Record<string, unknown>>;
  res.json(rows.map((r) => ({ message: r.message, brief: r.brief, created: r.created })));
});

app.get("/projects", (_req: Request, res: Response) => {
  const rows = db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as Array<Record<string, unknown>>;
  res.json({ projects: rows.map(buildFullProject) });
});

app.get("/projects/:projectId", (req: Request, res: Response) => {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(req.params.projectId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  res.json(buildFullProject(row));
});

app.delete("/projects/:projectId", (req: Request, res: Response) => {
  const pid = req.params.projectId;
  db.prepare("DELETE FROM scope_change_items WHERE project_id = ?").run(pid);
  db.prepare("DELETE FROM scope_change_requests WHERE project_id = ?").run(pid);
  db.prepare("DELETE FROM baselines WHERE project_id = ?").run(pid);
  db.prepare("DELETE FROM projects WHERE id = ?").run(pid);
  res.json({ deleted: true, projectId: pid });
});

app.post("/projects/sync", (req: Request, res: Response) => {
  const body = req.body || {};
  const id = String(body.id || "").trim();
  const title = String(body.title || "").trim();
  if (!id || !title) {
    res.status(400).json({ detail: "Project id and title are required." });
    return;
  }

  const ts = nowIso();
  const existing = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Record<string, unknown> | undefined;

  if (existing && existing.baseline_locked) {
    const existingBrief = safeJsonParse<Record<string, unknown>>(existing.brief_json, {});
    const incomingList = Array.isArray(body.brief?.checklist) ? body.brief.checklist : [];
    const incomingDone = new Map<string, boolean>();
    for (const c of incomingList) {
      if (c && c.id) incomingDone.set(String(c.id), Boolean(c.done));
    }
    const protectedChecklist = Array.isArray(existingBrief.checklist) ? existingBrief.checklist : [];
    for (const item of protectedChecklist) {
      if (item && typeof item === "object" && (item as Record<string, unknown>).id) {
        const itemId = String((item as Record<string, unknown>).id);
        if (incomingDone.has(itemId)) {
          (item as Record<string, unknown>).done = incomingDone.get(itemId);
        }
      }
    }
    existingBrief.checklist = protectedChecklist;
    db.prepare("UPDATE projects SET brief_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(existingBrief), ts, id);
    const updatedRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Record<string, unknown>;
    res.json({ project: buildFullProject(updatedRow), protectedBaseline: true });
    return;
  }

  const briefJson = JSON.stringify(body.brief || {});
  if (existing) {
    db.prepare(`
      UPDATE projects
      SET title = ?, client_name = ?, raw_request = ?, analysis_engine = ?,
          clarity_score = ?, requirements_json = ?, ripples_json = ?,
          questions_json = ?, brief_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      title,
      String(body.clientName || "Client"),
      String(body.rawRequest || ""),
      String(body.analysisEngine || "rule"),
      Number(body.clarityScore || 0),
      JSON.stringify(body.requirements || []),
      JSON.stringify(body.ripples || []),
      JSON.stringify(body.questions || []),
      briefJson,
      ts,
      id
    );
  } else {
    db.prepare(`
      INSERT INTO projects (
        id, title, client_name, raw_request, analysis_engine, clarity_score,
        baseline_locked, current_baseline_version, locked_at,
        requirements_json, ripples_json, questions_json, brief_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title,
      String(body.clientName || "Client"),
      String(body.rawRequest || ""),
      String(body.analysisEngine || "rule"),
      Number(body.clarityScore || 0),
      JSON.stringify(body.requirements || []),
      JSON.stringify(body.ripples || []),
      JSON.stringify(body.questions || []),
      briefJson,
      ts,
      ts
    );
  }

  const savedRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Record<string, unknown>;
  res.json({ project: buildFullProject(savedRow), protectedBaseline: false });
});

app.post("/baselines/approve", (req: Request, res: Response) => {
  const body = req.body || {};
  const projectId = String(body.projectId || "").trim();
  const title = String(body.title || "").trim();
  if (!projectId || !title) {
    res.status(400).json({ detail: "projectId and title are required." });
    return;
  }

  const existingBaseline = getCurrentBaseline(projectId);
  if (existingBaseline) {
    res.status(409).json({
      detail: `Approved Baseline v${existingBaseline.versionNumber} is already locked and immutable. Submit changes through Scope Monitor so new versions are tracked.`,
    });
    return;
  }

  const brief = body.brief || {};
  const deliverables = Array.isArray(brief.checklist) ? brief.checklist : [];
  const summary = String(brief.summary || "").trim();
  if (deliverables.length === 0 && !summary) {
    res.status(400).json({ detail: "Cannot approve an empty brief. Add a summary or deliverable items first." });
    return;
  }

  const ts = nowIso();
  const versionNumber = 1;
  const deadline = String(brief.deadline || "").trim() || "Pending client confirmation";
  const dod = String(brief.definitionOfDone || "").trim();
  const requirements = Array.isArray(body.requirements) ? body.requirements : [];

  const snapshot = {
    versionNumber,
    title,
    clientName: String(body.clientName || "Client"),
    summary,
    deadline,
    definitionOfDone: dod,
    deliverables,
    requirements,
    createdAt: ts,
  };

  const existingProj = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (existingProj) {
    db.prepare(`
      UPDATE projects
      SET title = ?, client_name = ?, raw_request = ?, analysis_engine = ?,
          clarity_score = ?, baseline_locked = 1, current_baseline_version = ?,
          locked_at = ?, requirements_json = ?, ripples_json = ?,
          questions_json = ?, brief_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      title,
      String(body.clientName || "Client"),
      String(body.rawRequest || ""),
      String(body.analysisEngine || "rule"),
      Number(body.clarityScore || 0),
      versionNumber,
      ts,
      JSON.stringify(requirements),
      JSON.stringify(body.ripples || []),
      JSON.stringify(body.questions || []),
      JSON.stringify(brief),
      ts,
      projectId
    );
  } else {
    db.prepare(`
      INSERT INTO projects (
        id, title, client_name, raw_request, analysis_engine, clarity_score,
        baseline_locked, current_baseline_version, locked_at,
        requirements_json, ripples_json, questions_json, brief_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      projectId,
      title,
      String(body.clientName || "Client"),
      String(body.rawRequest || ""),
      String(body.analysisEngine || "rule"),
      Number(body.clarityScore || 0),
      versionNumber,
      ts,
      JSON.stringify(requirements),
      JSON.stringify(body.ripples || []),
      JSON.stringify(body.questions || []),
      JSON.stringify(brief),
      ts,
      ts
    );
  }

  db.prepare(`
    INSERT INTO baselines (
      project_id, version_number, title, client_name, summary, deadline,
      definition_of_done, deliverables_json, requirements_json, snapshot_json,
      is_current, approved_by, change_request_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?)
  `).run(
    projectId,
    versionNumber,
    title,
    String(body.clientName || "Client"),
    summary,
    deadline,
    dod,
    JSON.stringify(deliverables),
    JSON.stringify(requirements),
    JSON.stringify(snapshot),
    String(body.approvedBy || "Project Owner"),
    ts
  );

  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Record<string, unknown>;
  const projectOut = buildFullProject(row);
  res.json({ approved: true, baseline: projectOut.currentBaseline, project: projectOut });
});

app.get("/projects/:projectId/baselines", (req: Request, res: Response) => {
  res.json({ projectId: req.params.projectId, baselines: getAllBaselines(req.params.projectId) });
});

app.post("/scope/compare", async (req: Request, res: Response) => {
  const projectId = String(req.body?.projectId || "").trim();
  const msg = String(req.body?.clientMessage || "").trim();
  const mode = String(req.body?.mode || "auto").toLowerCase();

  if (!projectId || !msg) {
    res.status(400).json({ detail: "projectId and clientMessage are required." });
    return;
  }

  const projRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Record<string, unknown> | undefined;
  if (!projRow) {
    res.status(404).json({ detail: "Project not found. Save or approve the project brief first." });
    return;
  }

  const currentBaseline = getCurrentBaseline(projectId);
  if (!currentBaseline) {
    res.status(400).json({ detail: "No approved baseline found. Approve & lock the project brief before running Scope Monitor." });
    return;
  }

  let comparison;
  let engineUsed = "rule";

  if (mode === "ai") {
    try {
      comparison = await geminiScopeCompare(msg, currentBaseline);
      engineUsed = "ai";
    } catch (err) {
      res.status(502).json({ detail: `Gemini AI comparison failed: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
  } else if (mode === "auto") {
    try {
      comparison = await geminiScopeCompare(msg, currentBaseline);
      engineUsed = "ai";
    } catch {
      comparison = heuristicScopeCompare(msg, currentBaseline);
      engineUsed = "rule";
    }
  } else {
    comparison = heuristicScopeCompare(msg, currentBaseline);
    engineUsed = "rule";
  }

  const ts = nowIso();
  const changeReqId = `chg-${crypto.randomUUID().slice(0, 10)}`;
  const hasChange = Boolean(comparison.has_scope_change);
  const initialStatus = hasChange ? "Pending Review" : "No Scope Change";

  db.prepare(`
    INSERT INTO scope_change_requests (
      id, project_id, client_message, previous_baseline_version,
      updated_baseline_version, baseline_snapshot_json, analysis_engine,
      has_scope_change, summary, overall_impact_json,
      unchanged_requirements_json, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    changeReqId,
    projectId,
    msg,
    currentBaseline.versionNumber,
    JSON.stringify(currentBaseline),
    engineUsed,
    hasChange ? 1 : 0,
    comparison.summary || "",
    JSON.stringify(comparison.overall_impact || {}),
    JSON.stringify(comparison.unchanged || []),
    initialStatus,
    ts,
    ts
  );

  const insertItem = db.prepare(`
    INSERT INTO scope_change_items (
      id, change_request_id, project_id, category, title, description,
      baseline_reference, client_evidence, effort_impact, timeline_impact,
      cost_impact, complexity_impact, modules_impact, why_it_affects,
      manual_estimation_required, estimation_note, decision, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `);

  for (const cat of ["added", "modified", "removed"] as const) {
    for (const entry of comparison[cat] as Array<Record<string, unknown>>) {
      const itemId = `item-${crypto.randomUUID().slice(0, 10)}`;
      insertItem.run(
        itemId,
        changeReqId,
        projectId,
        cat,
        String(entry.title || `${cat} Requirement`),
        String(entry.description || ""),
        entry.baseline_reference ? String(entry.baseline_reference) : null,
        String(entry.client_evidence || msg),
        String(entry.effort_impact || "Manual estimation required."),
        String(entry.timeline_impact || "Manual estimation required."),
        String(entry.cost_impact || "Manual estimation required."),
        String(entry.complexity_impact || "Medium — requires technical assessment."),
        String(entry.modules_impact || "Core deliverables and QA."),
        String(entry.why_it_affects || "Alters approved project baseline scope."),
        entry.manual_estimation_required === false ? 0 : 1,
        String(entry.estimation_note || ""),
        ts
      );
    }
  }

  const updatedRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Record<string, unknown>;
  const projectOut = buildFullProject(updatedRow);
  const latestRequest = projectOut.scopeChanges.find((c) => c.id === changeReqId) || null;
  res.json({ changeRequest: latestRequest, project: projectOut });
});

app.post("/scope/decision", (req: Request, res: Response) => {
  const projectId = String(req.body?.projectId || "").trim();
  const changeRequestId = String(req.body?.changeRequestId || "").trim();
  const itemId = String(req.body?.itemId || "").trim();
  const decision = String(req.body?.decision || "").trim();
  const note = String(req.body?.note || "").trim();
  const clarificationQuestion = String(req.body?.clarificationQuestion || "").trim();

  if (!["approve", "reject", "request_clarification"].includes(decision)) {
    res.status(400).json({ detail: "decision must be 'approve', 'reject', or 'request_clarification'." });
    return;
  }

  const projRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Record<string, unknown> | undefined;
  if (!projRow) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }

  const itemRow = db
    .prepare("SELECT * FROM scope_change_items WHERE id = ? AND change_request_id = ? AND project_id = ?")
    .get(itemId, changeRequestId, projectId) as Record<string, unknown> | undefined;
  if (!itemRow) {
    res.status(404).json({ detail: "Scope change item not found" });
    return;
  }

  if (itemRow.decision === "approved" || itemRow.decision === "rejected") {
    res.status(409).json({ detail: `This change item has already been finalized as '${itemRow.decision}'.` });
    return;
  }

  const ts = nowIso();
  let newVersion: number | null = null;

  if (decision === "approve") {
    const currentBaseline = getCurrentBaseline(projectId);
    if (!currentBaseline) {
      res.status(400).json({ detail: "No approved baseline found to update." });
      return;
    }
    newVersion = applyItemToNewBaseline(projRow, currentBaseline, itemRow, changeRequestId);
    db.prepare("UPDATE scope_change_items SET decision = 'approved', decision_note = ?, applied_baseline_version = ?, decided_at = ? WHERE id = ?")
      .run(note, newVersion, ts, itemId);
  } else if (decision === "reject") {
    db.prepare("UPDATE scope_change_items SET decision = 'rejected', decision_note = ?, decided_at = ? WHERE id = ?")
      .run(note, ts, itemId);
  } else {
    const q = clarificationQuestion || `Please clarify exact specifications, priority, and timeline expectations for: ${String(itemRow.title)}`;
    db.prepare("UPDATE scope_change_items SET decision = 'clarification_requested', decision_note = ?, clarification_question = ?, decided_at = ? WHERE id = ?")
      .run(note, q, ts, itemId);
  }

  recomputeRequestStatus(changeRequestId);
  const updatedRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Record<string, unknown>;
  res.json({ decision, updatedBaselineVersion: newVersion, project: buildFullProject(updatedRow) });
});

app.post("/scope/clarify", (req: Request, res: Response) => {
  const projectId = String(req.body?.projectId || "").trim();
  const changeRequestId = String(req.body?.changeRequestId || "").trim();
  const itemId = String(req.body?.itemId || "").trim();
  const clarificationResponse = String(req.body?.clarificationResponse || "").trim();

  if (!clarificationResponse) {
    res.status(400).json({ detail: "clarificationResponse cannot be empty." });
    return;
  }

  const itemRow = db
    .prepare("SELECT * FROM scope_change_items WHERE id = ? AND change_request_id = ? AND project_id = ?")
    .get(itemId, changeRequestId, projectId) as Record<string, unknown> | undefined;
  if (!itemRow) {
    res.status(404).json({ detail: "Scope change item not found" });
    return;
  }
  if (itemRow.decision === "approved" || itemRow.decision === "rejected") {
    res.status(409).json({ detail: "Item already finalized." });
    return;
  }

  db.prepare("UPDATE scope_change_items SET clarification_response = ?, decision = 'pending', decided_at = ? WHERE id = ?")
    .run(clarificationResponse, nowIso(), itemId);
  recomputeRequestStatus(changeRequestId);

  const updatedRow = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Record<string, unknown>;
  res.json({ clarified: true, project: buildFullProject(updatedRow) });
});

app.get("/scope/history/:projectId", (req: Request, res: Response) => {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(req.params.projectId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const full = buildFullProject(row);
  res.json({
    projectId: req.params.projectId,
    currentBaseline: full.currentBaseline,
    baselines: full.baselines,
    history: full.scopeChanges,
  });
});

// Serve frontend static files at both / and /app (matching FastAPI mount)
app.use("/app", express.static(FRONTEND_DIR));
app.use(express.static(FRONTEND_DIR));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`VOWTRAIL server running on http://0.0.0.0:${PORT}`);
});
