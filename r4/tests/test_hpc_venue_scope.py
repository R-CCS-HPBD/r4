"""V-01/D-37 pins: companion HPC tools refuse off-cluster; submission keeps
its cluster-venue behavior while status uses durable UMRS."""

from __future__ import annotations

import shutil
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.companion import tools


def test_submit_refuses_off_cluster(monkeypatch, tmp_path):
    monkeypatch.setattr(shutil, "which", lambda name: None)
    script = tmp_path / "job.sh"
    script.write_text("#!/bin/bash\necho hi\n")
    out = tools._hpc_submit(str(script))
    assert "unavailable off-cluster (D-37)" in out
    assert "durable UMRS path" in out


def test_status_refuses_off_cluster(monkeypatch):
    monkeypatch.setattr(shutil, "which", lambda name: None)
    out = tools._hpc_job_status("123")
    assert "unavailable off-cluster (D-37)" in out


def test_submit_dry_run_works_on_cluster(monkeypatch, tmp_path):
    monkeypatch.setattr(shutil, "which", lambda name: "/usr/bin/sbatch")
    script = tmp_path / "job.sh"
    script.write_text("#!/bin/bash\necho hi\n")
    out = tools._hpc_submit(str(script), dry_run=True)
    assert "[DRY RUN] Would submit:" in out


def test_missing_script_error_on_cluster(monkeypatch):
    monkeypatch.setattr(shutil, "which", lambda name: "/usr/bin/sbatch")
    assert "script not found" in tools._hpc_submit("/ghost/x.sh")


def test_tool_registration_names_venue_scope():
    from r4.companion.tools import _HPC_OFF_CLUSTER_REFUSAL

    assert "durable UMRS path" in _HPC_OFF_CLUSTER_REFUSAL
    assert "cluster venue" in _HPC_OFF_CLUSTER_REFUSAL


def test_hpc_skill_md_documents_venue_rule():
    from pathlib import Path

    text = (Path(tools.__file__).parent / "builtin" / "hpc" / "SKILL.md").read_text()
    assert "cluster-venue" in text
    assert "D-37" in text


# ── D-37 scheduler leg: the durable UMRS path (ROADMAP 3.3) ────────────


def test_submit_prefers_durable_umrs_path(monkeypatch, tmp_path):
    """On-cluster: the tool POSTs an hpc_script job FIRST (design: the
    client never talks to the scheduler); the note names the fallback."""
    monkeypatch.setattr(shutil, "which", lambda name: "/usr/bin/sbatch")
    script = tmp_path / "job.sh"
    script.write_text("#!/bin/bash\necho hi\n")

    class _Client:
        calls = []
        _api_prefix = "/gw"  # mode-aware since C-2(v) 2026-10-19
        config = SimpleNamespace(project_id="proj-a")

        def post(self, path, json=None):
            self.calls.append((path, json))
            return {"job_id": "job-42", "status": "queued"}

    import r4.companion.tools as tools_mod

    monkeypatch.setattr("r4.client.Client", _Client)
    out = tools_mod._hpc_submit(str(script))
    assert "durable job job-42" in out
    assert _Client.calls[0][0] == "/gw/jobs"
    assert _Client.calls[0][1]["job_type"] == "hpc_script"
    assert _Client.calls[0][1]["spec"]["script_path"] == str(script)


def test_submit_surfaces_an_honest_error_when_umrs_down(monkeypatch, tmp_path):
    """C-2(vi) 2026-10-19: no fake fallback note and no silent local sbatch —
    the unarmed durable failure is an error naming that nothing submitted
    (the D-37 legacy lane's fate is a design decision, not a side effect)."""
    monkeypatch.setattr(shutil, "which", lambda name: "/usr/bin/sbatch")
    script = tmp_path / "job.sh"
    script.write_text("#!/bin/bash\necho hi\n")

    import r4.companion.tools as tools_mod

    def boom(self, *a, **kw):
        raise RuntimeError("gateway down")

    config = SimpleNamespace(project_id="p")
    dead = type("C", (), {"post": boom, "_api_prefix": "/gw", "config": config})
    monkeypatch.setattr("r4.client.Client", dead)
    monkeypatch.setattr(tools_mod, "_WORKFLOW_ARMED", False)
    local = MagicMock()
    monkeypatch.setattr(tools_mod.subprocess, "run", local)
    out = tools_mod._hpc_submit(str(script))
    assert "durable UMRS submit failed" in out
    assert "nothing was submitted" in out
    local.assert_not_called()


def test_durable_status_resolves_numeric_ids_via_umrs(monkeypatch):
    import r4.companion.tools as tools_mod

    class _Client:
        _api_prefix = "/gw"  # mode-aware since C-2(v) 2026-10-19

        def get(self, path):
            assert path == "/gw/jobs/77"
            return {"status": "completed", "spec": {"script_path": "/x/run.sh"}}

    monkeypatch.setattr("r4.client.Client", _Client)
    out = tools_mod._hpc_durable_status("77")
    assert "Durable job 77" in out and "completed" in out
    # non-durable ids are left for the caller's durable-path guidance
    assert tools_mod._hpc_durable_status("abc") is None
    assert tools_mod._hpc_durable_status(None) is None


def test_durable_status_failure_never_falls_back_to_squeue(monkeypatch):
    import r4.companion.tools as tools_mod

    monkeypatch.setattr(shutil, "which", lambda name: "/usr/bin/squeue")

    class _Client:
        _api_prefix = "/gw"

        def get(self, path):
            raise RuntimeError("gateway unavailable")

    monkeypatch.setattr("r4.client.Client", _Client)
    local = MagicMock()
    local.return_value.stdout = "legacy scheduler output"
    monkeypatch.setattr(tools_mod.subprocess, "run", local)

    out = tools_mod._hpc_job_status("77")

    assert "durable UMRS status lookup failed" in out
    assert "gateway unavailable" in out
    local.assert_not_called()


def test_status_never_invokes_local_squeue(monkeypatch):
    import r4.companion.tools as tools_mod

    monkeypatch.setattr(shutil, "which", lambda name: f"/usr/bin/{name}")
    local = MagicMock(side_effect=AssertionError("local scheduler invoked"))
    monkeypatch.setattr(tools_mod.subprocess, "run", local)
    durable = MagicMock(
        side_effect=lambda job_id: (
            f"durable status for {job_id}" if job_id in {"77", "job-abc123"} else None
        )
    )
    monkeypatch.setattr(tools_mod, "_hpc_durable_status", durable)

    for job_id in (None, "legacy-scheduler-id"):
        out = tools_mod._hpc_job_status(job_id)
        assert "durable UMRS route" in out
        assert "r4 job list" in out
        assert "r4 job describe" in out

    assert tools_mod._hpc_job_status("77") == "durable status for 77"
    assert tools_mod._hpc_job_status("job-abc123") == "durable status for job-abc123"
    local.assert_not_called()


@pytest.mark.parametrize("_turn", [1, 2])
def test_the_workflow_arm_does_not_reach_the_next_test(_turn):
    assert tools._workflow_armed_refusal("hpc_submit") is None
    tools.set_workflow_armed_flag(True)
