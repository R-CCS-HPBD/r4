"""ADR-105 D-6 (slice S6a): agents reach the server's read shaping.

``job_list`` passes ``cursor`` / ``fields`` / ``summary`` through to
``GET /gw/jobs`` (and answers exactly as before without them), and the new
``workflow_executions`` tool reads ``GET .../workflows/executions``.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.companion import read_shaping_tools as shaping
from r4.companion import tools as tools_mod
from r4.companion.permissions import SAFE_TOOLS
from r4.companion.tools import get_builtin_tools
from r4.errors import R4Error
from r4.jobs import JobClient
from r4.workflows import WorkflowClient


@pytest.fixture
def catalog():
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(tools_mod, "_one_site_session", lambda client: False)
        return {t["name"]: t for t in get_builtin_tools(client=MagicMock())}


def test_shaping_query_leaves_unset_inputs_out():
    assert shaping.shaping_query(status=None, limit=5) == {"limit": 5}
    assert shaping.shaping_query(
        status="failed", limit=5, cursor="abc", fields="status", summary=True
    ) == {"limit": 5, "status": "failed", "cursor": "abc", "fields": "status", "summary": "true"}


def test_wants_shaping_only_when_asked():
    assert not shaping.wants_shaping(None, "", False)
    assert shaping.wants_shaping("c", None, False)
    assert shaping.wants_shaping(None, "status", False)
    assert shaping.wants_shaping(None, None, True)


def test_projected_items_win_and_cursor_and_summary_are_kept():
    data = {"jobs": [], "items": [{"job_id": "j1"}], "next_cursor": "n", "summary": None}
    out = json.loads(shaping.shaped_answer(data, "jobs", "home"))
    assert out == {"site": "home", "jobs": [{"job_id": "j1"}], "next_cursor": "n"}


def test_job_list_schema_offers_the_shaping_inputs(catalog):
    props = catalog["job_list"]["parameters"]["properties"]
    assert {"cursor", "fields", "summary", "site"} <= set(props)


def _job_target(jobs):
    return SimpleNamespace(client=SimpleNamespace(jobs=jobs), ident="", site="home")


def test_job_list_with_summary_reads_the_shaped_route(monkeypatch, catalog):
    jobs = MagicMock()
    jobs.list_shaped.return_value = {"jobs": [], "summary": {"total": 3}, "next_cursor": None}
    monkeypatch.setattr(tools_mod, "_client_for_site", lambda client, site: _job_target(jobs))
    out = json.loads(catalog["job_list"]["execute"](status="failed", summary=True))
    assert out == {"site": "home", "jobs": [], "summary": {"total": 3}}
    jobs.list_shaped.assert_called_once_with({"limit": 20, "status": "failed", "summary": "true"})
    jobs.list.assert_not_called()


def test_job_list_without_shaping_keeps_the_plain_answer(monkeypatch, catalog):
    jobs = MagicMock()
    jobs.list.return_value = []
    monkeypatch.setattr(tools_mod, "_client_for_site", lambda client, site: _job_target(jobs))
    assert catalog["job_list"]["execute"]() == "No jobs found on home."
    jobs.list_shaped.assert_not_called()


def test_list_shaped_sends_the_configured_project(monkeypatch):
    asked: list[tuple] = []
    jobs = JobClient.__new__(JobClient)
    jobs._client = SimpleNamespace(config=SimpleNamespace(project_id="p1"))
    jobs._request = lambda method, path, **kw: asked.append((method, path, kw)) or {"jobs": []}
    assert jobs.list_shaped({"limit": 2, "cursor": "c"}) == {"jobs": []}
    assert asked == [
        ("GET", "/gw/jobs", {"params": {"limit": 2, "cursor": "c", "project_id": "p1"}})
    ]


def test_list_executions_reads_the_executions_route():
    http = MagicMock()
    http.get.return_value = {"executions": []}
    parent = SimpleNamespace(
        http=http, config=SimpleNamespace(gateway_url="https://gw.example", timeout=7)
    )
    assert WorkflowClient(parent).list_executions({"limit": 3}) == {"executions": []}
    http.get.assert_called_once_with(
        "https://gw.example/gw/workflows/executions", params={"limit": 3}, timeout=7
    )


def test_workflow_executions_is_a_safe_read_with_site(catalog):
    assert "workflow_executions" in SAFE_TOOLS
    props = catalog["workflow_executions"]["parameters"]["properties"]
    assert set(props) == {"status", "limit", "cursor", "fields", "summary", "site"}


def _wf_target(workflows):
    return SimpleNamespace(client=SimpleNamespace(workflows=workflows), ident="", site="home")


def _executions_tool(monkeypatch, workflows):
    monkeypatch.setattr(shaping, "_site_target", lambda client, site: (_wf_target(workflows), ""))
    monkeypatch.setattr(shaping, "_policy_guard", lambda client, operation: None)
    (tool,) = shaping.build_read_shaping_tools(MagicMock())
    return tool["execute"]


def test_workflow_executions_returns_rows_and_cursor(monkeypatch):
    workflows = MagicMock()
    workflows.list_executions.return_value = {
        "executions": [{"execution_id": "e1"}],
        "next_cursor": "n1",
    }
    out = json.loads(_executions_tool(monkeypatch, workflows)(fields="status", limit=1))
    assert out == {"site": "home", "executions": [{"execution_id": "e1"}], "next_cursor": "n1"}
    workflows.list_executions.assert_called_once_with({"limit": 1, "fields": "status"})


def test_workflow_executions_failure_is_a_typed_answer(monkeypatch):
    workflows = MagicMock()
    workflows.list_executions.side_effect = R4Error("cursor belongs to another query")
    out = json.loads(_executions_tool(monkeypatch, workflows)(cursor="x"))
    assert out["code"] == "workflow_executions_failed"
    assert "another query" in out["message"]


def test_workflow_executions_honours_the_policy_guard(monkeypatch):
    workflows = MagicMock()
    execute = _executions_tool(monkeypatch, workflows)
    monkeypatch.setattr(shaping, "_policy_guard", lambda client, operation: '{"denied": true}')
    assert execute() == '{"denied": true}'
    workflows.list_executions.assert_not_called()


def test_job_list_refuses_by_name_when_the_server_ignores_shaping(monkeypatch, catalog):
    """A UMRS from before S6a drops cursor/fields/summary and answers the
    plain first page (no ``next_cursor`` key). The tool must refuse by name,
    not hand rows back as if the summary/projection/cursor had applied."""
    jobs = MagicMock()
    jobs.list_shaped.return_value = {"jobs": [{"job_id": "j1"}], "total": 1}
    monkeypatch.setattr(tools_mod, "_client_for_site", lambda client, site: _job_target(jobs))
    out = json.loads(catalog["job_list"]["execute"](summary=True))
    assert out["code"] == "read_shaping_unsupported"
    assert "jobs" not in out


def test_workflow_executions_refuses_by_name_on_a_server_without_shaping(monkeypatch):
    workflows = MagicMock()
    workflows.list_executions.return_value = {"executions": [{"execution_id": "e1"}]}
    out = json.loads(_executions_tool(monkeypatch, workflows)(cursor="c1"))
    assert out["code"] == "read_shaping_unsupported"
