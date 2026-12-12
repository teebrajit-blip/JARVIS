"""Tool registry mapping action types to classes, and providing OpenAI JSON schemas."""

from __future__ import annotations

from typing import Type

from .base import BaseTool
from .file_tools import (
    DeleteFileTool,
    ModifyFileTool,
    MoveFileTool,
    ReadFileTool,
    RenameFileTool,
)
from .system_tools import (
    OpenAppTool,
    RunCommandTool,
    ScreenshotTool,
    SearchWebTool,
    SendMessageTool,
)

TOOL_REGISTRY: dict[str, Type[BaseTool]] = {
    ReadFileTool.action_type: ReadFileTool,
    ModifyFileTool.action_type: ModifyFileTool,
    DeleteFileTool.action_type: DeleteFileTool,
    MoveFileTool.action_type: MoveFileTool,
    RenameFileTool.action_type: RenameFileTool,
    OpenAppTool.action_type: OpenAppTool,
    RunCommandTool.action_type: RunCommandTool,
    ScreenshotTool.action_type: ScreenshotTool,
    SearchWebTool.action_type: SearchWebTool,
    SendMessageTool.action_type: SendMessageTool,
}

OPENAI_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "READ_FILE",
            "description": "Read the contents of a file.",
            "parameters": {
                "type": "object",
                "properties": {"target": {"type": "string", "description": "Absolute path to the file."}},
                "required": ["target"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "MODIFY_FILE",
            "description": "Create or overwrite a file with new content.",
            "parameters": {
                "type": "object",
                "properties": {
                    "target": {"type": "string", "description": "Absolute path to the file."},
                    "content": {"type": "string", "description": "The text content to write to the file."},
                },
                "required": ["target", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "DELETE_FILE",
            "description": "Safely delete a file (moves it to recycle bin).",
            "parameters": {
                "type": "object",
                "properties": {"target": {"type": "string", "description": "Absolute path to the file to delete."}},
                "required": ["target"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "MOVE_FILE",
            "description": "Move a file to a new location.",
            "parameters": {
                "type": "object",
                "properties": {
                    "target": {"type": "string", "description": "Absolute path of the source file."},
                    "destination": {"type": "string", "description": "Absolute path to the destination."},
                },
                "required": ["target", "destination"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "RENAME_FILE",
            "description": "Rename a file in its current directory.",
            "parameters": {
                "type": "object",
                "properties": {
                    "target": {"type": "string", "description": "Absolute path of the file to rename."},
                    "new_name": {"type": "string", "description": "The new filename (not a full path)."},
                },
                "required": ["target", "new_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "OPEN_APP",
            "description": "Open an application, file, or URL using the native Windows handler.",
            "parameters": {
                "type": "object",
                "properties": {"target": {"type": "string", "description": "Name of app, path to file, or URL."}},
                "required": ["target"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "RUN_COMMAND",
            "description": "Run a shell/powershell command.",
            "parameters": {
                "type": "object",
                "properties": {
                    "target": {"type": "string", "description": "The command string to execute."},
                    "timeout": {"type": "number", "description": "Timeout in seconds (default 30)."},
                },
                "required": ["target"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "SCREENSHOT",
            "description": "Take a screenshot of the main display.",
            "parameters": {
                "type": "object",
                "properties": {"target": {"type": "string", "description": "Leave empty or specify 'screen'"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "SEARCH_WEB",
            "description": "Search the web using DuckDuckGo.",
            "parameters": {
                "type": "object",
                "properties": {"target": {"type": "string", "description": "The search query."}},
                "required": ["target"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "SEND_MESSAGE",
            "description": "Draft an email or message in the default mail client.",
            "parameters": {
                "type": "object",
                "properties": {
                    "target": {"type": "string", "description": "Recipient email address."},
                    "subject": {"type": "string", "description": "Message subject."},
                    "body": {"type": "string", "description": "Message body."},
                },
                "required": ["target", "body"],
            },
        },
    },
]
