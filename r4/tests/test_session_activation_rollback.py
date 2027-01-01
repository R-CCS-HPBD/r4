"""A failed create/resume never leaves an old tab bound to a new chat session."""

from __future__ import annotations

from typing import Any

import pytest
from bridge_rpc_harness import Harness, make_harness

from r4.companion.permissions import PermissionMode


@pytest.fixture
def harness(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> Harness:
    return make_harness(tmp_path, monkeypatch)


def _old_autopilot_session(harness: Harness) -> Any:
    previous = harness.session
    harness.server.set_interaction_mode({"mode": "autopilot"})
    previous.permissions.set_approval_callback(
        lambda *_args: pytest.fail("autopilot asked for an ordinary command")
    )
    assert previous.permissions.check("shell_exec", {"command": "printf ok"}) is True
    return previous


def _assert_previous_survived(harness: Harness, previous: Any) -> None:
    assert harness.server.session is previous
    state = harness.server.snapshot()["session"]
    assert (state["id"], state["interaction_mode"], state["permission_mode"]) == (
        previous.session_id,
        "autopilot",
        "trust",
    )
    assert previous.permissions.mode is PermissionMode.TRUST
    assert previous.permissions.check("shell_exec", {"command": "printf ok"}) is True


def test_failed_new_session_restores_the_previous_live_session(
    harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    previous = _old_autopilot_session(harness)

    def fail_after_activation(_session: Any, _params: dict[str, Any]) -> str:
        raise RuntimeError("late attach failed")

    monkeypatch.setattr(harness.server, "_attach_push", fail_after_activation)
    with pytest.raises(RuntimeError, match="late attach failed"):
        harness.server.initialize({"venue": "local"})
    _assert_previous_survived(harness, previous)


def test_failed_resume_restores_the_previous_live_session(
    harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    previous = _old_autopilot_session(harness)
    other = harness.store.create_session(harness.client, model="gpt-x", venue="local")
    monkeypatch.setattr(
        harness.server,
        "_refresh_then_push",
        lambda _session: (_ for _ in ()).throw(RuntimeError("late resume failed")),
    )
    with pytest.raises(RuntimeError, match="late resume failed"):
        harness.server.load_session({"session_id": other.session_id})
    _assert_previous_survived(harness, previous)
