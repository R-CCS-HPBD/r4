"""D-69: a remote presence outage must not hide local session rows."""

from __future__ import annotations

import json
import os
from types import SimpleNamespace

from test_companion.test_session_bus_remote import FakeRemote

from r4.agent.untrusted_scanner import unwrap_content
from r4.companion.session_bus import BusMessage, LiveSession, SessionBus
from r4.companion.session_bus_tools import BusPresence, build_session_bus_tools


def test_session_list_keeps_local_rows_when_remote_presence_fails(tmp_path):
    bus = SessionBus(root=tmp_path / "bus", host="host-a", clock=lambda: 2.0)
    for session_id, name in (("sess-local01", "local"), ("sess-local02", "reachable")):
        bus.register(
            LiveSession(
                session_id=session_id,
                name=name,
                pid=os.getpid(),
                host="host-a",
            )
        )
    remote = FakeRemote()
    remote.error = "remote presence unavailable"
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}

    result = json.loads(tools["session_list"]())

    assert result["this_session"] == "sess-local01"
    assert [row["session_id"] for row in result["sessions"]] == ["sess-local02"]
    assert result["sessions"][0]["name"] == "reachable"
    assert result["remote_error"]
    assert "remote presence unavailable" in result["remote_error"]


def test_session_inbox_keeps_local_messages_when_remote_presence_fails(tmp_path):
    bus = SessionBus(root=tmp_path / "bus", host="host-a", clock=lambda: 2.0)
    bus.register(
        LiveSession(session_id="sess-local01", name="local", pid=os.getpid(), host="host-a")
    )
    bus.send(
        sender_id="sess-other01",
        sender_name="other",
        recipient_id="sess-local01",
        body="local survives",
    )
    remote_message = BusMessage(
        message_id="msg-remote01",
        sender_id="sess-remote1",
        sender_name="remote",
        recipient_id="sess-local01",
        body="remote survives",
        sent_at=1.0,
    )
    remote = FakeRemote()
    remote.messages = [remote_message]
    remote.error = "remote presence unavailable"
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}

    result = json.loads(unwrap_content(tools["session_inbox"]())[0])

    assert (
        [row["text"] for row in result["messages"]],
        result["remote_error"],
        bus.unread("sess-local01"),
        remote.messages,
    ) == (["local survives"], "remote presence unavailable", [], [remote_message])

    remote.error = ""
    healthy = json.loads(unwrap_content(tools["session_inbox"]())[0])
    assert (
        [row["text"] for row in healthy["messages"]],
        set(healthy),
        remote.messages,
    ) == (["remote survives"], {"messages"}, [])
