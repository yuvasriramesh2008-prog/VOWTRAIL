/**
 * VOWTRAIL API Abstraction Layer (Connected to FastAPI Backend)
 * ------------------------------------------------------------
 * Connects directly to backend/vowtrail-main/main.py endpoints:
 *   GET  /            -> server health check
 *   POST /analyze     -> rule-based requirement analysis
 *   POST /analyze-ai  -> Gemini AI requirement analysis
 *   POST /scenarios   -> Basic / Standard / Advanced options
 *   POST /briefs      -> persist brief in SQLite (briefs.db)
 *   GET  /briefs      -> list saved briefs from SQLite
 *
 * Also supports Demo Mode / offline fallback if the server is stopped.
 */

(function (global) {
    "use strict";

    const STORAGE_KEYS = {
        CONFIG: "vowtrail_api_config_v2",
        TOKEN: "vowtrail_auth_token",
        USER: "vowtrail_auth_user",
        PROJECTS: "vowtrail_projects_v1"
    };

    const AUTO_BASE_URL =
        global.location && global.location.protocol && global.location.protocol.startsWith("http")
            ? global.location.origin
            : "http://127.0.0.1:8000";

    const DEFAULT_CONFIG = {
        BASE_URL: AUTO_BASE_URL,
        API_PREFIX: "",
        USE_LIVE_BACKEND: true,
        ANALYSIS_MODE: "auto" // "auto" (AI -> Rule fallback) | "ai" | "rule"
    };

    function getConfig() {
        try {
            const raw = localStorage.getItem(STORAGE_KEYS.CONFIG);
            if (!raw) return { ...DEFAULT_CONFIG };
            const parsed = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
            // If running on a hosted origin and old localhost config was cached, auto-align to origin
            if (
                global.location &&
                global.location.hostname &&
                !["127.0.0.1", "localhost"].includes(global.location.hostname) &&
                /^http:\/\/(127\.0\.0\.1|localhost):8000/.test(parsed.BASE_URL || "")
            ) {
                parsed.BASE_URL = global.location.origin;
            }
            return parsed;
        } catch {
            return { ...DEFAULT_CONFIG };
        }
    }

    function setConfig(patch) {
        const next = { ...getConfig(), ...patch };
        localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(next));
        window.dispatchEvent(new CustomEvent("vowtrail:config-changed", { detail: next }));
        return next;
    }

    function getToken() {
        return localStorage.getItem(STORAGE_KEYS.TOKEN) || "";
    }

    function getSessionUser() {
        try {
            const raw = localStorage.getItem(STORAGE_KEYS.USER);
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    }

    async function request(path, options = {}) {
        const cfg = getConfig();
        const prefix = (cfg.API_PREFIX || "").replace(/\/+$/, "");
        const url = `${cfg.BASE_URL.replace(/\/+$/, "")}${prefix}${path}`;
        const headers = {
            "Content-Type": "application/json",
            ...(options.headers || {})
        };
        const token = getToken();
        if (token) {
            headers["Authorization"] = `Bearer ${token}`;
        }

        const res = await fetch(url, {
            ...options,
            headers
        });

        if (!res.ok) {
            let detail = `Request failed (${res.status})`;
            try {
                const body = await res.json();
                detail = body.detail || body.message || detail;
            } catch {
                // ignore parse error
            }
            throw new Error(detail);
        }

        if (res.status === 204) return null;
        return res.json();
    }

    async function testConnection() {
        const cfg = getConfig();
        const base = cfg.BASE_URL.replace(/\/+$/, "");
        const res = await fetch(`${base}/`, { method: "GET" });
        if (!res.ok) throw new Error(`Server check returned ${res.status}`);
        return res.json();
    }

    /* ============================================================
       SHARED METADATA & HELPERS
    ============================================================ */

    const SAMPLE_TEMPLATES = {
        website: {
            title: "Modern Website Redesign",
            clientName: "Apex Studio",
            rawRequest:
                "Build a modern website quickly. We need it to look professional on mobile and desktop, showcase our services, and include a contact form for new leads."
        },
        ecommerce: {
            title: "Boutique Storefront MVP",
            clientName: "Verdant Goods",
            rawRequest:
                "Hi team, we want an online store for 40 handmade skincare products with Stripe checkout and order tracking. Customers should be able to filter by skin type. Launch before the holiday campaign if possible."
        },
        saas: {
            title: "Client Portal & Analytics App",
            clientName: "PulseOps",
            rawRequest:
                "We need a dashboard where our clients log in, upload monthly CSV reports, and view interactive KPI charts. Role-based permissions are needed for admins and viewers. Let us know what else is required."
        }
    };

    const REQ_LABELS = {
        pages: "Number of Pages & Sitemap",
        features: "Required Features & Functionality",
        content: "Content & Media Responsibility",
        deadline: "Target Launch Timeline",
        definition_of_done: "Definition of Done & Sign-Off"
    };

    const REQ_DESCRIPTIONS = {
        pages: {
            confirmed: "Page scope or specific page names were identified in the request.",
            unclear: "Page scope is mentioned vaguely without exact page count or hierarchy.",
            missing: "Exact page count and navigation structure were never mentioned."
        },
        features: {
            confirmed: "Core interactive features or functional capabilities were stated.",
            unclear: "Features are described broadly and need concrete acceptance scope.",
            missing: "Specific functional capabilities (forms, auth, payments, search) are missing."
        },
        content: {
            confirmed: "Content, copy, or media asset expectations were mentioned.",
            unclear: "Content ownership or readiness is ambiguous.",
            missing: "Not specified whether client or developer provides copywriting, logo, and images."
        },
        deadline: {
            confirmed: "Target timeline or delivery timeframe was provided.",
            unclear: "Urgency words (e.g. quickly, asap) were used without an exact calendar date.",
            missing: "No target launch date or milestone schedule was provided."
        },
        definition_of_done: {
            confirmed: "Completion, testing, or sign-off criteria were referenced.",
            unclear: "Completion expectations need explicit sign-off criteria.",
            missing: "Definition of done, testing, and final approval criteria are missing."
        }
    };

    const FALLBACK_QUESTIONS = {
        pages: "How many pages do you need, and which ones?",
        features: "What must the website do (login, payments, search...)?",
        content: "Who will provide the text, images and logo?",
        deadline: "What is the exact deadline date?",
        definition_of_done: "How will we know the project is finished?"
    };

    const FALLBACK_SCENARIOS = {
        content: [
            {
                name: "Client Supplied",
                features: "Client provides final text, logo, and photos",
                deliverables: "Shared asset checklist, 48h content handoff",
                effort: "0 dev days"
            },
            {
                name: "Draft + Client Review",
                features: "Developer drafts starter copy for approval",
                deliverables: "Draft page copy, curated placeholder media",
                effort: "2-3 days"
            },
            {
                name: "Full Content Pack",
                features: "Professional copywriting and custom graphics",
                deliverables: "Brand copywriting, custom SVG/media pack",
                effort: "1 week"
            }
        ],
        definition_of_done: [
            {
                name: "Standard QA",
                features: "Cross-browser & mobile responsive verification",
                deliverables: "Staging link, 1 revision round, live deploy",
                effort: "1-2 days"
            },
            {
                name: "Managed Launch",
                features: "QA, analytics setup, SEO checks & 2 revisions",
                deliverables: "Staging sign-off, speed audit, handover guide",
                effort: "3-4 days"
            },
            {
                name: "Enterprise Sign-off",
                features: "Automated tests, staging UAT, team training",
                deliverables: "UAT checklist, docs, post-launch support window",
                effort: "1 week"
            }
        ]
    };

    function splitSentences(text) {
        return text
            .split(/(?<=[.!?])\s+|\n+/)
            .map((s) => s.trim())
            .filter(Boolean);
    }

    function calculateClarity(requirements, ripples, questions) {
        if (!requirements.length) return 0;
        const confirmed = requirements.filter((r) => r.status === "confirmed").length;
        const resolvedRipples = ripples.filter((r) => Boolean(r.selectedOptionId)).length;
        const answeredQs = questions.filter((q) => (q.answer || "").trim().length > 0).length;

        const totalUnits = requirements.length + ripples.length + questions.length;
        const resolvedUnits = confirmed + resolvedRipples + answeredQs;
        const pct = Math.round((resolvedUnits / Math.max(totalUnits, 1)) * 100);
        return Math.min(100, Math.max(20, pct));
    }

    function buildInitialChecklist(requirements) {
        const items = requirements
            .filter((r) => r.status === "confirmed")
            .map((r, i) => ({
                id: `chk-${i + 1}`,
                text: `Implement ${r.title}`,
                done: false
            }));
        items.push({ id: "chk-qa", text: "Responsive desktop & mobile QA pass", done: false });
        items.push({ id: "chk-deploy", text: "Deploy to production & client handover", done: false });
        return items;
    }

    function formatBriefForDb(project) {
        const lines = [
            `PROJECT: ${project.title || "Untitled Project"} (${project.clientName || "Client"})`,
            `CLARITY: ${project.clarityScore || 0}% | STATUS: ${project.baselineLocked ? "Baseline Locked" : "Draft"}`,
            "",
            `SUMMARY: ${(project.brief && project.brief.summary) || ""}`,
            `DEADLINE: ${(project.brief && project.brief.deadline) || "Pending"}`,
            `DEFINITION OF DONE: ${(project.brief && project.brief.definitionOfDone) || ""}`,
            "",
            "DELIVERABLES:",
            ...((project.brief && project.brief.checklist) || []).map(
                (c) => `[${c.done ? "x" : " "}] ${c.text}`
            )
        ];
        return lines.join("\n");
    }

    /* ============================================================
       FASTAPI ADAPTER (Maps main.py payloads <-> Frontend schema)
    ============================================================ */

    async function callBackendAnalyze(rawRequest) {
        const cfg = getConfig();
        const mode = cfg.ANALYSIS_MODE || "auto";

        if (mode === "rule") {
            const data = await request("/analyze", {
                method: "POST",
                body: JSON.stringify({ text: rawRequest })
            });
            return { data, engine: "rule" };
        }

        if (mode === "ai") {
            const data = await request("/analyze-ai", {
                method: "POST",
                body: JSON.stringify({ text: rawRequest })
            });
            if (data.error) throw new Error(data.error);
            return { data, engine: "ai" };
        }

        // Auto mode: try Gemini AI first, fall back cleanly to rule-based /analyze
        try {
            const aiData = await request("/analyze-ai", {
                method: "POST",
                body: JSON.stringify({ text: rawRequest })
            });
            if (aiData && !aiData.error && Array.isArray(aiData.analysis)) {
                return { data: aiData, engine: "ai" };
            }
        } catch {
            // Fall back cleanly to rule-based /analyze
        }

        const ruleData = await request("/analyze", {
            method: "POST",
            body: JSON.stringify({ text: rawRequest })
        });
        return { data: ruleData, engine: "rule" };
    }

    async function fetchBackendScenarios(reqKey) {
        try {
            const data = await request("/scenarios", {
                method: "POST",
                body: JSON.stringify({ requirement: reqKey })
            });
            if (data && Array.isArray(data.options)) {
                return data.options;
            }
        } catch {
            // fall through to fallback options
        }
        return FALLBACK_SCENARIOS[reqKey] || [
            {
                name: "Basic",
                features: "Core essential implementation",
                deliverables: "Minimum working scope",
                effort: "2-3 days"
            },
            {
                name: "Standard",
                features: "Balanced production setup",
                deliverables: "Custom sections & review round",
                effort: "1-2 weeks"
            },
            {
                name: "Advanced",
                features: "Full-featured scalable implementation",
                deliverables: "Custom components, QA & docs",
                effort: "3-4 weeks"
            }
        ];
    }

    async function runBackendPhraseToProof(title, clientName, rawRequest) {
        const { data, engine } = await callBackendAnalyze(rawRequest);
        const analysis = data.analysis || [];

        const requirements = analysis.map((item) => {
            const key = item.requirement;
            const status = item.status || "missing";
            const descMap = REQ_DESCRIPTIONS[key] || {};
            return {
                id: `req-${key}`,
                key,
                title: REQ_LABELS[key] || key,
                status,
                description: descMap[status] || "Requirement status analyzed by VOWTRAIL backend.",
                proofQuote: item.evidence || null,
                impactArea: (item.ripple || []).join(", ") || "Core Deliverable"
            };
        });

        const gapItems = analysis.filter((item) => item.status !== "confirmed");
        const scenarioResults = await Promise.all(
            gapItems.map((gap) => fetchBackendScenarios(gap.requirement))
        );

        const ripples = gapItems.map((gap, idx) => {
            const key = gap.requirement;
            const rawOpts = scenarioResults[idx] || [];
            const options = rawOpts.map((opt, optIdx) => ({
                id: `req-${key}-opt-${optIdx}`,
                label: opt.name,
                effort: opt.effort,
                summary: opt.features,
                deliverables: String(opt.deliverables || "")
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean)
            }));

            return {
                id: `rip-${key}`,
                gapId: `req-${key}`,
                gapTitle: REQ_LABELS[key] || key,
                gapStatus: gap.status,
                summary: (REQ_DESCRIPTIONS[key] && REQ_DESCRIPTIONS[key][gap.status]) || "Needs client decision.",
                affectedNodes: gap.ripple && gap.ripple.length ? gap.ripple : ["Scope", "Timeline"],
                selectedOptionId: null,
                options
            };
        });

        const rawQuestions = (data.brief && data.brief.client_questions) || [];
        const questions = gapItems.map((gap, idx) => {
            const key = gap.requirement;
            return {
                id: `q-${key}`,
                gapId: `req-${key}`,
                priority: gap.status === "missing" ? "High" : "Medium",
                question: rawQuestions[idx] || FALLBACK_QUESTIONS[key] || `Please clarify ${key}.`,
                impactNote: `Impacts: ${(gap.ripple || []).join(", ") || "Project Scope"}`,
                answer: ""
            };
        });

        const checklist = buildInitialChecklist(requirements);
        const clarityScore = calculateClarity(requirements, ripples, questions);

        return {
            title: title || "Untitled Project",
            clientName: clientName || "Client",
            rawRequest,
            analysisEngine: engine,
            clarityScore,
            baselineLocked: false,
            lockedAt: null,
            requirements,
            ripples,
            questions,
            brief: {
                summary: `Project brief for ${clientName || "the client"}: ${title || "Web Project"}. Analyzed via FastAPI (${engine === "ai" ? "Gemini AI" : "Rule-Based"}) with ${requirements.filter((r) => r.status === "confirmed").length} confirmed requirements and ${gapItems.length} clarification items.`,
                deadline: "Pending client confirmation",
                definitionOfDone:
                    "All confirmed features pass responsive desktop/mobile QA, client approves staging link, and production deployment is verified.",
                checklist
            },
            scopeChanges: []
        };
    }

    /* ============================================================
       CLIENT-SIDE OFFLINE FALLBACK ENGINE
    ============================================================ */

    function runLocalPhraseToProof(title, clientName, rawRequest) {
        const text = (rawRequest || "").trim();
        const lower = text.toLowerCase();
        const sentences = splitSentences(text);

        const findQuote = (keywords) => {
            const match = sentences.find((s) =>
                keywords.some((kw) => s.toLowerCase().includes(kw))
            );
            return match || null;
        };

        const vagueWords = ["modern", "quickly", "asap", "simple", "nice", "good", "soon", "clean"];
        const isVague = (sentence) => {
            const sLow = sentence.toLowerCase();
            return vagueWords.some((w) => sLow.includes(w)) && !/\d/.test(sLow);
        };

        const checks = {
            pages: ["page", "pages", "home", "about", "contact", "landing", "website", "site"],
            features: ["login", "payment", "cart", "chat", "search", "form", "blog", "booking", "checkout", "dashboard", "csv"],
            content: ["content", "logo", "images", "photos", "text", "copy"],
            deadline: ["deadline", "days", "week", "month", "asap", "quickly", "urgent", "by", "holiday"],
            definition_of_done: ["approved", "launch", "complete", "tested", "sign off"]
        };

        const rippleMap = {
            pages: ["Design effort", "Cost", "Timeline"],
            features: ["Backend work", "Database", "Cost", "Testing"],
            content: ["Who writes text/images", "Launch date"],
            deadline: ["Team workload", "Feature scope", "Cost"],
            definition_of_done: ["Final payment", "Revision count"]
        };

        const requirements = Object.entries(checks).map(([key, keywords]) => {
            const proof = findQuote(keywords);
            let status = "missing";
            if (proof) {
                status = isVague(proof) ? "unclear" : "confirmed";
            }
            return {
                id: `req-${key}`,
                key,
                title: REQ_LABELS[key],
                status,
                description: REQ_DESCRIPTIONS[key][status],
                proofQuote: proof,
                impactArea: status === "confirmed" ? "Confirmed Scope" : rippleMap[key].join(", ")
            };
        });

        const gapItems = requirements.filter((r) => r.status !== "confirmed");
        const ripples = gapItems.map((gap) => {
            const opts = FALLBACK_SCENARIOS[gap.key] || [
                { name: "Basic", features: "Essential MVP scope", deliverables: "Core layout, basic flow", effort: "2-3 days" },
                { name: "Standard", features: "Balanced production setup", deliverables: "Custom UI, revisions", effort: "1-2 weeks" },
                { name: "Advanced", features: "Full custom build", deliverables: "CMS, integrations, QA", effort: "3-4 weeks" }
            ];
            return {
                id: `rip-${gap.key}`,
                gapId: gap.id,
                gapTitle: gap.title,
                gapStatus: gap.status,
                summary: gap.description,
                affectedNodes: rippleMap[gap.key] || ["Scope", "Timeline"],
                selectedOptionId: null,
                options: opts.map((o, i) => ({
                    id: `${gap.id}-opt-${i}`,
                    label: o.name,
                    effort: o.effort,
                    summary: o.features,
                    deliverables: o.deliverables.split(",").map((d) => d.trim())
                }))
            };
        });

        const questions = gapItems.map((gap) => ({
            id: `q-${gap.key}`,
            gapId: gap.id,
            priority: gap.status === "missing" ? "High" : "Medium",
            question: FALLBACK_QUESTIONS[gap.key],
            impactNote: `Impacts: ${gap.impactArea}`,
            answer: ""
        }));

        const checklist = buildInitialChecklist(requirements);
        const clarityScore = calculateClarity(requirements, ripples, questions);

        return {
            title: title || "Untitled Project",
            clientName: clientName || "Client",
            rawRequest: text,
            analysisEngine: "offline-demo",
            clarityScore,
            baselineLocked: false,
            lockedAt: null,
            requirements,
            ripples,
            questions,
            brief: {
                summary: `Project brief for ${clientName || "the client"}: ${title || "Web Project"}.`,
                deadline: "Pending client confirmation",
                definitionOfDone:
                    "All confirmed features pass responsive desktop/mobile QA, client approves staging link, and production deployment is verified.",
                checklist
            },
            scopeChanges: []
        };
    }

    function seedInitialProjects() {
        const existing = localStorage.getItem(STORAGE_KEYS.PROJECTS);
        if (existing) {
            try {
                const parsed = JSON.parse(existing);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            } catch {
                // reseed
            }
        }

        const p1 = {
            id: "proj-101",
            updatedAt: new Date().toISOString(),
            ...runLocalPhraseToProof(
                "Website Development",
                "Apex Studio",
                SAMPLE_TEMPLATES.website.rawRequest
            )
        };
        if (p1.ripples[0]) {
            p1.ripples[0].selectedOptionId = p1.ripples[0].options[1].id;
        }
        p1.clarityScore = calculateClarity(p1.requirements, p1.ripples, p1.questions);

        const p2 = {
            id: "proj-102",
            updatedAt: new Date(Date.now() - 86400000).toISOString(),
            ...runLocalPhraseToProof(
                "Boutique Storefront MVP",
                "Verdant Goods",
                SAMPLE_TEMPLATES.ecommerce.rawRequest
            )
        };
        p2.ripples.forEach((r) => {
            r.selectedOptionId = r.options[1].id;
        });
        p2.questions.forEach((q) => {
            q.answer = "Confirmed during discovery call with client.";
        });
        p2.clarityScore = 100;
        p2.baselineLocked = true;
        p2.currentBaselineVersion = 1;
        p2.lockedAt = new Date(Date.now() - 3600000).toISOString();
        const p2Baseline = {
            versionNumber: 1,
            title: p2.title,
            clientName: p2.clientName,
            summary: p2.brief.summary,
            deadline: "Before holiday campaign (agreed target)",
            definitionOfDone: p2.brief.definitionOfDone,
            deliverables: [...p2.brief.checklist],
            requirements: [...p2.requirements],
            isCurrent: true,
            approvedBy: "Seeded Demo",
            createdAt: p2.lockedAt
        };
        p2.brief.deadline = p2Baseline.deadline;
        p2.currentBaseline = p2Baseline;
        p2.baselines = [p2Baseline];

        const seeded = [p1, p2];
        localStorage.setItem(STORAGE_KEYS.PROJECTS, JSON.stringify(seeded));
        return seeded;
    }

    function loadProjectsLocal() {
        return seedInitialProjects();
    }

    function saveProjectsLocal(projects) {
        localStorage.setItem(STORAGE_KEYS.PROJECTS, JSON.stringify(projects));
    }

    function findProjectLocal(id) {
        return loadProjectsLocal().find((p) => p.id === id) || null;
    }

    function upsertProjectLocal(project) {
        const list = loadProjectsLocal();
        const idx = list.findIndex((p) => p.id === project.id);
        const updated = { ...project, updatedAt: new Date().toISOString() };
        if (idx >= 0) {
            list[idx] = updated;
        } else {
            list.unshift(updated);
        }
        saveProjectsLocal(list);
        return updated;
    }

    /* ============================================================
       PUBLIC API SURFACE
    ============================================================ */

    const API = {
        getConfig,
        setConfig,
        testConnection,
        SAMPLE_TEMPLATES,

        auth: {
            getSession: getSessionUser,

            async login({ email }) {
                const user = {
                    id: "user-1",
                    name: email.split("@")[0] || "Freelancer",
                    email,
                    role: "Freelancer / Team"
                };
                localStorage.setItem(STORAGE_KEYS.TOKEN, "vowtrail-session");
                localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));
                return { access_token: "vowtrail-session", user };
            },

            async register({ name, email, role }) {
                const user = { id: `user-${Date.now()}`, name, email, role: role || "Developer" };
                localStorage.setItem(STORAGE_KEYS.TOKEN, "vowtrail-session");
                localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));
                return { access_token: "vowtrail-session", user };
            },

            logout() {
                localStorage.removeItem(STORAGE_KEYS.TOKEN);
                localStorage.removeItem(STORAGE_KEYS.USER);
            }
        },

        projects: {
            async list() {
                const localList = loadProjectsLocal();
                if (!getConfig().USE_LIVE_BACKEND) {
                    return localList;
                }

                try {
                    const res = await request("/projects", { method: "GET" });
                    const dbProjects = Array.isArray(res && res.projects) ? res.projects : [];
                    const merged = [...dbProjects];
                    const dbIds = new Set(dbProjects.map((p) => p.id));

                    // Keep local drafts that haven't been synced yet
                    localList.forEach((lp) => {
                        if (!dbIds.has(lp.id)) {
                            merged.push(lp);
                        }
                    });

                    // Backwards-compatible hydration of legacy /briefs rows
                    try {
                        const dbBriefs = await request("/briefs", { method: "GET" });
                        if (Array.isArray(dbBriefs) && dbBriefs.length > 0) {
                            const existingMessages = new Set(
                                merged.map((p) => (p.rawRequest || "").trim())
                            );
                            dbBriefs.forEach((row, idx) => {
                                const msg = (row.message || "").trim();
                                if (!msg || existingMessages.has(msg)) return;
                                existingMessages.add(msg);
                                const hydrated = {
                                    id: `db-brief-${idx}-${Date.now()}`,
                                    updatedAt: new Date().toISOString(),
                                    ...runLocalPhraseToProof(
                                        `Saved Brief (${row.created || "SQLite"})`,
                                        "Saved in SQLite",
                                        msg
                                    )
                                };
                                hydrated.brief.summary = row.brief || hydrated.brief.summary;
                                hydrated.baselineLocked = true;
                                hydrated.currentBaselineVersion = 1;
                                merged.push(hydrated);
                            });
                        }
                    } catch {
                        // ignore legacy /briefs error
                    }

                    saveProjectsLocal(merged);
                    return merged;
                } catch {
                    return localList;
                }
            },

            async get(projectId) {
                if (getConfig().USE_LIVE_BACKEND) {
                    try {
                        const remote = await request(`/projects/${encodeURIComponent(projectId)}`, {
                            method: "GET"
                        });
                        if (remote && remote.id) {
                            return upsertProjectLocal(remote);
                        }
                    } catch {
                        // Fall back to local cache if project is local-only or server offline
                    }
                }
                return findProjectLocal(projectId);
            },

            async create({ title, clientName, rawRequest }) {
                return API.analysis.analyze(null, { title, clientName, rawRequest });
            },

            async remove(projectId) {
                if (getConfig().USE_LIVE_BACKEND) {
                    try {
                        await request(`/projects/${encodeURIComponent(projectId)}`, {
                            method: "DELETE"
                        });
                    } catch {
                        // continue local cleanup
                    }
                }
                const list = loadProjectsLocal().filter((p) => p.id !== projectId);
                saveProjectsLocal(list);
                return true;
            }
        },

        analysis: {
            async syncToBackend(project) {
                if (!getConfig().USE_LIVE_BACKEND) return project;
                try {
                    const res = await request("/projects/sync", {
                        method: "POST",
                        body: JSON.stringify({
                            id: project.id,
                            title: project.title,
                            clientName: project.clientName,
                            rawRequest: project.rawRequest,
                            analysisEngine: project.analysisEngine || "rule",
                            clarityScore: project.clarityScore || 0,
                            requirements: project.requirements || [],
                            ripples: project.ripples || [],
                            questions: project.questions || [],
                            brief: project.brief || {}
                        })
                    });
                    if (res && res.project) {
                        return upsertProjectLocal(res.project);
                    }
                } catch (err) {
                    console.warn("Could not sync project to SQLite backend:", err.message);
                }
                return project;
            },

            async analyze(projectId, { title, clientName, rawRequest }) {
                const id = projectId || `proj-${Date.now()}`;
                let analyzed;

                if (getConfig().USE_LIVE_BACKEND) {
                    try {
                        analyzed = await runBackendPhraseToProof(title, clientName, rawRequest);
                    } catch (err) {
                        console.warn("Backend analyze failed, falling back to offline mode:", err.message);
                        analyzed = runLocalPhraseToProof(title, clientName, rawRequest);
                        analyzed.backendFallbackReason = err.message;
                    }
                } else {
                    analyzed = runLocalPhraseToProof(title, clientName, rawRequest);
                }

                const saved = upsertProjectLocal({ id, ...analyzed });
                return API.analysis.syncToBackend(saved);
            },

            async selectScenario(projectId, rippleId, optionId) {
                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");
                const ripple = project.ripples.find((r) => r.id === rippleId);
                if (ripple) {
                    ripple.selectedOptionId = optionId;
                    const chosen = ripple.options.find((o) => o.id === optionId);
                    if (chosen && !project.brief.checklist.some((c) => c.id === `chk-${ripple.id}`)) {
                        project.brief.checklist.push({
                            id: `chk-${ripple.id}`,
                            text: `${ripple.gapTitle}: ${chosen.label} (${chosen.effort})`,
                            done: false
                        });
                    } else if (chosen) {
                        const existingChk = project.brief.checklist.find((c) => c.id === `chk-${ripple.id}`);
                        if (existingChk) {
                            existingChk.text = `${ripple.gapTitle}: ${chosen.label} (${chosen.effort})`;
                        }
                    }
                }
                project.clarityScore = calculateClarity(
                    project.requirements,
                    project.ripples,
                    project.questions
                );
                const saved = upsertProjectLocal(project);
                return API.analysis.syncToBackend(saved);
            },

            async answerQuestion(projectId, questionId, answer) {
                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");
                const q = project.questions.find((item) => item.id === questionId);
                if (q) q.answer = answer;
                project.clarityScore = calculateClarity(
                    project.requirements,
                    project.ripples,
                    project.questions
                );
                const saved = upsertProjectLocal(project);
                return API.analysis.syncToBackend(saved);
            }
        },

        brief: {
            async save(projectId, briefPatch) {
                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");

                if (project.baselineLocked) {
                    // Prevent accidental modification of locked baseline content.
                    // Only deliverable completion checkboxes (done state) can be toggled.
                    const incomingChecklist = Array.isArray(briefPatch.checklist) ? briefPatch.checklist : null;
                    if (
                        briefPatch.summary !== undefined ||
                        briefPatch.deadline !== undefined ||
                        briefPatch.definitionOfDone !== undefined
                    ) {
                        throw new Error(
                            "Approved baseline is locked and immutable. Use Scope Monitor to propose and approve changes."
                        );
                    }
                    if (incomingChecklist) {
                        const doneMap = new Map(incomingChecklist.map((c) => [c.id, Boolean(c.done)]));
                        project.brief.checklist = (project.brief.checklist || []).map((item) =>
                            doneMap.has(item.id) ? { ...item, done: doneMap.get(item.id) } : item
                        );
                    }
                    const updatedLocked = upsertProjectLocal(project);
                    return API.analysis.syncToBackend(updatedLocked);
                }

                project.brief = { ...project.brief, ...briefPatch };
                const updated = upsertProjectLocal(project);
                const synced = await API.analysis.syncToBackend(updated);

                if (getConfig().USE_LIVE_BACKEND) {
                    try {
                        await request("/briefs", {
                            method: "POST",
                            body: JSON.stringify({
                                message: synced.rawRequest || "",
                                brief: formatBriefForDb(synced)
                            })
                        });
                    } catch (err) {
                        console.warn("Could not sync brief to SQLite backend:", err.message);
                    }
                }
                return synced;
            },

            async approveBaseline(projectId) {
                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");
                if (project.baselineLocked && project.currentBaseline) {
                    throw new Error(
                        `Baseline v${project.currentBaseline.versionNumber || 1} is already approved and locked.`
                    );
                }

                if (getConfig().USE_LIVE_BACKEND) {
                    const res = await request("/baselines/approve", {
                        method: "POST",
                        body: JSON.stringify({
                            projectId: project.id,
                            title: project.title,
                            clientName: project.clientName,
                            rawRequest: project.rawRequest || "",
                            analysisEngine: project.analysisEngine || "rule",
                            clarityScore: project.clarityScore || 0,
                            requirements: project.requirements || [],
                            ripples: project.ripples || [],
                            questions: project.questions || [],
                            brief: project.brief || {},
                            approvedBy: (getSessionUser() && getSessionUser().name) || "Project Owner"
                        })
                    });
                    if (res && res.project) {
                        return upsertProjectLocal(res.project);
                    }
                }

                // Offline Demo fallback: create immutable v1 baseline snapshot locally
                const lockedAt = new Date().toISOString();
                const v1 = {
                    versionNumber: 1,
                    title: project.title,
                    clientName: project.clientName,
                    summary: (project.brief && project.brief.summary) || "",
                    deadline: (project.brief && project.brief.deadline) || "Pending client confirmation",
                    definitionOfDone: (project.brief && project.brief.definitionOfDone) || "",
                    deliverables: [...((project.brief && project.brief.checklist) || [])],
                    requirements: [...(project.requirements || [])],
                    isCurrent: true,
                    approvedBy: (getSessionUser() && getSessionUser().name) || "Project Owner",
                    createdAt: lockedAt
                };
                project.baselineLocked = true;
                project.currentBaselineVersion = 1;
                project.lockedAt = lockedAt;
                project.currentBaseline = v1;
                project.baselines = [v1];
                return upsertProjectLocal(project);
            }
        },

        scope: {
            async compare(projectId, clientMessage) {
                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");
                if (!project.baselineLocked) {
                    throw new Error("Please approve & lock the project brief baseline before running Scope Monitor.");
                }

                if (getConfig().USE_LIVE_BACKEND) {
                    // Ensure project & baseline exist in SQLite (e.g., if seeded demo project was opened)
                    if (!project.currentBaseline || !project.baselines || project.baselines.length === 0) {
                        await API.analysis.syncToBackend(project);
                    }
                    try {
                        const existingRemote = await request(`/projects/${encodeURIComponent(projectId)}`, {
                            method: "GET"
                        });
                        if (!existingRemote || !existingRemote.currentBaseline) {
                            await request("/baselines/approve", {
                                method: "POST",
                                body: JSON.stringify({
                                    projectId: project.id,
                                    title: project.title,
                                    clientName: project.clientName,
                                    rawRequest: project.rawRequest || "",
                                    analysisEngine: project.analysisEngine || "rule",
                                    clarityScore: project.clarityScore || 0,
                                    requirements: project.requirements || [],
                                    ripples: project.ripples || [],
                                    questions: project.questions || [],
                                    brief: project.brief || {},
                                    approvedBy: "Project Owner"
                                })
                            });
                        }
                    } catch {
                        // Ignore 409 if baseline already exists in SQLite
                    }

                    const cfg = getConfig();
                    const res = await request("/scope/compare", {
                        method: "POST",
                        body: JSON.stringify({
                            projectId,
                            clientMessage,
                            mode: cfg.ANALYSIS_MODE || "auto"
                        })
                    });
                    if (res && res.project) {
                        return {
                            changeRequest: res.changeRequest,
                            project: upsertProjectLocal(res.project)
                        };
                    }
                }

                // Offline Demo fallback (mirrors backend context-aware comparison without false positives or hardcoded 4-day estimates)
                const baseline = project.currentBaseline || {
                    versionNumber: project.currentBaselineVersion || 1,
                    title: project.title,
                    clientName: project.clientName,
                    summary: project.brief.summary,
                    deadline: project.brief.deadline,
                    definitionOfDone: project.brief.definitionOfDone,
                    deliverables: project.brief.checklist || [],
                    requirements: project.requirements || []
                };
                const offlineResult = runOfflineScopeCompare(projectId, clientMessage, baseline);
                project.scopeChanges = [offlineResult, ...(project.scopeChanges || [])];
                return {
                    changeRequest: offlineResult,
                    project: upsertProjectLocal(project)
                };
            },

            async checkChange(projectId, message) {
                const res = await API.scope.compare(projectId, message);
                return res.project;
            },

            async decide(projectId, changeRequestId, itemId, decision, options = {}) {
                if (getConfig().USE_LIVE_BACKEND) {
                    const res = await request("/scope/decision", {
                        method: "POST",
                        body: JSON.stringify({
                            projectId,
                            changeRequestId,
                            itemId,
                            decision,
                            note: options.note || "",
                            clarificationQuestion: options.clarificationQuestion || ""
                        })
                    });
                    if (res && res.project) {
                        return upsertProjectLocal(res.project);
                    }
                }

                // Offline Demo fallback
                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");
                const reqObj = (project.scopeChanges || []).find((c) => c.id === changeRequestId);
                if (!reqObj) throw new Error("Scope change request not found");
                const item = (reqObj.items || []).find((i) => i.id === itemId);
                if (!item) throw new Error("Change item not found");

                const ts = new Date().toISOString();
                if (decision === "approve") {
                    const curBase = project.currentBaseline || {
                        versionNumber: project.currentBaselineVersion || 1,
                        title: project.title,
                        clientName: project.clientName,
                        summary: project.brief.summary,
                        deadline: project.brief.deadline,
                        definitionOfDone: project.brief.definitionOfDone,
                        deliverables: [...(project.brief.checklist || [])],
                        requirements: [...(project.requirements || [])]
                    };
                    const nextV = (curBase.versionNumber || 1) + 1;
                    let deliverables = [...(curBase.deliverables || [])];
                    if (item.category === "added") {
                        deliverables.push({
                            id: `chk-v${nextV}-${Date.now()}`,
                            text: `${item.title} [Added in v${nextV}]`,
                            done: false,
                            source: "scope-change",
                            changeItemId: item.id,
                            addedInVersion: nextV
                        });
                    } else if (item.category === "removed") {
                        const ref = (item.baselineReference || item.title || "").toLowerCase();
                        deliverables = deliverables.filter((d) => !String(d.text || d).toLowerCase().includes(ref));
                    } else if (item.category === "modified") {
                        deliverables.push({
                            id: `chk-v${nextV}-${Date.now()}`,
                            text: `Modification (${item.title}) [v${nextV}]`,
                            done: false,
                            source: "scope-change"
                        });
                    }
                    const nextBase = {
                        ...curBase,
                        versionNumber: nextV,
                        deliverables,
                        isCurrent: true,
                        createdAt: ts
                    };
                    project.baselines = [
                        nextBase,
                        ...(project.baselines || []).map((b) => ({ ...b, isCurrent: false }))
                    ];
                    project.currentBaseline = nextBase;
                    project.currentBaselineVersion = nextV;
                    project.brief.checklist = deliverables;
                    item.decision = "approved";
                    item.appliedBaselineVersion = nextV;
                    reqObj.updatedBaselineVersion = nextV;
                } else if (decision === "reject") {
                    item.decision = "rejected";
                } else {
                    item.decision = "clarification_requested";
                    item.clarificationQuestion =
                        options.clarificationQuestion ||
                        `Please clarify specifications and priority for: ${item.title}`;
                }
                item.decisionNote = options.note || "";
                item.decidedAt = ts;
                reqObj.updatedAt = ts;
                return upsertProjectLocal(project);
            },

            async clarify(projectId, changeRequestId, itemId, clarificationResponse) {
                if (getConfig().USE_LIVE_BACKEND) {
                    const res = await request("/scope/clarify", {
                        method: "POST",
                        body: JSON.stringify({
                            projectId,
                            changeRequestId,
                            itemId,
                            clarificationResponse
                        })
                    });
                    if (res && res.project) {
                        return upsertProjectLocal(res.project);
                    }
                }

                const project = findProjectLocal(projectId);
                if (!project) throw new Error("Project not found");
                const reqObj = (project.scopeChanges || []).find((c) => c.id === changeRequestId);
                const item = reqObj && (reqObj.items || []).find((i) => i.id === itemId);
                if (item) {
                    item.clarificationResponse = clarificationResponse;
                    item.decision = "pending";
                    item.decidedAt = new Date().toISOString();
                }
                return upsertProjectLocal(project);
            },

            async getHistory(projectId) {
                if (getConfig().USE_LIVE_BACKEND) {
                    return request(`/scope/history/${encodeURIComponent(projectId)}`, { method: "GET" });
                }
                const project = findProjectLocal(projectId);
                return {
                    projectId,
                    currentBaseline: project ? project.currentBaseline : null,
                    baselines: project ? project.baselines || [] : [],
                    history: project ? project.scopeChanges || [] : []
                };
            }
        }
    };

    function runOfflineScopeCompare(projectId, clientMessage, baseline) {
        const deliverables = (baseline.deliverables || []).map((d) =>
            typeof d === "object" && d !== null ? d.text || "" : String(d)
        ).filter(Boolean);
        const msg = (clientMessage || "").trim();
        const lower = msg.toLowerCase();
        const hasChangeVerbs = /\b(add|also|plus|include|new|remove|drop|skip|cancel|exclude|without|change|switch|replace|instead|modify|update|extend|move|push|earlier|later|multi-vendor|marketplace|subscription|mobile app|ios|android|chatbot|dashboard|analytics|crm|blog|multilingual)\b/i.test(msg);
        const isConversational = /^(hi|hello|hey|thanks|thank you|got it|sounds good|looks good|perfect|great|awesome)[!.,\s]*$/i.test(msg) ||
            /\b(just checking|checking in|when do we start|kickoff|status update|looks great|all good)\b/i.test(lower);

        const ts = new Date().toISOString();
        const chgId = `chg-${Date.now()}`;
        if (!hasChangeVerbs && isConversational) {
            return {
                id: chgId,
                projectId,
                clientMessage: msg,
                previousBaselineVersion: baseline.versionNumber || 1,
                updatedBaselineVersion: null,
                baselineSnapshot: baseline,
                analysisEngine: "offline-demo",
                hasScopeChange: false,
                summary: "No scope change detected. Message is conversational or aligns with the approved baseline.",
                overallImpact: {
                    effort_summary: "No additional effort required.",
                    timeline_summary: "No timeline impact.",
                    cost_summary: "No cost impact.",
                    complexity_level: "None",
                    manual_estimation_required: false,
                    rationale: "No requirements added, modified, or removed."
                },
                unchangedRequirements: deliverables,
                items: [],
                added: [],
                modified: [],
                removed: [],
                status: "No Scope Change",
                createdAt: ts,
                updatedAt: ts
            };
        }

        const sentences = splitSentences(msg);
        const items = [];
        const touched = new Set();
        sentences.forEach((clause, idx) => {
            const cLow = clause.toLowerCase();
            let category = null;
            let title = clause.slice(0, 72);
            let ref = null;

            if (/\b(remove|drop|skip|cancel|don't need|do not need|exclude)\b/i.test(cLow)) {
                category = "removed";
                ref = deliverables.find((d) =>
                    d.toLowerCase().split(/\s+/).some((w) => w.length > 3 && cLow.includes(w))
                ) || "Matched Baseline Deliverable";
                if (ref) touched.add(ref);
                title = `Remove: ${ref}`;
            } else if (/\b(change|switch|replace|instead|modify|update|move|extend)\b/i.test(cLow)) {
                category = "modified";
                ref = deliverables.find((d) =>
                    d.toLowerCase().split(/\s+/).some((w) => w.length > 3 && cLow.includes(w))
                ) || (/\b(deadline|week|month|date)\b/i.test(cLow) ? `Target Deadline (${baseline.deadline})` : "Existing Baseline Specification");
                if (ref) touched.add(ref);
                title = `Modify: ${clause.slice(0, 68)}`;
            } else if (/\b(add|also|plus|include|mobile app|marketplace|subscription|stripe|chatbot|dashboard|blog)\b/i.test(cLow)) {
                category = "added";
                title = clause.slice(0, 72);
            }

            if (category) {
                items.push({
                    id: `item-${Date.now()}-${idx}`,
                    changeRequestId: chgId,
                    projectId,
                    category,
                    title,
                    description: `Detected ${category} requirement from client message.`,
                    baselineReference: ref,
                    clientEvidence: clause,
                    impact: {
                        effortImpact: "Manual estimation required — effort depends on technical specs and UI/backend scope.",
                        timelineImpact: `Requires review against agreed deadline (${baseline.deadline || "TBD"}). Manual estimation required.`,
                        costImpact: "Manual estimation required — scope adjustments must be quoted separately.",
                        complexityImpact: category === "added" ? "Medium to High — introduces new functional scope." : "Medium — alters agreed baseline.",
                        modulesImpact: ref ? `Affects '${ref}' and QA checklist.` : "Core application modules and QA.",
                        whyItAffects: "Alters the locked deliverables and acceptance criteria in the approved baseline.",
                        manualEstimationRequired: true,
                        estimationNote: "Review technical specifications before committing to hours or cost."
                    },
                    decision: "pending",
                    decisionNote: "",
                    clarificationQuestion: "",
                    clarificationResponse: "",
                    appliedBaselineVersion: null,
                    decidedAt: null,
                    createdAt: ts
                });
            }
        });

        const unchanged = deliverables.filter((d) => !touched.has(d));
        const hasScopeChange = items.length > 0;
        return {
            id: chgId,
            projectId,
            clientMessage: msg,
            previousBaselineVersion: baseline.versionNumber || 1,
            updatedBaselineVersion: null,
            baselineSnapshot: baseline,
            analysisEngine: "offline-demo",
            hasScopeChange,
            summary: hasScopeChange
                ? `Detected ${items.length} scope change(s) against Baseline v${baseline.versionNumber || 1}.`
                : "No scope change detected against approved baseline.",
            overallImpact: {
                effort_summary: hasScopeChange ? "Manual estimation required." : "No additional effort.",
                timeline_summary: hasScopeChange ? "Review against baseline deadline." : "Timeline unchanged.",
                cost_summary: hasScopeChange ? "Manual estimation required." : "No cost impact.",
                complexity_level: hasScopeChange ? "Medium" : "None",
                manual_estimation_required: hasScopeChange,
                rationale: hasScopeChange ? "Post-approval changes alter locked deliverables." : "No baseline delta."
            },
            unchangedRequirements: unchanged,
            items,
            added: items.filter((i) => i.category === "added"),
            modified: items.filter((i) => i.category === "modified"),
            removed: items.filter((i) => i.category === "removed"),
            status: hasScopeChange ? "Pending Review" : "No Scope Change",
            createdAt: ts,
            updatedAt: ts
        };
    }

    global.VowtrailAPI = API;
})(window);
