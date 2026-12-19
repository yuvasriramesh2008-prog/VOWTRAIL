/**
 * VOWTRAIL Shared UI Utilities & Backend Config Modal
 */

(function () {
    "use strict";

    function ensureToastElement() {
        let el = document.getElementById("vowtrail-toast");
        if (!el) {
            el = document.createElement("div");
            el.id = "vowtrail-toast";
            el.className = "toast-box";
            document.body.appendChild(el);
        }
        return el;
    }

    function showToast(message) {
        const el = ensureToastElement();
        el.textContent = message;
        el.classList.add("show");
        clearTimeout(el._timer);
        el._timer = setTimeout(() => {
            el.classList.remove("show");
        }, 2800);
    }

    function updateApiIndicators() {
        if (!window.VowtrailAPI) return;
        const cfg = window.VowtrailAPI.getConfig();
        document.querySelectorAll("[data-api-status-label]").forEach((el) => {
            el.textContent = cfg.USE_LIVE_BACKEND ? "Live API" : "Demo Mode";
        });
        document.querySelectorAll("[data-api-dot]").forEach((dot) => {
            dot.classList.toggle("live", Boolean(cfg.USE_LIVE_BACKEND));
        });
    }

    function updateAuthNav() {
        if (!window.VowtrailAPI) return;
        const user = window.VowtrailAPI.auth.getSession();
        const loginLink = document.querySelector("[data-auth-link]");
        if (loginLink && user) {
            loginLink.textContent = user.name || "Account";
            loginLink.title = `Signed in as ${user.email}`;
        }
    }

    function injectApiConfigModal() {
        if (document.getElementById("api-config-modal") || !window.VowtrailAPI) return;

        const cfg = window.VowtrailAPI.getConfig();
        const modal = document.createElement("div");
        modal.id = "api-config-modal";
        modal.className = "modal-backdrop";
        modal.innerHTML = `
            <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="api-modal-title">
                <div class="modal-head">
                    <div>
                        <span class="card-label">BACKEND CONNECTION</span>
                        <h3 id="api-modal-title" style="margin-top:4px;color:#12372a;">Connect FastAPI Backend</h3>
                    </div>
                    <button type="button" class="modal-close" data-close-api-modal aria-label="Close">&times;</button>
                </div>

                <p style="font-size:13px;color:#64746c;line-height:1.6;margin-bottom:16px;">
                    Use <strong>Demo Mode</strong> while the backend is in progress, or switch to <strong>Live Backend</strong> once your teammates start the FastAPI server.
                </p>

                <div class="form-group">
                    <label for="api-base-url">Backend Base URL</label>
                    <input id="api-base-url" type="url" class="form-control" value="${cfg.BASE_URL}" placeholder="http://127.0.0.1:8000" />
                </div>

                <div class="form-group">
                    <label for="api-analysis-mode">Analysis Engine</label>
                    <select id="api-analysis-mode" class="form-control">
                        <option value="auto" ${cfg.ANALYSIS_MODE === "auto" ? "selected" : ""}>Auto (Gemini AI → Rule-Based fallback)</option>
                        <option value="ai" ${cfg.ANALYSIS_MODE === "ai" ? "selected" : ""}>Gemini AI (/analyze-ai)</option>
                        <option value="rule" ${cfg.ANALYSIS_MODE === "rule" ? "selected" : ""}>Rule-Based (/analyze)</option>
                    </select>
                </div>

                <div class="form-group" style="display:flex;align-items:center;gap:10px;">
                    <input id="api-use-live" type="checkbox" ${cfg.USE_LIVE_BACKEND ? "checked" : ""} />
                    <label for="api-use-live" style="margin:0;cursor:pointer;">Use Live FastAPI Backend (instead of offline demo mode)</label>
                </div>

                <div id="api-test-status" style="font-size:12px;margin-bottom:16px;color:#64746c;"></div>

                <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;">
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-test-api">Test Connection</button>
                    <button type="button" class="btn btn-primary btn-sm" id="btn-save-api">Save Settings</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const closeModal = () => modal.classList.remove("open");
        modal.addEventListener("click", (e) => {
            if (e.target === modal) closeModal();
        });
        modal.querySelector("[data-close-api-modal]").addEventListener("click", closeModal);

        modal.querySelector("#btn-test-api").addEventListener("click", async () => {
            const statusEl = modal.querySelector("#api-test-status");
            const baseUrl = modal.querySelector("#api-base-url").value.trim();
            window.VowtrailAPI.setConfig({ BASE_URL: baseUrl });
            statusEl.style.color = "#64746c";
            statusEl.textContent = "Testing connection...";
            try {
                const res = await window.VowtrailAPI.testConnection();
                statusEl.style.color = "#16a36a";
                statusEl.textContent = `Connected! Server says: "${res.message || "OK"}"`;
            } catch (err) {
                statusEl.style.color = "#dc2626";
                statusEl.textContent = `Could not reach ${baseUrl}/ (${err.message}). Start uvicorn or switch to Demo Mode.`;
            }
        });

        modal.querySelector("#btn-save-api").addEventListener("click", () => {
            const baseUrl = modal.querySelector("#api-base-url").value.trim() || "http://127.0.0.1:8000";
            const analysisMode = modal.querySelector("#api-analysis-mode").value || "auto";
            const useLive = modal.querySelector("#api-use-live").checked;
            window.VowtrailAPI.setConfig({
                BASE_URL: baseUrl,
                API_PREFIX: "",
                ANALYSIS_MODE: analysisMode,
                USE_LIVE_BACKEND: useLive
            });
            updateApiIndicators();
            closeModal();
            showToast(useLive ? `Connected to Live API (${baseUrl})` : "Switched to Demo Mode");
        });
    }

    document.addEventListener("DOMContentLoaded", () => {
        injectApiConfigModal();
        updateApiIndicators();
        updateAuthNav();

        document.addEventListener("click", (e) => {
            const opener = e.target.closest("[data-open-api-modal]");
            if (opener) {
                const modal = document.getElementById("api-config-modal");
                if (modal) modal.classList.add("open");
            }
        });

        window.addEventListener("vowtrail:config-changed", updateApiIndicators);
    });

    window.VowtrailUI = {
        showToast
    };
})();
