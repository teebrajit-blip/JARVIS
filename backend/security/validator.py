"""Pre-execution input validation — runs before PermissionManager.

If a request fails validation it is BLOCKED immediately and never reaches
the confirmation flow.  These checks are independent of AI judgment.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from .policy import ActionType

# ── Configuration ─────────────────────────────────────────────────────────────

# File extensions that must never be downloaded and executed by AERIS
BLOCKED_EXTENSIONS: frozenset[str] = frozenset(
    {".exe", ".bat", ".cmd", ".ps1", ".sh", ".msi", ".vbs", ".jar", ".com", ".scr"}
)

# Commands that look like mass-destruction patterns
_DANGEROUS_CMD_PATTERNS: list[re.Pattern[str]] = [
    # rm with -r or -rf or --recursive in any flag combination
    re.compile(r"rm\s+(-\S*r\S*|--(recursive|force))\s", re.I),
    # rm directly to root or home paths
    re.compile(r"rm\s+-[a-z]*r[a-z]*\s+[/\\~]",          re.I),
    re.compile(r"format\s+[a-z]:",                         re.I),  # format C:
    re.compile(r"del\s+/[fqs]",                            re.I),  # del /f /q /s
    re.compile(r"rd\s+/[sq]",                              re.I),  # rd /s /q
    re.compile(r":\(\)\{.*\}",                             re.I),  # fork bomb
    re.compile(r">\s*/dev/(sd|hd|nvme)",                   re.I),  # write to block device
    re.compile(r"mkfs\.",                                   re.I),  # mkfs format
    re.compile(r"dd\s+if=.*of=/dev/",                      re.I),  # dd to block device
]


@dataclass(frozen=True)
class ValidationResult:
    valid: bool
    reason: str = ""


class Validator:
    """Stateless checks applied to every action before policy evaluation."""

    def validate(
        self, action_type: str, target: str, **kwargs: object
    ) -> ValidationResult:
        """Run all guards in order. Returns the first failure, or success."""
        for check in (
            self._path_traversal,
            self._blocked_extension,
            self._dangerous_command,
            self._empty_target,
        ):
            result = check(action_type, target, **kwargs)
            if not result.valid:
                return result
        return ValidationResult(valid=True)

    # ── Individual guards ─────────────────────────────────────────────────────

    def _path_traversal(
        self, action_type: str, target: str, **_: object
    ) -> ValidationResult:
        """Block paths that try to escape allowed directories via ``../``."""
        file_actions = {
            ActionType.READ_FILE,
            ActionType.MODIFY_FILE,
            ActionType.DELETE_FILE,
            ActionType.MOVE_FILE,
            ActionType.RENAME_FILE,
        }
        if action_type in {a.value for a in file_actions}:
            # Normalise separators before checking
            normalised = target.replace("\\", "/")
            if "../" in normalised or normalised.startswith("/") and ".." in normalised:
                return ValidationResult(
                    valid=False,
                    reason="Path traversal detected — use paths within allowed directories.",
                )
        return ValidationResult(valid=True)

    def _blocked_extension(
        self, action_type: str, target: str, **_: object
    ) -> ValidationResult:
        """Prevent AERIS from downloading and running dangerous executables."""
        if action_type == ActionType.DOWNLOAD_EXECUTE:
            suffix = Path(target).suffix.lower()
            if suffix in BLOCKED_EXTENSIONS:
                return ValidationResult(
                    valid=False,
                    reason=(
                        f"Executing files with extension '{suffix}' is blocked "
                        "for security. Download manually and review first."
                    ),
                )
        return ValidationResult(valid=True)

    def _dangerous_command(
        self, action_type: str, target: str, **_: object
    ) -> ValidationResult:
        """Catch known mass-destructive shell patterns in RUN_COMMAND actions."""
        if action_type == ActionType.RUN_COMMAND:
            for pattern in _DANGEROUS_CMD_PATTERNS:
                if pattern.search(target):
                    return ValidationResult(
                        valid=False,
                        reason=(
                            "Potentially destructive command pattern detected. "
                            "AERIS will not execute this command automatically."
                        ),
                    )
        return ValidationResult(valid=True)

    def _empty_target(
        self, action_type: str, target: str, **_: object
    ) -> ValidationResult:
        """Reject blank targets for any non-safe action."""
        if action_type not in {ActionType.SCREENSHOT, ActionType.CALCULATE}:
            if not target or not target.strip():
                return ValidationResult(
                    valid=False,
                    reason="Action target cannot be empty.",
                )
        return ValidationResult(valid=True)
