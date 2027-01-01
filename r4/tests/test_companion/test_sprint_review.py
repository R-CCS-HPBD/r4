"""G15 (2026-10-29): externalized sprint evaluation — fresh-context grader,
rubric + hard thresholds, verdicts recorded on the contract."""

from __future__ import annotations

import json
from unittest.mock import MagicMock

import pytest

from r4.companion.agent import ResearchCompanion
from r4.companion.build_contract import start_build_contract
from r4.companion.context import ContextManager
from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.skills import SkillRegistry
from r4.companion.sprint_review import fail_note, parse_verdict
from r4.companion.subagent_types import SUBAGENT_TYPES

FEATURES = [
    {"description": "Level editor", "steps": ["open", "paint"]},
    {"description": "Play mode"},
]


def _verdict_client(payload: str) -> MagicMock:
    client = MagicMock()
    client._config.model = "test-model"
    client._request.return_value = MagicMock(
        content=payload,
        model="test-model",
        usage=MagicMock(prompt_tokens=3, completion_tokens=1, total_tokens=4),
        raw_response={
            "choices": [
                {"message": {"content": payload, "role": "assistant"}, "finish_reason": "stop"}
            ]
        },
    )
    return client


def _agent(client: MagicMock) -> ResearchCompanion:
    return ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=PermissionManager(mode=PermissionMode.TRUST),
    )


def test_parse_verdict_shapes() -> None:
    clean = parse_verdict('{"verdict": "pass", "findings": [], "summary": "works"}')
    assert clean["verdict"] == "pass"
    fenced = parse_verdict('Some prose\n```json\n{"verdict": "fail", "findings": []}\n```')
    assert fenced["verdict"] == "fail"
    broken = parse_verdict("no json here")
    assert broken["verdict"] == "error"
    assert "no parseable" in broken["summary"]


def _parsed(verdict: str, *findings: object) -> dict:
    return parse_verdict(json.dumps({"verdict": verdict, "findings": list(findings)}))


def test_a_finding_carries_its_file_and_line() -> None:
    """ADR-127 S3: both are always there, null where no place exists."""
    out = _parsed(
        "fail",
        {"file": "src/play.py", "line": "12-14", "detail": "dead"},
        {"file": "README.md", "detail": "stale"},
        {"line": 3, "detail": "`make smoke` exits 2"},
        "no test runs",
    )

    places = [(row["file"], row["line"]) for row in out["findings"]]
    assert places == [("src/play.py", 12), ("README.md", None), (None, None), (None, None)]
    assert out["findings"][3]["detail"] == "no test runs"


@pytest.mark.parametrize(
    ("verdict", "findings", "settled"),
    [
        ("fail", [{"detail": "the check does not run"}], "fail"),
        ("fail", [], "fail"),
        ("PASS", [], "pass"),
        ("pass", [{"severity": "warn", "detail": "long name"}], "pass"),
        ("pass", [{"severity": "fail", "detail": "dead button"}], "fail"),
        ("pass", [{"detail": "dead button"}], "fail"),
        ("mostly fine", [], "error"),
        ("pass", ["none"], "pass"),
        ("pass", ["No findings."], "pass"),
        ("pass", [{"criterion": "Functionality", "file": "N/A", "detail": "none"}], "pass"),
        ("pass", [{"severity": "info", "detail": "long name"}], "pass"),
        ("pass", [{"criterion": "Functionality", "severity": "fail", "detail": ""}], "fail"),
        ("pass", [{"criterion": "dead button"}], "fail"),
        ("pass", ["none of the checks run"], "fail"),
        ("fail", ["none"], "fail"),
    ],
)
def test_a_failure_never_becomes_a_pass(verdict: str, findings: list, settled: str) -> None:
    assert _parsed(verdict, *findings)["verdict"] == settled


def test_a_placeholder_is_not_a_finding() -> None:
    out = parse_verdict('{"verdict": "pass", "findings": "none"}')

    assert (out["verdict"], out["findings"]) == ("pass", [])


@pytest.mark.parametrize(
    ("file", "line", "place"),
    [
        ("a.py", "L12", ("a.py", 12)),
        ("a.py", "line 12", ("a.py", 12)),
        ("a.py:12", None, ("a.py", 12)),
        ("a.py:12:5", None, ("a.py", 12)),
        ("a.py:12-14", 13, ("a.py", 13)),
        ("N/A", 3, (None, None)),
        ("none", None, (None, None)),
    ],
)
def test_common_notations_keep_the_place(file: str, line: object, place: tuple) -> None:
    row = _parsed("fail", {"file": file, "line": line, "detail": "dead"})["findings"][0]

    assert (row["file"], row["line"]) == place


def test_a_reply_that_is_not_an_object_is_an_error() -> None:
    assert parse_verdict("[]")["verdict"] == "error"


def test_the_author_is_told_when_no_finding_names_a_file() -> None:
    assert "all the same" in fail_note([{"file": None}])
    assert "all the same" in fail_note([])
    assert "all the same" not in fail_note([{"file": None}, {"file": "a.py"}])


VERDICT_JSON = json.dumps(
    {
        "verdict": "fail",
        "findings": [
            {"criterion": "Functionality", "severity": "fail", "detail": "play button dead"}
        ],
        "summary": "core loop does not run",
    }
)


def _fresh_tool(name: str) -> dict:
    return {
        "name": name,
        "description": f"{name} tool",
        "parameters": {"type": "object", "properties": {}},
    }


def _review_agent(tmp_path, monkeypatch: pytest.MonkeyPatch) -> ResearchCompanion:
    monkeypatch.chdir(tmp_path)
    start_build_contract(str(tmp_path), "retro maker", FEATURES, smoke_command="make smoke")
    agent = _agent(_verdict_client(VERDICT_JSON))
    agent._delegable_tools = [
        _fresh_tool(name) for name in ("shell_exec", "file_read", "file_write")
    ]
    return agent


def test_review_verdict_is_returned_and_recorded(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _review_agent(tmp_path, monkeypatch)
    out = json.loads(agent.run_sprint_review("the play mode"))
    assert out["verdict"] == "fail"
    assert out["next"] == "F-01"
    assert "fix the findings" in out["note"]
    reviews = (tmp_path / ".r4/build/retro-maker/reviews.jsonl").read_text()
    assert '"verdict": "fail"' in reviews
    progress = (tmp_path / ".r4/build/retro-maker/progress.md").read_text()
    assert "REVIEW FAIL" in progress


def test_evaluator_gets_fresh_context_and_read_only_tools(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = _review_agent(tmp_path, monkeypatch)
    agent.run_sprint_review("the play mode")
    child_payload = agent.client._request.call_args_list[-1].args[0]
    texts = json.dumps(child_payload["messages"])
    assert "skeptical" in texts or "QA evaluator" in texts
    assert "Level editor" in texts
    child_tools = {t["function"]["name"] for t in child_payload.get("tools") or []}
    assert "file_write" not in child_tools
    # The rubric has no word that selects the shell family.
    assert {"file_read", "shell_exec"} <= child_tools


def test_the_contract_review_is_a_review_sub_agent(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ADR-127 S3: the type's prompt, tools and model; never the fast role."""
    agent = _review_agent(tmp_path, monkeypatch)
    monkeypatch.setattr("r4.companion.agent._fast_role_model", lambda _client: "svc-fast")
    monkeypatch.delenv("R4_REVIEW_MODEL", raising=False)
    spawn = MagicMock(return_value=VERDICT_JSON)
    monkeypatch.setattr(agent, "spawn_subagent", spawn)

    out = json.loads(agent.run_sprint_review())

    asked = spawn.call_args.kwargs
    assert asked["system"] == SUBAGENT_TYPES["review"].system_prompt
    assert [tool["name"] for tool in asked["tools"]] == ["shell_exec", "file_read"]
    assert asked["model"] == "test-model"
    assert out["findings"][0]["file"] is None
    assert "Reproduce the failure" in out["note"]


def test_the_review_runs_on_the_review_model(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _review_agent(tmp_path, monkeypatch)
    monkeypatch.setattr("r4.companion.agent._fast_role_model", lambda _client: "svc-fast")
    monkeypatch.setenv("R4_REVIEW_MODEL", "careful-model")

    agent.run_sprint_review()

    assert agent.client._request.call_args_list[-1].args[0]["model"] == "careful-model"


def test_review_without_contract_errors(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    agent = _agent(_verdict_client("{}"))
    out = json.loads(agent.run_sprint_review())
    assert "no build contract" in out["error"]


def test_completed_contract_is_not_reviewed(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    from r4.companion.build_contract import mark_feature_passed

    monkeypatch.chdir(tmp_path)
    start_build_contract(str(tmp_path), "tiny", [{"description": "one"}])
    mark_feature_passed(str(tmp_path), "F-01", "checked")
    agent = _agent(_verdict_client("{}"))
    out = json.loads(agent.run_sprint_review())
    assert "complete" in out["error"]


def test_review_tool_wiring_and_profile(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("R4_AGENT_PROFILE", raising=False)
    agent = _agent(_verdict_client("{}"))
    wired = agent._with_async_agent_tools([{"name": "file_read"}])
    assert "build_contract_review" in {tool["name"] for tool in wired}
    monkeypatch.setenv("R4_AGENT_PROFILE", "terminal")
    wired = agent._with_async_agent_tools([{"name": "file_read"}])
    assert "build_contract_review" not in {tool["name"] for tool in wired}
