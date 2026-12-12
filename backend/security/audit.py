"""Append-only audit log stored as newline-delimited JSON.

Every action AERIS evaluates — safe, pending, blocked, allowed, denied —
is recorded here. The Activity tab reads this log for display.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

# Log file lives outside source so it is not accidentally deleted
LOG_PATH = Path(__file__).resolve().parent.parent.parent / "logs" / "audit.jsonl"

# Human-readable decision labels shown in the Activity tab
_DECISION_LABELS = {
    "auto_allowed": "Auto-executed",
    "pending":      "Awaiting confirmation",
    "allowed":      "Approved by user",
    "denied":       "Cancelled by user",
    "blocked":      "Blocked by AERIS",
    "cancelled":    "Stopped by user",
}

# Level → emoji prefix for the Activity tab
_LEVEL_ICONS = {
    "SAFE":       "🟢",
    "CONFIRM":    "🟡",
    "RESTRICTED": "🔴",
    "BLOCKED":    "🛑",
    "N/A":        "⏹",
}


class AuditLog:
    """Write-once log that records every security decision AERIS makes."""

    def __init__(self, log_path: Path = LOG_PATH) -> None:
        self.log_path = log_path
        self.log_path.parent.mkdir(parents=True, exist_ok=True)

    def record(
        self,
        *,
        action_type: str,
        target: str,
        level: str,
        decision: str,
        reason: str,
    ) -> None:
        """Append one audit record to the log file."""
        entry = {
            "ts":       datetime.now(timezone.utc).isoformat(),
            "action":   action_type,
            "target":   target,
            "level":    level,
            "decision": decision,
            "reason":   reason,
            # Convenience fields for the Activity UI
            "level_icon":      _LEVEL_ICONS.get(level, "⚪"),
            "decision_label":  _DECISION_LABELS.get(decision, decision),
        }
        with self.log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry) + "\n")

    def recent(self, n: int = 50) -> list[dict]:
        """Return up to *n* most-recent audit entries, newest first."""
        if not self.log_path.exists():
            return []
        lines = self.log_path.read_text(encoding="utf-8").strip().splitlines()
        entries: list[dict] = []
        for line in lines[-n:]:
            try:
                entries.append(json.loads(line))
            except json.JSONDecodeError:
                pass
        return list(reversed(entries))

    def clear(self) -> None:
        """Truncate the log. Intended for tests only."""
        if self.log_path.exists():
            self.log_path.write_text("", encoding="utf-8")
