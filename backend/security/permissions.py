"""Permission Manager — the gatekeeper between AI intent and execution.

Every tool call MUST pass through PermissionManager.evaluate() before
anything happens.  The flow is:

    Tool call
        │
        ▼
    Validator          (input sanity, path safety, command guards)
        │
      FAIL ──────────► block  → AuditLog → return BLOCKED result
        │
      PASS
        │
        ▼
    Policy lookup      (action_type → SAFE / CONFIRM / RESTRICTED)
        │
      SAFE ───────────► AuditLog("auto_allowed") → return EXECUTE result
        │
   CONFIRM / RESTRICTED
        │
        ▼
    ConfirmationStore  (create pending record in SQLite)
        │
        ▼
    AuditLog("pending") → return SUSPENDED result (with pending_id)

The AI / Gemini has no access to this module — it only calls tool stubs.
It cannot override disposition decisions.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from .audit import AuditLog
from .confirmation import ConfirmationStore, PendingAction
from .policy import ActionLevel, get_level
from .validator import Validator


@dataclass
class EvaluationResult:
    """What the Permission Manager decided for a requested action."""

    disposition: Literal["execute", "suspend", "block"]
    level: ActionLevel
    pending_action: PendingAction | None = None
    block_reason: str = ""
    metadata: dict = field(default_factory=dict)

    @property
    def is_safe(self) -> bool:
        return self.disposition == "execute"

    @property
    def needs_confirmation(self) -> bool:
        return self.disposition == "suspend"

    @property
    def is_blocked(self) -> bool:
        return self.disposition == "block"


class PermissionManager:
    """Evaluates actions against policy.  All three dependencies are injected
    so they can be swapped/mocked in tests."""

    def __init__(
        self,
        store: ConfirmationStore,
        audit: AuditLog,
        validator: Validator,
    ) -> None:
        self._store = store
        self._audit = audit
        self._validator = validator

    def evaluate(
        self,
        action_type: str,
        target: str,
        reason: str = "Requested by user",
        **metadata: object,
    ) -> EvaluationResult:
        """Gate an action.  Returns an EvaluationResult — never raises."""

        # ── Step 1: Validate inputs ──────────────────────────────────────────
        validation = self._validator.validate(action_type, target, **metadata)
        if not validation.valid:
            self._audit.record(
                action_type=action_type,
                target=target,
                level="BLOCKED",
                decision="blocked",
                reason=validation.reason,
            )
            return EvaluationResult(
                disposition="block",
                level=ActionLevel.RESTRICTED,
                block_reason=validation.reason,
            )

        # ── Step 2: Look up policy level ────────────────────────────────────
        level = get_level(action_type)

        # ── Step 3a: Safe — execute immediately ─────────────────────────────
        if level == ActionLevel.SAFE:
            self._audit.record(
                action_type=action_type,
                target=target,
                level=level.name,
                decision="auto_allowed",
                reason="Safe action — no confirmation required.",
            )
            return EvaluationResult(disposition="execute", level=level)

        # ── Step 3b: CONFIRM / RESTRICTED — suspend and wait for user ───────
        pending = self._store.store(
            action_type=action_type,
            target=target,
            reason=reason,
            level=level.name,
            metadata=dict(metadata),
        )
        self._audit.record(
            action_type=action_type,
            target=target,
            level=level.name,
            decision="pending",
            reason=f"Awaiting user confirmation (id={pending.id}).",
        )
        return EvaluationResult(
            disposition="suspend",
            level=level,
            pending_action=pending,
        )
