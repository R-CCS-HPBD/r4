"""ADR-114 D-9/D-12: the owner-console adapter calls exactly the five UMRS owner routes."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from r4.companion.session_bus import LiveSession
from r4.companion.session_bus_remote import RemoteSessionBus, for_owner_client

SID = "sess-owner001"
ROOT = "/umrs/companion/sessions"


class RecordingClient:
    def __init__(self, prefix: str = "") -> None:
        self._api_prefix = prefix
        self.calls: list[tuple[str, str, dict[str, Any]]] = []

    def _answer(self, method: str, url: str, kwargs: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((method, url, kwargs))
        if method == "PUT":
            return {"session_id": SID, "bus_session_id": SID, "venue": "local"}
        if method == "GET":
            return {"sessions": []}
        if url.endswith("/send"):
            body = kwargs["json"]
            return {
                "duplicate": False,
                "message": {
                    "message_id": body["message_id"],
                    "sender_id": SID,
                    "sender_name": "a",
                    "recipient_id": body["recipient_id"],
                    "body": body["body"],
                    "sent_at": 1.0,
                    "reply_to": "",
                    "sender_kind": "session",
                },
            }
        return {"messages": [], "unread": 0}

    def get(self, url: str, **kwargs: Any) -> dict[str, Any]:
        return self._answer("GET", url, kwargs)

    def put(self, url: str, **kwargs: Any) -> dict[str, Any]:
        return self._answer("PUT", url, kwargs)

    def post(self, url: str, **kwargs: Any) -> dict[str, Any]:
        return self._answer("POST", url, kwargs)

    def delete(self, url: str, **kwargs: Any) -> dict[str, Any]:
        return self._answer("DELETE", url, kwargs)


def _remote(prefix: str = "") -> tuple[RecordingClient, RemoteSessionBus]:
    client = RecordingClient(prefix)
    session = SimpleNamespace(client=client)
    return client, for_owner_client(session, LiveSession(session_id=SID, name="a"))


def test_presence_is_the_session_less_route_named_once() -> None:
    client, remote = _remote()

    assert remote.live_sessions() == []
    assert client.calls == [("GET", f"{ROOT}/session-bus/presence", {"timeout": 15})]


def test_bind_and_withdraw_use_the_session_route() -> None:
    client, remote = _remote()

    remote.bind()
    remote.withdraw()

    assert client.calls == [
        (
            "PUT",
            f"{ROOT}/{SID}/session-bus",
            {
                "json": {
                    "bus_session_id": SID,
                    "name": "a",
                    "host": "",
                    "cwd": "",
                    "project": "",
                    "model": "",
                    "mode": "",
                },
                "timeout": 15,
            },
        ),
        ("DELETE", f"{ROOT}/{SID}/session-bus", {"timeout": 15}),
    ]


def test_send_and_inbox_append_their_verb() -> None:
    client, remote = _remote()

    remote.send(
        sender_id=SID,
        sender_name="a",
        recipient_id="sess-other001",
        body="hello",
        message_id="msg-owner0001",
    )
    remote.unread(SID)
    remote.take(SID)

    assert [(method, url) for method, url, _kwargs in client.calls] == [
        ("POST", f"{ROOT}/{SID}/session-bus/send"),
        ("POST", f"{ROOT}/{SID}/session-bus/inbox"),
        ("POST", f"{ROOT}/{SID}/session-bus/inbox"),
    ]
    assert client.calls[0][2] == {
        "json": {
            "message_id": "msg-owner0001",
            "recipient_id": "sess-other001",
            "body": "hello",
            "sender_name": "a",
            "sender_kind": "session",
            "reply_to": "",
        },
        "timeout": 15,
    }
    assert client.calls[1][2] == {"json": {"action": "peek"}, "timeout": 15}
    assert client.calls[2][2] == {
        "json": {"action": "take", "message_ids": [], "limit": 20},
        "timeout": 15,
    }


def test_gateway_prefix_is_used_when_the_client_names_one() -> None:
    client, remote = _remote("/gw")

    remote.live_sessions()

    assert client.calls == [("GET", "/gw/companion/sessions/session-bus/presence", {"timeout": 15})]


@pytest.mark.parametrize(
    ("tail", "expected"),
    [
        ("", f"{ROOT}/{SID}/session-bus"),
        ("presence", f"{ROOT}/session-bus/presence"),
        ("send", f"{ROOT}/{SID}/session-bus/send"),
        ("inbox", f"{ROOT}/{SID}/session-bus/inbox"),
    ],
)
def test_no_url_repeats_a_segment(tail: str, expected: str) -> None:
    from r4.companion.session_bus_remote import _owner_url

    url = _owner_url(ROOT, SID, tail)

    assert url == expected
    parts = url.split("/")
    assert all(left != right for left, right in zip(parts, parts[1:], strict=False))
