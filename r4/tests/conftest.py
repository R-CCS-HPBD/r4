"""Shared test fixtures for the r4 test suite.

Ensures tests are hermetic: they must never read the developer's real
``~/.config/r4/sources.json``. Reading the real source store makes tests
non-deterministic (a machine with multiple registered sources triggers the
client-side cross-source aggregation path, which probes live gateways).

CI runners have no ``~/.config/r4`` and therefore already behave as if zero
sources are registered; this fixture makes local runs match that behavior.
Tests that need specific sources set ``XDG_CONFIG_HOME`` or monkeypatch the
source-store path themselves, which overrides this default.
"""

from __future__ import annotations

import atexit
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

# Direct pytest runs must use this worktree, not an installed r4 or an outer
# checkout.  This conftest is loaded before test modules import r4.
_R4_SRC = str(Path(__file__).resolve().parents[1] / "src")
sys.path.insert(0, _R4_SRC)

# Many r4 paths are ``expanduser("~/.config/r4/...")`` (companion memory and
# lessons, teamup_sessions, logs, progress), several resolved at import time,
# so XDG_CONFIG_HOME alone did not isolate them: every local run wrote into
# the developer's real ~/.config/r4 (2026-10-17). The session gets a scratch
# HOME before any r4 module is imported.
_TEST_HOME = tempfile.mkdtemp(prefix="r4-tests-home-")
os.environ["HOME"] = _TEST_HOME
atexit.register(shutil.rmtree, _TEST_HOME, True)

# A commit hook runs this suite with GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE
# set for the real repo; any test that shells out to git would then write the
# real repo (from a linked worktree it once set core.bare=true in the shared
# .git/config). Tests get a clean git environment (plan H-3.3, 2026-10-18).
for _git_var in [k for k in os.environ if k.startswith("GIT_")]:
    del os.environ[_git_var]


@pytest.fixture(autouse=True)
def _scratch_tempdir_per_test(tmp_path_factory, monkeypatch):
    """Every ``tempfile.*`` dir a test creates lands in a per-test scratch dir
    that is removed after the test (2026-11-23).

    /tmp (tmpfs, ~1M inodes) ran out of inodes; among the leaked dirs were
    1,002 r4-wt-contract-* from test_bridge_rpc_contract_console.py, whose
    scratch repos were ``tempfile.mkdtemp`` without cleanup. The scratch dir
    is short (``/tmp/r4-t-XXXX``) so unix socket paths under it stay within
    the 108-byte limit. pytest's own base temp is resolved first, so
    ``tmp_path`` never lands in the scratch dir. Child processes still see
    the real TMPDIR. Guard: tests/test_tmp_leak_guard.py.
    """
    tmp_path_factory.getbasetemp()
    scratch = tempfile.mkdtemp(prefix="r4-t-")
    monkeypatch.setattr(tempfile, "tempdir", scratch)
    yield
    shutil.rmtree(scratch, ignore_errors=True)


@pytest.fixture(autouse=True)
def _in_memory_usage_ledger_per_test():
    """Match UMRS core: no budget or ledger rows leak into the next test."""
    from umrs.hpc_accounts import usage_ledger

    usage_ledger.set_usage_ledger(usage_ledger.InMemoryUsageLedger())
    yield
    usage_ledger.set_usage_ledger(None)


@pytest.fixture(autouse=True)
def _no_process_sandbox_after_test():
    """No test leaves a process-global sandbox context installed (2026-11-24).

    CLI and session paths install one (``set_current_sandbox``) and nothing
    in a test process takes it down; a leaked ``on`` context made every later
    ``_shell_exec`` on that xdist worker run in bwrap with a private /tmp, so
    test_tool_exec_limits.py could not see its pid files (CI gw3,
    2026-11-23). Guard: test_sandbox_cli.py.
    """
    yield
    try:
        from r4.companion.sandbox import context as sandbox_context
    except Exception:
        return
    sandbox_context.set_current_sandbox(None)
    sandbox_context._AMBIENT = None


@pytest.fixture(autouse=True)
def _isolate_r4_config(tmp_path_factory, monkeypatch):
    """Point the r4 config dir at an isolated temp dir for every test."""
    cfg_dir = tmp_path_factory.mktemp("r4-config")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(cfg_dir))
    # R4_CONFIG_HOME outranks XDG_CONFIG_HOME (2026-11-23); an outer value (the
    # v3 test preload, a developer shell) must not steer the suite.
    monkeypatch.delenv("R4_CONFIG_HOME", raising=False)
    # R4_SOURCE is a supported runtime override, but ambient selection must not
    # outrank the active source in a test's temporary store.
    monkeypatch.delenv("R4_SOURCE", raising=False)
    # Knowledge's human path is the default even when the suite itself runs
    # in a companion subprocess; companion-specific tests set this themselves.
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)

    # Reset module-level caches that depend on the source store so state does
    # not leak between tests.
    try:
        import r4.companion.model_resolution as mr

        mr._AGG_CACHE = None
        mr._ENDPOINT_CACHE.clear()
    except Exception:
        pass
    try:
        import r4.tui.model_options as mo

        mo.reset_extra_source_model_cache()
    except Exception:
        pass
    try:
        import r4.sites as rs

        rs.clear_cache()  # multi-HPC S2: site rows are cached per source
    except Exception:
        pass
    _offline_model_scale(monkeypatch)
    _no_host_mcp_daemon(monkeypatch)
    yield


#: A closed port: a probe that was not stubbed sees "no daemon", at once.
DEAD_PROXY_URL = "http://127.0.0.1:9/"


def _no_host_mcp_daemon(monkeypatch) -> None:
    """No test reaches the developer's MCP daemon (ADR-101 review Q-1).

    ``session.sandbox_set`` once probed the real ``127.0.0.1:50800`` and,
    finding an older r4-mcp there, SIGTERMed it. Every test sees a dead
    proxy port and an empty process table unless it stubs its own.
    """
    try:
        import r4.companion.mcp_exposure as mcp_exposure
    except Exception:
        return
    monkeypatch.setattr(mcp_exposure, "_proxy_health_url", lambda: DEAD_PROXY_URL)
    monkeypatch.setattr(mcp_exposure, "_proc_pids", lambda: [])


def _offline_model_scale(monkeypatch) -> None:
    """Model-scale probes (ADR-093 D-14, C22) never reach a network in tests.

    The pre-retrieval router and search_docs detect the session model's scale;
    every probe gets a 404 here, so the name rule decides unless a test
    installs its own transport (``test_model_scale.py``). The per-process
    memo is cleared so no detection leaks between tests.
    """
    try:
        import httpx

        import r4.model_scale as ms
    except Exception:
        return
    import r4.companion.ollama_window as ow

    ms.clear_scale_memo()
    ow.clear_ollama_window_memo()
    offline = httpx.MockTransport(lambda _request: httpx.Response(404, json={}))
    monkeypatch.setattr(ms, "_TRANSPORT", offline)
    # The served-window probe of an Ollama route (2026-10-30) likewise.
    monkeypatch.setattr(ow, "_TRANSPORT", offline)
