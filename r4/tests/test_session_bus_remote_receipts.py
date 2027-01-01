"""Regression tests for ADR-114 remote send and inbox receipt binding."""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.session_bus import BusMessage, LiveSession, SessionBusError
from r4.companion.session_bus_remote import RemoteSessionBus


def _remote_with_send_receipt(
    receipt_message_id: str | None = None,
    receipt_sender_name: str | None = None,
) -> tuple[RemoteSessionBus, list[dict[str, Any]]]:
    requests: list[dict[str, Any]] = []

    def wire(method: str, tail: str, body: Any) -> dict[str, Any]:
        assert method == "POST"
        assert tail == "send"
        requests.append(body)
        return {
            "duplicate": False,
            "message": {
                "message_id": receipt_message_id or body["message_id"],
                "sender_id": "sess-local01",
                "sender_name": receipt_sender_name or body["sender_name"],
                "recipient_id": body["recipient_id"],
                "body": body["body"],
                "sent_at": 1.0,
                "reply_to": "",
                "sender_kind": "session",
            },
        }

    entry = LiveSession(session_id="sess-local01", name="local")
    return RemoteSessionBus("sess-local01", entry, wire), requests


def _send(remote: RemoteSessionBus) -> BusMessage:
    return remote.send(
        sender_id="sess-local01",
        sender_name="local",
        recipient_id="sess-remote01",
        body="hello",
    )


def _take_message(message_id: str, body: str, sent_at: float = 1.0) -> BusMessage:
    return BusMessage(
        message_id=message_id,
        sender_id="sess-remote01",
        sender_name="remote",
        recipient_id="sess-local01",
        body=body,
        sent_at=sent_at,
        reply_to="",
        sender_kind="session",
    )


def _remote_with_take_receipt(
    response: list[dict[str, Any]] | Exception,
) -> tuple[RemoteSessionBus, list[dict[str, Any]]]:
    requests: list[dict[str, Any]] = []

    def wire(method: str, tail: str, body: Any) -> dict[str, Any]:
        assert method == "POST"
        assert tail == "inbox"
        requests.append({"method": method, "tail": tail, "body": body})
        if body.get("action") == "ack":
            raise AssertionError("action=ack is not supported by the session bus")
        if isinstance(response, Exception):
            raise response
        return {"messages": response}

    entry = LiveSession(session_id="sess-local01", name="local")
    return RemoteSessionBus("sess-local01", entry, wire), requests


def test_send_rejects_a_receipt_for_another_message() -> None:
    remote, requests = _remote_with_send_receipt("msg-stale0001")

    with pytest.raises(SessionBusError, match="send identity receipt does not match"):
        _send(remote)

    assert len(requests) == 1
    assert requests[0]["message_id"] != "msg-stale0001"


def test_send_rejects_a_receipt_with_another_sender_name() -> None:
    remote, requests = _remote_with_send_receipt(receipt_sender_name="other")

    with pytest.raises(SessionBusError, match="send identity receipt does not match"):
        _send(remote)

    assert len(requests) == 1
    assert requests[0]["sender_name"] == "local"


def test_send_accepts_the_receipt_for_the_requested_message() -> None:
    remote, requests = _remote_with_send_receipt()

    sent = _send(remote)

    assert len(requests) == 1
    assert sent == BusMessage(
        message_id=requests[0]["message_id"],
        sender_id="sess-local01",
        sender_name="local",
        recipient_id="sess-remote01",
        body="hello",
        sent_at=1.0,
        reply_to="",
        sender_kind="session",
    )


def test_take_uses_single_atomic_request() -> None:
    first = _take_message("msg-remote0001", "first")
    second = _take_message("msg-remote0002", "second", sent_at=2.0)
    remote, requests = _remote_with_take_receipt([second.as_dict(), first.as_dict()])

    taken = remote.take(
        "sess-local01",
        message_ids=[first.message_id, second.message_id],
    )

    assert taken == [first, second]
    assert requests == [
        {
            "method": "POST",
            "tail": "inbox",
            "body": {
                "action": "take",
                "message_ids": [first.message_id, second.message_id],
                "limit": 2,
            },
        },
    ]


def test_empty_take_uses_single_request() -> None:
    remote, requests = _remote_with_take_receipt([])

    assert remote.take("sess-local01") == []
    assert [request["body"] for request in requests] == [
        {"action": "take", "message_ids": [], "limit": 20},
    ]


def test_take_rejects_unrequested_messages_without_acknowledgement() -> None:
    requested = _take_message("msg-remote0001", "requested")
    unrequested = _take_message("msg-remote0002", "unrequested", sent_at=2.0)
    remote, requests = _remote_with_take_receipt([requested.as_dict(), unrequested.as_dict()])

    with pytest.raises(SessionBusError, match="inbox message receipt does not match"):
        remote.take("sess-local01", message_ids=[requested.message_id])

    assert [request["body"]["action"] for request in requests] == ["take"]


def test_failed_take_sends_no_acknowledgement() -> None:
    remote, requests = _remote_with_take_receipt(RuntimeError("connection lost"))

    with pytest.raises(SessionBusError, match="remote session bus unavailable"):
        remote.take("sess-local01")

    assert [request["body"]["action"] for request in requests] == ["take"]


def test_invalid_take_message_sends_no_acknowledgement() -> None:
    invalid = _take_message("msg-remote0001", "wrong recipient").as_dict()
    invalid["recipient_id"] = "sess-other99"
    remote, requests = _remote_with_take_receipt([invalid])

    with pytest.raises(SessionBusError, match="inbox recipient receipt does not match"):
        remote.take("sess-local01")

    assert [request["body"]["action"] for request in requests] == ["take"]


@pytest.mark.parametrize("field", ["body", "sender_name", "reply_to", "sender_kind"])
def test_take_rejects_non_string_message_fields(field: str) -> None:
    invalid = _take_message("msg-remote0001", "remote").as_dict()
    invalid[field] = 42
    remote, requests = _remote_with_take_receipt([invalid])

    with pytest.raises(SessionBusError, match="remote session bus message receipt is invalid"):
        remote.take("sess-local01")

    assert [request["body"]["action"] for request in requests] == ["take"]
