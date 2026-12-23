"""D-69: equal message IDs do not make local and remote copies interchangeable."""

from __future__ import annotations

import pytest

from r4.companion.session_bus import BusMessage
from r4.companion.session_bus_tools import BusPresence

SESSION_ID = "sess-local01"
MESSAGE_ID = "msg-shared01"


def _message(body: str, sent_at: float) -> BusMessage:
    return BusMessage(
        message_id=MESSAGE_ID,
        sender_id="sess-sender01",
        sender_name="sender",
        recipient_id=SESSION_ID,
        body=body,
        sent_at=sent_at,
    )


class _FakeBus:
    def __init__(self, message: BusMessage) -> None:
        self.messages = [message]
        self.take_calls: list[tuple[str, int | None, set[str]]] = []

    def unread(self, session_id: str) -> list[BusMessage]:
        assert session_id == SESSION_ID
        return list(self.messages)

    def take(
        self,
        session_id: str,
        *,
        limit: int | None = None,
        message_ids: set[str] | list[str] | None = None,
    ) -> list[BusMessage]:
        assert session_id == SESSION_ID
        self.take_calls.append((session_id, limit, set(message_ids or ())))
        wanted = message_ids if message_ids is not None else {MESSAGE_ID}
        taken = [message for message in self.messages if message.message_id in wanted]
        self.messages = [message for message in self.messages if message not in taken]
        return taken


@pytest.mark.parametrize(
    ("selected_origin", "other_origin", "selected_limit", "local_sent_at", "remote_sent_at"),
    [
        pytest.param("remote", "local", None, 2.0, 1.0, id="remote-copy-selected"),
        pytest.param("local", "remote", 1, 1.0, 2.0, id="local-copy-selected"),
    ],
)
def test_take_keeps_duplicate_ids_on_their_own_transport(
    selected_origin: str,
    other_origin: str,
    selected_limit: int | None,
    local_sent_at: float,
    remote_sent_at: float,
) -> None:
    local_message = _message("local body", local_sent_at)
    remote_message = _message("remote body", remote_sent_at)
    local = _FakeBus(local_message)
    remote = _FakeBus(remote_message)
    presence = BusPresence(local, SESSION_ID, "local", remote=remote)

    taken = presence.take(limit=1)

    buses = {"local": local, "remote": remote}
    messages = {"local": local_message, "remote": remote_message}
    assert taken == [messages[selected_origin]]
    assert buses[selected_origin].take_calls == [(SESSION_ID, selected_limit, {MESSAGE_ID})]
    assert buses[other_origin].take_calls == []
    assert buses[selected_origin].messages == []
    assert buses[other_origin].messages == [messages[other_origin]]


def test_take_acknowledges_duplicate_ids_on_both_transports() -> None:
    local_message = _message("local body", 1.0)
    remote_message = _message("remote body", 2.0)
    local = _FakeBus(local_message)
    remote = _FakeBus(remote_message)
    presence = BusPresence(local, SESSION_ID, "local", remote=remote)

    taken = presence.take(limit=2)

    assert taken == [local_message, remote_message]
    assert local.take_calls == [(SESSION_ID, 2, {MESSAGE_ID})]
    assert remote.take_calls == [(SESSION_ID, None, {MESSAGE_ID})]
    assert local.messages == []
    assert remote.messages == []
