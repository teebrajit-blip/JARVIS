"""Core assistant logic and model-provider boundary."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Protocol, Tuple
from urllib import error, request

from .security import PermissionManager
from .tools.registry import OPENAI_TOOLS, TOOL_REGISTRY


class AIProvider(Protocol):
    def generate(self, message: str, history: list[dict[str, str]], pm: PermissionManager) -> Tuple[str, dict | None]:
        """Generate a response, executing tools autonomously.
        Returns a tuple of (reply_text, pending_action_dict).
        """


@dataclass
class DemoProvider:
    """Local provider used until an external model is configured."""

    def generate(self, message: str, history: list[dict[str, str]], pm: PermissionManager) -> Tuple[str, dict | None]:
        del history
        return (
            f"I received: \"{message}\"\n\n"
            "AERIS is running in local demo mode. Add an API key to .env "
            "when you are ready to connect a model.",
            None
        )


@dataclass
class OpenAICompatibleProvider:
    api_key: str
    model: str
    base_url: str

    def _post(self, payload: dict) -> dict:
        endpoint = f"{self.base_url.rstrip('/')}/chat/completions"
        http_request = request.Request(
            endpoint,
            data=json.dumps(payload).encode(),
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with request.urlopen(http_request, timeout=60) as response:
                return json.loads(response.read().decode())
        except (error.HTTPError, error.URLError, TimeoutError) as exc:
            raise RuntimeError("The configured AI provider could not be reached.") from exc

    def generate(self, message: str, history: list[dict[str, str]], pm: PermissionManager) -> Tuple[str, dict | None]:
        messages = [
            {
                "role": "system",
                "content": (
                    "You are AERIS, a powerful personal AI assistant running locally on a Windows machine. "
                    "You have access to the user's filesystem and shell via tools. Use them to fulfill requests. "
                    "Be concise. If you need to search the web, use the SEARCH_WEB tool."
                ),
            },
            *history,
            {"role": "user", "content": message},
        ]

        while True:
            payload = {
                "model": self.model,
                "messages": messages,
                "tools": OPENAI_TOOLS,
                "tool_choice": "auto",
            }
            
            result = self._post(payload)
            
            try:
                message_obj = result["choices"][0]["message"]
            except (KeyError, IndexError, TypeError) as exc:
                raise RuntimeError("The AI provider returned an unexpected response.") from exc

            # If the LLM returned a text reply (with or without tool calls), append it
            if message_obj.get("content") or message_obj.get("tool_calls"):
                # We need to clean up the message_obj for echoing back in the history
                echo_msg = {"role": "assistant"}
                if message_obj.get("content"):
                    echo_msg["content"] = message_obj["content"]
                if message_obj.get("tool_calls"):
                    echo_msg["tool_calls"] = message_obj["tool_calls"]
                messages.append(echo_msg)

            tool_calls = message_obj.get("tool_calls", [])
            
            if not tool_calls:
                # No more tools to run, we have our final text answer
                return (message_obj.get("content", ""), None)
                
            # Iterate through tool calls and execute them
            for tool_call in tool_calls:
                name = tool_call["function"]["name"]
                
                try:
                    args = json.loads(tool_call["function"]["arguments"])
                except json.JSONDecodeError:
                    args = {}
                    
                target = args.pop("target", "")
                
                ToolClass = TOOL_REGISTRY.get(name)
                if not ToolClass:
                    messages.append({
                        "role": "tool", 
                        "tool_call_id": tool_call["id"], 
                        "content": "Error: Tool not found."
                    })
                    continue
                    
                tool = ToolClass(pm)
                res = tool.run(target, **args)
                
                if res.suspended:
                    # Suspend the loop! The LLM gets cut off here.
                    # We return whatever text it generated so far + the pending action dictionary.
                    # Note: We fetch the pending action details from the DB via ID to send to the UI
                    pending_dict = pm._store.get(res.pending_id).to_dict() if res.pending_id else None
                    return (message_obj.get("content") or "I need your permission to proceed.", pending_dict)
                    
                # Action executed (either success or failed, but didn't suspend)
                output = str(res.output) if res.success else res.message
                messages.append({
                    "role": "tool",
                    "tool_call_id": tool_call["id"],
                    "content": output
                })
                
            # Loop will continue, sending the tool outputs back to the LLM


def get_provider() -> AIProvider:
    api_key = os.getenv("AERIS_API_KEY", "").strip()
    if not api_key:
        return DemoProvider()
    return OpenAICompatibleProvider(
        api_key=api_key,
        model=os.getenv("AERIS_MODEL", "gpt-4o-mini"),
        base_url=os.getenv("AERIS_BASE_URL", "https://api.openai.com/v1"),
    )
