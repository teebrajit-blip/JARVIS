"""SQLite-backed store for pending confirmation actions.

Pending actions survive server restarts — if AERIS proposes an action,
restarts, and comes back, the confirmation request is still resolvable.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

# Database lives in project root/data/ so it is outside source control
DB_PATH = Path(__file__).resolve().parent.parent.parent / "data" / "aeris.db"


@dataclass
class PendingAction:
    """One suspended action awaiting user approval."""

    id: str
    action_type: str
    target: str
    reason: str
    level: str
    created_at: str
    status: Literal["pending", "allowed", "denied"]
    metadata: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "action_type": self.action_type,
            "target": self.target,
            "reason": self.reason,
            "level": self.level,
            "created_at": self.created_at,
            "status": self.status,
            "metadata": self.metadata,
        }


class ConfirmationStore:
    """Persist and manage pending actions using SQLite.

    Thread-safety: ``check_same_thread=False`` + WAL mode for FastAPI's
    threaded Uvicorn workers.
    """

    def __init__(self, db_path: Path = DB_PATH) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    # ── Private helpers ───────────────────────────────────────────────────────

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS pending_actions (
                    id          TEXT PRIMARY KEY,
                    action_type TEXT NOT NULL,
                    target      TEXT NOT NULL,
                    reason      TEXT NOT NULL,
                    level       TEXT NOT NULL,
                    created_at  TEXT NOT NULL,
                    status      TEXT NOT NULL DEFAULT 'pending',
                    metadata    TEXT NOT NULL DEFAULT '{}'
                )
                """
            )
            conn.commit()

    @staticmethod
    def _row_to_action(row: sqlite3.Row) -> PendingAction:
        return PendingAction(
            id=row["id"],
            action_type=row["action_type"],
            target=row["target"],
            reason=row["reason"],
            level=row["level"],
            created_at=row["created_at"],
            status=row["status"],
            metadata=json.loads(row["metadata"]),
        )

    # ── Public API ────────────────────────────────────────────────────────────

    def store(
        self,
        action_type: str,
        target: str,
        reason: str,
        level: str,
        metadata: dict | None = None,
    ) -> PendingAction:
        """Create and persist a new pending action. Returns the new record."""
        action_id = str(uuid.uuid4())
        created_at = datetime.now(timezone.utc).isoformat()
        metadata = metadata or {}

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO pending_actions
                    (id, action_type, target, reason, level, created_at, status, metadata)
                VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
                """,
                (action_id, action_type, target, reason, level,
                 created_at, json.dumps(metadata)),
            )
            conn.commit()

        return PendingAction(
            id=action_id,
            action_type=action_type,
            target=target,
            reason=reason,
            level=level,
            created_at=created_at,
            status="pending",
            metadata=metadata,
        )

    def resolve(
        self,
        action_id: str,
        decision: Literal["allow", "deny"],
    ) -> PendingAction | None:
        """Set status to 'allowed' or 'denied'. Returns None if not found or
        already resolved."""
        new_status = "allowed" if decision == "allow" else "denied"
        with self._connect() as conn:
            cursor = conn.execute(
                "UPDATE pending_actions SET status = ? WHERE id = ? AND status = 'pending'",
                (new_status, action_id),
            )
            conn.commit()
            if cursor.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM pending_actions WHERE id = ?", (action_id,)
            ).fetchone()
        return self._row_to_action(row) if row else None

    def get(self, action_id: str) -> PendingAction | None:
        """Fetch a pending action by ID regardless of status."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM pending_actions WHERE id = ?", (action_id,)
            ).fetchone()
        return self._row_to_action(row) if row else None

    def cancel_all_pending(self) -> int:
        """Deny every action currently in 'pending' state. Returns count cancelled."""
        with self._connect() as conn:
            cursor = conn.execute(
                "UPDATE pending_actions SET status = 'denied' WHERE status = 'pending'"
            )
            conn.commit()
            return cursor.rowcount

    def list_pending(self) -> list[PendingAction]:
        """Return all currently pending actions ordered by creation time."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM pending_actions WHERE status = 'pending' ORDER BY created_at"
            ).fetchall()
        return [self._row_to_action(r) for r in rows]
