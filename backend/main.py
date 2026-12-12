"""AERIS v0.2 HTTP application."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .core import get_provider
from .security import AuditLog, ConfirmationStore, PermissionManager, Validator

load_dotenv()

ROOT = Path(__file__).resolve().parent.parent
app = FastAPI(title="AERIS", version="0.2.0")

# ── Security singletons (module-level; shared across all requests) ─────────────
_audit = AuditLog()
_store = ConfirmationStore()
_validator = Validator()
_pm = PermissionManager(store=_store, audit=_audit, validator=_validator)


# ── Request / Response models ──────────────────────────────────────────────────

class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    history: list[dict[str, str]] = Field(default_factory=list, max_length=20)


class PendingActionInfo(BaseModel):
    """Serialisable subset of a PendingAction, safe to send to the browser."""
    id: str
    action_type: str
    target: str
    reason: str
    level: str  # "SAFE" | "CONFIRM" | "RESTRICTED"


class ChatResponse(BaseModel):
    reply: str
    mode: str
    pending_action: PendingActionInfo | None = None


class ConfirmRequest(BaseModel):
    pending_id: str
    decision: Literal["allow", "deny"]


class ConfirmResponse(BaseModel):
    status: str   # "allowed" | "denied"
    message: str
    output: str


class CancelResponse(BaseModel):
    cancelled: int
    message: str


# ── Endpoints ──────────────────────────────────────────────────────────────────

@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "aeris"}


@app.post("/api/chat", response_model=ChatResponse)
def chat(payload: ChatRequest) -> ChatResponse:
    """Send a message to AERIS.  If the reply triggers a tool action that
    requires confirmation, ``pending_action`` is populated in the response
    and the frontend renders the confirmation dialog."""
    try:
        provider = get_provider()
        reply, pending_action = provider.generate(payload.message.strip(), payload.history, _pm)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    mode = "connected" if provider.__class__.__name__ != "DemoProvider" else "demo"
    return ChatResponse(reply=reply, mode=mode, pending_action=pending_action)


@app.post("/api/confirm", response_model=ConfirmResponse)
def confirm(payload: ConfirmRequest) -> ConfirmResponse:
    """Resolve a pending action.

    The browser sends this when the user clicks Allow or Cancel in the
    confirmation dialog.
    """
    action = _store.get(payload.pending_id)
    if action is None:
        raise HTTPException(status_code=404, detail="Pending action not found.")
    if action.status != "pending":
        raise HTTPException(
            status_code=409,
            detail=f"Action already resolved: {action.status}",
        )

    resolved = _store.resolve(payload.pending_id, payload.decision)
    if resolved is None:
        raise HTTPException(status_code=409, detail="Action could not be resolved.")

    if payload.decision == "allow":
        # Execute the tool
        from .tools.registry import TOOL_REGISTRY
        ToolClass = TOOL_REGISTRY.get(resolved.action_type)
        if not ToolClass:
            raise HTTPException(status_code=500, detail="Tool class not found in registry.")
            
        tool = ToolClass(_pm)
        # Call execute() directly to bypass the security validation (it was already validated)
        result = tool.execute(resolved.target, **resolved.metadata)
        
        _audit.record(
            action_type=resolved.action_type,
            target=resolved.target,
            level=resolved.level,
            decision=resolved.status,
            reason="Allowed and executed by user."
        )
        
        return ConfirmResponse(
            status="allowed",
            message=f"✅ Approved. {resolved.action_type} on '{resolved.target}' executed.",
            output=str(result.output) if result.success else f"Error: {result.message}"
        )

    # Denied
    _audit.record(
        action_type=resolved.action_type,
        target=resolved.target,
        level=resolved.level,
        decision=resolved.status,
        reason="Cancelled by user.",
    )
    return ConfirmResponse(
        status="denied",
        message=f"❌ Cancelled. {resolved.action_type} on '{resolved.target}' was not executed.",
        output="User denied the action."
    )


@app.post("/api/cancel", response_model=CancelResponse)
def cancel_all() -> CancelResponse:
    """Cancel every currently-pending action (STOP AERIS)."""
    count = _store.cancel_all_pending()
    if count > 0:
        _audit.record(
            action_type="CANCEL_ALL",
            target="*",
            level="N/A",
            decision="cancelled",
            reason="User issued STOP AERIS.",
        )
    return CancelResponse(
        cancelled=count,
        message=f"⏹ Stopped. {count} pending action(s) cancelled.",
    )


@app.get("/api/activity")
def activity(limit: int = 50) -> list[dict]:
    """Return recent audit log entries for the Activity tab.

    Newest entries first; default limit 50.
    """
    return _audit.recent(n=min(limit, 200))


# ── Static frontend ────────────────────────────────────────────────────────────
app.mount("/", StaticFiles(directory=ROOT / "frontend", html=True), name="frontend")
