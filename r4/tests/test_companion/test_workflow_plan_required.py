"""ADR-139: a project that starts workflows only from a plan refuses a trigger
and a run-definition replay with ``workflows.plan_required``. The tools keep
that code and name the plan tools (UMRS's own text names its REST routes)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.companion import workflow_tools
from r4.companion.site_routing import SiteTarget
from r4.companion.workflow_tools import build_workflow_tools
from r4.errors import R4Error

SERVER_TEXT = "project 'p' requires a plan: use POST /umrs/workflows/seg/plan then POST ..."


@pytest.fixture
def client():
    c = MagicMock()
    c.config = SimpleNamespace(project_id="p")
    c.workflows.describe.return_value = {"parameter_schema": {"type": "object"}}
    return c


def _call(client, tool: str, **kwargs) -> dict:
    tools = {t["name"]: t["execute"] for t in build_workflow_tools(client)}
    return json.loads(tools[tool](**kwargs))


@pytest.mark.parametrize(
    ("tool", "kwargs", "method", "named"),
    [
        ("workflow_run", {"workflow_name": "seg"}, "trigger", "workflow_plan"),
        ("workflow_replay", {"name": "nightly"}, "trigger_run_definition", "definition show"),
    ],
)
def test_plan_required_keeps_its_code_and_names_the_plan_tools(client, tool, kwargs, method, named):
    refused = R4Error(SERVER_TEXT, {"code": "workflows.plan_required"})
    getattr(client.workflows, method).side_effect = refused
    out = _call(client, tool, **kwargs)
    step = out["details"]["next_step"]
    assert (out["code"], out["message"]) == ("workflows.plan_required", SERVER_TEXT)
    assert (named in step, "workflow_plan" in step, "job_commit" in step) == (True, True, True)


@pytest.mark.parametrize(
    ("tool", "kwargs", "method"),
    [
        ("workflow_run", {"workflow_name": "seg"}, "trigger"),
        ("workflow_replay", {"name": "nightly"}, "trigger_run_definition"),
    ],
)
def test_plan_required_at_another_site_does_not_name_the_plan_tools_as_the_step(
    client, monkeypatch, tool, kwargs, method
):
    """workflow_plan and job_commit have no site: they would plan and start
    the run at this session's site, not the one the call named."""
    other = MagicMock()
    other.config = SimpleNamespace(project_id="p")
    other.workflows.describe.return_value = {"parameter_schema": {"type": "object"}}
    getattr(other.workflows, method).side_effect = R4Error(
        SERVER_TEXT, {"code": "workflows.plan_required"}
    )
    target = SiteTarget(client=other, site="siteB", home=False)
    monkeypatch.setattr(workflow_tools, "_site_target", lambda *a, **k: (target, ""))
    out = _call(client, tool, site="siteB", **kwargs)
    step = out["details"]["next_step"]
    told = ("do not call them" in step, "R4_SOURCE=siteB r4 workflow plan" in step)
    assert (out["code"], *told) == ("workflows.plan_required", True, True)
    assert "R4_SOURCE=siteB r4 workflow commit" in step


@pytest.mark.parametrize(
    ("tool", "kwargs", "method", "code"),
    [
        ("workflow_run", {"workflow_name": "seg"}, "trigger", "workflow_run_failed"),
        (
            "workflow_replay",
            {"name": "nightly"},
            "trigger_run_definition",
            "workflow_replay_failed",
        ),
    ],
)
def test_any_other_failure_is_reported_as_before(client, tool, kwargs, method, code):
    getattr(client.workflows, method).side_effect = R4Error("boom", {"code": "workflows.other"})
    out = _call(client, tool, **kwargs)
    assert (out["code"], out["message"], "details" in out) == (code, "boom", False)
