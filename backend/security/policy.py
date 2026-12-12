"""Action policy — the single source of truth for permission levels.

Gemini/AI requests tools. Tools are mapped here to a level.
The AI never sees or touches this mapping.
"""

from __future__ import annotations

from enum import Enum


class ActionLevel(int, Enum):
    """Three-tier permission hierarchy."""
    SAFE = 0        # Execute immediately, no user prompt
    CONFIRM = 1     # Pause and show yellow confirmation dialog
    RESTRICTED = 2  # Pause and show red danger confirmation dialog


class ActionType(str, Enum):
    """Every action AERIS can take, exhaustively listed."""

    # ── Level 0 — Safe ──────────────────────────────────────────────────────
    READ_FILE = "READ_FILE"
    OPEN_APP = "OPEN_APP"
    SEARCH_WEB = "SEARCH_WEB"
    SCREENSHOT = "SCREENSHOT"
    CALCULATE = "CALCULATE"

    # ── Level 1 — Confirm ───────────────────────────────────────────────────
    MODIFY_FILE = "MODIFY_FILE"
    MOVE_FILE = "MOVE_FILE"
    RENAME_FILE = "RENAME_FILE"
    INSTALL_APP = "INSTALL_APP"
    RUN_COMMAND = "RUN_COMMAND"
    SEND_MESSAGE = "SEND_MESSAGE"
    UPLOAD_FILE = "UPLOAD_FILE"
    DOWNLOAD_EXECUTE = "DOWNLOAD_EXECUTE"

    # ── Level 2 — Restricted ────────────────────────────────────────────────
    DELETE_FILE = "DELETE_FILE"
    DELETE_FOLDER = "DELETE_FOLDER"
    EMPTY_TRASH = "EMPTY_TRASH"
    SYSTEM_CHANGE = "SYSTEM_CHANGE"
    SECURITY_CHANGE = "SECURITY_CHANGE"
    CREDENTIAL_USE = "CREDENTIAL_USE"
    FINANCIAL_ACTION = "FINANCIAL_ACTION"
    PUBLIC_POST = "PUBLIC_POST"


# ── Policy table ─────────────────────────────────────────────────────────────
# This dict is the policy. Change levels here, not in AI prompts.

POLICY: dict[ActionType, ActionLevel] = {
    # Safe
    ActionType.READ_FILE:        ActionLevel.SAFE,
    ActionType.OPEN_APP:         ActionLevel.SAFE,
    ActionType.SEARCH_WEB:       ActionLevel.SAFE,
    ActionType.SCREENSHOT:       ActionLevel.SAFE,
    ActionType.CALCULATE:        ActionLevel.SAFE,

    # Confirm
    ActionType.MODIFY_FILE:      ActionLevel.CONFIRM,
    ActionType.MOVE_FILE:        ActionLevel.CONFIRM,
    ActionType.RENAME_FILE:      ActionLevel.CONFIRM,
    ActionType.INSTALL_APP:      ActionLevel.CONFIRM,
    ActionType.RUN_COMMAND:      ActionLevel.CONFIRM,
    ActionType.SEND_MESSAGE:     ActionLevel.CONFIRM,
    ActionType.UPLOAD_FILE:      ActionLevel.CONFIRM,
    ActionType.DOWNLOAD_EXECUTE: ActionLevel.CONFIRM,

    # Restricted
    ActionType.DELETE_FILE:      ActionLevel.RESTRICTED,
    ActionType.DELETE_FOLDER:    ActionLevel.RESTRICTED,
    ActionType.EMPTY_TRASH:      ActionLevel.RESTRICTED,
    ActionType.SYSTEM_CHANGE:    ActionLevel.RESTRICTED,
    ActionType.SECURITY_CHANGE:  ActionLevel.RESTRICTED,
    ActionType.CREDENTIAL_USE:   ActionLevel.RESTRICTED,
    ActionType.FINANCIAL_ACTION: ActionLevel.RESTRICTED,
    ActionType.PUBLIC_POST:      ActionLevel.RESTRICTED,
}


def get_level(action_type: str) -> ActionLevel:
    """Return the permission level for a given action type string.

    Defaults to RESTRICTED for unknown/future action types so that
    unrecognised actions are never silently allowed.
    """
    try:
        return POLICY[ActionType(action_type)]
    except (ValueError, KeyError):
        return ActionLevel.RESTRICTED


# Human-readable labels used in the UI
LEVEL_LABELS: dict[ActionLevel, str] = {
    ActionLevel.SAFE:       "Safe",
    ActionLevel.CONFIRM:    "Confirmation required",
    ActionLevel.RESTRICTED: "Dangerous — explicit confirmation required",
}
