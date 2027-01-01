"""Acknowledged session archive through the local web API."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import pytest

from r4.web_local import api
from r4.web_local.hub import LocalHub
from r4.web_local.seam import CreateParams, HttpRequest, HubError


class _Channel:
    """A bridge channel that answers initialize and optionally archive."""

    def __init__(
        self,
        on_line: Callable[[object], None],
        on_exit: Callable[[int | None], None],
        archive_reply: dict[str, Any] | None,
    ) -> None:
        self._on_line = on_line
        self._on_exit = on_exit
        self._archive_reply = archive_reply
        self.lines: list[dict[str, Any]] = []
        self.closed = False

    def write_line(self, raw: str) -> None:
        line = json.loads(raw)
        self.lines.append(line)
        method = line.get("method")
        if method == "initialize":
            self._on_line(
                {
                    "id": line["id"],
                    "ok": True,
                    "result": {"session": {"id": "s1"}, "config": {}, "messages": []},
                }
            )
        elif method == "session.archive" and self._archive_reply is not None:
            self._on_line({"id": line["id"], **self._archive_reply})

    def close(self) -> None:
        self.closed = True


def _hub(archive_reply: dict[str, Any] | None) -> tuple[LocalHub, list[_Channel]]:
    channels: list[_Channel] = []

    def spawn(on_line: Callable[[object], None], on_exit: Callable[[int | None], None]) -> _Channel:
        channel = _Channel(on_line, on_exit, archive_reply)
        channels.append(channel)
        return channel

    hub = LocalHub(spawn)
    hub.create(CreateParams(session_id="s1"))
    return hub, channels


def _archive(hub: LocalHub, sid: str = "s1"):
    request = HttpRequest(
        method="POST",
        path=f"/gw/companion/sessions/{sid}/archive",
        headers={"content-type": "application/json"},
        body=b"{}",
    )
    return api.route(request, hub)


def _json(response: Any) -> dict[str, Any]:
    return json.loads(response.body)


def test_archive_success_marks_the_row_after_the_bridge_reply() -> None:
    hub, channels = _hub({"ok": True, "result": {"session_id": "s1", "archived": True}})

    response = _archive(hub)

    assert response.status == 200
    assert _json(response) == {"session_id": "s1", "archived": True}
    session = hub.get("s1")
    assert session is not None
    assert session.row()["archived_at"]
    assert channels[0].lines[-1]["method"] == "session.archive"
    assert channels[0].lines[-1]["params"] == {"session_id": "s1"}
    assert not channels[0].closed
    assert hub.get("s1") is session


@pytest.mark.parametrize(
    "reply",
    [
        {"ok": False, "error": {"message": "archive refused"}},
        {"ok": True, "result": {"session_id": "s1", "archived": False}},
    ],
)
def test_archive_errors_do_not_mark_the_row(reply: dict[str, Any]) -> None:
    hub, _ = _hub(reply)

    response = _archive(hub)

    assert response.status == 502
    assert _json(response)["error"]["code"] == "archive_failed"
    session = hub.get("s1")
    assert session is not None
    assert session.row()["archived_at"] == ""


def test_archive_unknown_session_is_not_found() -> None:
    hub, channels = _hub({"ok": True, "result": {"session_id": "s1", "archived": True}})

    response = _archive(hub, "missing")

    assert response.status == 404
    assert _json(response)["error"]["code"] == "not_found"
    assert len(channels[0].lines) == 1


def test_unacknowledged_archive_times_out_without_marking_the_row() -> None:
    hub, _ = _hub(None)
    session = hub.get("s1")
    assert session is not None

    with pytest.raises(HubError) as caught:
        session.archive(timeout=0)

    assert caught.value.status == 504
    assert session.row()["archived_at"] == ""
