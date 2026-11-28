"""The JSON routes of ``r4 web`` (lane UX-W3, task w3-06).

The hosted route shapes (session create and list, SSE events with
``Last-Event-ID``, queue, approvals, questions) answered by ``api.route``
over a fake hub.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from r4.web_local import api
from r4.web_local.seam import (
    MAX_BODY_BYTES,
    MAX_TEXT_CHARS,
    CreateParams,
    HttpRequest,
    HttpResponse,
    HubError,
    SseStart,
)

P = "/gw/companion/sessions"
JSON = {"content-type": "application/json"}


class FakeSession:
    def __init__(self, sid: str) -> None:
        self._sid = sid
        self.sent: list[str] = []
        self.send_result = "sent"
        self.approvals: list[tuple[str, str]] = []
        self.questions: list[tuple[str, str | None]] = []
        self.answer_ok = True
        self.cancel_ok = True
        self.cleared = 0
        self.raise_on_send: HubError | None = None

    @property
    def sid(self) -> str:
        return self._sid

    @property
    def epoch(self) -> str:
        return "e1"

    @property
    def closed(self) -> bool:
        return False

    def initial(self, last_event_id: int | None) -> list[dict[str, Any]]:
        return []

    def wait_after(self, seq: int, timeout: float) -> list[dict[str, Any]]:
        return []

    def row(self) -> dict[str, Any]:
        return {
            "session_id": self._sid,
            "name": f"n-{self._sid}",
            "updated_at": "",
            "venue": "local",
            "state": "ongoing",
            "archived_at": "",
            "revision": 0,
        }

    def send_text(self, text: str) -> str:
        if self.raise_on_send is not None:
            raise self.raise_on_send
        self.sent.append(text)
        return self.send_result

    def clear_queue(self) -> int:
        return self.cleared

    def answer_approval(self, approval_id: str, decision: str) -> bool:
        self.approvals.append((approval_id, decision))
        return self.answer_ok

    def answer_question(self, question_id: str, answer: str | None) -> bool:
        self.questions.append((question_id, answer))
        return self.answer_ok

    def cancel(self) -> bool:
        return self.cancel_ok


class FakeHub:
    def __init__(self, *sids: str) -> None:
        self.by_id = {sid: FakeSession(sid) for sid in sids}
        self.created: list[CreateParams] = []
        self.create_error: HubError | None = None
        self.closed: list[str] = []

    def create(self, params: CreateParams) -> FakeSession:
        if self.create_error is not None:
            raise self.create_error
        self.created.append(params)
        session = FakeSession(params.session_id or "new-1")
        self.by_id[session.sid] = session
        return session

    def get(self, sid: str) -> FakeSession | None:
        return self.by_id.get(sid)

    def sessions(self) -> list[FakeSession]:
        return list(self.by_id.values())

    def close(self, sid: str) -> bool:
        self.closed.append(sid)
        return self.by_id.pop(sid, None) is not None


def _call(
    hub: FakeHub,
    method: str,
    path: str,
    body: Any = None,
    query: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> HttpResponse:
    raw = body if isinstance(body, bytes) else (b"" if body is None else json.dumps(body).encode())
    merged = dict(JSON) if raw else {}
    merged.update(headers or {})
    answer = api.route(HttpRequest(method, path, query or {}, merged, raw), hub)
    assert isinstance(answer, HttpResponse)
    return answer


def _json(response: HttpResponse) -> Any:
    assert response.header("content-type") == "application/json; charset=utf-8"
    assert response.header("cache-control") == "no-store"
    return json.loads(response.body)


def _error(response: HttpResponse) -> tuple[int, str]:
    return response.status, _json(response)["error"]["code"]


# -- is_api_path ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "ok"),
    [
        ("/auth/session", True),
        ("/auth/logout", True),
        (P, True),
        (P + "/", True),
        (P + "/abc/events", True),
        (P + "X", False),
        ("/gw/companion", False),
        ("/auth/login", False),
        ("/app/", False),
        ("/", False),
    ],
)
def test_is_api_path(path: str, ok: bool) -> None:
    assert api.is_api_path(path) is ok


# -- parse_last_event_id ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("headers", "query", "expected"),
    [
        ({"last-event-id": "42"}, {}, 42),
        ({"last-event-id": " 42 "}, {}, 42),
        ({}, {"last_event_id": "7"}, 7),
        ({"last-event-id": "3"}, {"last_event_id": "7"}, 3),
        ({"last-event-id": "x"}, {"last_event_id": "7"}, None),
        ({"last-event-id": ""}, {"last_event_id": "7"}, None),
        ({}, {}, None),
        ({}, {"last_event_id": "-1"}, None),
        ({}, {"last_event_id": "+1"}, None),
        ({}, {"last_event_id": "1_000"}, None),
        ({}, {"last_event_id": "١٢"}, None),
        ({}, {"last_event_id": "1.5"}, None),
        ({}, {"last_event_id": str(2**53 - 1)}, 2**53 - 1),
        ({}, {"last_event_id": str(2**53)}, None),
        ({}, {"last_event_id": "0"}, 0),
        ({"last-event-id": "e1:42"}, {}, 42),
        ({}, {"last_event_id": "e1:7"}, 7),
        ({"last-event-id": "other:42"}, {}, None),
        ({"last-event-id": ":42"}, {}, None),
        ({"last-event-id": "e1:"}, {}, None),
        ({"last-event-id": "e1:x:3"}, {}, None),
    ],
)
def test_parse_last_event_id(
    headers: dict[str, str], query: dict[str, str], expected: int | None
) -> None:
    assert api.parse_last_event_id(headers, query, "e1") == expected


# -- auth routes ------------------------------------------------------------------------


def test_auth_session() -> None:
    response = _call(FakeHub(), "GET", "/auth/session")
    assert response.status == 200
    assert _json(response) == {
        "user": "local",
        "admin": False,
        "project": "",
        "memberships": [],
        "membership_mode": "local",
        "expires_at": None,
        "local": True,
    }


def test_auth_logout_clears_the_cookie() -> None:
    response = _call(FakeHub(), "POST", "/auth/logout")
    assert response.status == 200
    assert _json(response) == {"ok": True}
    assert response.header("set-cookie") == "r4_web=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"


def test_auth_session_wrong_method() -> None:
    response = _call(FakeHub(), "POST", "/auth/session")
    assert _error(response) == (405, "method_not_allowed")
    assert response.header("allow") == "GET"


# -- list and create --------------------------------------------------------------------


def test_list_sessions() -> None:
    hub = FakeHub("a", "b", "c")
    body = _json(_call(hub, "GET", P))
    assert body["count"] == 3
    assert [row["session_id"] for row in body["snapshots"]] == ["a", "b", "c"]
    assert body["snapshots"][0]["venue"] == "local"


@pytest.mark.parametrize(("limit", "count"), [("2", 2), ("0", 1), ("500", 3), ("-4", 1)])
def test_list_limit_is_clamped(limit: str, count: int) -> None:
    body = _json(_call(FakeHub("a", "b", "c"), "GET", P, query={"limit": limit}))
    assert body["count"] == count
    assert len(body["snapshots"]) == count


def test_list_limit_not_an_integer() -> None:
    assert _error(_call(FakeHub(), "GET", P, query={"limit": "x"})) == (400, "bad_request")


def test_create_session() -> None:
    hub = FakeHub()
    body_in: dict[str, Any] = {"session_id": "s9", "model": "m", "name": "N", "project": "p"}
    body_in.update(mode="plan", extra=1)
    response = _call(hub, "POST", P, body_in)
    assert response.status == 201
    body = _json(response)
    # The hosted create answers the detail row itself.
    assert body == hub.by_id["s9"].row()
    assert hub.created == [CreateParams(session_id="s9", model="m", title="N")]


@pytest.mark.parametrize("field", ["name", "project", "mode", "model", "session_id"])
def test_create_field_not_a_string(field: str) -> None:
    assert _error(_call(FakeHub(), "POST", P, {field: 3})) == (400, "bad_request")


def test_create_with_empty_body() -> None:
    hub = FakeHub()
    response = api.route(HttpRequest("POST", P, {}, {}, b""), hub)
    assert isinstance(response, HttpResponse)
    assert response.status == 201
    assert hub.created == [CreateParams()]


def test_create_rejects_non_string_fields() -> None:
    assert _error(_call(FakeHub(), "POST", P, {"model": 5})) == (400, "bad_request")


def test_create_hub_error() -> None:
    hub = FakeHub()
    hub.create_error = HubError(503, "bridge_unavailable", "no python")
    response = _call(hub, "POST", P, {})
    assert _error(response) == (503, "bridge_unavailable")
    assert _json(response)["error"]["message"] == "no python"


def test_sessions_root_wrong_method() -> None:
    response = _call(FakeHub(), "DELETE", P)
    assert _error(response) == (405, "method_not_allowed")
    assert response.header("allow") == "GET, POST"


# -- bodies -------------------------------------------------------------------------------


def test_body_too_large() -> None:
    raw = b"{" + b" " * MAX_BODY_BYTES + b"}"
    assert _error(_call(FakeHub(), "POST", P, raw)) == (413, "too_large")


def test_body_wrong_media_type() -> None:
    response = _call(FakeHub(), "POST", P, b"{}", headers={"content-type": "text/plain"})
    assert _error(response) == (415, "unsupported_media")


def test_body_media_type_with_charset_any_case() -> None:
    response = _call(
        FakeHub(), "POST", P, b"{}", headers={"content-type": "Application/JSON; charset=utf-8"}
    )
    assert response.status == 201


@pytest.mark.parametrize("raw", [b"{", b"[1]", b'"x"', b"\xff\xfe"])
def test_body_bad_json(raw: bytes) -> None:
    assert _error(_call(FakeHub(), "POST", P, raw)) == (400, "bad_json")


# -- one session ---------------------------------------------------------------------------


def test_get_row_and_unknown_session() -> None:
    hub = FakeHub("s1")
    assert _json(_call(hub, "GET", f"{P}/s1"))["session_id"] == "s1"
    assert _error(_call(hub, "GET", f"{P}/nope")) == (404, "not_found")


@pytest.mark.parametrize("sid", ["a/b", "a%2Fb", "x" * 129, "sp ace", "é"])
def test_bad_ids_are_not_found(sid: str) -> None:
    hub = FakeHub(sid)
    assert _error(_call(hub, "GET", f"{P}/{sid}/events")) == (404, "not_found")


def test_unknown_subpath_is_not_found() -> None:
    hub = FakeHub("s1")
    assert _error(_call(hub, "GET", f"{P}/s1/nothing")) == (404, "not_found")
    assert _error(_call(hub, "POST", f"{P}/s1/approvals/a1")) == (404, "not_found")


def test_delete_session() -> None:
    hub = FakeHub("s1")
    response = _call(hub, "DELETE", f"{P}/s1")
    assert (response.status, _json(response)) == (200, {"session_id": "s1", "closed": True})
    assert _error(_call(hub, "DELETE", f"{P}/s1")) == (404, "not_found")


def test_session_wrong_method() -> None:
    response = _call(FakeHub("s1"), "POST", f"{P}/s1", {})
    assert _error(response) == (405, "method_not_allowed")
    assert response.header("allow") == "GET, DELETE"


# -- events ----------------------------------------------------------------------------------


def test_events_returns_sse_start_with_resume_point() -> None:
    hub = FakeHub("s1")
    request = HttpRequest("GET", f"{P}/s1/events", {"last_event_id": "5"}, {"last-event-id": "9"})
    assert api.route(request, hub) == SseStart("s1", 9, held=True)
    plain = HttpRequest("GET", f"{P}/s1/events", {}, {})
    assert api.route(plain, hub) == SseStart("s1", None)
    hosted = HttpRequest("GET", f"{P}/s1/events", {}, {"last-event-id": "e1:4"})
    assert api.route(hosted, hub) == SseStart("s1", 4, held=True)


def test_events_of_another_epoch_hold_a_view_but_do_not_resume() -> None:
    hub = FakeHub("s1")
    request = HttpRequest("GET", f"{P}/s1/events", {}, {"last-event-id": "old:4"})
    assert api.route(request, hub) == SseStart("s1", None, held=True)
    blank = HttpRequest("GET", f"{P}/s1/events", {}, {"last-event-id": "  "})
    assert api.route(blank, hub) == SseStart("s1", None, held=False)


def test_events_unknown_session_and_wrong_method() -> None:
    hub = FakeHub("s1")
    assert _error(_call(hub, "GET", f"{P}/s2/events")) == (404, "not_found")
    response = _call(hub, "POST", f"{P}/s1/events", {})
    assert _error(response) == (405, "method_not_allowed")
    assert response.header("allow") == "GET"


# -- queue ------------------------------------------------------------------------------------


def test_queue_append_sent_and_queued() -> None:
    hub = FakeHub("s1")
    response = _call(
        hub, "POST", f"{P}/s1/queue", {"action": "append", "content": "  hi  ", "client_id": "c"}
    )
    assert (response.status, _json(response)) == (202, {"session_id": "s1", "status": "sent"})
    assert hub.by_id["s1"].sent == ["hi"]
    hub.by_id["s1"].send_result = "queued"
    response = _call(hub, "POST", f"{P}/s1/queue", {"action": "append", "content": "two"})
    assert _json(response)["status"] == "queued"


def test_queue_append_closed() -> None:
    hub = FakeHub("s1")
    hub.by_id["s1"].send_result = "closed"
    response = _call(hub, "POST", f"{P}/s1/queue", {"action": "append", "content": "hi"})
    assert _error(response) == (409, "session_closed")


@pytest.mark.parametrize("content", [None, "", "   ", 5])
def test_queue_append_bad_content(content: Any) -> None:
    hub = FakeHub("s1")
    response = _call(hub, "POST", f"{P}/s1/queue", {"action": "append", "content": content})
    assert _error(response) == (400, "bad_request")
    assert hub.by_id["s1"].sent == []


def test_queue_append_too_long() -> None:
    hub = FakeHub("s1")
    content = "x" * (MAX_TEXT_CHARS + 1)
    response = _call(hub, "POST", f"{P}/s1/queue", {"action": "append", "content": content})
    assert _error(response) == (413, "too_large")


def test_queue_clear_and_bad_action() -> None:
    hub = FakeHub("s1")
    hub.by_id["s1"].cleared = 3
    response = _call(hub, "POST", f"{P}/s1/queue", {"action": "clear"})
    assert (response.status, _json(response)) == (200, {"session_id": "s1", "cleared": 3})
    assert _error(_call(hub, "POST", f"{P}/s1/queue", {"action": "pop"})) == (400, "bad_request")
    assert _error(_call(hub, "POST", f"{P}/s1/queue", {})) == (400, "bad_request")


def test_queue_hub_error_from_session() -> None:
    hub = FakeHub("s1")
    hub.by_id["s1"].raise_on_send = HubError(409, "session_closed", "gone")
    response = _call(hub, "POST", f"{P}/s1/queue", {"action": "append", "content": "hi"})
    assert _error(response) == (409, "session_closed")


def test_queue_wrong_method() -> None:
    response = _call(FakeHub("s1"), "GET", f"{P}/s1/queue")
    assert _error(response) == (405, "method_not_allowed")
    assert response.header("allow") == "POST"


# -- approvals and questions ------------------------------------------------------------------


def test_approval_decision() -> None:
    hub = FakeHub("s1")
    response = _call(hub, "POST", f"{P}/s1/approvals/1/decision", {"decision": "always"})
    assert (response.status, _json(response)) == (
        200,
        {"session_id": "s1", "approval": {"id": "1", "decision": "always"}},
    )
    assert hub.by_id["s1"].approvals == [("1", "always")]


@pytest.mark.parametrize("decision", ["maybe", "", None, 1])
def test_approval_invalid_decision(decision: Any) -> None:
    hub = FakeHub("s1")
    response = _call(hub, "POST", f"{P}/s1/approvals/1/decision", {"decision": decision})
    assert _error(response) == (400, "invalid_decision")
    assert hub.by_id["s1"].approvals == []


def test_approval_not_open() -> None:
    hub = FakeHub("s1")
    hub.by_id["s1"].answer_ok = False
    response = _call(hub, "POST", f"{P}/s1/approvals/1/decision", {"decision": "once"})
    assert _error(response) == (409, "conflict")


def test_question_answer_and_dismiss() -> None:
    hub = FakeHub("s1")
    response = _call(hub, "POST", f"{P}/s1/questions/q:1/answer", {"answer": "1-D"})
    assert (response.status, _json(response)) == (200, {"question": {"id": "q:1", "answer": "1-D"}})
    response = _call(hub, "POST", f"{P}/s1/questions/2/answer", {})
    assert _json(response) == {"question": {"id": "2", "answer": None}}
    assert hub.by_id["s1"].questions == [("q:1", "1-D"), ("2", None)]


def test_question_bad_answer_and_closed() -> None:
    hub = FakeHub("s1")
    assert _error(_call(hub, "POST", f"{P}/s1/questions/1/answer", {"answer": 3})) == (
        400,
        "bad_request",
    )
    hub.by_id["s1"].answer_ok = False
    assert _error(_call(hub, "POST", f"{P}/s1/questions/1/answer", {"answer": "a"})) == (
        409,
        "question_closed",
    )


# -- venue verbs (the hosted Stop) ------------------------------------------------------


def test_venue_stop_stops_the_turn_and_is_idempotent() -> None:
    hub = FakeHub("s1")
    response = _call(hub, "POST", f"{P}/s1/venue/stop")
    running = {"session_id": "s1", "venue": "local", "state": "running"}
    assert (response.status, _json(response)) == (200, {**running, "cancelled": True})
    hub.by_id["s1"].cancel_ok = False
    response = _call(hub, "POST", f"{P}/s1/venue/stop")
    assert (response.status, _json(response)) == (200, {**running, "cancelled": False})


def test_venue_start_answers_the_running_bridge() -> None:
    response = _call(FakeHub("s1"), "POST", f"{P}/s1/venue/start", {})
    assert (response.status, _json(response)) == (
        200,
        {"session_id": "s1", "venue": "local", "state": "running"},
    )


@pytest.mark.parametrize("verb", ["start", "stop"])
def test_venue_verbs_unknown_session(verb: str) -> None:
    assert _error(_call(FakeHub(), "POST", f"{P}/s1/venue/{verb}")) == (404, "not_found")


def test_the_old_cancel_route_is_gone() -> None:
    assert _error(_call(FakeHub("s1"), "POST", f"{P}/s1/cancel")) == (404, "not_found")


def test_task_verbs_are_planned_not_served() -> None:
    response = _call(FakeHub("s1"), "POST", f"{P}/s1/tasks/t1/pause", {})
    assert _error(response) == (501, "not_implemented")


def test_an_error_carries_the_hosted_detail_and_code_header() -> None:
    response = _call(FakeHub("s1"), "POST", f"{P}/s1/tasks/t1/pause", {})
    assert _json(response)["detail"] == "task verbs are not served yet"
    assert response.header("x-platform-error-code") == "not_implemented"


def test_question_answer_with_a_lone_surrogate_is_answered() -> None:
    # The echoed answer holds a lone surrogate (a \\udXXX escape in the body);
    # the JSON answer must encode it instead of raising out of route().
    hub = FakeHub("s1")
    response = _call(hub, "POST", f"{P}/s1/questions/q1/answer", {"answer": "x\udc00"})
    assert response.status == 200
    assert _json(response) == {"question": {"id": "q1", "answer": "x\udc00"}}
