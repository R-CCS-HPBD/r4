"""D-09 parent bridge RPCs for pausing and resuming a frontend venue."""

from __future__ import annotations

from pathlib import Path

import pytest
from test_bridge_venue_verbs import _running, _server

from r4.companion.ui.bridge_server import CompanionBridgeServer, _bridge_rpc_bindings
from r4.errors import APIError


def test_pause_posts_and_projects_paused(tmp_path, monkeypatch):
    server, client, store, session = _server(tmp_path, monkeypatch)
    monkeypatch.setattr(store, "save", lambda *_a, **_kw: pytest.fail("pause must not save"))
    client.post_answers["/venue/pause"] = _running(session.session_id, state="paused")

    result = server.session_venue_pause({})

    assert result["venue"]["state"] == "paused"
    assert "lease_remaining_sec" in result
    assert session.metadata["venue_runtime"]["state"] == "paused"
    assert client.posts[-1][0].endswith("/venue/pause")
    assert client.posts[-1][1] == {}


def test_resume_posts_and_projects_running(tmp_path, monkeypatch):
    server, client, store, session = _server(tmp_path, monkeypatch)
    monkeypatch.setattr(store, "save", lambda *_a, **_kw: pytest.fail("resume must not save"))
    client.post_answers["/venue/resume"] = _running(session.session_id, state="running")

    result = server.session_venue_resume({})

    assert result["venue"]["state"] == "running"
    assert "lease_remaining_sec" in result
    assert session.metadata["venue_runtime"]["state"] == "running"
    assert client.posts[-1][0].endswith("/venue/resume")
    assert client.posts[-1][1] == {}


def test_pause_needs_a_session_id(tmp_path, monkeypatch):
    server, _, _, _ = _server(tmp_path, monkeypatch)
    monkeypatch.setattr(server, "_session_id_str", lambda: "")

    with pytest.raises(ValueError, match="venue.bad_request"):
        server.session_venue_pause({})


@pytest.mark.parametrize("verb", ["session_venue_pause", "session_venue_resume"])
def test_pause_and_resume_refuse_without_a_platform_client(tmp_path, monkeypatch, verb):
    # mypy union-attr on main 71db8711: `_client` is Optional; a typed refusal,
    # not an AttributeError on None.
    server, _, _, _ = _server(tmp_path, monkeypatch)
    monkeypatch.setattr(server, "_client", None)

    with pytest.raises(ValueError, match="venue.unavailable"):
        getattr(server, verb)({})


def test_both_verbs_are_served_and_serialized():
    keys = set(_bridge_rpc_bindings(CompanionBridgeServer.__new__(CompanionBridgeServer)))
    assert {"session.venue_pause", "session.venue_resume"} <= keys

    from r4.companion.ui import rpc_concurrency

    text = Path(rpc_concurrency.__file__).read_text()
    assert "session.venue_pause" in text
    assert "session.venue_resume" in text


@pytest.mark.parametrize(
    ("method_name", "verb"), [("session_venue_pause", "pause"), ("session_venue_resume", "resume")]
)
def test_server_refusal_preserves_typed_error(tmp_path, monkeypatch, method_name, verb):
    server, client, _, _ = _server(tmp_path, monkeypatch)
    client.post_answers[f"/venue/{verb}"] = APIError(
        "API error: 409 — transition refused",
        status_code=409,
        error_code="companionvenue.conflict",
    )

    with pytest.raises(ValueError, match=r"^venue\.conflict: transition refused$"):
        getattr(server, method_name)({})


@pytest.mark.parametrize("method_name", ["session_venue_pause", "session_venue_resume"])
def test_read_only_child_is_refused_before_http(tmp_path, monkeypatch, method_name):
    server, client, store, session = _server(tmp_path, monkeypatch)
    child_id = f"child-{method_name.rsplit('_', 1)[-1]}"
    store.save_subagent(
        session_id=child_id,
        name="read-only child",
        model="gpt-x",
        messages=[],
        metadata={
            "session_kind": "subagent",
            "parent_session_id": session.session_id,
            "parent_agent_id": "parent-agent",
            "agent_id": "child-agent",
            "task": "inspect only",
        },
    )
    client.posts.clear()  # discard the fixture's mirror write; venue HTTP stays faked

    with pytest.raises(ValueError, match="read-only"):
        getattr(server, method_name)({"session_id": child_id})
    assert client.posts == []
