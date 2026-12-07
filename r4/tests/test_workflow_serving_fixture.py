"""The serving wording against the shared golden file (slice 5b).

``contracts/workflow-serving/v1/cases.json`` is also read by
``packages/r4-tui-v3/tests/workflow-serving.test.ts``: one wording, two
formatters.
"""

from __future__ import annotations

import ast
import json
from pathlib import Path
from typing import Any

import pytest

from r4 import workflow_serving as ws

_REPO = Path(__file__).resolve().parents[2]
_CASES: dict[str, Any] = json.loads(
    (_REPO / "contracts" / "workflow-serving" / "v1" / "cases.json").read_text(encoding="utf-8")
)
_GLYPHS_TS = _REPO / "packages" / "r4-console-core" / "src" / "render" / "glyphs.ts"


def _ids(rows: list[dict[str, Any]]) -> list[str]:
    return [str(row["name"]) for row in rows]


def _view(name: str) -> ws.ServingView | None:
    return ws.serving_view(_CASES["views"][name])


def _endpoint_actual(case: dict[str, Any]) -> dict[str, Any]:
    row = ws.parse_endpoint(case["input"])
    width, ascii_set = case.get("width"), bool(case.get("ascii"))
    state, word = ws.endpoint_state(row)
    return {
        "state": state,
        "glyph": ws.glyph(state),
        "glyph_ascii": ws.glyph(state, ascii=True),
        "word": word,
        "time": ws.time_text(row),
        "badge": ws.endpoint_badge(row, ascii=ascii_set, width=width),
        "line": ws.endpoint_line(row, ascii=ascii_set, width=width),
        "extend_hint": ws.extend_hint(row),
        "error_line": ws.error_line(row, width=width),
        "job_id": row.job_id or "",
    }


@pytest.mark.parametrize("case", _CASES["endpoint_cases"], ids=_ids(_CASES["endpoint_cases"]))
def test_fixture_cases_match(case: dict[str, Any]) -> None:
    actual = _endpoint_actual(case)
    assert {key: actual[key] for key in case["expect"]} == case["expect"]


def _step_actual(case: dict[str, Any]) -> dict[str, Any]:
    view = _view(case["view"])
    assert view is not None
    state, word = ws.step_state(view, case["step"]) or (None, None)
    badge = ws.step_badge(
        view, case["step"], ascii=bool(case.get("ascii")), width=case.get("width")
    )
    return {
        "state": state,
        "glyph": ws.glyph(state) if state else None,
        "glyph_ascii": ws.glyph(state, ascii=True) if state else None,
        "word": word,
        "badge": badge,
    }


@pytest.mark.parametrize("case", _CASES["step_cases"], ids=_ids(_CASES["step_cases"]))
def test_fixture_step_cases_match(case: dict[str, Any]) -> None:
    assert _step_actual(case) == case["expect"]


def _view_actual(view: ws.ServingView | None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "present": view is not None,
        "summary": ws.summary(view),
        "notice": ws.notice(view),
    }
    if view is not None:
        out.update(
            empty=view.empty,
            run_terminal=view.run_terminal,
            endpoints=len(view.endpoints),
            steps=len(view.steps),
        )
    return out


@pytest.mark.parametrize("case", _CASES["view_cases"], ids=_ids(_CASES["view_cases"]))
def test_fixture_view_cases_match(case: dict[str, Any]) -> None:
    assert _view_actual(_view(case["view"])) == case["expect"]


@pytest.mark.parametrize("case", _CASES["clean_cases"])
def test_clean_strips_controls(case: dict[str, Any]) -> None:
    assert ws.clean(case["input"]) == case["expect"]


@pytest.mark.parametrize("case", _CASES["duration_cases"])
def test_format_duration_cases(case: dict[str, Any]) -> None:
    assert ws.format_duration(case["input"]) == case["expect"]


@pytest.mark.parametrize("case", _CASES["fit_cases"])
def test_fit_cases(case: dict[str, Any]) -> None:
    assert ws.fit(case["input"], case["width"]) == case["expect"]


def _ts_table(source: str, name: str) -> dict[str, str]:
    body = source.split(f"export const {name}: StateGlyphs = ", 1)[1].split("};", 1)[0]
    pairs = (line.strip().rstrip(",") for line in body.splitlines()[1:])
    entries = (pair.split(":", 1) for pair in pairs if pair)
    return {key.strip(): ast.literal_eval(value.strip()) for key, value in entries}


def test_glyphs_match_console_core() -> None:
    source = _GLYPHS_TS.read_text(encoding="utf-8")
    for name, table in (("STATE_GLYPHS", ws.GLYPHS), ("STATE_GLYPHS_ASCII", ws.GLYPHS_ASCII)):
        ts = _ts_table(source, name)
        assert {key: ts[key] for key in table} == table


def test_module_reads_no_clock() -> None:
    source = Path(ws.__file__).read_text(encoding="utf-8")
    for banned in ("import time", "datetime", "import os", "open("):
        assert banned not in source
