"""Worker-venue pause and resume in the local web route contract."""

from __future__ import annotations

import json
from pathlib import Path
from typing import cast

import pytest

from r4.web_local import api
from r4.web_local.seam import HttpRequest, HttpResponse, SessionHub

BASE = "/gw/companion/sessions"
CONTRACT = json.loads(
    (Path(__file__).resolve().parents[2] / "contracts" / "web" / "v1" / "routes.json").read_text(
        "utf-8"
    )
)


class _Hub:
    """Only the session lookup these planned routes need."""

    def get(self, sid: str) -> object | None:
        return object() if sid == "s1" else None


def _post(verb: str) -> HttpResponse:
    request = HttpRequest(
        method="POST",
        path=f"{BASE}/s1/venue/{verb}",
        headers={"content-type": "application/json"},
        body=b"{}",
    )
    response = api.route(request, cast(SessionHub, _Hub()))
    assert isinstance(response, HttpResponse)
    return response


@pytest.mark.parametrize("verb", ["pause", "resume"])
def test_venue_pause_and_resume_answer_not_implemented(verb: str) -> None:
    response = _post(verb)

    assert response.status == 501
    assert json.loads(response.body)["error"]["code"] == "not_implemented"
    assert response.header("x-platform-error-code") == "not_implemented"


@pytest.mark.parametrize("verb", ["pause", "resume"])
def test_contract_marks_venue_pause_and_resume_hosted_and_planned(verb: str) -> None:
    rows = {row["name"]: row for row in CONTRACT["routes"]}

    row = rows[f"venue.{verb}"]
    assert (row["method"], row["path"]) == ("POST", f"/sessions/{{sid}}/venue/{verb}")
    assert (row["hosted"], row["local"]) == ("served", "planned")
