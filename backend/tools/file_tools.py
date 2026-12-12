"""File operation tools.

Actual implementations for reading, modifying, deleting, moving, and renaming files.
Deletions are safely routed to a `.recycle_bin` directory.
"""

from __future__ import annotations

import os
import shutil
import time
from pathlib import Path

from ..security import ActionType
from .base import BaseTool, ToolResult

# The data directory where recyle bin will live
DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"


class ReadFileTool(BaseTool):
    """Read a file's contents. SAFE — no confirmation needed."""

    action_type = ActionType.READ_FILE

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        path = Path(target).resolve()
        if not path.exists():
            return ToolResult(success=False, output=None, message=f"File not found: {target}")
        if not path.is_file():
            return ToolResult(success=False, output=None, message=f"Target is not a file: {target}")
            
        try:
            content = path.read_text(encoding="utf-8")
            return ToolResult(
                success=True,
                output=content,
                message=f"Successfully read {len(content)} characters from '{target}'.",
            )
        except Exception as e:
            return ToolResult(success=False, output=None, message=f"Failed to read file: {e}")


class ModifyFileTool(BaseTool):
    """Modify an existing file. Requires CONFIRM-level approval."""

    action_type = ActionType.MODIFY_FILE

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        content = kwargs.get("content", "")
        if not isinstance(content, str):
            content = str(content)
            
        path = Path(target).resolve()
        
        try:
            # Ensure parent directory exists
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
            return ToolResult(
                success=True,
                output=content,
                message=f"Successfully wrote {len(content)} characters to '{target}'.",
                metadata={"content_length": len(content)},
            )
        except Exception as e:
            return ToolResult(success=False, output=None, message=f"Failed to write file: {e}")


class DeleteFileTool(BaseTool):
    """Delete a file safely. Requires RESTRICTED-level explicit confirmation."""

    action_type = ActionType.DELETE_FILE

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        path = Path(target).resolve()
        if not path.exists():
            return ToolResult(success=False, output=None, message=f"File not found: {target}")
            
        try:
            # Safe delete: move to recycle bin with timestamp to avoid collisions
            recycle_bin = DATA_DIR / ".recycle_bin"
            recycle_bin.mkdir(parents=True, exist_ok=True)
            
            timestamp = int(time.time())
            safe_name = f"{path.name}.{timestamp}.deleted"
            dest = recycle_bin / safe_name
            
            shutil.move(str(path), str(dest))
            
            return ToolResult(
                success=True,
                output=str(dest),
                message=f"Safely moved '{target}' to AERIS recycle bin.",
            )
        except Exception as e:
            return ToolResult(success=False, output=None, message=f"Failed to delete file: {e}")


class MoveFileTool(BaseTool):
    """Move or copy a file. Requires CONFIRM-level approval."""

    action_type = ActionType.MOVE_FILE

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        destination = kwargs.get("destination", "")
        if not destination:
            return ToolResult(success=False, output=None, message="Destination not specified.")
            
        src_path = Path(target).resolve()
        dst_path = Path(destination).resolve()
        
        if not src_path.exists():
            return ToolResult(success=False, output=None, message=f"Source not found: {target}")
            
        try:
            # Ensure destination directory exists
            dst_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src_path), str(dst_path))
            
            return ToolResult(
                success=True,
                output=str(dst_path),
                message=f"Successfully moved '{target}' to '{destination}'.",
            )
        except Exception as e:
            return ToolResult(success=False, output=None, message=f"Failed to move file: {e}")


class RenameFileTool(BaseTool):
    """Rename a file. Requires CONFIRM-level approval."""

    action_type = ActionType.RENAME_FILE

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        new_name = kwargs.get("new_name", "")
        if not new_name:
            return ToolResult(success=False, output=None, message="New name not specified.")
            
        # Basic sanity check: new_name shouldn't be a full path, just a name
        if "/" in str(new_name) or "\\" in str(new_name):
            return ToolResult(success=False, output=None, message="New name must be a filename, not a path.")
            
        src_path = Path(target).resolve()
        if not src_path.exists():
            return ToolResult(success=False, output=None, message=f"File not found: {target}")
            
        try:
            dst_path = src_path.parent / str(new_name)
            if dst_path.exists():
                return ToolResult(success=False, output=None, message=f"Destination '{new_name}' already exists.")
                
            src_path.rename(dst_path)
            
            return ToolResult(
                success=True,
                output=str(dst_path),
                message=f"Successfully renamed '{target}' to '{new_name}'.",
            )
        except Exception as e:
            return ToolResult(success=False, output=None, message=f"Failed to rename file: {e}")
