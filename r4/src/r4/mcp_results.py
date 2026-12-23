"""Shared normalization for MCP tool results.

``MCPClient.invoke`` returns :class:`MCPToolResult` with a ``result``
payload, while ``call_tool`` returns :class:`MCPToolCallResult` with
``content`` blocks.  Their error fields differ too.  This module keeps
those transport details out of the agent surfaces.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class NormalizedMCPResult:
    """Text and an optional tool error extracted from either MCP result type."""

    text: str
    error: str | None = None

    @property
    def is_error(self) -> bool:
        """Whether the MCP tool reported a failure."""
        return self.error is not None


def _json_text(value: Any) -> str:
    """Represent structured MCP data without failing on opaque media values."""
    try:
        return json.dumps(value)
    except (TypeError, ValueError):
        return str(value)


def _content_block_text(block: Any) -> str:
    """Render one MCP content block without discarding media metadata."""
    if isinstance(block, dict) and block.get("type") == "text":
        return str(block.get("text", ""))
    if hasattr(block, "text"):
        return str(block.text)
    return _json_text(block)


def normalize_mcp_content(content: Any) -> str:
    """Normalize text, structured data, and media content blocks to text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(_content_block_text(block) for block in content)
    return _content_block_text(content)


def _result_content(result: Any) -> Any:
    """Read the common content view, falling back to an invoke result payload."""
    if hasattr(result, "content"):
        return result.content
    if hasattr(result, "result"):
        return result.result
    return result


def _result_error(result: Any, text: str) -> str | None:
    """Return an explicit or content-derived error, if the result is a failure."""
    error = getattr(result, "error", None)
    is_error = bool(getattr(result, "is_error", False)) or getattr(result, "success", True) is False
    if not is_error and error is None:
        return None
    return str(error or text or "the MCP tool reported a failure")


def _scan_text(text: str, result: Any) -> str:
    """Apply the configured scanner and its redaction/blocking policy."""
    if not text:
        return text
    from .agent.untrusted_scanner import ContentSource, get_default_scanner

    scan = get_default_scanner().scan(
        text,
        source=ContentSource.TOOL_OUTPUT,
        context={
            "tool_name": getattr(result, "tool_name", ""),
            "server": getattr(result, "server", ""),
        },
    )
    if scan.is_blocked:
        return f"[Content blocked: {scan.block_reason}]"
    processed = scan.sanitized_content if scan.sanitized_content is not None else text
    if scan.matches:
        return processed + f"\n\n[Security: {scan.summary()}]"
    return processed


def _wrap_text(text: str, result: Any) -> str:
    """Apply the companion's trust boundary to successful MCP content."""
    from .agent.untrusted_scanner import ContentSource, wrap_external_content

    return wrap_external_content(
        text,
        source=ContentSource.TOOL_OUTPUT,
        metadata={
            "source": getattr(result, "taint_source", "mcp"),
            "tool_name": getattr(result, "tool_name", ""),
        },
    )


def normalize_mcp_result(result: Any, *, wrap_content: bool = False) -> NormalizedMCPResult:
    """Normalize and scan either MCP result class for an agent surface."""
    text = normalize_mcp_content(_result_content(result))
    error = _result_error(result, text)
    if error is not None:
        return NormalizedMCPResult(text=text, error=_scan_text(error, result))
    text = _scan_text(text, result)
    if wrap_content:
        text = _wrap_text(text, result)
    return NormalizedMCPResult(text=text)
