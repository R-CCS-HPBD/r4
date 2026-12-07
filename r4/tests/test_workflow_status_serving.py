"""``r4 workflow status`` with the DAG, serve badges and the serving table
(slice 5c): one GET for status + detail, ``execution.serving`` formatted by
:mod:`r4.workflow_serving`, columns that follow the terminal width."""

from __future__ import annotations

import json
from argparse import Namespace
from typing import Any

import pytest
from r4_contracts.workflows import WorkflowStatus

from r4._cli import workflow as cli

_STEPS = [
    {"name": "fetch"},
    {"name": "segment", "depends_on": ["fetch"]},
    {"name": "measure", "depends_on": ["fetch"]},
    {"name": "report", "depends_on": ["segment", "measure"]},
]


def _row(**extra: Any) -> dict[str, Any]:
    row = {
        "key": "e1",
        "model": "sam3.1",
        "variant": "fp16",
        "origin": "started",
        "visibility": "full",
        "status": "ready",
        "job_id": "ep-7f3a",
        "hard_deadline": True,
        "serve_remaining_sec": 4320,
        "serve_ceiling_at": "2026-12-05T12:00:00",
        "keep": "run",
        "keep_source": "policy",
        "steps": ["segment"],
    }
    row.update(extra)
    return row


def _serving(**extra: Any) -> dict[str, Any]:
    block: dict[str, Any] = {
        "v": 1,
        "run_terminal": False,
        "endpoints": [
            _row(),
            _row(
                key="e2",
                model="qwen3-32b",
                variant=None,
                status="provisioning",
                job_id="ep-91bc",
                serve_remaining_sec=None,
                serve_ceiling_at=None,
                keep_source="default",
                steps=["measure"],
            ),
        ],
        "steps": {
            "segment": {"endpoint": "e1", "phase": "routed"},
            "measure": {
                "endpoint": "e2",
                "phase": "waiting",
                "wait": {"status": "provisioning", "since": 1.0, "gives_up_in_sec": 2400},
            },
            "report": {"endpoint": None, "phase": "planned", "model": None, "requires": ["llm"]},
        },
    }
    block.update(extra)
    return block


def _detail(serving: Any = "default", **extra: Any) -> dict[str, Any]:
    detail: dict[str, Any] = {
        "execution_id": "3f9c2a61",
        "status": "running",
        "workflow_name": "cell-seg",
        "workflow_version": "1.4.0",
        "progress": 0.4,
        "steps": [
            {"name": "fetch", "status": "succeeded"},
            {"name": "segment", "status": "running"},
            {"name": "measure", "status": "running"},
        ],
    }
    if serving == "default":
        detail["serving"] = _serving()
    elif serving != "absent":
        detail["serving"] = serving
    detail.update(extra)
    return detail


class _Wf:
    """status_with_detail answers from one record; every call is logged."""

    def __init__(self, detail: dict[str, Any], steps: list | None = None) -> None:
        self.detail = detail
        self.steps = steps
        self.calls: list[tuple] = []

    def status_with_detail(self, execution_id: str):
        self.calls.append(("status_with_detail", execution_id))
        status = WorkflowStatus(
            execution_id=self.detail.get("execution_id", execution_id),
            workflow_name=self.detail.get("workflow_name", ""),
            status=self.detail.get("status", "unknown"),
            progress=float(self.detail.get("progress") or 0.0),
            workflow_version=self.detail.get("workflow_version"),
        )
        return status, self.detail

    def describe(self, name: str, version: str | None = None) -> dict:
        self.calls.append(("describe", name, version))
        if self.steps is None:
            raise RuntimeError("HTTP 404: not found")
        return {"steps": self.steps}

    def status(self, execution_id: str):  # pragma: no cover - must not be called
        raise AssertionError("status must come from status_with_detail")

    def get_execution_detail(self, execution_id: str):  # pragma: no cover
        raise AssertionError("status must not GET the record twice")


def _args(**extra: Any) -> Namespace:
    values = {
        "execution_id": "3f9c2a61",
        "as_json": False,
        "watch": False,
        "no_graph": False,
        "interval": 2.0,
    }
    values.update(extra)
    return Namespace(**values)


def _run(capsys, wf: _Wf, monkeypatch, columns: int = 120, **extra: Any) -> str:
    monkeypatch.setenv("COLUMNS", str(columns))
    assert cli._cmd_status(wf, _args(**extra)) == 0
    return capsys.readouterr().out


def test_status_prints_dag_and_serving_table(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail(), _STEPS), monkeypatch)
    assert out == _MOCKUP


_MOCKUP = """\
execution_id : 3f9c2a61
status       : running
workflow     : cell-seg@1.4.0
progress     : 40.0%

L0 ● [STEP] fetch
L1 ◐ [STEP] segment ← fetch
     └ serve: ● READY sam3.1/fp16 1h12m left
L1 ◐ [STEP] measure ← fetch
     └ serve: ◦ WAITING qwen3-32b · PROVISIONING · gives up in 40m
L2 ○ [STEP] report ← segment, measure
     └ serve: ◦ PLANNED any llm model

serving (2 endpoints · 1/2 ready)
  STATE           MODEL        REMAINING     KEEP           ORIGIN   ENDPOINT  STEPS
  ● READY         sam3.1/fp16  1h12m left    run            started  ep-7f3a   segment
  ◦ PROVISIONING  qwen3-32b    window@ready  run (default)  started  ep-91bc   measure
  extend: r4 endpoint extend ep-7f3a --by 30m
"""


def test_status_one_detail_get(capsys, monkeypatch):
    wf = _Wf(_detail(), _STEPS)
    _run(capsys, wf, monkeypatch)
    assert wf.calls == [
        ("status_with_detail", "3f9c2a61"),
        ("describe", "cell-seg", "1.4.0"),
    ]


def test_status_json_keeps_contract_keys_and_adds_serving(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail(), _STEPS), monkeypatch, as_json=True)
    payload = json.loads(out)
    assert {"execution_id", "status", "progress", "workflow_version"} <= set(payload)
    assert payload["serving"] == _serving()
    rows = {step["name"]: step for step in payload["steps"]}
    assert rows["segment"] == {
        "name": "segment",
        "status": "running",
        "depends_on": ["fetch"],
        "layer": 1,
        "serving": {"endpoint": "e1", "phase": "routed"},
    }
    assert rows["fetch"]["serving"] is None
    assert rows["report"]["layer"] == 2
    # The server's StepProgress word, not the graph glyph alias ("completed").
    assert rows["fetch"]["status"] == "succeeded"
    assert rows["report"]["status"] == "pending"


def test_status_json_old_server_serving_null(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail("absent"), _STEPS), monkeypatch, as_json=True)
    assert json.loads(out)["serving"] is None


def test_status_old_server_note(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail("absent"), _STEPS), monkeypatch)
    assert "L0 ● [STEP] fetch" in out
    assert "└ serve:" not in out
    assert out.rstrip().endswith("serving: not reported by this server")


def test_status_record_gone_note(capsys, monkeypatch):
    gone = {"v": 1, "unavailable": "record_not_in_memory"}
    out = _run(capsys, _Wf(_detail(gone), _STEPS), monkeypatch)
    assert "serving: detail unavailable (run record not in memory)" in out
    assert "STATE" not in out


def test_status_empty_serving_prints_nothing(capsys, monkeypatch):
    empty = {"v": 1, "run_terminal": False, "endpoints": [], "steps": {}}
    out = _run(capsys, _Wf(_detail(empty), _STEPS), monkeypatch)
    assert "serv" not in out
    assert out.endswith("L2 ○ [STEP] report ← segment, measure\n")


def test_status_shared_row_no_endpoint_id(capsys, monkeypatch):
    """A shared row that (by a server bug) still carries the owner's job id
    and error: the client applies visibility itself and prints neither."""
    shared = _row(visibility="shared", keep=None, error="owner-secret")
    block = _serving(endpoints=[shared], steps={"segment": {"endpoint": "e1", "phase": "routed"}})
    out = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch)
    row = next(line for line in out.splitlines() if "● READY" in line and "└" not in line)
    assert "shared" in row
    assert row.split()[-2:] == ["-", "segment"]
    assert "ep-7f3a" not in out and "owner-secret" not in out
    assert "extend:" not in out


@pytest.mark.parametrize("columns", [120, 60])
def test_status_hidden_row_carrying_ids_prints_none(capsys, monkeypatch, columns):
    hidden = _row(visibility="hidden", error="owner-secret", release="pending")
    block = _serving(endpoints=[hidden], steps={"segment": {"endpoint": "e1", "phase": "routed"}})
    out = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch, columns=columns)
    assert "⊘ NOT VISIBLE sam3.1" in out
    for leaked in ("ep-7f3a", "owner-secret", "fp16", "left", "release", "extend:"):
        assert leaked not in out


def test_status_newer_format_notice(capsys, monkeypatch):
    block = _serving(v=2)
    out = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch)
    assert out.rstrip().endswith("serving: newer format (v2), update r4")
    assert "└ serve:" not in out and "STATE" not in out


def test_status_table_keep_cell_carries_release_and_origin(capsys, monkeypatch):
    pending = _row(origin="reused", release="pending")
    block = _serving(endpoints=[pending], steps={})
    wide = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch, columns=120)
    assert "run · release pending" in wide
    assert "reused" in wide.split("run · release pending")[1].split("\n")[0]
    medium = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch, columns=80)
    assert "run · reused · release pending" in medium


def test_status_title_counts_hosted_rows_apart(capsys, monkeypatch):
    hosted = {
        "key": "e3",
        "model": "gpt-x",
        "origin": "external",
        "visibility": "full",
        "steps": ["c"],
    }
    block = _serving(endpoints=[*_serving()["endpoints"], hosted])
    out = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch)
    assert "serving (2 endpoints · 1/2 ready · 1 hosted)" in out
    only = _serving(endpoints=[hosted], steps={})
    assert "serving (1 hosted)" in _run(capsys, _Wf(_detail(only), _STEPS), monkeypatch)


def test_status_narrow_title_is_cut_hints_are_not(capsys, monkeypatch):
    kept = _row(keep="window", keep_source="kept", release="pending")
    block = _serving(run_terminal=True, endpoints=[kept], steps={})
    out = _run(capsys, _Wf(_detail(block, status="completed"), None), monkeypatch, columns=40)
    title = next(line for line in out.splitlines() if line.startswith("serving ("))
    assert len(title) == 40 and title.endswith("…")
    assert "  extend: r4 endpoint extend ep-7f3a --by 30m" in out
    hints = ("  extend:", "  now:")
    assert all(len(line) <= 40 for line in out.splitlines() if not line.startswith(hints))


def test_status_table_narrow_80_drops_columns(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail(), _STEPS), monkeypatch, columns=80)
    header = next(line for line in out.splitlines() if line.lstrip().startswith("STATE"))
    assert "ORIGIN" not in header and "ENDPOINT" not in header
    assert "STEPS" in header
    assert all(len(line) <= 80 for line in out.splitlines() if "extend:" not in line)


def test_status_table_60_two_line(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail(), _STEPS), monkeypatch, columns=60)
    lines = out.splitlines()
    assert not any(line.lstrip().startswith("STATE") for line in lines)
    first = lines.index("  ● READY sam3.1/fp16 1h12m left · keep:run")
    assert lines[first + 1] == "    started · ep-7f3a · steps: segment"


def test_status_adhoc_run_serving_without_dag(capsys, monkeypatch):
    wf = _Wf(_detail(), steps=None)
    out = _run(capsys, wf, monkeypatch)
    assert "[STEP]" not in out
    assert "serving (2 endpoints · 1/2 ready)" in out
    assert "serving steps" in out
    assert "  report   ◦ PLANNED any llm model" in out


def test_status_no_graph_flag_skips_the_dag(capsys, monkeypatch):
    out = _run(capsys, _Wf(_detail(), _STEPS), monkeypatch, no_graph=True)
    assert "[STEP]" not in out
    assert "serving steps" in out


def test_status_esc_in_server_strings_stripped(capsys, monkeypatch):
    evil = _row(model="sam\x1b[31m3.1", variant="fp\x9b16", error="boom\x07\x1b]0;x\x07")
    block = _serving(endpoints=[evil], steps={"seg\x1bment": {"endpoint": "e1", "phase": "routed"}})
    out = _run(capsys, _Wf(_detail(block), steps=None), monkeypatch)
    assert "\x1b" not in out and "\x9b" not in out and "\x07" not in out
    assert "sam[31m3.1/fp16" in out
    assert "    error: boom]0;x" in out


def test_status_esc_in_describe_and_header_stripped(capsys, monkeypatch):
    """Workflow definitions are user-uploaded: step names, ids, depends_on
    and the run's status / workflow strings reach the DAG and the header."""
    steps = [
        {"name": "fe\x1b]0;pwn\x07tch"},
        {"name": "seg\x9b2Jment", "depends_on": ["fe\x1b]0;pwn\x07tch"], "action": "a\x1b[1m"},
    ]
    detail = _detail("absent", status="run\x1bning", workflow_name="cell\x9b-seg")
    out = _run(capsys, _Wf(detail, steps), monkeypatch)
    assert "\x1b" not in out and "\x9b" not in out and "\x07" not in out
    assert "L1 ○ [STEP] seg2Jment ← fe]0;pwntch" in out
    assert "status       : running" in out
    assert "workflow     : cell-seg@1.4.0" in out


@pytest.mark.parametrize(
    ("extra", "hint"),
    [
        ({}, True),
        ({"visibility": "shared", "job_id": None}, False),
        ({"hard_deadline": False, "serve_remaining_sec": None, "expires_in_sec": 60}, False),
        ({"serve_remaining_sec": None}, False),
        ({"status": "expired"}, False),
    ],
)
def test_status_extend_hint_full_hard_only(capsys, monkeypatch, extra, hint):
    block = _serving(endpoints=[_row(**extra)], steps={})
    out = _run(capsys, _Wf(_detail(block), _STEPS), monkeypatch)
    assert ("extend: r4 endpoint extend ep-7f3a --by 30m" in out) is hint


def test_status_terminal_run_as_of_run_end(capsys, monkeypatch):
    kept = _row(keep="window", keep_source="kept", hard_deadline=False, expires_in_sec=600)
    block = _serving(run_terminal=True, endpoints=[kept], steps={})
    out = _run(capsys, _Wf(_detail(block, status="completed"), _STEPS), monkeypatch)
    assert "serving (1 endpoint · 1/1 ready) (as of run end)" in out
    assert "  now: r4 endpoint list" in out


def test_status_watch_flag_delegates_to_watch(monkeypatch):
    seen = []
    monkeypatch.setattr(cli, "_cmd_watch", lambda wf, args: seen.append(args) or 7)
    assert cli._cmd_status(_Wf(_detail()), _args(watch=True)) == 7
    assert len(seen) == 1


# ── logs and show --graph ─────────────────────────────────────────────────


class _LogsWf:
    def __init__(self, detail: dict[str, Any]) -> None:
        self.detail = detail

    def get_execution_detail(self, execution_id: str) -> dict[str, Any]:
        return self.detail


def _wait(since: float, *, resolved: bool = False, gave_up: bool = False) -> dict[str, Any]:
    """UMRS WaitFacts as StepProgress.to_dict sends them, under
    ``extra["endpoint_wait"][<model>]``."""
    return {
        "status": "provisioning",
        "since": since,
        "gives_up_at": since + 3600.0,
        "resolved": resolved,
        "gave_up": gave_up,
    }


def test_logs_names_the_endpoint_failure_and_the_wait(capsys):
    refused = _row(key="e3", model="vit-l", variant=None, origin="refused", error="quota\x1b[0m")
    block = _serving(
        endpoints=[refused],
        steps={
            "classify": {"endpoint": None, "phase": "routing_error", "model": "vit-l"},
            "measure": {"endpoint": None, "phase": "gave_up", "model": "qwen3-32b"},
            "rank": {"endpoint": "e3", "phase": "planned"},
        },
    )
    steps = [
        {"name": "classify", "status": "failed"},
        {
            "name": "measure",
            "status": "failed",
            "started_at": 100.0,
            "finished_at": 820.0,
            "extra": {"endpoint_wait": {"qwen3-32b": _wait(100.0, gave_up=True)}},
        },
        {
            "name": "rank",
            "status": "failed",
            "extra": {"endpoint_wait": {"vit-l": _wait(5.0, resolved=True)}},
        },
        {"name": "fetch", "status": "succeeded"},
    ]
    wf = _LogsWf({"execution_id": "x1", "status": "failed", "steps": steps, "serving": block})
    args = Namespace(execution_id="x1", step=None, tail=40, as_json=False)
    assert cli._cmd_logs(wf, args) == 0
    out = capsys.readouterr().out
    assert "   endpoint for vit-l: NO ROUTE" in out
    assert "   endpoint for qwen3-32b: GAVE UP" in out
    assert "   waited 12m for an endpoint" in out
    assert "   endpoint for vit-l: REFUSED · error: quota[0m" in out
    assert "   waited for an endpoint (the step time includes the wait)" in out
    fetch = out.split("── fetch")[1]
    assert "endpoint" not in fetch.split("──")[0].split("UMRS records")[0]


def test_logs_old_server_unchanged(capsys):
    steps = [{"name": "fetch", "status": "succeeded"}]
    wf = _LogsWf({"execution_id": "x1", "status": "completed", "steps": steps})
    cli._cmd_logs(wf, Namespace(execution_id="x1", step=None, tail=40, as_json=False))
    assert "endpoint for" not in capsys.readouterr().out


def _waited(status: str, facts: dict[str, Any], **step: Any) -> str:
    from r4._cli._serving_status import waited_note

    return waited_note(
        {"name": "s", "status": status, "extra": {"endpoint_wait": {"m": facts}}, **step}
    )


def test_waited_note_open_wait_is_not_past_tense():
    assert _waited("running", _wait(1.0)) == "waiting for an endpoint"
    assert _waited("failed", _wait(1.0)) == ""
    assert _waited("succeeded", _wait(1.0, resolved=True)) == (
        "waited for an endpoint (the step time includes the wait)"
    )


def test_waited_note_reads_the_top_level_shape_as_a_tolerance():
    from r4._cli._serving_status import waited_note

    step = {"finished_at": 160.0, "endpoint_wait": {"since": 100.0, "gave_up": True}}
    assert waited_note(step) == "waited 1m for an endpoint"


@pytest.mark.parametrize("bad", [float("inf"), float("-inf"), float("nan")])
def test_non_finite_numbers_do_not_crash(bad):
    from r4._cli._serving_status import endpoint_policy_text

    assert _waited("failed", _wait(100.0, gave_up=True), finished_at=bad) == (
        "waited for an endpoint (the step time includes the wait)"
    )
    assert _waited("failed", {**_wait(1.0, gave_up=True), "since": bad}, finished_at=9.0) == ""
    step = {"name": "s", "model": "m1", "endpoint": {"serve": bad, "lead": bad, "keep": "run"}}
    assert endpoint_policy_text(step) == "m1 · keep:run"


class _ShowWf:
    def __init__(self, steps: list) -> None:
        self.steps = steps

    def describe(self, name: str, version: str | None = None) -> dict:
        return {"workflow_name": name, "steps": self.steps}


def _show(capsys, steps: list) -> str:
    args = Namespace(
        workflow_name="cell-seg", version=None, graph=True, mermaid=False, as_json=False
    )
    assert cli._cmd_show(_ShowWf(steps), args) == 0
    return capsys.readouterr().out


def test_show_graph_prints_endpoint_policy(capsys):
    policy = {"serve": 7200, "start": "after_gate", "lead": "10m", "keep": "run"}
    steps = [
        {"name": "fetch"},
        {"name": "segment", "depends_on": ["fetch"], "model": "sam3.1", "endpoint": policy},
        {"name": "report", "depends_on": ["segment"], "requires": ["llm"], "endpoint": {}},
    ]
    out = _show(capsys, steps)
    assert (
        "L1 ○ [STEP] segment ← fetch\n"
        "     └ serve: sam3.1 · serve:2h00m · start:after_gate lead:10m · keep:run\n"
    ) in out
    assert "     └ serve: any llm model\n" in out


def test_show_graph_without_policy_unchanged(capsys):
    out = _show(capsys, _STEPS)
    assert out == (
        "L0 ○ [STEP] fetch\n"
        "L1 ○ [STEP] segment ← fetch\n"
        "L1 ○ [STEP] measure ← fetch\n"
        "L2 ○ [STEP] report ← segment, measure\n"
    )
