"""System-level tools.

Actual implementations for opening apps, running commands, taking screenshots,
and web search.
"""

from __future__ import annotations

import os
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path

from bs4 import BeautifulSoup

from ..security import ActionType
from .base import BaseTool, ToolResult

# Where to save screenshots
DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"


class OpenAppTool(BaseTool):
    """Launch an application or open a file by name. SAFE — no confirmation needed."""

    action_type = ActionType.OPEN_APP

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        try:
            # os.startfile is Windows-specific, which fits our environment.
            # It acts exactly like double-clicking the file or URL.
            os.startfile(target)
            return ToolResult(
                success=True,
                output=None,
                message=f"Successfully opened '{target}'.",
            )
        except Exception as e:
            return ToolResult(
                success=False,
                output=None,
                message=f"Failed to open '{target}': {e}",
            )


class RunCommandTool(BaseTool):
    """Run a shell command. Requires CONFIRM-level approval."""

    action_type = ActionType.RUN_COMMAND

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        try:
            # 30-second timeout by default so we don't hang AERIS forever
            timeout = float(kwargs.get("timeout", 30.0))
            
            result = subprocess.run(
                target,
                shell=True,
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            
            output = result.stdout
            if result.stderr:
                output += f"\n[stderr]\n{result.stderr}"
                
            return ToolResult(
                success=result.returncode == 0,
                output=output.strip(),
                message=f"Command exited with code {result.returncode}.",
            )
        except subprocess.TimeoutExpired:
            return ToolResult(
                success=False,
                output=None,
                message=f"Command timed out after {timeout} seconds.",
            )
        except Exception as e:
            return ToolResult(
                success=False,
                output=None,
                message=f"Failed to execute command: {e}",
            )


class ScreenshotTool(BaseTool):
    """Capture a screenshot. SAFE — no confirmation needed."""

    action_type = ActionType.SCREENSHOT

    def execute(self, target: str = "", **kwargs: object) -> ToolResult:
        try:
            from PIL import ImageGrab
            
            screenshots_dir = DATA_DIR / "screenshots"
            screenshots_dir.mkdir(parents=True, exist_ok=True)
            
            timestamp = int(time.time())
            filepath = screenshots_dir / f"screenshot_{timestamp}.png"
            
            # Grab full screen
            img = ImageGrab.grab()
            img.save(filepath)
            
            return ToolResult(
                success=True,
                output=str(filepath),
                message=f"Screenshot saved to {filepath}",
            )
        except ImportError:
            return ToolResult(
                success=False,
                output=None,
                message="Pillow is not installed. Run 'pip install Pillow' first.",
            )
        except Exception as e:
            return ToolResult(
                success=False,
                output=None,
                message=f"Failed to take screenshot: {e}",
            )


class SearchWebTool(BaseTool):
    """Search the web. SAFE — no confirmation needed."""

    action_type = ActionType.SEARCH_WEB

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        try:
            query = urllib.parse.quote_plus(target)
            url = f"https://html.duckduckgo.com/html/?q={query}"
            
            # DuckDuckGo requires a basic User-Agent
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
            )
            
            with urllib.request.urlopen(req, timeout=10) as response:
                html = response.read().decode("utf-8")
                
            soup = BeautifulSoup(html, "html.parser")
            results = []
            
            # Extract the actual result snippets
            for a in soup.find_all("a", class_="result__url"):
                link = a.get("href")
                title_elem = a.find_previous("h2", class_="result__title")
                snippet_elem = a.find_next("a", class_="result__snippet")
                
                title = title_elem.text.strip() if title_elem else "No title"
                snippet = snippet_elem.text.strip() if snippet_elem else "No snippet"
                
                # DuckDuckGo sometimes prepends an internal redirect path, let's clean it up slightly if possible
                if link and link.startswith("//duckduckgo.com/l/?uddg="):
                    link = urllib.parse.unquote(link.split("uddg=")[1].split("&")[0])
                    
                results.append(f"Title: {title}\nURL: {link}\nSnippet: {snippet}\n")
                
                if len(results) >= 5:  # Top 5 results
                    break
                    
            if not results:
                return ToolResult(success=True, output="No search results found.", message="")
                
            return ToolResult(
                success=True,
                output="\n---\n".join(results),
                message=f"Found {len(results)} results for '{target}'.",
            )
        except Exception as e:
            return ToolResult(
                success=False,
                output=None,
                message=f"Web search failed: {e}",
            )


class SendMessageTool(BaseTool):
    """Send an email or chat message. Requires CONFIRM-level approval."""

    action_type = ActionType.SEND_MESSAGE

    def execute(self, target: str, **kwargs: object) -> ToolResult:
        body = kwargs.get("body", "")
        subject = kwargs.get("subject", "AERIS Message")
        
        try:
            # We open the default mail client with a mailto link
            safe_subject = urllib.parse.quote(subject)
            safe_body = urllib.parse.quote(body)
            mailto = f"mailto:{target}?subject={safe_subject}&body={safe_body}"
            
            os.startfile(mailto)
            
            return ToolResult(
                success=True,
                output=None,
                message=f"Drafted message to '{target}' in your default mail client.",
            )
        except Exception as e:
            return ToolResult(
                success=False,
                output=None,
                message=f"Failed to draft message: {e}",
            )
