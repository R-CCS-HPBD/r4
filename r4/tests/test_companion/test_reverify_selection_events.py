"""Re-verification 2026-11-23: selection, skill and /context events.

#1 (regression from ledger 365): on a window of at most 32k tokens the
default strategy is ``family``, which the canonical ``ToolSelection`` did not
accept, so no tool_selection line (canonical or legacy) reached the TUI; the
envelope also had no wire counts. #3: keyword skill activation only reached
the log. #12: /context's total was not marked as an estimate, gave per-file
sizes in characters only, hid the 8,000-char cap and used a different
tool-token estimator than the selection record.
"""

from __future__ import annotations

import logging
from typing import Any

import pytest

from .test_small_window_context import _offline_session, _selection_bridge


def _record(**over: Any) -> dict[str, Any]:
    record: dict[str, Any] = {
        "turn_id": "t1",
        "step_index": 0,
        "available_tools": 125,
        "discovered": {"session_registered": 125},
        "filtered_out": {},
        "candidate_tools": 27,
        "selected_tools": ["file_read"],
        "selected_skills": [],
        "strategy": "family",
        "ranking": None,
        "selection_latency_ms": 0,
        "schema_tokens_estimate": {"before": 18_600, "after": 4_100},
        "wire_tools": 34,
        "callable_tools": 27,
        "wire_schema_tokens": 5_303,
    }
    record.update(over)
    return record


def _forward(bridge: Any, record: dict[str, Any]) -> None:
    from r4.companion.agent import CompanionEvent, CompanionEventType
    from r4.companion.ui.bridge_server import CompanionBridgeServer

    event = CompanionEvent(CompanionEventType.TOOL_SELECTION, "selection", record)
    CompanionBridgeServer._forward_event(bridge, event)


def _canonical(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [line["payload"] for line in lines if line.get("type") == "tool_selection"]


def _legacy(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [line["event"]["data"] for line in lines if "event" in line]


# -- #1 tool_selection on a 32k window ----------------------------------------


def test_family_record_reaches_the_bridge_as_one_canonical_line_with_wire_counts():
    lines: list[dict[str, Any]] = []
    _forward(_selection_bridge(lines), _record())
    canonical = _canonical(lines)
    assert len(canonical) == 1
    payload = canonical[0]
    assert payload["strategy"] == "family"
    wire = {key: payload[key] for key in ("wire_tools", "callable_tools", "wire_schema_tokens")}
    assert wire == {"wire_tools": 34, "callable_tools": 27, "wire_schema_tokens": 5_303}
    assert len(_legacy(lines)) == 1


def test_a_record_the_envelope_rejects_still_sends_the_legacy_line(caplog):
    lines: list[dict[str, Any]] = []
    with caplog.at_level(logging.WARNING, logger="r4.companion.ui.bridge_server"):
        _forward(_selection_bridge(lines), _record(strategy="no-such-strategy"))
    assert _canonical(lines) == []
    assert _legacy(lines)[0]["strategy"] == "no-such-strategy"
    assert any("tool_selection envelope dropped" in r.getMessage() for r in caplog.records)


def test_wire_counts_are_optional_and_never_negative():
    from r4.companion.control_schema import ToolSelection, from_dict, to_dict

    assert ToolSelection().wire_tools is None
    event = ToolSelection(strategy="family", wire_tools=34, callable_tools=27, wire_schema_tokens=9)
    assert from_dict(to_dict(event)) == event
    with pytest.raises(ValueError, match="wire_tools"):
        ToolSelection(wire_tools=-1)


def test_every_strategy_the_selector_resolves_is_a_valid_envelope_strategy(monkeypatch):
    from r4.companion.control_schema import _SELECTION_STRATEGIES, ToolSelection
    from r4.companion.tool_selection import _STRATEGIES, resolve_strategy

    monkeypatch.delenv("R4_TOOL_SELECTION_STRATEGY", raising=False)
    assert _STRATEGIES == _SELECTION_STRATEGIES
    for window in (8_192, 32_768, 131_072, None):
        assert ToolSelection(strategy=resolve_strategy(window)).strategy


def test_a_real_32k_turn_reaches_bridge_clients(monkeypatch, tmp_path):
    """End to end: a live step record at a 32k window (strategy family)
    passes the canonical envelope with its wire counts."""
    session, client = _offline_session(monkeypatch, tmp_path, 32_768)
    session.send("hello")
    record = session.agent._selection_ctx.step_record(step_index=0, turn_id="t1")
    lines: list[dict[str, Any]] = []
    _forward(_selection_bridge(lines), record)
    canonical = _canonical(lines)
    assert len(canonical) == 1 and canonical[0]["strategy"] == "family"
    assert canonical[0]["wire_tools"] == len(client.payloads[-1]["tools"])


# -- #3 skill activation notice -----------------------------------------------


def _residual_skill(**over: Any) -> Any:
    from r4.companion.skills import Skill

    fields: dict[str, Any] = {
        "name": "residual-report",
        "description": "Residual reports",
        "system_prompt": "Report residuals per phase.",
        "keywords": ["residual"],
        "source": "project",
    }
    fields.update(over)
    return Skill(**fields)


def test_auto_activate_names_the_keyword_and_the_dependency_trigger():
    from r4.companion.skills import Skill, SkillRegistry

    registry = SkillRegistry()
    registry.register(Skill(name="tables", description="t", system_prompt="t", source="project"))
    registry.register(_residual_skill(dependencies=["tables"]))
    activated = registry.auto_activate("plot the residual by phase")
    triggers = {str(name): getattr(name, "trigger", "") for name in activated}
    assert triggers["residual-report"] == 'keyword "residual"'
    assert triggers["tables"] == "needed by residual-report"


def test_a_residual_message_puts_the_activation_on_the_turns_first_record(monkeypatch, tmp_path):
    session, _client = _offline_session(monkeypatch, tmp_path, 32_768)
    session.skills.register(_residual_skill())
    events: list[Any] = []
    session.agent.on_event(events.append)
    session.send("Explain the residual of station JHT.")
    lines: list[dict[str, Any]] = []
    bridge = _selection_bridge(lines)
    bridge.session = session
    first = next(e for e in events if e.event_type.value == "tool_selection")
    _forward(bridge, first.data)
    _forward(bridge, first.data)
    canonical = _canonical(lines)
    expected = [{"name": "residual-report", "trigger": 'keyword "residual"'}]
    assert canonical[0]["skills_activated"] == expected
    assert _legacy(lines)[0]["skills_activated"] == expected
    assert canonical[1]["skills_activated"] == []


class _Registry:
    """A stand-in skill registry (hashable and weakly referenceable)."""


def test_turn_activations_are_taken_once_and_replaced_each_turn():
    from r4.companion.session_flow import _note_turn_skill_activations, take_turn_skill_activations
    from r4.companion.skills import ActivatedSkill

    registry = _Registry()
    _note_turn_skill_activations(registry, [ActivatedSkill.of("a", 'keyword "x"')])
    _note_turn_skill_activations(registry, [ActivatedSkill.of("b", 'keyword "y"')])
    assert take_turn_skill_activations(registry) == [{"name": "b", "trigger": 'keyword "y"'}]
    assert take_turn_skill_activations(registry) == []
    assert take_turn_skill_activations(None) == []


# -- #12 /context -------------------------------------------------------------


def test_context_tool_tokens_use_the_selection_records_estimator(monkeypatch, tmp_path):
    session, _client = _offline_session(monkeypatch, tmp_path, 32_768)
    session.send("hello")
    record = session.agent._selection_ctx.step_record(step_index=0, turn_id="t1")
    assert session.context.last_request["tool_tokens"] == record["wire_schema_tokens"]


def test_last_request_gives_tokens_per_instruction_file_and_the_cap(monkeypatch, tmp_path):
    (tmp_path / "AGENTS.md").write_text("Use tabs.\n" * 30, encoding="utf-8")
    session, _client = _offline_session(monkeypatch, tmp_path, 32_768)
    session.send("hello")
    req = session.context.last_request
    (entry,) = req["instruction_files"]
    assert entry["tokens"] == session.context.estimate_tokens(("Use tabs.\n" * 30).strip())
    assert req["instruction_cap_chars"] == 8_000


def test_context_marks_the_total_as_an_estimate_and_shows_tokens_per_file():
    from r4.tui.commands import _instruction_files_note, _last_request_total_line

    total = _last_request_total_line({"total_tokens": 9_142, "budget": 25_395, "window": 32_768})
    assert total == "  last request:    ~9,142 / 32,768 window (budget 25,395; estimate)"
    files = [{"name": "R4.md", "chars": 2_439, "tokens": 610}, {"name": "AGENTS.md", "chars": 60}]
    note = _instruction_files_note(files, 8_000)
    assert note == "R4.md ~610 tok (2,439 ch) · AGENTS.md 60 ch; cap 8,000 ch"
