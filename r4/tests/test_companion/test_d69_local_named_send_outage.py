"""D-69: local named sends remain useful during remote presence outages."""

from __future__ import annotations

import json
import os
from types import SimpleNamespace

import pytest

from r4.companion.session_bus import LiveSession, SessionBus, SessionBusError
from r4.companion.session_bus_tools import BusPresence, build_session_bus_tools
from r4.errors import APIError


class _Remote:
    def __init__(self, live=(), error=""):
        self.live = list(live)
        self.error = error

    def live_sessions(self):
        if self.error:
            raise SessionBusError(self.error)
        return self.live


class _TransportRemote(_Remote):
    def live_sessions(self):
        raise OSError("presence transport unavailable")


class _HttpRemote(_Remote):
    def live_sessions(self):
        raise APIError("presence HTTP unavailable", status_code=503)


def _bus(tmp_path, entries):
    bus = SessionBus(root=tmp_path / "bus", host="test-host", clock=lambda: 2.0)
    for session_id, name in entries:
        bus.register(
            LiveSession(
                session_id=session_id,
                name=name,
                pid=os.getpid(),
                host=bus.host,
            )
        )
    return bus


def _tools(bus, remote):
    presence = BusPresence(bus, "sess-sender01", "sender", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    return {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}


def test_local_named_send_survives_remote_presence_outage(tmp_path):
    bus = _bus(
        tmp_path,
        [("sess-sender01", "sender"), ("sess-target01", "named-target")],
    )
    tools = _tools(bus, _Remote(error="presence unavailable"))

    result = json.loads(tools["session_send"](to="named-target", message="hello local"))

    assert result["to"] == "sess-target01"
    messages = bus.unread("sess-target01")
    assert len(messages) == 1
    assert messages[0].body == "hello local"
    assert messages[0].sender_id == "sess-sender01"


def test_named_local_send_survives_remote_transport_outage(tmp_path):
    bus = _bus(
        tmp_path,
        [("sess-sender01", "sender"), ("sess-target01", "named-target")],
    )
    tools = _tools(bus, _TransportRemote())

    result = json.loads(tools["session_send"](to="named-target", message="hello transport"))

    assert result["to"] == "sess-target01"
    messages = bus.unread("sess-target01")
    assert len(messages) == 1
    assert result["sent"] == messages[0].message_id
    assert messages[0].body == "hello transport"
    assert messages[0].sender_id == "sess-sender01"


def test_named_local_send_survives_remote_http_outage(tmp_path):
    bus = _bus(
        tmp_path,
        [("sess-sender01", "sender"), ("sess-target01", "named-target")],
    )
    tools = _tools(bus, _HttpRemote())

    result = json.loads(tools["session_send"](to="named-target", message="hello HTTP"))

    assert result["to"] == "sess-target01"
    messages = bus.unread("sess-target01")
    assert len(messages) == 1
    assert result["sent"] == messages[0].message_id
    assert messages[0].body == "hello HTTP"
    assert messages[0].sender_id == "sess-sender01"


def test_remote_outage_does_not_choose_between_duplicate_local_names(tmp_path):
    bus = _bus(
        tmp_path,
        [
            ("sess-sender01", "sender"),
            ("sess-target01", "shared"),
            ("sess-target02", "shared"),
        ],
    )
    tools = _tools(bus, _Remote(error="presence unavailable"))

    result = tools["session_send"](to="shared", message="do not guess")

    assert result.startswith("Error:")
    assert "names several live sessions" in result
    assert bus.unread("sess-target01") == []
    assert bus.unread("sess-target02") == []


def test_healthy_remote_presence_still_rejects_local_remote_name_ambiguity(tmp_path):
    bus = _bus(tmp_path, [("sess-sender01", "sender"), ("sess-target01", "shared")])
    remote = _Remote(live=[LiveSession(session_id="sess-remote01", name="shared", remote=True)])
    tools = _tools(bus, remote)

    result = tools["session_send"](to="shared", message="do not guess")

    assert result.startswith("Error:")
    assert "names several live sessions" in result
    assert bus.unread("sess-target01") == []


@pytest.mark.parametrize(
    ("remote_error", "expected"),
    [
        ("", "no live session matches 'missing-name'"),
        ("presence unavailable", "presence unavailable"),
    ],
)
def test_missing_recipient_is_still_reported(tmp_path, remote_error, expected):
    bus = _bus(tmp_path, [("sess-sender01", "sender")])
    tools = _tools(bus, _Remote(error=remote_error))

    result = tools["session_send"](to="missing-name", message="nobody is listening")

    assert result.startswith("Error:")
    assert expected in result
