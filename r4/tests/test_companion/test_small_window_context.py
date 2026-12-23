"""Small-window context fixes (tutorial dry run 2026-11-23, lane r4-context).

On a 32,768-token window the payload budget counted every session tool schema
(~125, ~18.9k tokens) although fewer went on the wire, so the fit cut the
history to zero: turn 2 never saw turn 1. These tests pin the fix: the budget
counts the wire tools array, small windows retain the ``family`` strategy and
large or unknown windows default to it too, the compaction notice says what
was kept, and ``/context`` and the selection record report the last request's
composition.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from r4.companion.context_budget import effective_context_budget

from .offline_session import OfflineClient, _NoHarness

FIRST = "Remember this: my favourite seismic station is JHT. Reply with ok."
SECOND = "Which seismic station did I say is my favourite?"


def _offline_session(monkeypatch: Any, tmp_path: Any, window: int) -> tuple[Any, OfflineClient]:
    """An offline companion session whose synced served window is ``window``."""
    import r4.companion.model_resolution as model_resolution
    from r4.companion.permissions import PermissionMode
    from r4.companion.session import CompanionSession

    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("R4_HARNESS_ABLATE_MEMORY", "1")
    monkeypatch.delenv("R4_TOOL_SELECTION_STRATEGY", raising=False)
    monkeypatch.delenv("R4_MODEL_CONTEXT_WINDOW", raising=False)
    monkeypatch.setattr(model_resolution, "ensure_model_ready", lambda *_a, **_k: None)
    client = OfflineClient()
    session = CompanionSession(
        session_id="small-window",
        name="small-window",
        client=client,
        model="test-model",
        permission_mode=PermissionMode.TRUST,
        endpoint_refresh_interval_sec=86_400,
    )
    session.permissions.set_approval_callback(lambda *_a, **_k: True)
    session._harness = _NoHarness()
    # What sync_session_context_budget sets for a 32k served window.
    session.context.model_context_window = window
    session.context.context_window_basis = "endpoint"
    session.context.max_context_tokens = effective_context_budget(window)
    return session, client


def _padding_tool(index: int) -> dict[str, Any]:
    """One ~180-token schema in a tracked family (``project_``), so the
    family strategy can leave it off a turn that never mentions projects."""
    return {
        "name": f"project_padding_{index:03d}",
        "description": "Inspect one platform project resource and report it. " * 8,
        "parameters": {
            "type": "object",
            "properties": {f"arg_{n}": {"type": "string"} for n in range(6)},
        },
        "execute": lambda **_kw: "ok",
    }


def _pad_tools(session: Any, count: int) -> None:
    session.tools.extend(_padding_tool(len(session.tools) + n) for n in range(count))


def _fill_budget_with_schemas(session: Any) -> None:
    """Grow the registry until its schemas alone leave the history no room,
    as the dry run measured (712 + 1,673 + 18,906 + 4,096 = 25,387 of 25,395):
    the whole catalog plus the reply reserve within 1,500 tokens of the budget."""
    ctx = session.context
    target = ctx.max_context_tokens - ctx.response_reserve_tokens - 1_500
    while ctx.estimate_tool_tokens(session.tools) < target:
        _pad_tools(session, 5)


def _history_of(payload: dict[str, Any]) -> list[dict[str, Any]]:
    return payload["messages"][1:-1]


def test_two_turns_at_a_32k_window_keep_turn_one(monkeypatch, tmp_path):
    session, client = _offline_session(monkeypatch, tmp_path, 32_768)
    _fill_budget_with_schemas(session)
    session.send(FIRST)
    session.send(SECOND)
    history = _history_of(client.payloads[-1])
    assert any("JHT" in str(message.get("content")) for message in history)
    assert session.context.last_history == (2, 2)


def test_a_tool_trim_budgets_the_meta_tools_the_agent_re_adds(monkeypatch, tmp_path):
    """When the hard limit trims the wire tools, the tools sent (with the
    meta tools the agent appends at send time) fit the fitted tool budget
    (review 2026-11-23: the trim dropped the metas last in the list, and the
    agent added them back over budget)."""
    session, client = _offline_session(monkeypatch, tmp_path, 32_768)
    monkeypatch.setenv("R4_TOOL_SELECTION_STRATEGY", "passthrough")
    ctx = session.context
    while ctx.estimate_tool_tokens(session.tools) < ctx.max_context_tokens + 2_000:
        _pad_tools(session, 10)
    fits = _record_fits(monkeypatch, ctx)
    session.send("hello")
    sent = [tool["function"] for tool in client.payloads[-1]["tools"]]
    assert len(sent) < len(session.tools)
    assert "tool_result_fetch" in {tool["name"] for tool in sent}
    assert ctx.estimate_tool_tokens(sent) <= fits[0].tool_tokens


def _record_fits(monkeypatch: Any, ctx: Any) -> list[Any]:
    """The budget breakdown of every ``fit_payload`` call; the first is the
    turn's own fit (``prepare_turn_payload``)."""
    fits: list[Any] = []
    original = ctx.fit_payload

    def recording(**kwargs: Any) -> Any:
        result = original(**kwargs)
        fits.append(result[3])
        return result

    monkeypatch.setattr(ctx, "fit_payload", recording)
    return fits


def test_family_is_the_default_for_small_and_large_windows(monkeypatch, tmp_path):
    small, small_client = _offline_session(monkeypatch, tmp_path, 32_768)
    _pad_tools(small, 20)
    small.send("hello")
    large, large_client = _offline_session(monkeypatch, tmp_path, 131_072)
    _pad_tools(large, 20)
    large.send("hello")
    small_tools = small_client.payloads[-1]["tools"]
    large_tools = large_client.payloads[-1]["tools"]
    small_names = {tool["function"]["name"] for tool in small_tools}
    large_names = {tool["function"]["name"] for tool in large_tools}
    assert not any(name.startswith("project_padding_") for name in small_names)
    assert not any(name.startswith("project_padding_") for name in large_names)
    assert small.agent._selection_ctx.strategy == "family"
    assert large.agent._selection_ctx.strategy == "family"


def test_explicit_strategy_env_wins_over_the_family_default(monkeypatch):
    from r4.companion.tool_selection import resolve_strategy

    monkeypatch.delenv("R4_TOOL_SELECTION_STRATEGY", raising=False)
    assert resolve_strategy(32_768) == "family"
    assert resolve_strategy(32_769) == "family"
    assert resolve_strategy(None) == "family"
    monkeypatch.setenv("R4_TOOL_SELECTION_STRATEGY", "family")
    assert resolve_strategy(None) == "family"
    monkeypatch.setenv("R4_TOOL_SELECTION_STRATEGY", "passthrough")
    assert resolve_strategy(8_192) == "passthrough"
    assert resolve_strategy(131_072) == "passthrough"


def test_last_request_records_the_wire_composition(monkeypatch, tmp_path):
    (tmp_path / "AGENTS.md").write_text("Use tabs.\n" * 30, encoding="utf-8")
    session, client = _offline_session(monkeypatch, tmp_path, 32_768)
    session.send(FIRST)
    session.send(SECOND)
    req = session.context.last_request
    shape = {key: req[key] for key in ("tool_schemas", "history_kept", "history_total")}
    shape.update(window=req["window"], budget=req["budget"], files=req["instruction_files"])
    assert shape == {
        "tool_schemas": len(client.payloads[-1]["tools"]),
        "history_kept": 2,
        "history_total": 2,
        "window": 32_768,
        "budget": effective_context_budget(32_768),
        "files": [
            {
                "name": "AGENTS.md",
                "chars": len(("Use tabs.\n" * 30).strip()),
                "tokens": session.context.estimate_tokens(("Use tabs.\n" * 30).strip()),
            }
        ],
    }
    assert 0 < req["tool_callable"] <= req["tool_schemas"]
    assert req["total_tokens"] > req["tool_tokens"] > 0


def test_selection_record_reports_wire_and_callable(monkeypatch, tmp_path):
    session, client = _offline_session(monkeypatch, tmp_path, 131_072)
    session.send("hello")
    record = session.agent._selection_ctx.step_record(step_index=0, turn_id="t1")
    assert record["wire_tools"] == len(client.payloads[-1]["tools"])
    assert record["wire_schema_tokens"] > 0
    assert record["callable_tools"] <= record["wire_tools"]


def test_wire_record_reaches_bridge_clients_in_both_shapes(monkeypatch, tmp_path):
    """A real step record built with ``wire=`` goes through the bridge: the
    canonical envelope validates and the legacy line carries the wire keys
    (review 2026-11-23: a ``schema_tokens_estimate.wire`` key raised in
    ``ToolSelection`` and dropped both lines)."""
    from r4.companion.agent import CompanionEvent, CompanionEventType
    from r4.companion.ui.bridge_server import CompanionBridgeServer

    session, _client = _offline_session(monkeypatch, tmp_path, 131_072)
    session.send("hello")
    record = session.agent._selection_ctx.step_record(step_index=0, turn_id="t1")
    lines: list[dict[str, Any]] = []
    bridge = _selection_bridge(lines)
    event = CompanionEvent(CompanionEventType.TOOL_SELECTION, "selection", record)
    CompanionBridgeServer._forward_event(bridge, event)
    canonical = [line for line in lines if line.get("type") == "tool_selection"]
    legacy = [line["event"]["data"] for line in lines if "event" in line]
    assert len(canonical) == 1 and len(legacy) == 1
    assert legacy[0]["wire_tools"] == record["wire_tools"] > 0
    assert legacy[0]["wire_schema_tokens"] == record["wire_schema_tokens"]


def _selection_bridge(lines: list[dict[str, Any]]) -> Any:
    """The slice of ``CompanionBridgeServer`` that ``_forward_event`` uses."""
    from r4.companion.ui.bridge_server import CompanionBridgeServer as Server

    bridge = SimpleNamespace(
        session=SimpleNamespace(session_id="s1"),
        _session_id_str=lambda: "s1",
        _emit_line=lines.append,
        _event_log=SimpleNamespace(append=lambda **_kw: None),
    )
    emit = Server._emit_canonical_tool_selection
    bridge._emit_canonical_tool_selection = lambda d: emit(bridge, d)
    bridge._tool_selection_event = lambda d: Server._tool_selection_event(bridge, d)
    bridge._coerce_selection_fields = Server._coerce_selection_fields
    return bridge


def test_wire_summary_line_names_schemas_and_callable():
    from r4.companion.tool_selection import selection_summary_line

    record = {
        "available_tools": 125,
        "candidate_tools": 30,
        "strategy": "passthrough",
        "wire_tools": 125,
        "callable_tools": 30,
        "wire_schema_tokens": 18_906,
        "filtered_out": {},
    }
    line = selection_summary_line(record)
    assert line == "125 tool schemas in request (~18.9k tokens), 30 callable"
    record["strategy"] = "family"
    assert selection_summary_line(record).endswith("30 callable (family)")


# -- compaction notice --------------------------------------------------------


class _Agent:
    def __init__(self) -> None:
        self.events: list[tuple[Any, str, dict[str, Any]]] = []

    def _emit(self, event_type: Any, message: str, data: dict[str, Any]) -> None:
        self.events.append((event_type, message, data))


def _always_compacting_ctx() -> Any:
    from r4.companion.context import ContextManager

    ctx = ContextManager(client=None, max_context_tokens=1_000)
    ctx.needs_compaction_for_payload = lambda **_kw: True  # type: ignore[method-assign]
    return ctx


def test_empty_history_is_not_announced_as_compacted():
    from r4.companion import session_turns

    agent = _Agent()
    out, error = session_turns.compact_turn_history(
        context_manager=_always_compacting_ctx(),
        agent=agent,
        user_message="ok",
        extra_system="",
        history=[],
        active_tools=[],
    )
    assert (out, error, agent.events) == ([], None, [])


def test_a_fit_that_drops_history_says_how_much_it_kept():
    from r4.companion import session_turns
    from r4.companion.agent import CompanionEventType
    from r4.companion.context import ContextManager

    ctx = ContextManager(client=None, max_context_tokens=6_000)
    # 2026-11-23 (hunt #23): the reply reserve scales with the budget (1,500
    # of 6,000 here, was 4,096), so the history needs more to overflow.
    history = [{"role": "user", "content": "x" * 20_000}, {"role": "assistant", "content": "ok"}]
    agent = _Agent()
    _extra, kept, _tools, error = session_turns.fit_turn_payload(
        context_manager=ctx,
        user_message="q",
        extra_system="",
        history=history,
        active_tools=[],
        agent=agent,
    )
    assert error is None
    assert len(kept) < len(history)
    [(event_type, message, data)] = agent.events
    assert event_type is CompanionEventType.CONTEXT_COMPACT
    assert message.startswith(f"history: kept {len(kept)} of 2 messages; tools 0 tokens, system ")
    assert data["how"] == "trim"
    assert ctx.last_history == (len(kept), 2)


# -- /context -----------------------------------------------------------------


def _context_app(last_request: dict[str, Any] | None) -> tuple[Any, list[str]]:
    lines: list[str] = []
    renderer = SimpleNamespace(system=lines.append, info=lines.append)
    totals = SimpleNamespace(
        total_prompt_tokens=451_280, total_completion_tokens=900, turns=[1, 2], messages=[]
    )
    context = SimpleNamespace(
        max_context_tokens=effective_context_budget(32_768),
        model_context_window=32_768,
        context_window_basis="endpoint",
        compaction_threshold=0.8,
        last_request=last_request,
    )
    return SimpleNamespace(session=totals, renderer=renderer, context_manager=context), lines


@pytest.fixture
def last_request() -> dict[str, Any]:
    return {
        "system_tokens": 712,
        "instruction_tokens": 2_190,
        "instruction_files": [
            {"name": "R4.md", "chars": 2_439},
            {"name": "AGENTS.md", "chars": 3_919},
        ],
        "skill_body_tokens": 800,
        "turn_context_tokens": 1_000,
        "tool_schemas": 30,
        "tool_callable": 25,
        "tool_tokens": 5_108,
        "history_tokens": 120,
        "history_kept": 2,
        "history_total": 2,
        "retrieval_tokens": 0,
        "message_tokens": 12,
        "reserve_tokens": 4_096,
        "window": 32_768,
        "budget": 25_395,
        "total_tokens": 9_142,
    }


def test_context_shows_the_last_request_before_session_totals(last_request):
    from r4.tui.commands import _cmd_context

    app, lines = _context_app(last_request)
    _cmd_context(app, [])
    text = "\n".join(lines)
    assert "  last request:    ~9,142 / 32,768 window (budget 25,395; estimate)" in lines
    assert "(R4.md 2,439 ch · AGENTS.md 3,919 ch)" in text
    assert "(30 schemas in request, 25 callable)" in text
    assert "(kept 2 of 2 messages)" in text
    assert "window: what the model server accepts" in text
    assert lines.index("Session totals (all calls; see /cost)") > lines.index(
        "  last request:    ~9,142 / 32,768 window (budget 25,395; estimate)"
    )
    assert "  prompt tokens:    451280" in lines


def test_context_before_any_turn_says_there_is_no_request_yet():
    from r4.tui.commands import _cmd_context

    app, lines = _context_app(None)
    _cmd_context(app, [])
    assert "  last request:     none yet (send a message, then run /context)" in lines


def test_tool_trim_fits_the_joined_array_not_only_the_per_tool_sum():
    """Per-tool estimates floor separately, so their sum undercounts the
    joined array by up to one token per tool; the trim must fit the array
    (review 2026-11-23: a trim 5 tokens over failed the turn)."""
    from r4.companion.context import ContextManager

    ctx = ContextManager(client=None, max_context_tokens=32_768)
    tools = [{"name": f"t{n:02d}", "description": "x" * (n % 7)} for n in range(40)]
    over = [
        budget
        for budget in range(20, ctx.estimate_tool_tokens(tools))
        if ctx.estimate_tool_tokens(ctx._trim_tools_to_budget(tools, budget)) > budget
    ]
    assert over == []
