"""S-D37-1 (DEC-037, ADR-062 amendment 2, 2026-11-24): ``hpc_submit`` has no
local-``sbatch`` fallback. R4 never talks to a scheduler: when the durable
UMRS path is unavailable the tool says nothing was submitted and names the
two ways to a UMRS (the hosted service, or the user's own: P1 / P2).

The fake ``sbatch`` below is a real executable on ``PATH``; it writes a
marker file if anything ever runs it.
"""

from __future__ import annotations

import ast
import inspect
import os
import textwrap
from pathlib import Path
from types import SimpleNamespace

import pytest

import r4.companion.tools as tools_mod


@pytest.fixture(autouse=True)
def _disarmed():
    tools_mod.set_workflow_armed_flag(False)
    yield
    tools_mod.set_workflow_armed_flag(False)


@pytest.fixture
def fake_sbatch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An executable ``sbatch`` first on PATH; returns the marker it would write."""
    bindir = tmp_path / "bin"
    bindir.mkdir()
    marker = tmp_path / "sbatch-ran"
    exe = bindir / "sbatch"
    exe.write_text(f"#!/bin/sh\ntouch {marker}\necho 'Submitted batch job 42'\n")
    exe.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ.get('PATH', '')}")
    return marker


@pytest.fixture
def spawn_spy(monkeypatch: pytest.MonkeyPatch) -> list:
    """Record (and block) every subprocess the tool module would start."""
    seen: list = []
    monkeypatch.setattr(tools_mod.subprocess, "run", lambda *a, **kw: seen.append(a))
    monkeypatch.setattr(tools_mod.subprocess, "Popen", lambda *a, **kw: seen.append(a))
    return seen


def _script(tmp_path: Path) -> Path:
    script = tmp_path / "job.sh"
    script.write_text("#!/bin/bash\n#SBATCH -N 1\necho hi\n")
    return script


def _umrs_down(monkeypatch: pytest.MonkeyPatch) -> None:
    class _DeadClient:
        _api_prefix = "/gw"
        config = SimpleNamespace(project_id="p")

        def post(self, *_a, **_kw):
            raise ConnectionError("gateway unreachable")

    monkeypatch.setattr("r4.client.Client", _DeadClient)


def test_umrs_down_with_sbatch_on_path_spawns_nothing(
    tmp_path, monkeypatch, fake_sbatch, spawn_spy
):
    """The record's acceptance scenario. It also passes on the old code
    (unarmed + UMRS down already returned an error, so sbatch was
    unreachable there); the fail-before proof for S-D37-1 is
    ``test_no_durable_answer_still_spawns_nothing`` and the AST pin below."""
    _umrs_down(monkeypatch)
    out = tools_mod._hpc_submit(str(_script(tmp_path)))
    assert out.startswith("Error: durable UMRS submit failed")
    assert "nothing was submitted" in out
    assert spawn_spy == []
    assert not fake_sbatch.exists()


def test_no_durable_answer_still_spawns_nothing(tmp_path, monkeypatch, fake_sbatch, spawn_spy):
    """The old code ran ``sbatch`` whenever the durable helper answered None
    in an unarmed session; now that path returns the honest error."""
    monkeypatch.setattr(tools_mod, "_hpc_submit_via_umrs", lambda _p, **_k: None)
    out = tools_mod._hpc_submit(str(_script(tmp_path)))
    assert out == tools_mod._HPC_NOTHING_SUBMITTED
    assert spawn_spy == []
    assert not fake_sbatch.exists()


def test_the_error_names_hosted_and_own_umrs(tmp_path, monkeypatch, fake_sbatch):
    _umrs_down(monkeypatch)
    out = tools_mod._hpc_submit(str(_script(tmp_path)))
    for words in ("hosted service", "your own UMRS", "P1", "P2", "D-37"):
        assert words in out
    assert "legacy sbatch" not in out and "login node" not in out


def test_armed_session_keeps_its_named_refusal(tmp_path, monkeypatch, fake_sbatch, spawn_spy):
    _umrs_down(monkeypatch)
    tools_mod.set_workflow_armed_flag(True)
    out = tools_mod._hpc_submit(str(_script(tmp_path)))
    assert "workflow arm is ON" in out
    assert spawn_spy == []
    assert not fake_sbatch.exists()


def test_hpc_submit_source_has_no_subprocess_call():
    """Structural pin: the submit tool's body starts no process at all."""
    tree = ast.parse(textwrap.dedent(inspect.getsource(tools_mod._hpc_submit)))
    names = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}
    assert "subprocess" not in names
    literals = {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant)}
    assert "sbatch" not in literals
