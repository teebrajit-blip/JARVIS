# JARVIS

This repository contains the JARVIS desktop application in [`jervis/`](jervis/README.md) and a Python assistant at the repository root (AERIS v0.1).

The Python app includes a FastAPI backend, a focused web chat interface, and a provider boundary that can run locally or connect to an OpenAI-compatible API.

## Run locally

Windows PowerShell:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
python -m uvicorn backend.main:app --reload
```

Open http://127.0.0.1:8000.

Without `AERIS_API_KEY`, AERIS uses local demo mode. To connect an OpenAI-compatible provider, set `AERIS_API_KEY` in `.env`; `AERIS_MODEL` and `AERIS_BASE_URL` are configurable too.

## Test

```powershell
python -m pytest
```

## Current boundary

- `backend/main.py` owns the HTTP API.
- `backend/core.py` owns the provider abstraction.
- `frontend/` is a dependency-free first interface.
- The next natural slice is persistent conversation memory behind the existing chat endpoint.
