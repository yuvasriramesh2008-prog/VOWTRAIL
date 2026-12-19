/**
 * VOWTRAIL Workspace & Analysis Pipeline Controller
 */

(function () {
    "use strict";

    const state = {
        project: null,
        reqFilter: "all",
        selectedReqId: null,
        selectedRippleId: null,
        focusedChangeId: null
    };

    const SCOPE_SAMPLES = {
        expansion:
            "Hey team! Also, can we add a multi-vendor marketplace, Stripe recurring subscriptions, and an Android/iOS mobile app before launch?",
        mixed:
            "Quick update: please change the target deadline to 1 week from today, remove the blog section, and also add an admin analytics dashboard.",
        nochange:
            "Thanks team, the brief and deliverables look great! Just checking in on when we start our kickoff call."
    };

    function escapeHtml(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function switchTab(tabName) {
        document.querySelectorAll("[data-ws-tab]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.wsTab === tabName);
        });
        document.querySelectorAll(".ws-panel").forEach((panel) => {
            panel.classList.toggle("active", panel.id === `panel-${tabName}`);
        });
    }

    function updateHeaderAndCounts() {
        const p = state.project;
        if (!p) return;

        document.getElementById("ws-project-title").textContent = p.title || "Untitled Project";
        document.getElementById("ws-project-client").textContent = `Client: ${p.clientName || "Client"} · ID: ${p.id}`;

        const statusBadge = document.getElementById("ws-status-badge");
        if (p.baselineLocked) {
            const ver = (p.currentBaseline && p.currentBaseline.versionNumber) || p.currentBaselineVersion || 1;
            statusBadge.className = "badge badge-locked";
            statusBadge.textContent = `Baseline v${ver} Locked`;
        } else {
            statusBadge.className = "badge badge-unclear";
            statusBadge.textContent = "Clarifying";
        }

        const score = p.clarityScore || 0;
        document.getElementById("ws-clarity-pct").textContent = `${score}%`;
        document.getElementById("ws-clarity-fill").style.width = `${score}%`;
        document.getElementById("ws-clarity-note").textContent =
            score >= 90
                ? "Ready to lock project baseline"
                : "Resolve scenarios & questions to increase clarity";

        const reqs = p.requirements || [];
        const ripples = p.ripples || [];
        const qs = p.questions || [];
        const checklist = (p.brief && p.brief.checklist) || [];
        const scope = p.scopeChanges || [];

        document.getElementById("tab-count-reqs").textContent = reqs.length;
        document.getElementById("tab-count-ripples").textContent = ripples.length;
        document.getElementById("tab-count-questions").textContent = qs.length;
        document.getElementById("tab-count-brief").textContent = checklist.length;
        document.getElementById("tab-count-scope").textContent = scope.length;

        document.getElementById("cnt-all").textContent = reqs.length;
        document.getElementById("cnt-confirmed").textContent = reqs.filter((r) => r.status === "confirmed").length;
        document.getElementById("cnt-unclear").textContent = reqs.filter((r) => r.status === "unclear").length;
        document.getElementById("cnt-missing").textContent = reqs.filter((r) => r.status === "missing").length;
    }

    function renderProofTranscript() {
        const p = state.project;
        const wrap = document.getElementById("proof-transcript-wrap");
        const box = document.getElementById("proof-transcript");
        if (!p || !p.rawRequest) {
            wrap.style.display = "none";
            return;
        }
        wrap.style.display = "block";

        let html = escapeHtml(p.rawRequest);
        const reqsWithQuotes = (p.requirements || []).filter((r) => r.proofQuote);
        const usedQuotes = new Set();

        reqsWithQuotes.forEach((r) => {
            const safeQuote = escapeHtml(r.proofQuote);
            if (!safeQuote || usedQuotes.has(safeQuote)) return;
            usedQuotes.add(safeQuote);

            const isSelected = state.selectedReqId === r.id;
            const cls = `proof-span ${r.status}${isSelected ? " active-highlight" : ""}`;
            html = html.replace(
                safeQuote,
                `<span class="${cls}" data-quote-req="${escapeHtml(r.id)}" title="${escapeHtml(r.title)}">${safeQuote}</span>`
            );
        });

        box.innerHTML = html;
    }

    function renderRequirements() {
        const p = state.project;
        const listEl = document.getElementById("requirements-list");
        if (!p || !(p.requirements || []).length) {
            listEl.innerHTML = `<div class="empty-state"><p>Submit a client request on the left to extract Confirmed, Unclear, and Missing requirements.</p></div>`;
            return;
        }

        const filtered = p.requirements.filter((r) =>
            state.reqFilter === "all" ? true : r.status === state.reqFilter
        );

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="empty-state"><p>No requirements in this category.</p></div>`;
            return;
        }

        listEl.innerHTML = filtered
            .map((r) => {
                const badgeCls =
                    r.status === "confirmed"
                        ? "badge-confirmed"
                        : r.status === "unclear"
                        ? "badge-unclear"
                        : "badge-missing";
                const badgeText =
                    r.status === "confirmed" ? "✓ Confirmed" : r.status === "unclear" ? "! Unclear" : "✕ Missing";

                return `
                    <div class="req-item ${state.selectedReqId === r.id ? "selected" : ""}" data-req-id="${escapeHtml(r.id)}">
                        <div class="req-item-head">
                            <h4>${escapeHtml(r.title)}</h4>
                            <span class="badge ${badgeCls}">${badgeText}</span>
                        </div>
                        <p>${escapeHtml(r.description)}</p>
                        ${
                            r.proofQuote
                                ? `<div class="proof-quote"><strong>Proof Quote:</strong> "${escapeHtml(r.proofQuote)}"</div>`
                                : `<div class="proof-quote missing-quote"><strong>No supporting sentence found</strong> in client request · Impacts: ${escapeHtml(r.impactArea)}</div>`
                        }
                    </div>
                `;
            })
            .join("");
    }

    function renderRipplesAndScenarios() {
        const p = state.project;
        const canvas = document.getElementById("ripple-canvas");
        const scenariosGrid = document.getElementById("scenarios-grid");

        if (!p || !(p.ripples || []).length) {
            canvas.innerHTML = `<div class="empty-state"><p>No decision gaps detected yet. Analyze a request first.</p></div>`;
            scenariosGrid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;"><p>Analyze a request to compare practical options.</p></div>`;
            return;
        }

        if (!state.selectedRippleId || !p.ripples.some((r) => r.id === state.selectedRippleId)) {
            state.selectedRippleId = p.ripples[0].id;
        }

        canvas.innerHTML = p.ripples
            .map((rip) => {
                const active = rip.id === state.selectedRippleId;
                const srcCls = rip.gapStatus === "missing" ? "source-missing" : "source-gap";
                const resolved = Boolean(rip.selectedOptionId);

                return `
                    <div class="ripple-flow-row">
                        <div class="ripple-node ${srcCls} ${active ? "active" : ""}" data-ripple-id="${escapeHtml(rip.id)}">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
                                <strong style="font-size:13px;color:#12372a;">${escapeHtml(rip.gapTitle)}</strong>
                                ${
                                    resolved
                                        ? `<span class="badge badge-confirmed">Resolved</span>`
                                        : `<span class="badge ${rip.gapStatus === "missing" ? "badge-missing" : "badge-unclear"}">${escapeHtml(rip.gapStatus)}</span>`
                                }
                            </div>
                            <span style="font-size:11px;color:#64746c;">Click to inspect options</span>
                        </div>

                        <div class="ripple-arrow">→</div>

                        <div class="ripple-targets">
                            ${rip.affectedNodes
                                .map((node) => `<span class="ripple-tag">${escapeHtml(node)}</span>`)
                                .join("")}
                        </div>
                    </div>
                `;
            })
            .join("");

        const activeRipple = p.ripples.find((r) => r.id === state.selectedRippleId) || p.ripples[0];
        document.getElementById("ripple-inspector-title").textContent = activeRipple.gapTitle;
        document.getElementById("ripple-inspector-desc").textContent = activeRipple.summary;
        document.getElementById("ripple-inspector-tags").innerHTML = activeRipple.affectedNodes
            .map((n) => `<span class="badge badge-neutral">Impacts: ${escapeHtml(n)}</span>`)
            .join("");

        const chosenOpt = activeRipple.options.find((o) => o.id === activeRipple.selectedOptionId);
        document.getElementById("ripple-selected-summary").innerHTML = chosenOpt
            ? `<strong>Selected Scenario:</strong> ${escapeHtml(chosenOpt.label)} (${escapeHtml(chosenOpt.effort)}) — ${escapeHtml(chosenOpt.summary)}`
            : `<strong>Pending Decision:</strong> Choose one of the ${activeRipple.options.length} scenarios below to resolve this gap.`;

        document.getElementById("scenario-heading").textContent = `Options for: ${activeRipple.gapTitle}`;
        scenariosGrid.innerHTML = activeRipple.options
            .map((opt) => {
                const selected = activeRipple.selectedOptionId === opt.id;
                return `
                    <div class="scenario-card ${selected ? "selected" : ""}" data-select-option="${escapeHtml(opt.id)}">
                        <div>
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                                <h4>${escapeHtml(opt.label)}</h4>
                                ${selected ? `<span class="badge badge-confirmed">✓ Chosen</span>` : ""}
                            </div>
                            <div class="scenario-meta" style="margin-bottom:10px;">
                                <span class="badge badge-neutral">Effort: ${escapeHtml(opt.effort)}</span>
                            </div>
                            <p style="font-size:13px;color:#64746c;line-height:1.5;margin-bottom:10px;">
                                ${escapeHtml(opt.summary)}
                            </p>
                            <ul class="scenario-list">
                                ${opt.deliverables.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}
                            </ul>
                        </div>
                        <button type="button" class="btn ${selected ? "btn-primary" : "btn-secondary"} btn-sm" style="width:100%;">
                            ${selected ? "Selected Option" : "Select This Option"}
                        </button>
                    </div>
                `;
            })
            .join("");
    }

    function renderQuestions() {
        const p = state.project;
        const container = document.getElementById("questions-list");
        if (!p || !(p.questions || []).length) {
            container.innerHTML = `<div class="empty-state"><p>No clarification questions generated yet.</p></div>`;
            return;
        }

        container.innerHTML = p.questions
            .map((q, idx) => {
                const answered = (q.answer || "").trim().length > 0;
                const prioBadge = q.priority === "High" ? "badge-missing" : "badge-unclear";
                return `
                    <div class="question-card">
                        <div class="question-head">
                            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                <span class="badge ${prioBadge}">${escapeHtml(q.priority)} Priority</span>
                                <span style="font-size:12px;color:#64746c;">${escapeHtml(q.impactNote)}</span>
                            </div>
                            ${
                                answered
                                    ? `<span class="badge badge-confirmed">✓ Answered</span>`
                                    : `<span class="badge badge-neutral">Awaiting Client</span>`
                            }
                        </div>
                        <h4 style="font-size:15px;color:#12372a;margin-bottom:10px;">
                            Q${idx + 1}. ${escapeHtml(q.question)}
                        </h4>
                        <div style="display:flex;gap:10px;align-items:center;">
                            <input
                                type="text"
                                class="form-control"
                                data-question-input="${escapeHtml(q.id)}"
                                value="${escapeHtml(q.answer || "")}"
                                placeholder="Type client's answer or decision..."
                            >
                            <button type="button" class="btn btn-soft btn-sm" data-save-question="${escapeHtml(q.id)}">
                                Save
                            </button>
                        </div>
                    </div>
                `;
            })
            .join("");
    }

    function renderBrief() {
        const p = state.project;
        if (!p || !p.brief) return;

        const summaryEl = document.getElementById("brief-summary");
        const deadlineEl = document.getElementById("brief-deadline");
        const dodEl = document.getElementById("brief-dod");
        const saveBtn = document.getElementById("btn-save-brief");
        const addRow = document.getElementById("add-deliverable-row");
        const lockNotice = document.getElementById("brief-lock-notice");
        const verPill = document.getElementById("baseline-version-pill");

        summaryEl.value = p.brief.summary || "";
        deadlineEl.value = p.brief.deadline || "";
        dodEl.value = p.brief.definitionOfDone || "";

        const locked = Boolean(p.baselineLocked);
        const curVer = (p.currentBaseline && p.currentBaseline.versionNumber) || p.currentBaselineVersion || 1;

        summaryEl.readOnly = locked;
        deadlineEl.readOnly = locked;
        dodEl.readOnly = locked;
        saveBtn.style.display = locked ? "none" : "inline-flex";
        addRow.style.display = locked ? "none" : "flex";
        lockNotice.style.display = locked ? "block" : "none";

        const banner = document.getElementById("baseline-banner");
        const approveBtn = document.getElementById("btn-approve-baseline");
        if (locked) {
            banner.classList.add("locked");
            verPill.className = "badge badge-confirmed";
            verPill.textContent = `v${curVer} · Immutable`;
            document.getElementById("baseline-title").textContent = `Approved Scope Baseline v${curVer} Locked`;
            document.getElementById("baseline-sub").textContent =
                "This approved baseline is protected against accidental edits. Any new client requests must go through Scope Monitor.";
            approveBtn.textContent = `✓ Baseline v${curVer} Locked`;
            approveBtn.disabled = true;
        } else {
            banner.classList.remove("locked");
            verPill.className = "badge badge-neutral";
            verPill.textContent = "Draft (Editable)";
            document.getElementById("baseline-title").textContent = "Scope Baseline Ready for Review";
            document.getElementById("baseline-sub").textContent =
                "Finalize the brief and deliverables below, then approve & lock Baseline v1 to enable Scope Change Monitoring.";
            approveBtn.textContent = "Approve & Lock Baseline";
            approveBtn.disabled = false;
        }

        const list = document.getElementById("brief-checklist");
        const items = p.brief.checklist || [];
        if (items.length === 0) {
            list.innerHTML = `<div class="empty-state"><p>No deliverable items yet.</p></div>`;
        } else {
            list.innerHTML = items
                .map(
                    (item) => `
                    <div class="checklist-item ${item.done ? "checked" : ""}">
                        <label>
                            <input type="checkbox" data-toggle-chk="${escapeHtml(item.id)}" ${item.done ? "checked" : ""}>
                            <span>${escapeHtml(item.text)}</span>
                        </label>
                        ${
                            locked
                                ? `<span class="badge badge-neutral">Locked</span>`
                                : `<button type="button" class="modal-close" style="font-size:16px;" data-remove-chk="${escapeHtml(item.id)}" title="Remove">&times;</button>`
                        }
                    </div>
                `
                )
                .join("");
        }

        // Render Immutable Baseline Version History
        const versionsEl = document.getElementById("baseline-versions-list");
        const baselines = p.baselines || (p.currentBaseline ? [p.currentBaseline] : []);
        if (!baselines.length) {
            versionsEl.innerHTML = `<div class="empty-state"><p>No baseline version locked yet. Approve the brief above to create Baseline v1.</p></div>`;
            return;
        }

        versionsEl.innerHTML = baselines
            .map((b) => {
                const delivCount = (b.deliverables || []).length;
                return `
                    <div class="baseline-version-card ${b.isCurrent ? "current" : ""}">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
                            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                <strong style="color:#12372a;">Baseline v${b.versionNumber}</strong>
                                ${b.isCurrent ? `<span class="badge badge-confirmed">Active Baseline</span>` : `<span class="badge badge-neutral">Previous Snapshot</span>`}
                            </div>
                            <span style="font-size:12px;color:#64746c;">Approved: ${new Date(b.createdAt).toLocaleString()}</span>
                        </div>
                        <p style="font-size:13px;color:#18352a;margin-bottom:6px;">${escapeHtml(b.summary)}</p>
                        <div style="font-size:12px;color:#4f6359;">
                            <strong>Deadline:</strong> ${escapeHtml(b.deadline)} · <strong>Deliverables:</strong> ${delivCount}
                        </div>
                    </div>
                `;
            })
            .join("");
    }

    function formatDecisionBadge(decision) {
        if (decision === "approved") return `<span class="badge badge-confirmed">✓ Approved</span>`;
        if (decision === "rejected") return `<span class="badge badge-removed">✕ Rejected</span>`;
        if (decision === "clarification_requested") return `<span class="badge badge-modified">? Clarification Requested</span>`;
        return `<span class="badge badge-neutral">Pending Decision</span>`;
    }

    function formatCategoryBadge(category) {
        if (category === "added") return `<span class="badge badge-added">+ Added Requirement</span>`;
        if (category === "modified") return `<span class="badge badge-modified">~ Modified Requirement</span>`;
        return `<span class="badge badge-removed">− Removed Requirement</span>`;
    }

    function renderChangeItemCard(chg, item) {
        const impact = item.impact || {};
        const isFinal = item.decision === "approved" || item.decision === "rejected";
        const isClarifying = item.decision === "clarification_requested";

        return `
            <div class="scope-item-card cat-${escapeHtml(item.category)}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        ${formatCategoryBadge(item.category)}
                        ${formatDecisionBadge(item.decision)}
                        ${
                            item.appliedBaselineVersion
                                ? `<span class="badge badge-locked">Updated → Baseline v${item.appliedBaselineVersion}</span>`
                                : ""
                        }
                    </div>
                    ${
                        impact.manualEstimationRequired
                            ? `<span class="badge badge-unclear">Manual Estimation Required</span>`
                            : ""
                    }
                </div>

                <h4 style="font-size:15px;color:#12372a;margin-bottom:4px;">${escapeHtml(item.title)}</h4>
                <p style="font-size:13px;color:#4f6359;margin-bottom:8px;line-height:1.5;">${escapeHtml(item.description)}</p>

                ${
                    item.baselineReference
                        ? `<div class="proof-quote" style="margin-bottom:6px;"><strong>Baseline Reference:</strong> ${escapeHtml(item.baselineReference)}</div>`
                        : ""
                }
                ${
                    item.clientEvidence
                        ? `<div class="proof-quote" style="margin-bottom:8px;"><strong>Client Quote:</strong> "${escapeHtml(item.clientEvidence)}"</div>`
                        : ""
                }

                <div class="impact-grid">
                    <div class="impact-cell">
                        <strong>Development Effort</strong>
                        ${escapeHtml(impact.effortImpact || "Manual estimation required.")}
                    </div>
                    <div class="impact-cell">
                        <strong>Project Timeline</strong>
                        ${escapeHtml(impact.timelineImpact || "Manual estimation required.")}
                    </div>
                    <div class="impact-cell">
                        <strong>Estimated Cost</strong>
                        ${escapeHtml(impact.costImpact || "Manual estimation required.")}
                    </div>
                    <div class="impact-cell">
                        <strong>Technical Complexity</strong>
                        ${escapeHtml(impact.complexityImpact || "Requires assessment.")}
                    </div>
                    <div class="impact-cell" style="grid-column: 1 / -1;">
                        <strong>Existing Modules &amp; Deliverables Affected</strong>
                        ${escapeHtml(impact.modulesImpact || "Core deliverables & QA.")}
                    </div>
                </div>

                <div class="impact-why">
                    <strong>Why This Affects the Project:</strong> ${escapeHtml(impact.whyItAffects || "")}
                    ${
                        impact.estimationNote
                            ? `<div style="margin-top:4px;color:#4f6359;"><em>Note: ${escapeHtml(impact.estimationNote)}</em></div>`
                            : ""
                    }
                </div>

                ${
                    isClarifying
                        ? `
                        <div class="clarify-box">
                            <div style="margin-bottom:6px;"><strong>Clarification Question:</strong> ${escapeHtml(item.clarificationQuestion)}</div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                                <input type="text" class="form-control" style="flex:1;min-width:220px;" data-clarify-input="${escapeHtml(item.id)}" placeholder="Enter client's clarification response to continue...">
                                <button type="button" class="btn btn-soft btn-sm" data-submit-clarify="${escapeHtml(item.id)}" data-change-id="${escapeHtml(chg.id)}">
                                    Save Client Clarification
                                </button>
                            </div>
                        </div>
                        `
                        : ""
                }

                ${
                    item.clarificationResponse
                        ? `<div class="proof-quote" style="margin-top:8px;"><strong>Client Clarification Provided:</strong> ${escapeHtml(item.clarificationResponse)}</div>`
                        : ""
                }

                ${
                    !isFinal
                        ? `
                        <div class="decision-bar">
                            <button type="button" class="btn btn-primary btn-sm" data-decide-item="approve" data-change-id="${escapeHtml(chg.id)}" data-item-id="${escapeHtml(item.id)}">
                                ✓ Approve (Update Baseline)
                            </button>
                            <button type="button" class="btn btn-danger-outline btn-sm" data-decide-item="reject" data-change-id="${escapeHtml(chg.id)}" data-item-id="${escapeHtml(item.id)}">
                                ✕ Reject
                            </button>
                            ${
                                !isClarifying
                                    ? `<button type="button" class="btn btn-secondary btn-sm" data-decide-item="request_clarification" data-change-id="${escapeHtml(chg.id)}" data-item-id="${escapeHtml(item.id)}">
                                        ? Request Clarification
                                    </button>`
                                    : ""
                            }
                        </div>
                        `
                        : item.decidedAt
                        ? `<div style="margin-top:10px;font-size:11px;color:#64746c;">Decision recorded on ${new Date(item.decidedAt).toLocaleString()}</div>`
                        : ""
                }
            </div>
        `;
    }

    function renderScopeMonitor() {
        const p = state.project;
        const baseHeading = document.getElementById("scope-baseline-heading");
        const baseMeta = document.getElementById("scope-baseline-meta");
        const baseBadge = document.getElementById("scope-baseline-version-badge");
        const baseDetails = document.getElementById("scope-baseline-details");
        const checkBtn = document.getElementById("btn-check-scope");
        const latestResults = document.getElementById("scope-latest-results");
        const latestStatus = document.getElementById("scope-latest-status");
        const historyContainer = document.getElementById("scope-alerts-list");
        const historyCount = document.getElementById("scope-history-count");

        if (!p || !p.baselineLocked) {
            baseHeading.textContent = "Approved Baseline Required";
            baseMeta.textContent = "Scope Monitor compares new client requests against your approved project brief baseline — never raw messages alone.";
            baseBadge.className = "badge badge-unclear";
            baseBadge.textContent = "Not Locked";
            baseDetails.innerHTML = `
                <div class="brief-lock-notice" style="margin-bottom:0;">
                    Complete and lock your project brief in <strong>4. Smart Brief</strong> to create Baseline v1 before comparing new client requests.
                </div>
            `;
            checkBtn.disabled = true;
            latestStatus.className = "badge badge-neutral";
            latestStatus.textContent = "Baseline Required";
            latestResults.innerHTML = `<div class="empty-state"><p>Approve &amp; lock Baseline v1 first to enable scope comparison.</p></div>`;
            historyCount.textContent = "0 checks";
            historyContainer.innerHTML = `<div class="empty-state"><p>No post-baseline change requests recorded yet.</p></div>`;
            return;
        }

        checkBtn.disabled = false;
        const baseline = p.currentBaseline || {
            versionNumber: p.currentBaselineVersion || 1,
            summary: (p.brief && p.brief.summary) || "",
            deadline: (p.brief && p.brief.deadline) || "Pending",
            definitionOfDone: (p.brief && p.brief.definitionOfDone) || "",
            deliverables: (p.brief && p.brief.checklist) || [],
            createdAt: p.lockedAt || p.updatedAt
        };

        baseHeading.textContent = `Baseline v${baseline.versionNumber} — ${p.title}`;
        baseMeta.textContent = `Immutable approved scope · Locked ${new Date(baseline.createdAt || p.updatedAt).toLocaleString()}`;
        baseBadge.className = "badge badge-locked";
        baseBadge.textContent = `v${baseline.versionNumber} Active`;

        const deliverables = baseline.deliverables || [];
        baseDetails.innerHTML = `
            <div class="baseline-overview-grid">
                <div class="baseline-meta-box">
                    <strong>Executive Summary</strong>
                    ${escapeHtml(baseline.summary || "—")}
                </div>
                <div class="baseline-meta-box">
                    <strong>Agreed Target Deadline</strong>
                    ${escapeHtml(baseline.deadline || "Pending")}
                </div>
                <div class="baseline-meta-box">
                    <strong>Definition of Done</strong>
                    ${escapeHtml(baseline.definitionOfDone || "—")}
                </div>
            </div>
            <div>
                <strong style="font-size:12px;color:#12372a;">Approved Baseline Deliverables (${deliverables.length}):</strong>
                <div class="ripple-targets" style="margin-top:8px;">
                    ${deliverables
                        .map((d) => `<span class="ripple-tag">${escapeHtml(typeof d === "object" ? d.text : d)}</span>`)
                        .join("")}
                </div>
            </div>
        `;

        const history = p.scopeChanges || [];
        historyCount.textContent = `${history.length} check${history.length === 1 ? "" : "s"}`;

        if (history.length === 0) {
            latestStatus.className = "badge badge-neutral";
            latestStatus.textContent = "Awaiting Request";
            latestResults.innerHTML = `<div class="empty-state"><p>Submit a new client message on the left to inspect Added, Modified, Removed, and Unchanged requirements with full impact analysis.</p></div>`;
            historyContainer.innerHTML = `<div class="empty-state"><p>No post-baseline change requests recorded yet.</p></div>`;
            return;
        }

        const activeChg =
            (state.focusedChangeId && history.find((h) => h.id === state.focusedChangeId)) || history[0];
        const added = activeChg.added || (activeChg.items || []).filter((i) => i.category === "added");
        const modified = activeChg.modified || (activeChg.items || []).filter((i) => i.category === "modified");
        const removed = activeChg.removed || (activeChg.items || []).filter((i) => i.category === "removed");
        const unchanged = activeChg.unchangedRequirements || [];
        const items = activeChg.items || [];

        latestStatus.className = `badge ${activeChg.hasScopeChange ? "badge-modified" : "badge-confirmed"}`;
        latestStatus.textContent = activeChg.status || (activeChg.hasScopeChange ? "Pending Review" : "No Scope Change");

        const overall = activeChg.overallImpact || {};
        latestResults.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
                <span style="font-size:12px;color:#64746c;">
                    Compared vs <strong>Baseline v${activeChg.previousBaselineVersion || 1}</strong> · Engine: <strong>${escapeHtml((activeChg.analysisEngine || "rule").toUpperCase())}</strong>
                </span>
                ${
                    activeChg.updatedBaselineVersion
                        ? `<span class="badge badge-confirmed">Baseline Updated: v${activeChg.previousBaselineVersion} → v${activeChg.updatedBaselineVersion}</span>`
                        : `<span class="badge badge-neutral">Baseline Unchanged (v${activeChg.previousBaselineVersion || 1})</span>`
                }
            </div>

            <div class="proof-quote" style="margin-bottom:14px;">
                <strong>Client Message:</strong> "${escapeHtml(activeChg.clientMessage || activeChg.message || "")}"
            </div>

            <div class="scope-category-tabs">
                <span class="badge badge-added">+ ${added.length} Added</span>
                <span class="badge badge-modified">~ ${modified.length} Modified</span>
                <span class="badge badge-removed">− ${removed.length} Removed</span>
                <span class="badge badge-confirmed">✓ ${unchanged.length} Unchanged</span>
            </div>

            <p style="font-size:13px;color:#12372a;margin-bottom:12px;line-height:1.5;">
                ${escapeHtml(activeChg.summary || "")}
            </p>

            ${
                activeChg.hasScopeChange
                    ? `
                    <div class="baseline-meta-box" style="margin-bottom:14px;">
                        <strong>Overall Impact Summary (${escapeHtml(overall.complexity_level || "Assessment")})</strong>
                        <div><strong>Effort:</strong> ${escapeHtml(overall.effort_summary || "Manual estimation required.")}</div>
                        <div><strong>Timeline:</strong> ${escapeHtml(overall.timeline_summary || "")}</div>
                        <div><strong>Cost:</strong> ${escapeHtml(overall.cost_summary || "Manual estimation required.")}</div>
                    </div>
                    ${items.map((item) => renderChangeItemCard(activeChg, item)).join("")}
                    `
                    : `
                    <div class="clarify-box" style="background:#f4fbf7;border-color:#bce4cc;color:#12372a;">
                        <strong>No Scope Change Detected:</strong> No false-positive additions, modifications, or removals were triggered. Your approved Baseline v${activeChg.previousBaselineVersion || 1} remains intact.
                    </div>
                    `
            }

            <div class="unchanged-box">
                <strong style="font-size:12px;color:#12372a;">Unchanged Baseline Requirements (${unchanged.length}):</strong>
                ${
                    unchanged.length
                        ? `<ul class="scenario-list" style="margin-top:6px;">${unchanged.map((u) => `<li>${escapeHtml(u)}</li>`).join("")}</ul>`
                        : `<p style="font-size:12px;color:#64746c;margin-top:4px;">None.</p>`
                }
            </div>
        `;

        // Render Persistent Scope Change History
        historyContainer.innerHTML = history
            .map((chg) => {
                const cItems = chg.items || [];
                const cAdded = cItems.filter((i) => i.category === "added");
                const cMod = cItems.filter((i) => i.category === "modified");
                const cRem = cItems.filter((i) => i.category === "removed");
                const cUnchanged = chg.unchangedRequirements || [];
                const verTransition = chg.updatedBaselineVersion
                    ? `v${chg.previousBaselineVersion} → v${chg.updatedBaselineVersion}`
                    : `v${chg.previousBaselineVersion} (No version bump)`;
                const snap = chg.baselineSnapshot || {};

                return `
                    <div class="scope-alert ${chg.hasScopeChange ? "has-changes" : "no-changes"}">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
                            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                                <span class="badge ${chg.hasScopeChange ? "badge-modified" : "badge-confirmed"}">${escapeHtml(chg.status)}</span>
                                <span class="badge badge-locked">Baseline: ${escapeHtml(verTransition)}</span>
                                <span class="badge badge-neutral">${escapeHtml((chg.analysisEngine || "rule").toUpperCase())}</span>
                            </div>
                            <div style="display:flex;gap:8px;align-items:center;">
                                <span style="font-size:11px;color:#64746c;">${new Date(chg.createdAt).toLocaleString()}</span>
                                <button type="button" class="btn btn-soft btn-sm" data-focus-change="${escapeHtml(chg.id)}">Inspect</button>
                            </div>
                        </div>

                        <p style="font-size:13px;color:#12372a;margin-bottom:8px;">
                            <strong>Client Request:</strong> "${escapeHtml(chg.clientMessage || chg.message || "")}"
                        </p>

                        <div class="scope-category-tabs" style="margin-bottom:8px;">
                            <span class="badge badge-added">+ ${cAdded.length} Added</span>
                            <span class="badge badge-modified">~ ${cMod.length} Modified</span>
                            <span class="badge badge-removed">− ${cRem.length} Removed</span>
                            <span class="badge badge-confirmed">✓ ${cUnchanged.length} Unchanged</span>
                        </div>

                        ${
                            cItems.length
                                ? `<div style="font-size:12px;color:#4f6359;margin-bottom:8px;">
                                    ${cItems
                                        .map(
                                            (i) =>
                                                `<div style="margin-bottom:4px;">• <strong>[${escapeHtml(i.category.toUpperCase())}]</strong> ${escapeHtml(i.title)} — <em>Decision: ${escapeHtml(i.decision)}${i.appliedBaselineVersion ? ` (v${i.appliedBaselineVersion})` : ""}</em></div>`
                                        )
                                        .join("")}
                                   </div>`
                                : `<p style="font-size:12px;color:#138653;margin-bottom:8px;">${escapeHtml(chg.summary)}</p>`
                        }

                        <details style="font-size:12px;color:#4f6359;">
                            <summary style="cursor:pointer;color:#12372a;font-weight:bold;">View Compared Baseline v${chg.previousBaselineVersion} Snapshot</summary>
                            <div style="margin-top:8px;padding:10px;border-radius:8px;background:#ffffff;border:1px solid #e1ebe4;">
                                <div><strong>Summary:</strong> ${escapeHtml(snap.summary || "—")}</div>
                                <div><strong>Deadline:</strong> ${escapeHtml(snap.deadline || "—")}</div>
                                <div><strong>Deliverables:</strong> ${(snap.deliverables || []).map((d) => escapeHtml(typeof d === "object" ? d.text : d)).join(", ") || "—"}</div>
                            </div>
                        </details>
                    </div>
                `;
            })
            .join("");
    }

    function renderAll() {
        if (state.project) {
            document.getElementById("input-title").value = state.project.title || "";
            document.getElementById("input-client").value = state.project.clientName || "";
            document.getElementById("input-request").value = state.project.rawRequest || "";
        }
        updateHeaderAndCounts();
        renderProofTranscript();
        renderRequirements();
        renderRipplesAndScenarios();
        renderQuestions();
        renderBrief();
        renderScopeMonitor();
    }

    function buildMarkdownBrief(p) {
        const curVer = (p.currentBaseline && p.currentBaseline.versionNumber) || p.currentBaselineVersion || 0;
        const lines = [
            `# ${p.title} — VOWTRAIL Project Brief`,
            `**Client:** ${p.clientName}`,
            `**Requirement Clarity:** ${p.clarityScore}%`,
            `**Baseline Status:** ${p.baselineLocked ? `Locked (v${curVer})` : "Draft"}`,
            "",
            "## Executive Summary",
            p.brief.summary,
            "",
            `**Target Deadline:** ${p.brief.deadline}`,
            `**Definition of Done:** ${p.brief.definitionOfDone}`,
            "",
            "## Deliverables Checklist",
            ...(p.brief.checklist || []).map((c) => `- [${c.done ? "x" : " "}] ${c.text}`),
            "",
            "## Evidence-Backed Requirements",
            ...(p.requirements || []).map(
                (r) => `- **${r.title}** (${r.status.toUpperCase()}): ${r.proofQuote ? `"${r.proofQuote}"` : "No quote in request"}`
            )
        ];
        return lines.join("\n");
    }

    async function initWorkspace() {
        const params = new URLSearchParams(window.location.search);
        const projectId = params.get("id");
        const sampleKey = params.get("sample");

        if (projectId) {
            const loaded = await window.VowtrailAPI.projects.get(projectId);
            if (loaded) {
                state.project = loaded;
                renderAll();
                return;
            }
        }

        if (sampleKey && window.VowtrailAPI.SAMPLE_TEMPLATES[sampleKey]) {
            const tpl = window.VowtrailAPI.SAMPLE_TEMPLATES[sampleKey];
            state.project = await window.VowtrailAPI.projects.create(tpl);
            window.history.replaceState({}, "", `?id=${encodeURIComponent(state.project.id)}`);
            renderAll();
            return;
        }

        // Default: prefill the classic "Build a modern website quickly." sample in the form
        const tpl = window.VowtrailAPI.SAMPLE_TEMPLATES.website;
        document.getElementById("input-title").value = tpl.title;
        document.getElementById("input-client").value = tpl.clientName;
        document.getElementById("input-request").value = tpl.rawRequest;
    }

    document.addEventListener("DOMContentLoaded", () => {
        initWorkspace();

        // Pipeline tab switching
        document.querySelectorAll("[data-ws-tab]").forEach((tab) => {
            tab.addEventListener("click", () => switchTab(tab.dataset.wsTab));
        });

        document.getElementById("btn-goto-ripples").addEventListener("click", () => switchTab("ripples"));
        document.getElementById("btn-goto-questions").addEventListener("click", () => switchTab("questions"));
        document.getElementById("btn-goto-brief").addEventListener("click", () => switchTab("brief"));

        // Sample chips
        document.querySelectorAll("[data-sample]").forEach((chip) => {
            chip.addEventListener("click", () => {
                const tpl = window.VowtrailAPI.SAMPLE_TEMPLATES[chip.dataset.sample];
                if (!tpl) return;
                document.getElementById("input-title").value = tpl.title;
                document.getElementById("input-client").value = tpl.clientName;
                document.getElementById("input-request").value = tpl.rawRequest;
            });
        });

        // Run Phrase-to-Proof Analysis
        document.getElementById("analyze-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const title = document.getElementById("input-title").value.trim();
            const clientName = document.getElementById("input-client").value.trim();
            const rawRequest = document.getElementById("input-request").value.trim();
            if (!rawRequest) return;

            const currentId = state.project ? state.project.id : null;
            const btn = document.getElementById("btn-run-analysis");
            btn.disabled = true;
            btn.textContent = "Analyzing...";
            try {
                state.project = await window.VowtrailAPI.analysis.analyze(currentId, {
                    title,
                    clientName,
                    rawRequest
                });
                state.selectedReqId = state.project.requirements[0] ? state.project.requirements[0].id : null;
                window.history.replaceState({}, "", `?id=${encodeURIComponent(state.project.id)}`);
                renderAll();
                const engineMsg =
                    state.project.analysisEngine === "ai"
                        ? "Analyzed via Gemini AI!"
                        : state.project.analysisEngine === "rule"
                        ? "Analyzed via FastAPI Rule-Based engine!"
                        : "Analyzed in Offline Demo mode (backend unreachable)";
                window.VowtrailUI.showToast(engineMsg);
            } finally {
                btn.disabled = false;
                btn.textContent = "Analyze Request →";
            }
        });

        // 3-Way filter pills
        document.querySelectorAll("[data-req-filter]").forEach((btn) => {
            btn.addEventListener("click", () => {
                document.querySelectorAll("[data-req-filter]").forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                state.reqFilter = btn.dataset.reqFilter;
                renderRequirements();
            });
        });

        // Requirement click -> highlight Phrase-to-Proof quote
        document.getElementById("requirements-list").addEventListener("click", (e) => {
            const card = e.target.closest("[data-req-id]");
            if (!card) return;
            state.selectedReqId = card.dataset.reqId;
            renderProofTranscript();
            renderRequirements();
        });

        document.getElementById("proof-transcript").addEventListener("click", (e) => {
            const span = e.target.closest("[data-quote-req]");
            if (!span) return;
            state.selectedReqId = span.dataset.quoteReq;
            renderProofTranscript();
            renderRequirements();
        });

        // Ripple node selection
        document.getElementById("ripple-canvas").addEventListener("click", (e) => {
            const node = e.target.closest("[data-ripple-id]");
            if (!node) return;
            state.selectedRippleId = node.dataset.rippleId;
            renderRipplesAndScenarios();
        });

        // Scenario option selection
        document.getElementById("scenarios-grid").addEventListener("click", async (e) => {
            const card = e.target.closest("[data-select-option]");
            if (!card || !state.project) return;
            const optionId = card.dataset.selectOption;
            state.project = await window.VowtrailAPI.analysis.selectScenario(
                state.project.id,
                state.selectedRippleId,
                optionId
            );
            renderAll();
            window.VowtrailUI.showToast("Scenario selected & clarity updated");
        });

        // Save question answer
        document.getElementById("questions-list").addEventListener("click", async (e) => {
            const btn = e.target.closest("[data-save-question]");
            if (!btn || !state.project) return;
            const qId = btn.dataset.saveQuestion;
            const input = document.querySelector(`[data-question-input="${qId}"]`);
            state.project = await window.VowtrailAPI.analysis.answerQuestion(
                state.project.id,
                qId,
                input ? input.value.trim() : ""
            );
            renderAll();
            window.VowtrailUI.showToast("Client answer saved");
        });

        document.getElementById("btn-copy-questions").addEventListener("click", async () => {
            if (!state.project || !(state.project.questions || []).length) return;
            const text = state.project.questions
                .map((q, i) => `${i + 1}. [${q.priority}] ${q.question} (${q.impactNote})`)
                .join("\n");
            await navigator.clipboard.writeText(text);
            window.VowtrailUI.showToast("Questions copied to clipboard");
        });

        // Brief save & checklist
        document.getElementById("btn-save-brief").addEventListener("click", async () => {
            if (!state.project) return;
            state.project = await window.VowtrailAPI.brief.save(state.project.id, {
                summary: document.getElementById("brief-summary").value.trim(),
                deadline: document.getElementById("brief-deadline").value.trim(),
                definitionOfDone: document.getElementById("brief-dod").value.trim()
            });
            renderAll();
            window.VowtrailUI.showToast("Brief saved");
        });

        document.getElementById("btn-add-deliverable").addEventListener("click", async () => {
            if (!state.project) return;
            const inp = document.getElementById("new-deliverable-input");
            const txt = inp.value.trim();
            if (!txt) return;
            const nextChecklist = [
                ...(state.project.brief.checklist || []),
                { id: `chk-${Date.now()}`, text: txt, done: false }
            ];
            inp.value = "";
            state.project = await window.VowtrailAPI.brief.save(state.project.id, {
                checklist: nextChecklist
            });
            renderAll();
        });

        document.getElementById("brief-checklist").addEventListener("change", async (e) => {
            const box = e.target.closest("[data-toggle-chk]");
            if (!box || !state.project) return;
            const id = box.dataset.toggleChk;
            const nextChecklist = state.project.brief.checklist.map((item) =>
                item.id === id ? { ...item, done: box.checked } : item
            );
            state.project = await window.VowtrailAPI.brief.save(state.project.id, {
                checklist: nextChecklist
            });
            renderBrief();
        });

        document.getElementById("brief-checklist").addEventListener("click", async (e) => {
            const rm = e.target.closest("[data-remove-chk]");
            if (!rm || !state.project) return;
            const id = rm.dataset.removeChk;
            const nextChecklist = state.project.brief.checklist.filter((item) => item.id !== id);
            state.project = await window.VowtrailAPI.brief.save(state.project.id, {
                checklist: nextChecklist
            });
            renderAll();
        });

        document.getElementById("btn-copy-brief").addEventListener("click", async () => {
            if (!state.project) return;
            await navigator.clipboard.writeText(buildMarkdownBrief(state.project));
            window.VowtrailUI.showToast("Markdown brief copied");
        });

        document.getElementById("btn-print-brief").addEventListener("click", () => {
            window.print();
        });

        document.getElementById("btn-approve-baseline").addEventListener("click", async () => {
            if (!state.project) return;
            try {
                state.project = await window.VowtrailAPI.brief.approveBaseline(state.project.id);
                renderAll();
                window.VowtrailUI.showToast("Scope baseline v1 approved & locked!");
            } catch (err) {
                window.VowtrailUI.showToast(err.message);
            }
        });

        document.getElementById("btn-goto-brief-from-scope").addEventListener("click", () => {
            switchTab("brief");
        });

        // Scope Change Monitor
        document.querySelectorAll("[data-scope-sample]").forEach((chip) => {
            chip.addEventListener("click", () => {
                const key = chip.dataset.scopeSample;
                if (SCOPE_SAMPLES[key]) {
                    document.getElementById("scope-change-input").value = SCOPE_SAMPLES[key];
                }
            });
        });

        document.getElementById("btn-check-scope").addEventListener("click", async () => {
            if (!state.project) {
                window.VowtrailUI.showToast("Analyze a base project request first");
                return;
            }
            if (!state.project.baselineLocked) {
                window.VowtrailUI.showToast("Approve & lock the baseline in Smart Brief first");
                return;
            }
            const msg = document.getElementById("scope-change-input").value.trim();
            if (!msg) return;

            const btn = document.getElementById("btn-check-scope");
            btn.disabled = true;
            btn.textContent = "Comparing vs Baseline...";
            try {
                const res = await window.VowtrailAPI.scope.compare(state.project.id, msg);
                state.project = res.project;
                state.focusedChangeId = res.changeRequest ? res.changeRequest.id : null;
                document.getElementById("scope-change-input").value = "";
                renderAll();
                window.VowtrailUI.showToast(
                    res.changeRequest && res.changeRequest.hasScopeChange
                        ? "Scope changes & impact analysis generated"
                        : "No scope change detected (baseline unchanged)"
                );
            } catch (err) {
                window.VowtrailUI.showToast(err.message);
            } finally {
                btn.disabled = !state.project || !state.project.baselineLocked;
                btn.textContent = "Compare Against Approved Baseline →";
            }
        });

        async function handleScopeItemInteraction(e) {
            if (!state.project) return;

            const decideBtn = e.target.closest("[data-decide-item]");
            if (decideBtn) {
                const decision = decideBtn.dataset.decideItem;
                const changeId = decideBtn.dataset.changeId;
                const itemId = decideBtn.dataset.itemId;
                decideBtn.disabled = true;
                try {
                    state.project = await window.VowtrailAPI.scope.decide(
                        state.project.id,
                        changeId,
                        itemId,
                        decision
                    );
                    state.focusedChangeId = changeId;
                    renderAll();
                    const toastMsg =
                        decision === "approve"
                            ? `Approved! Baseline updated to v${state.project.currentBaselineVersion}`
                            : decision === "reject"
                            ? "Change rejected (baseline unchanged)"
                            : "Marked as Clarification Requested (pending)";
                    window.VowtrailUI.showToast(toastMsg);
                } catch (err) {
                    window.VowtrailUI.showToast(err.message);
                }
                return;
            }

            const clarifyBtn = e.target.closest("[data-submit-clarify]");
            if (clarifyBtn) {
                const itemId = clarifyBtn.dataset.submitClarify;
                const changeId = clarifyBtn.dataset.changeId;
                const input = document.querySelector(`[data-clarify-input="${itemId}"]`);
                const val = input ? input.value.trim() : "";
                if (!val) {
                    window.VowtrailUI.showToast("Enter the client's clarification details first");
                    return;
                }
                try {
                    state.project = await window.VowtrailAPI.scope.clarify(
                        state.project.id,
                        changeId,
                        itemId,
                        val
                    );
                    state.focusedChangeId = changeId;
                    renderAll();
                    window.VowtrailUI.showToast("Clarification saved — ready for Approve or Reject");
                } catch (err) {
                    window.VowtrailUI.showToast(err.message);
                }
                return;
            }

            const focusBtn = e.target.closest("[data-focus-change]");
            if (focusBtn) {
                state.focusedChangeId = focusBtn.dataset.focusChange;
                renderScopeMonitor();
                document.getElementById("scope-latest-results").scrollIntoView({ behavior: "smooth", block: "nearest" });
            }
        }

        document.getElementById("scope-latest-results").addEventListener("click", handleScopeItemInteraction);
        document.getElementById("scope-alerts-list").addEventListener("click", handleScopeItemInteraction);
    });
})();
