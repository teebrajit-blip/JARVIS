"""Abstract base for all AERIS tools.

Every concrete tool must:
1. Declare ``action_type`` as a class-level ``ActionType`` string.
2. Implement ``execute()`` with its actual logic.

The base ``run()`` method handles the full Validator → PermissionManager →
AuditLog pipeline automatically.  Individual tools cannot skip it.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from ..security import PermissionManager


@dataclass
class ToolResult:
    """Unified return type for every tool invocation."""

    success: bool
    output: Any
    suspended: bool = False     # True when awaiting user confirmation
    blocked: bool = False       # True when validator/policy hard-blocked
    pending_id: str | None = None
    message: str = ""
    metadata: dict = field(default_factory=dict)

    @property
    def needs_confirmation(self) -> bool:
        return self.suspended and self.pending_id is not None


class BaseTool(ABC):
    """All AERIS tools inherit from this."""

    #: Subclasses must set this to one of the ActionType string values.
    action_type: str

    def __init__(self, permission_manager: PermissionManager) -> None:
        self._pm = permission_manager

    def run(
        self,
        target: str,
        reason: str = "Requested by user",
        **kwargs: object,
    ) -> ToolResult:
        """Public entry point.  Enforces security before calling execute()."""
        result = self._pm.evaluate(self.action_type, target, reason, **kwargs)

        if result.is_blocked:
            return ToolResult(
                success=False,
                output=None,
                blocked=True,
                message=f"🛑 Blocked: {result.block_reason}",
            )

        if result.needs_confirmation:
            assert result.pending_action is not None
            return ToolResult(
                success=False,
                output=None,
                suspended=True,
                pending_id=result.pending_action.id,
                message="Awaiting your confirmation.",
            )

        # disposition == "execute" — safe to proceed
        return self.execute(target, **kwargs)

    @abstractmethod
    def execute(self, target: str, **kwargs: object) -> ToolResult:
        """Implement the actual action.  Called only after security clears."""
