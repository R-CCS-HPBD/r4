"""D-69: remote inbox receipts must belong to the requested session."""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.session_bus import BusMessage, LiveSession, SessionBusError
from r4.companion.session_bus_remote import RemoteSessionBus


def _remote_with_recipient(
    recipient_id: str,
) -> tuple[RemoteSessionBus, list[dict[str, Any]]]:
    requests: list[dict[str, Any]] = []

    def wire(method: str, tail: str, body: Any) -> dict[str, Any]:
        requests.append({"method": method, "tail": tail, "body": body})
        return {
            "messages": [
                {
                    "message_id": "msg-remote0001",
                    "sender_id": "sess-remote01",
                    "sender_name": "remote",
                    "recipient_id": recipient_id,
                    "body": "do not deliver to another session",
                    "sent_at": 1.0,
                    "reply_to": "",
                    "sender_kind": "session",
                }
            ]
        }

    entry = LiveSession(session_id="sess-local01", name="local")
    return RemoteSessionBus("sess-local01", entry, wire), requests


def test_remote_take_rejects_another_recipient() -> None:
    remote, requests = _remote_with_recipient("sess-other99")

    with pytest.raises(SessionBusError, match="inbox recipient receipt does not match") as raised:
        remote.take("sess-local01")

    assert "do not deliver to another session" not in str(raised.value)
    assert len(requests) == 1
    assert requests[0]["body"]["action"] == "take"


def test_remote_unread_rejects_another_recipient() -> None:
    remote, requests = _remote_with_recipient("sess-other99")

    with pytest.raises(SessionBusError, match="inbox recipient receipt does not match"):
        remote.unread("sess-local01")

    assert len(requests) == 1
    assert requests[0]["body"]["action"] == "peek"


def test_remote_inbox_accepts_the_requested_recipient() -> None:
    remote, requests = _remote_with_recipient("sess-local01")
    expected = BusMessage(
        message_id="msg-remote0001",
        sender_id="sess-remote01",
        sender_name="remote",
        recipient_id="sess-local01",
        body="do not deliver to another session",
        sent_at=1.0,
        reply_to="",
        sender_kind="session",
    )

    assert remote.unread("sess-local01") == [expected]
    assert remote.take("sess-local01") == [expected]
    assert [request["body"]["action"] for request in requests] == ["peek", "take", "ack"]
    assert requests[-1]["body"]["acked_message_ids"] == [expected.message_id]
