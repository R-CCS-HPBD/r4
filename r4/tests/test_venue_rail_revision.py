"""Rail snapshot PUT carries ``base_revision``; a 409 names the journal revision
(SH-J2, task sh-j2-02)."""

from __future__ import annotations

import json

import httpx
import pytest

from r4.venue_rail import REVISION_HEADER, VenueRailClient, VenueRailError


def _client(handler) -> VenueRailClient:
    return VenueRailClient(
        "http://rail.test", "sess-1", "tok", transport=httpx.MockTransport(handler)
    )


def _recording(seen: list[dict], answer: httpx.Response):
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append({"path": request.url.path, "body": json.loads(request.content or b"{}")})
        return answer

    return handler


def test_base_revision_rides_the_body() -> None:
    seen: list[dict] = []
    rail = _client(_recording(seen, httpx.Response(200, json={"applied": True, "revision": 4})))
    reply = rail.put_snapshot(name="n", updated_at="u", payload="{}", state="s", base_revision=3)
    assert reply == {"applied": True, "revision": 4}
    assert seen[0]["path"] == "/umrs/companion/sessions/sess-1/rail/snapshot"
    assert seen[0]["body"] == {
        "name": "n",
        "updated_at": "u",
        "payload": "{}",
        "state": "s",
        "base_revision": 3,
    }


def test_zero_is_a_real_base() -> None:
    seen: list[dict] = []
    rail = _client(_recording(seen, httpx.Response(200, json={})))
    rail.put_snapshot(name="n", updated_at="u", payload="{}", base_revision=0)
    assert seen[0]["body"]["base_revision"] == 0


def test_without_base_the_legacy_body_is_unchanged() -> None:
    seen: list[dict] = []
    rail = _client(_recording(seen, httpx.Response(200, json={})))
    rail.put_snapshot(name="n", updated_at="u", payload="{}", venue="frontend")
    assert seen[0]["body"] == {"name": "n", "updated_at": "u", "payload": "{}", "state": ""}


def _conflict(header: str | None) -> VenueRailError:
    headers = {"x-platform-error-code": "companionsessions.revision_conflict"}
    if header is not None:
        headers[REVISION_HEADER] = header
    answer = httpx.Response(409, json={"message": "revision conflict"}, headers=headers)
    rail = _client(lambda request: answer)
    with pytest.raises(VenueRailError) as caught:
        rail.put_snapshot(name="n", updated_at="u", payload="{}", base_revision=1)
    return caught.value


def test_conflict_carries_code_and_current_revision() -> None:
    err = _conflict("5")
    assert err.status == 409
    assert err.code == "companionsessions.revision_conflict"
    assert err.current_revision == 5


@pytest.mark.parametrize("header", [None, "", "abc", "-2", "1.5", " 7 "])
def test_conflict_revision_header_parsing(header: str | None) -> None:
    expected = 7 if header == " 7 " else None
    assert _conflict(header).current_revision == expected


def test_other_errors_carry_no_revision() -> None:
    answer = httpx.Response(403, json={"message": "denied"}, headers={REVISION_HEADER: "5"})
    rail = _client(lambda request: answer)
    with pytest.raises(VenueRailError) as caught:
        rail.get_snapshot()
    assert caught.value.current_revision is None
