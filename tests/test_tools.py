"""Tests for the actual tool implementations."""

import os
import shutil
from pathlib import Path
from unittest.mock import patch

import pytest

from backend.security import AuditLog, ConfirmationStore, PermissionManager, Validator
from backend.tools import (
    DeleteFileTool,
    ModifyFileTool,
    MoveFileTool,
    ReadFileTool,
    RenameFileTool,
    RunCommandTool,
    SearchWebTool,
)

# ── Fixtures ──────────────────────────────────────────────────────────────────

@pytest.fixture
def pm(tmp_path: Path) -> PermissionManager:
    # A dummy permission manager that just allows everything for testing the tool logic itself
    store = ConfirmationStore(db_path=tmp_path / "test.db")
    audit = AuditLog(log_path=Path("dummy.jsonl"))
    
    # We patch out the actual write to avoid leaving dummy.jsonl
    with patch.object(audit, 'record'):
        pm = PermissionManager(store=store, audit=audit, validator=Validator())
        
        # Monkeypatch evaluate to always return execute so we don't need confirmation loop in tests
        original_evaluate = pm.evaluate
        def fake_evaluate(*args, **kwargs):
            res = original_evaluate(*args, **kwargs)
            res.disposition = "execute"  # Force execution for testing the tool body
            return res
            
        pm.evaluate = fake_evaluate
        yield pm

@pytest.fixture
def temp_workspace(tmp_path: Path) -> Path:
    ws = tmp_path / "workspace"
    ws.mkdir()
    return ws


# ── File Tool Tests ───────────────────────────────────────────────────────────

def test_read_modify_file(pm: PermissionManager, temp_workspace: Path) -> None:
    target = temp_workspace / "test.txt"
    
    # Modify
    writer = ModifyFileTool(pm)
    res = writer.run(str(target), content="Hello AERIS")
    assert res.success
    assert target.read_text() == "Hello AERIS"
    
    # Read
    reader = ReadFileTool(pm)
    res2 = reader.run(str(target))
    assert res2.success
    assert res2.output == "Hello AERIS"

def test_delete_file_moves_to_recycle_bin(pm: PermissionManager, temp_workspace: Path) -> None:
    target = temp_workspace / "to_delete.txt"
    target.write_text("Trash")
    
    deleter = DeleteFileTool(pm)
    
    # We need to patch DATA_DIR in file_tools so it goes to our temp workspace
    with patch("backend.tools.file_tools.DATA_DIR", temp_workspace):
        res = deleter.run(str(target))
        
        assert res.success
        assert not target.exists()
        
        # Check recycle bin
        recycle_bin = temp_workspace / ".recycle_bin"
        assert recycle_bin.exists()
        files = list(recycle_bin.iterdir())
        assert len(files) == 1
        assert "to_delete.txt" in files[0].name

def test_move_file(pm: PermissionManager, temp_workspace: Path) -> None:
    src = temp_workspace / "src.txt"
    src.write_text("Move me")
    dst = temp_workspace / "dest_dir" / "dst.txt"
    
    mover = MoveFileTool(pm)
    res = mover.run(str(src), destination=str(dst))
    
    assert res.success
    assert not src.exists()
    assert dst.exists()
    assert dst.read_text() == "Move me"

def test_rename_file(pm: PermissionManager, temp_workspace: Path) -> None:
    target = temp_workspace / "old_name.txt"
    target.write_text("Rename me")
    
    renamer = RenameFileTool(pm)
    res = renamer.run(str(target), new_name="new_name.txt")
    
    assert res.success
    assert not target.exists()
    
    new_target = temp_workspace / "new_name.txt"
    assert new_target.exists()
    assert new_target.read_text() == "Rename me"


# ── System Tool Tests ─────────────────────────────────────────────────────────

def test_run_command_tool(pm: PermissionManager) -> None:
    runner = RunCommandTool(pm)
    # Simple command that works everywhere
    res = runner.run("echo 'hello_world'")
    
    assert res.success
    assert "hello_world" in res.output

def test_search_web_tool(pm: PermissionManager) -> None:
    searcher = SearchWebTool(pm)
    
    # This hits network. We should mock it to avoid flakiness, or just test if it returns a string without failing
    with patch("urllib.request.urlopen") as mock_urlopen:
        mock_response = mock_urlopen.return_value.__enter__.return_value
        mock_response.read.return_value = b"""
        <html><body>
            <div class="result__url">
                <h2 class="result__title">Python Docs</h2>
                <a class="result__snippet">The official python documentation.</a>
                <a class="result__url" href="https://docs.python.org">docs.python.org</a>
            </div>
        </body></html>
        """
        
        res = searcher.run("python documentation")
        assert res.success
        assert "Python Docs" in res.output
        assert "docs.python.org" in res.output
