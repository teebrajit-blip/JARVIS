"""Tests for the AERIS security layer.

Covers: policy, validator, permission manager, confirmation store,
audit log, and API endpoints.
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.security import (
    ActionLevel,
    ActionType,
    AuditLog,
    ConfirmationStore,
    EvaluationResult,
    PermissionManager,
    Validator,
    get_level,
)


# ── Fixtures ──────────────────────────────────────────────────────────────────

@pytest.fixture()
def tmp_db(tmp_path: Path) -> Path:
    return tmp_path / "test.db"


@pytest.fixture()
def tmp_log(tmp_path: Path) -> Path:
    return tmp_path / "test_audit.jsonl"


@pytest.fixture()
def store(tmp_db: Path) -> ConfirmationStore:
    return ConfirmationStore(db_path=tmp_db)


@pytest.fixture()
def audit(tmp_log: Path) -> AuditLog:
    return AuditLog(log_path=tmp_log)


@pytest.fixture()
def validator() -> Validator:
    return Validator()


@pytest.fixture()
def pm(store: ConfirmationStore, audit: AuditLog, validator: Validator) -> PermissionManager:
    return PermissionManager(store=store, audit=audit, validator=validator)


@pytest.fixture()
def client() -> TestClient:
    return TestClient(app)


# ── Policy tests ──────────────────────────────────────────────────────────────

class TestPolicy:
    def test_safe_actions_have_safe_level(self) -> None:
        for action in (ActionType.READ_FILE, ActionType.OPEN_APP,
                       ActionType.SEARCH_WEB, ActionType.SCREENSHOT):
            assert get_level(action) == ActionLevel.SAFE

    def test_confirm_actions_have_confirm_level(self) -> None:
        for action in (ActionType.MODIFY_FILE, ActionType.RUN_COMMAND,
                       ActionType.SEND_MESSAGE, ActionType.INSTALL_APP):
            assert get_level(action) == ActionLevel.CONFIRM

    def test_restricted_actions_have_restricted_level(self) -> None:
        for action in (ActionType.DELETE_FILE, ActionType.DELETE_FOLDER,
                       ActionType.EMPTY_TRASH, ActionType.CREDENTIAL_USE,
                       ActionType.FINANCIAL_ACTION):
            assert get_level(action) == ActionLevel.RESTRICTED

    def test_unknown_action_defaults_to_restricted(self) -> None:
        assert get_level("TOTALLY_UNKNOWN_ACTION") == ActionLevel.RESTRICTED


# ── Validator tests ───────────────────────────────────────────────────────────

class TestValidator:
    def test_valid_read_file_passes(self, validator: Validator) -> None:
        result = validator.validate(ActionType.READ_FILE, "documents/notes.txt")
        assert result.valid

    def test_path_traversal_blocked(self, validator: Validator) -> None:
        result = validator.validate(ActionType.READ_FILE, "../../../etc/passwd")
        assert not result.valid
        assert "traversal" in result.reason.lower()

    def test_blocked_extension_on_download(self, validator: Validator) -> None:
        result = validator.validate(ActionType.DOWNLOAD_EXECUTE, "setup.exe")
        assert not result.valid
        assert ".exe" in result.reason

    def test_safe_extension_on_download_passes(self, validator: Validator) -> None:
        result = validator.validate(ActionType.DOWNLOAD_EXECUTE, "report.pdf")
        assert result.valid

    def test_dangerous_rm_rf_blocked(self, validator: Validator) -> None:
        result = validator.validate(ActionType.RUN_COMMAND, "rm -rf /home/user")
        assert not result.valid

    def test_dangerous_format_blocked(self, validator: Validator) -> None:
        result = validator.validate(ActionType.RUN_COMMAND, "format C:")
        assert not result.valid

    def test_safe_command_passes(self, validator: Validator) -> None:
        result = validator.validate(ActionType.RUN_COMMAND, "python --version")
        assert result.valid

    def test_empty_target_blocked_for_file_action(self, validator: Validator) -> None:
        result = validator.validate(ActionType.MODIFY_FILE, "")
        assert not result.valid


# ── PermissionManager tests ───────────────────────────────────────────────────

class TestPermissionManager:
    def test_safe_action_executes_immediately(self, pm: PermissionManager) -> None:
        result = pm.evaluate(ActionType.READ_FILE, "notes.txt", "Reading notes")
        assert result.disposition == "execute"
        assert result.is_safe
        assert result.pending_action is None

    def test_confirm_action_returns_suspended(self, pm: PermissionManager) -> None:
        result = pm.evaluate(ActionType.MODIFY_FILE, "main.py", "Fix the bug")
        assert result.disposition == "suspend"
        assert result.needs_confirmation
        assert result.pending_action is not None
        assert result.level == ActionLevel.CONFIRM

    def test_restricted_action_returns_suspended(self, pm: PermissionManager) -> None:
        result = pm.evaluate(ActionType.DELETE_FILE, "old_notes.pdf", "Cleanup")
        assert result.disposition == "suspend"
        assert result.pending_action is not None
        assert result.level == ActionLevel.RESTRICTED

    def test_blocked_action_returns_block(self, pm: PermissionManager) -> None:
        result = pm.evaluate(ActionType.READ_FILE, "../../../etc/passwd", "Read config")
        assert result.disposition == "block"
        assert result.is_blocked
        assert result.pending_action is None

    def test_ai_cannot_override_restriction(self, pm: PermissionManager) -> None:
        """Even if caller provides extra kwargs, the policy level is unchanged."""
        result = pm.evaluate(ActionType.DELETE_FILE, "important.pdf",
                             "Cleanup", ai_override=True, trust_level="god")
        # Must still be suspended, never executed
        assert result.disposition == "suspend"


# ── ConfirmationStore tests ───────────────────────────────────────────────────

class TestConfirmationStore:
    def test_store_creates_pending_action(self, store: ConfirmationStore) -> None:
        action = store.store("DELETE_FILE", "test.pdf", "Cleanup", "RESTRICTED")
        assert action.status == "pending"
        assert action.id is not None

    def test_get_returns_stored_action(self, store: ConfirmationStore) -> None:
        action = store.store("MODIFY_FILE", "app.py", "Fix bug", "CONFIRM")
        fetched = store.get(action.id)
        assert fetched is not None
        assert fetched.id == action.id
        assert fetched.action_type == "MODIFY_FILE"

    def test_resolve_allow_changes_status(self, store: ConfirmationStore) -> None:
        action = store.store("MODIFY_FILE", "app.py", "Fix bug", "CONFIRM")
        resolved = store.resolve(action.id, "allow")
        assert resolved is not None
        assert resolved.status == "allowed"

    def test_resolve_deny_changes_status(self, store: ConfirmationStore) -> None:
        action = store.store("DELETE_FILE", "old.pdf", "Cleanup", "RESTRICTED")
        resolved = store.resolve(action.id, "deny")
        assert resolved is not None
        assert resolved.status == "denied"

    def test_double_resolve_returns_none(self, store: ConfirmationStore) -> None:
        action = store.store("DELETE_FILE", "old.pdf", "Cleanup", "RESTRICTED")
        store.resolve(action.id, "allow")
        second = store.resolve(action.id, "deny")  # Already resolved
        assert second is None

    def test_cancel_all_pending(self, store: ConfirmationStore) -> None:
        store.store("DELETE_FILE", "a.pdf", "Cleanup", "RESTRICTED")
        store.store("MODIFY_FILE", "b.py", "Fix", "CONFIRM")
        count = store.cancel_all_pending()
        assert count == 2
        assert store.list_pending() == []

    def test_persistence_across_instances(self, tmp_db: Path) -> None:
        """Actions stored in one instance are readable by a fresh instance."""
        s1 = ConfirmationStore(db_path=tmp_db)
        action = s1.store("DELETE_FILE", "file.pdf", "Test", "RESTRICTED")

        s2 = ConfirmationStore(db_path=tmp_db)  # Fresh instance, same DB
        fetched = s2.get(action.id)
        assert fetched is not None
        assert fetched.id == action.id


# ── AuditLog tests ────────────────────────────────────────────────────────────

class TestAuditLog:
    def test_record_writes_to_log(self, audit: AuditLog) -> None:
        audit.record(action_type="READ_FILE", target="notes.txt",
                     level="SAFE", decision="auto_allowed", reason="Safe")
        entries = audit.recent(10)
        assert len(entries) == 1
        assert entries[0]["action"] == "READ_FILE"
        assert entries[0]["decision"] == "auto_allowed"

    def test_multiple_records_ordered_newest_first(self, audit: AuditLog) -> None:
        audit.record(action_type="READ_FILE", target="a.txt", level="SAFE",
                     decision="auto_allowed", reason="First")
        audit.record(action_type="DELETE_FILE", target="b.pdf", level="RESTRICTED",
                     decision="denied", reason="Second")
        entries = audit.recent(10)
        assert entries[0]["action"] == "DELETE_FILE"  # newest first
        assert entries[1]["action"] == "READ_FILE"

    def test_recent_limit_respected(self, audit: AuditLog) -> None:
        for i in range(10):
            audit.record(action_type="READ_FILE", target=f"{i}.txt",
                         level="SAFE", decision="auto_allowed", reason=f"#{i}")
        assert len(audit.recent(n=5)) == 5

    def test_icon_and_label_enriched(self, audit: AuditLog) -> None:
        audit.record(action_type="DELETE_FILE", target="x.pdf",
                     level="RESTRICTED", decision="denied", reason="User cancelled")
        entry = audit.recent(1)[0]
        assert "level_icon" in entry
        assert "decision_label" in entry


# ── API endpoint tests ────────────────────────────────────────────────────────

class TestAPI:
    def test_health(self, client: TestClient) -> None:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"

    def test_chat_works_in_demo_mode(self, client: TestClient, monkeypatch) -> None:
        monkeypatch.delenv("AERIS_API_KEY", raising=False)
        resp = client.post("/api/chat", json={"message": "Hello AERIS"})
        assert resp.status_code == 200
        data = resp.json()
        assert data["mode"] == "demo"
        assert data["pending_action"] is None

    def test_chat_rejects_empty_message(self, client: TestClient) -> None:
        resp = client.post("/api/chat", json={"message": ""})
        assert resp.status_code == 422

    def test_confirm_unknown_id_returns_404(self, client: TestClient) -> None:
        resp = client.post("/api/confirm", json={
            "pending_id": "00000000-0000-0000-0000-000000000000",
            "decision": "allow",
        })
        assert resp.status_code == 404

    def test_cancel_returns_count(self, client: TestClient) -> None:
        resp = client.post("/api/cancel")
        assert resp.status_code == 200
        data = resp.json()
        assert "cancelled" in data

    def test_activity_returns_list(self, client: TestClient) -> None:
        resp = client.get("/api/activity")
        assert resp.status_code == 200
        assert isinstance(resp.json(), list)
