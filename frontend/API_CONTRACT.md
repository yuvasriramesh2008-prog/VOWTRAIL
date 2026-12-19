# VOWTRAIL Frontend ↔ Backend Integration Guide

The frontend in `frontend/` is wired directly to the FastAPI backend in `backend/vowtrail-main/main.py`.

---

## 1. Running the Connected App

Start the FastAPI backend (it also serves the frontend at `/app`):

```bash
cd backend/vowtrail-main
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Then open:
- **Frontend UI**: `http://127.0.0.1:8000/app/index.html` (or open `frontend/index.html` via any local static server — CORS is enabled for `*`)
- **FastAPI Docs**: `http://127.0.0.1:8000/docs`

> For Gemini AI analysis (`POST /analyze-ai` using `gemini-3.5-flash-lite`), install optional AI packages and add `GEMINI_API_KEY` to `backend/vowtrail-main/.env`:
> ```bash
> pip install -r backend/vowtrail-main/requirements.txt
> ```
> When `GEMINI_API_KEY` is not set, **Auto** mode automatically falls back to the backend's rule-based `POST /analyze` endpoint.

---

## 2. Connected Endpoints (`backend/vowtrail-main/main.py`)

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/` | Server health check (`{"message": "VowTrail API is running"}`) |
| `POST` | `/analyze` | Rule-based Phrase-to-Proof requirement analysis (`{"text": "..."}`) |
| `POST` | `/analyze-ai` | Gemini AI (`gemini-3.5-flash-lite`) requirement analysis (`{"text": "..."}`) |
| `POST` | `/scenarios` | Generates 3 scope options (`pages`, `features`, `deadline`) |
| `POST` | `/briefs` | Saves project brief to SQLite (`briefs.db`) |
| `GET` | `/briefs` | Lists saved project briefs from SQLite (`briefs.db`) |
| `GET` | `/projects` | Lists persisted projects with active baselines and scope change history |
| `GET` | `/projects/{project_id}` | Fetches a single project with baseline versions and scope history |
| `POST` | `/projects/sync` | Persists draft project edits in SQLite while protecting locked baselines |
| `DELETE` | `/projects/{project_id}` | Removes a project and its baseline/scope records |
| `POST` | `/baselines/approve` | Locks and saves an immutable approved baseline version (`v1`) |
| `GET` | `/projects/{project_id}/baselines` | Lists all baseline versions (`v1`, `v2`, ...) for a project |
| `POST` | `/scope/compare` | Compares a new client message against the active approved baseline (Added/Modified/Removed/Unchanged + 5-dimension Impact Analysis) |
| `POST` | `/scope/decision` | Applies `approve`, `reject`, or `request_clarification` to a detected change item (only `approve` creates `vN+1`) |
| `POST` | `/scope/clarify` | Records additional client clarification info on a pending item |
| `GET` | `/scope/history/{project_id}` | Returns full SQLite scope change audit history and baseline snapshots |
| `GET` | `/app/*` | Serves the `frontend/` UI directly from FastAPI |
