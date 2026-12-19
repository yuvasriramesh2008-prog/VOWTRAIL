/**
 * VOWTRAIL Dashboard Controller
 */

(function () {
    "use strict";

    let allProjects = [];
    let currentFilter = "all";
    let searchQuery = "";

    function countByStatus(project, status) {
        return (project.requirements || []).filter((r) => r.status === status).length;
    }

    function openGapsCount(project) {
        const unresolvedRipples = (project.ripples || []).filter((r) => !r.selectedOptionId).length;
        const unansweredQs = (project.questions || []).filter((q) => !(q.answer || "").trim()).length;
        return unresolvedRipples + unansweredQs;
    }

    function renderStats(projects) {
        const total = projects.length;
        const avgClarity = total
            ? Math.round(projects.reduce((acc, p) => acc + (p.clarityScore || 0), 0) / total)
            : 0;
        const gaps = projects.reduce((acc, p) => acc + openGapsCount(p), 0);
        const locked = projects.filter((p) => p.baselineLocked).length;

        document.getElementById("stat-total").textContent = total;
        document.getElementById("stat-clarity").textContent = `${avgClarity}%`;
        document.getElementById("stat-gaps").textContent = gaps;
        document.getElementById("stat-locked").textContent = locked;
    }

    function escapeHtml(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function renderProjects() {
        const container = document.getElementById("projects-container");
        const filtered = allProjects.filter((p) => {
            if (currentFilter === "locked" && !p.baselineLocked) return false;
            if (currentFilter === "clarifying" && p.baselineLocked) return false;
            if (searchQuery) {
                const hay = `${p.title} ${p.clientName} ${p.rawRequest}`.toLowerCase();
                if (!hay.includes(searchQuery)) return false;
            }
            return true;
        });

        if (filtered.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="grid-column: 1 / -1;">
                    <h3 style="color:#12372a;margin-bottom:8px;">No matching projects found</h3>
                    <p style="margin-bottom:18px;">Paste a vague client request to start a new Phrase-to-Proof analysis.</p>
                    <a href="workspace.html" class="btn btn-primary">+ Analyze New Request</a>
                </div>
            `;
            return;
        }

        container.innerHTML = filtered
            .map((p) => {
                const confirmed = countByStatus(p, "confirmed");
                const unclear = countByStatus(p, "unclear");
                const missing = countByStatus(p, "missing");
                const scopeAlerts = (p.scopeChanges || []).filter((c) => c.hasScopeChange !== false).length;
                const baselineVer = (p.currentBaseline && p.currentBaseline.versionNumber) || p.currentBaselineVersion || 1;

                return `
                    <article class="project-card">
                        <div>
                            <div class="project-card-top">
                                <div>
                                    <span class="card-label">PROJECT BRIEF</span>
                                    <h3>${escapeHtml(p.title)}</h3>
                                    <div class="project-client">Client: ${escapeHtml(p.clientName)}</div>
                                </div>
                                ${
                                    p.baselineLocked
                                        ? `<span class="badge badge-locked">Locked v${baselineVer}</span>`
                                        : `<span class="badge badge-unclear">Clarifying</span>`
                                }
                            </div>

                            <p class="project-excerpt" style="margin-top:14px;">
                                "${escapeHtml((p.rawRequest || "").slice(0, 130))}${(p.rawRequest || "").length > 130 ? "..." : ""}"
                            </p>

                            <div class="tri-counts" style="margin-top:14px;">
                                <span class="badge badge-confirmed">✓ ${confirmed} Confirmed</span>
                                <span class="badge badge-unclear">! ${unclear} Unclear</span>
                                <span class="badge badge-missing">✕ ${missing} Missing</span>
                                ${
                                    scopeAlerts > 0
                                        ? `<span class="badge badge-missing">↻ ${scopeAlerts} Scope Alert</span>`
                                        : ""
                                }
                            </div>
                        </div>

                        <div>
                            <div class="progress-heading" style="margin-bottom:8px;">
                                <span>Requirement Clarity</span>
                                <strong>${p.clarityScore || 0}%</strong>
                            </div>
                            <div class="progress-bar" style="margin-bottom:16px;">
                                <div class="progress-fill" style="width:${p.clarityScore || 0}%;"></div>
                            </div>

                            <div class="project-actions">
                                <a href="workspace.html?id=${encodeURIComponent(p.id)}" class="btn btn-soft btn-sm">
                                    Open Workspace →
                                </a>
                                <button type="button" class="btn btn-danger-outline btn-sm" data-delete-project="${escapeHtml(p.id)}">
                                    Delete
                                </button>
                            </div>
                        </div>
                    </article>
                `;
            })
            .join("");
    }

    async function loadDashboard() {
        const container = document.getElementById("projects-container");
        try {
            allProjects = await window.VowtrailAPI.projects.list();
            renderStats(allProjects);
            renderProjects();
        } catch (err) {
            container.innerHTML = `
                <div class="empty-state" style="grid-column: 1 / -1;">
                    <h3 style="color:#dc2626;margin-bottom:8px;">Failed to load projects</h3>
                    <p style="margin-bottom:14px;">${escapeHtml(err.message)}</p>
                    <button type="button" class="btn btn-secondary" data-open-api-modal>Check Backend Config</button>
                </div>
            `;
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        loadDashboard();

        document.getElementById("project-search").addEventListener("input", (e) => {
            searchQuery = e.target.value.trim().toLowerCase();
            renderProjects();
        });

        document.querySelectorAll("[data-filter]").forEach((btn) => {
            btn.addEventListener("click", () => {
                document.querySelectorAll("[data-filter]").forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                currentFilter = btn.dataset.filter;
                renderProjects();
            });
        });

        document.getElementById("projects-container").addEventListener("click", async (e) => {
            const delBtn = e.target.closest("[data-delete-project]");
            if (!delBtn) return;
            const id = delBtn.dataset.deleteProject;
            await window.VowtrailAPI.projects.remove(id);
            window.VowtrailUI.showToast("Project removed");
            loadDashboard();
        });

        window.addEventListener("vowtrail:config-changed", loadDashboard);
    });
})();
