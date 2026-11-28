"""The JSONL bridge's tool_call_end carries the console's preview (hunt 42).

The VS Code agent view renders tool cards from the JSONL bridge's
``tool_call_end``. It used to build the preview from the event message (the
executor's first 200 chars) and never set ``result_truncated``, so a card
showed at most 200 chars with no expand toggle and the journal fetch was
unreachable. The ACP rail already sends the executor's 2,000-char result,
bounded at the envelope cap, with ``result_truncated`` when a fuller copy
exists; the bridge now does the same.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

from r4.companion.agent import CompanionEvent, ResearchCompanion
from r4.companion.context import ContextManager
from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.skills import SkillRegistry
from r4.companion.ui.bridge_server import CompanionBridgeServer


def _run_tool(output: str) -> list[CompanionEvent]:
    client = MagicMock()
    client._config.model = "test-model"
    agent = ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=PermissionManager(mode=PermissionMode.TRUST),
    )
    events: list[CompanionEvent] = []
    agent.on_event(events.append)
    tool = {"name": "file_read", "description": "", "parameters": {"type": "object"}}
    tool["execute"] = lambda **_kw: output
    call = {"id": "t1", "type": "function", "function": {"name": "file_read", "arguments": "{}"}}
    agent._execute_tool_calls([call], [tool])
    return events


def _tool_end(output: str) -> dict[str, Any]:
    server = CompanionBridgeServer.__new__(CompanionBridgeServer)
    lines: list[dict[str, Any]] = []
    server._emit_line = lines.append
    server._session_id_str = lambda: "s-1"
    server._emit_cost = lambda: None
    for event in _run_tool(output):
        server._emit_canonical_tool_event(event.event_type.value, event.data or {}, event.message)
    (end,) = [line["payload"] for line in lines if line.get("type") == "tool_call_end"]
    return end


def test_a_long_result_previews_beyond_200_chars() -> None:
    end = _tool_end("x" * 1500)
    assert end["result_preview"] == "x" * 1500
    assert end["result_truncated"] is False


def test_a_result_the_executor_cut_is_marked_truncated() -> None:
    end = _tool_end("y" * 5000)
    assert len(end["result_preview"]) == 2000
    assert end["result_truncated"] is True


def test_a_short_result_is_neither_cut_nor_marked() -> None:
    end = _tool_end("fine")
    assert end["result_preview"] == "fine"
    assert end["result_truncated"] is False
