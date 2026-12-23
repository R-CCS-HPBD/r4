"""ADR-114 S2.1: remote routing composes with, never replaces, the local bus."""

from __future__ import annotations

import json
import os
from types import SimpleNamespace

import pytest

from r4.companion.session_bus import (
    MAX_BODY_CHARS,
    BusMessage,
    LiveSession,
    SessionBus,
    SessionBusAmbiguousError,
    SessionBusError,
)
from r4.companion.session_bus_tools import BusPresence, build_session_bus_tools, inbox_reminder


def _message(message_id: str, sender: str, recipient: str, body: str, sent_at: float) -> BusMessage:
    return BusMessage(
        message_id=message_id,
        sender_id=sender,
        sender_name=sender,
        recipient_id=recipient,
        body=body,
        sent_at=sent_at,
    )


class FakeRemote:
    def __init__(self, session_id: str = "sess-local01"):
        self.session_id = session_id
        self.live: list[LiveSession] = []
        self.messages: list[BusMessage] = []
        self.sent: list[dict] = []
        self.calls: list[str] = []
        self.error = ""

    def _check(self):
        if self.error:
            raise SessionBusError(self.error)

    def live_sessions(self):
        self._check()
        return list(self.live)

    def resolve(self, target: str, *, exclude: str = ""):
        self._check()
        matches = [row for row in self.live if row.session_id != exclude and row.name == target]
        if len(matches) == 1:
            return matches[0]
        raise SessionBusError("no remote session matches")

    def send(self, **kwargs):
        self._check()
        self.sent.append(kwargs)
        message = _message(
            kwargs.get("message_id", "msg-remote0001"),
            kwargs["sender_id"],
            kwargs["recipient_id"],
            kwargs["body"],
            4.0,
        )
        return message

    def unread(self, session_id: str):
        self._check()
        assert session_id == self.session_id
        return [m for m in self.messages if m.recipient_id == session_id]

    def take(self, session_id: str, *, message_ids=None):
        self._check()
        assert session_id == self.session_id
        wanted = set(message_ids or [m.message_id for m in self.messages])
        taken = [m for m in self.messages if m.message_id in wanted]
        self.messages = [m for m in self.messages if m.message_id not in wanted]
        return taken

    def heartbeat(self):
        self.calls.append("heartbeat")

    def withdraw(self):
        self.calls.append("withdraw")


def _local_bus(tmp_path) -> SessionBus:
    bus = SessionBus(root=tmp_path / "bus", host="host-a", clock=lambda: 2.0)
    bus.register(
        LiveSession(session_id="sess-local01", name="local", pid=os.getpid(), host="host-a")
    )
    return bus


def _shared_name_presence(tmp_path, name: str = "shared") -> tuple[BusPresence, FakeRemote]:
    bus = _local_bus(tmp_path)
    bus.register(LiveSession(session_id="sess-local02", name=name, pid=os.getpid(), host="host-a"))
    remote = FakeRemote()
    remote.live.append(LiveSession(session_id="sess-remote1", name=name, remote=True))
    return BusPresence(bus, "sess-local01", "local", remote=remote), remote


def test_resolve_rejects_a_name_shared_by_local_and_remote_sessions(tmp_path):
    presence, _remote = _shared_name_presence(tmp_path)

    with pytest.raises(SessionBusAmbiguousError, match="several live sessions") as exc:
        presence.resolve("shared")

    assert "sess-local02" in str(exc.value)
    assert "sess-remote1" in str(exc.value)


def test_resolve_exact_id_selects_one_row_despite_a_shared_name(tmp_path):
    presence, _remote = _shared_name_presence(tmp_path)

    assert presence.resolve("sess-local02").session_id == "sess-local02"
    assert presence.resolve("sess-remote1").session_id == "sess-remote1"


def test_send_to_exact_local_id_survives_remote_presence_failure(tmp_path):
    bus = _local_bus(tmp_path)
    bus.register(
        LiveSession(session_id="sess-local02", name="local-two", pid=os.getpid(), host="host-a")
    )
    remote = FakeRemote()
    remote.error = "presence unavailable"
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}

    sent = json.loads(tools["session_send"](to="sess-local02", message="local result"))

    assert sent["sent"].startswith("msg-")
    assert sent["to"] == "sess-local02"
    assert remote.sent == []
    assert remote.calls == []
    assert [message.body for message in bus.unread("sess-local02")] == ["local result"]


def test_resolve_rejects_a_prefix_shared_by_local_and_remote_sessions(tmp_path):
    bus = _local_bus(tmp_path)
    bus.register(
        LiveSession(session_id="sess-shared-local", name="local", pid=os.getpid(), host="host-a")
    )
    remote = FakeRemote()
    remote.live.append(LiveSession(session_id="sess-shared-remote", name="remote", remote=True))
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)

    with pytest.raises(SessionBusAmbiguousError, match="several live sessions"):
        presence.resolve("sess-shared")


def test_ambiguous_durable_shaped_name_never_becomes_an_offline_send(tmp_path):
    durable_shaped_name = "sess-0123456789ab"
    presence, remote = _shared_name_presence(tmp_path, durable_shaped_name)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}

    refused = tools["session_send"](to=durable_shaped_name, message="do not misdeliver")

    assert refused.startswith("Error:")
    assert "several live sessions" in refused
    assert remote.sent == []


def test_local_and_remote_presence_and_inboxes_merge_in_send_order(tmp_path):
    bus = _local_bus(tmp_path)
    remote = FakeRemote()
    remote.live.append(LiveSession(session_id="sess-remote1", name="remote", remote=True))
    bus.send(
        sender_id="sess-other01",
        sender_name="other",
        recipient_id="sess-local01",
        body="local-middle",
    )
    remote.messages = [
        _message("msg-remote0001", "sess-remote1", "sess-local01", "remote-first", 1.0),
        _message("msg-remote0002", "sess-remote1", "sess-local01", "remote-last", 3.0),
    ]
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}

    listed = json.loads(tools["session_list"]())
    assert [row["session_id"] for row in listed["sessions"]] == ["sess-remote1"]
    reminder = inbox_reminder(session)
    assert "3 unread" in reminder and "remote-first" not in reminder
    output = tools["session_inbox"](limit=3)
    assert output.index("remote-first") < output.index("local-middle") < output.index("remote-last")
    assert remote.messages == [] and bus.unread("sess-local01") == []


def test_remote_send_uses_durable_identity_and_queue_outage_does_not_fallback(tmp_path):
    bus = _local_bus(tmp_path)
    remote = FakeRemote()
    remote.live.append(LiveSession(session_id="sess-remote1", name="remote", remote=True))
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}
    sent = json.loads(tools["session_send"](to="remote", message="result"))
    assert sent["to"] == "sess-remote1"
    assert remote.sent[0]["sender_id"] == "sess-local01"

    remote.error = "queue unavailable"
    refused = tools["session_send"](to="msg-offline01", message="do not misdeliver")
    assert refused.startswith("Error: queue unavailable")
    assert bus.unread("sess-local01") == []


def test_remote_take_failure_keeps_taken_local_messages_visible(tmp_path, monkeypatch):
    bus = _local_bus(tmp_path)
    monkeypatch.setattr(bus, "clock", iter([2.0, 2.0, 3.0, 3.0]).__next__)
    remote = FakeRemote()
    remote.messages = [
        _message("msg-remote0001", "sess-remote1", "sess-local01", "remote-first", 1.0)
    ]
    for body in ("local-first", "local-second"):
        bus.send(
            sender_id="sess-other01",
            sender_name="other",
            recipient_id="sess-local01",
            body=body,
        )
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}

    def fail_take(_session_id, *, message_ids=None):
        raise SessionBusError("remote take unavailable")

    monkeypatch.setattr(remote, "take", fail_take)

    output = tools["session_inbox"](limit=3)

    assert not output.startswith("Error:")
    assert output.index("local-first") < output.index("local-second")
    assert '"remote_error": "remote take unavailable"' in output
    assert bus.unread("sess-local01") == []
    assert tools["session_inbox"]() == "Error: remote take unavailable"


def test_offline_send_requires_an_exact_durable_session_id(tmp_path):
    bus = _local_bus(tmp_path)
    remote = FakeRemote()
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}
    durable_id = "sess-0123456789ab"

    sent = json.loads(tools["session_send"](to=durable_id, message="queued while offline"))
    assert sent["to"] == durable_id
    assert len(remote.sent) == 1

    for target in ("sess-012345", "msg-offline01"):
        refused = tools["session_send"](to=target, message="do not misdeliver")
        assert refused.startswith("Error:")
        assert len(remote.sent) == 1


def test_exact_durable_send_survives_remote_presence_transport_failure(tmp_path):
    class PresenceTransportFailureRemote(FakeRemote):
        def live_sessions(self):
            raise OSError("presence transport unavailable")

    bus = _local_bus(tmp_path)
    remote = PresenceTransportFailureRemote()
    presence = BusPresence(bus, "sess-local01", "local", remote=remote)
    session = SimpleNamespace(bus_presence=presence)
    tools = {tool["name"]: tool["execute"] for tool in build_session_bus_tools(session)}
    durable_id = "sess-0123456789ab"

    sent = json.loads(tools["session_send"](to=durable_id, message="queued during outage"))

    assert sent["sent"] == "msg-remote0001"
    assert sent["to"] == durable_id
    assert remote.sent[0]["recipient_id"] == durable_id

    refused = tools["session_send"](to="sess-012345", message="do not misdeliver")
    assert refused.startswith("Error:")
    assert len(remote.sent) == 1


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (" \t\n", "the message is empty"),
        (
            "x" * (MAX_BODY_CHARS + 1),
            f"the message is longer than {MAX_BODY_CHARS} characters",
        ),
    ],
    ids=["blank", "over-limit"],
)
def test_send_rejects_blank_message_without_calling_the_wire(body, expected):
    from r4.companion.session_bus_remote import RemoteSessionBus

    calls = []

    def wire(*args):
        calls.append(args)
        raise AssertionError("the wire must not be called")

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusError) as caught:
        remote.send(
            sender_id="sess-local01",
            sender_name="local",
            recipient_id="sess-remote01",
            body=body,
        )

    assert str(caught.value) == expected
    assert calls == []


def test_remote_adapter_rechecks_the_server_identity_receipt(tmp_path):
    from r4.companion.session_bus_remote import RemoteSessionBus

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus(
        "sess-local01",
        entry,
        lambda _method, _tail, _body: {
            "session_id": "sess-other99",
            "bus_session_id": "sess-other99",
        },
    )
    with pytest.raises(SessionBusError, match="identity"):
        remote.bind()


def test_remote_send_rejects_changed_body_receipt():
    from r4.companion.session_bus_remote import RemoteSessionBus

    def wire(method, tail, body):
        assert (method, tail) == ("POST", "send")
        return {
            "duplicate": False,
            "message": {
                "message_id": body["message_id"],
                "sender_id": "sess-local01",
                "sender_name": body["sender_name"],
                "recipient_id": body["recipient_id"],
                "body": "a different message",
                "sent_at": 1.0,
                "reply_to": "",
                "sender_kind": "session",
            },
        }

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusError, match="send body receipt does not match"):
        remote.send(
            sender_id="sess-local01",
            sender_name="local",
            recipient_id="sess-remote01",
            body="the requested message",
        )


@pytest.mark.parametrize(
    ("field", "receipt_value", "error", "request_value"),
    [
        ("sender_kind", "session", "send sender-kind receipt does not match", "user"),
        ("sender_kind", None, "send sender-kind receipt does not match", "user"),
        ("reply_to", "msg-other001", "send reply-to receipt does not match", "msg-parent01"),
        ("reply_to", None, "send reply-to receipt does not match", "msg-parent01"),
        ("sender_kind", None, "send sender-kind receipt does not match", "session"),
        ("reply_to", None, "send reply-to receipt does not match", ""),
    ],
    ids=[
        "changed-sender-kind",
        "omitted-sender-kind",
        "changed-reply-to",
        "omitted-reply-to",
        "omitted-default-sender-kind",
        "omitted-default-reply-to",
    ],
)
def test_remote_send_rejects_changed_sender_metadata_receipt(
    field, receipt_value, error, request_value
):
    from r4.companion.session_bus_remote import RemoteSessionBus

    def wire(method, tail, body):
        assert (method, tail) == ("POST", "send")
        message = {
            "message_id": body["message_id"],
            "sender_id": "sess-local01",
            "sender_name": body["sender_name"],
            "recipient_id": body["recipient_id"],
            "body": body["body"],
            "sent_at": 1.0,
            "reply_to": body["reply_to"],
            "sender_kind": body["sender_kind"],
        }
        if receipt_value is None:
            message.pop(field)
        else:
            message[field] = receipt_value
        return {"duplicate": False, "message": message}

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    request_metadata = {"reply_to": "msg-parent01", "sender_kind": "user"}
    request_metadata[field] = request_value
    with pytest.raises(SessionBusError, match=error):
        remote.send(
            sender_id="sess-local01",
            sender_name="local",
            recipient_id="sess-remote01",
            body="reply with sender metadata",
            **request_metadata,
        )


def test_remote_adapter_translates_queue_outage_and_never_invents_offline_presence(tmp_path):
    from r4.companion.session_bus_remote import RemoteSessionBus

    def unavailable(_method, _tail, _body):
        raise RuntimeError("connection refused with private details")

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, unavailable)
    with pytest.raises(SessionBusError, match="unavailable") as exc:
        remote.live_sessions()
    assert "private details" not in str(exc.value)
    assert remote.live == []


@pytest.mark.parametrize("malformed", [None, "not-an-object", 42, [], False])
def test_remote_adapter_rejects_non_object_presence_rows(malformed):
    from r4.companion.session_bus_remote import RemoteSessionBus

    def wire(_method, _tail, _body):
        return {
            "sessions": [
                {"session_id": "sess-remote1"},
                malformed,
                {"session_id": "sess-remote2"},
            ]
        }

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusError, match="presence receipt is invalid"):
        remote.live_sessions()


@pytest.mark.parametrize(
    "started_at",
    [
        None,
        "not-a-timestamp",
        pytest.param(float("nan"), id="nan"),
        pytest.param(float("inf"), id="positive-infinity"),
        pytest.param(float("-inf"), id="negative-infinity"),
    ],
)
def test_remote_adapter_rejects_invalid_presence_timestamps(started_at):
    from r4.companion.session_bus_remote import RemoteSessionBus

    def wire(_method, _tail, _body):
        return {
            "sessions": [
                {"session_id": "sess-remote1", "started_at": 1.0},
                {"session_id": "sess-remote2", "started_at": started_at},
            ]
        }

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusError, match="presence receipt is invalid"):
        remote.live_sessions()


@pytest.mark.parametrize("malformed", [None, "not-an-object", 42, [], False])
def test_remote_adapter_rejects_non_object_inbox_rows(malformed):
    from r4.companion.session_bus_remote import RemoteSessionBus

    first = _message("msg-remote1", "sess-remote1", "sess-local01", "first", 1.0)
    second = _message("msg-remote2", "sess-remote2", "sess-local01", "second", 2.0)

    def wire(_method, _tail, _body):
        return {"messages": [first.as_dict(), malformed, second.as_dict()]}

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusError, match="inbox receipt is invalid"):
        remote.unread("sess-local01")


@pytest.mark.parametrize(
    "sent_at",
    [
        pytest.param({}, id="object"),
        pytest.param("1.0", id="string"),
        pytest.param(None, id="null"),
        pytest.param(True, id="boolean"),
        pytest.param(float("nan"), id="nan"),
        pytest.param(float("inf"), id="positive-infinity"),
        pytest.param(float("-inf"), id="negative-infinity"),
    ],
)
def test_remote_adapter_rejects_invalid_message_timestamps(sent_at):
    from r4.companion.session_bus_remote import RemoteSessionBus

    malformed = _message("msg-remote1", "sess-remote1", "sess-local01", "bad", 1.0).as_dict()
    malformed["sent_at"] = sent_at
    valid = _message("msg-remote2", "sess-remote2", "sess-local01", "good", 2.0)

    def wire(_method, _tail, _body):
        return {"messages": [malformed, valid.as_dict()]}

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusError, match="message receipt is invalid"):
        remote.unread("sess-local01")


def test_remote_send_reports_ambiguous_transport_failure() -> None:
    from r4.companion.session_bus_remote import RemoteSessionBus

    class WireFailure(Exception):
        status = 503
        reason = "Service Unavailable"

    requests = []

    def wire(method: str, tail: str, body: dict) -> dict:
        requests.append((method, tail, body))
        raise WireFailure("private transport detail")

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    with pytest.raises(SessionBusAmbiguousError) as raised:
        remote.send(
            sender_id="sess-local01",
            sender_name="local",
            recipient_id="sess-remote01",
            body="do not expose this body",
        )

    assert len(requests) == 1
    message_id = requests[0][2]["message_id"]
    error_text = str(raised.value)
    assert "unknown" in error_text.lower()
    assert "delivered" not in error_text.lower()
    assert message_id in error_text
    assert "do not expose this body" not in error_text
    assert "Service Unavailable" not in error_text
    assert "private transport detail" not in error_text


def test_remote_adapter_offline_send_is_explicit_and_carries_no_notice_body(tmp_path):
    from r4.companion.session_bus_remote import RemoteSessionBus

    calls = []

    def wire(method, tail, body):
        calls.append((method, tail, body))
        if tail == "presence":
            return {"sessions": []}
        if tail == "send":
            return {
                "duplicate": False,
                "message": {
                    "message_id": body["message_id"],
                    "sender_id": "sess-local01",
                    "sender_name": "local",
                    "recipient_id": body["recipient_id"],
                    "body": body["body"],
                    "sent_at": 1.0,
                    "reply_to": "",
                    "sender_kind": "session",
                },
            }
        raise AssertionError(tail)

    entry = LiveSession(session_id="sess-local01", name="local")
    remote = RemoteSessionBus("sess-local01", entry, wire)
    assert remote.live_sessions() == []
    sent = remote.send(
        sender_id="sess-local01",
        sender_name="local",
        recipient_id="sess-offline1",
        body="queued while offline",
    )
    assert sent.message_id.startswith("msg-")
    notice = {"session_id": "sess-offline1", "unread": 1, "from": ["local"]}
    assert "queued while offline" not in json.dumps(notice)
    assert calls[-1][1] == "send"
