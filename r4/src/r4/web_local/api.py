"""The JSON routes of ``r4 web`` (lane UX-W3, task w3-06).

``route(request, hub)`` answers one request that :func:`is_api_path`
accepts. It is pure but for the hub it calls; the guard (``auth.check``)
ran before it. The routes and their shapes are listed in
``r4.web_local.seam``; they are the hosted ones, so ``packages/r4-app``
talks to either with one transport. The binding table is
``contracts/web/v1/routes.json`` (the web join, 2026-11-27);
``r4/tests/test_web_route_contract.py`` checks ``_ROUTES`` against it.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from r4.web_local.seam import (
    APPROVAL_DECISIONS,
    AUTH_LOGOUT_PATH,
    AUTH_SESSION_PATH,
    ID_CHARS,
    MAX_BODY_BYTES,
    MAX_TEXT_CHARS,
    SESSIONS_PREFIX,
    CreateParams,
    HttpRequest,
    HttpResponse,
    HubError,
    LocalSession,
    SessionHub,
    SseStart,
    clear_cookie_header,
    error_response,
    json_response,
)


def is_api_path(path: str) -> bool:
    """True for ``/auth/session``, ``/auth/logout``, ``SESSIONS_PREFIX``
    itself and every path below ``SESSIONS_PREFIX + "/"``. Else False
    (``/gw/companion/sessionsX`` too)."""
    return path in (AUTH_SESSION_PATH, AUTH_LOGOUT_PATH, SESSIONS_PREFIX) or path.startswith(
        SESSIONS_PREFIX + "/"
    )


def last_event_id_text(headers: Mapping[str, str], query: Mapping[str, str]) -> str | None:
    """The raw last event id of an events request: the ``last-event-id``
    header when present (even invalid), else the ``last_event_id`` query
    parameter (an ``EventSource`` cannot set headers on its first connect),
    else None."""
    if "last-event-id" in headers:
        return headers["last-event-id"]
    return query.get("last_event_id")


def parse_last_event_id(
    headers: Mapping[str, str], query: Mapping[str, str], epoch: str = ""
) -> int | None:
    """The resume point of an events request: a seq of ``epoch``.

    The value is :func:`last_event_id_text`, stripped of spaces: the hosted
    form ``<epoch>:<seq>`` or a bare ``<seq>`` (this epoch). The seq must
    be ASCII decimal digits only (no sign, no ``_``) and at most
    ``2**53 - 1``; an ``<epoch>:`` part must equal ``epoch``. Else None. A
    header that is present but invalid gives None (the query is not
    consulted).
    """
    value = last_event_id_text(headers, query)
    if value is None:
        return None
    named, sep, seq = value.strip().rpartition(":")
    if sep and named != epoch:
        return None
    return _parse_event_id(seq)


def route(request: HttpRequest, hub: SessionHub) -> HttpResponse | SseStart:
    """Answer one API request. Every JSON answer is ``seam.json_response``
    or ``seam.error_response``.

    Matching: the path is split on ``/``; ids (``{sid}``, ``{aid}``,
    ``{qid}``) must be 1 to 128 characters of ``seam.ID_CHARS``, else 404
    ``not_found``. An unknown path: 404 ``not_found``. A known path with
    another method: 405 ``method_not_allowed`` with an ``Allow`` header
    listing the methods of that path in the order GET, POST, DELETE, joined
    by ``", "`` (e.g. ``GET, POST``; ``GET, DELETE`` for ``{sid}``). The
    path is checked before the method, the method before the session.
    A route on ``{sid}`` whose session ``hub.get(sid)`` is None: 404
    ``not_found``.

    Bodies (every POST): more than ``MAX_BODY_BYTES`` bytes: 413
    ``too_large``. A non-empty body whose ``content-type`` header does not
    start with ``application/json`` (any case): 415 ``unsupported_media``.
    An empty body counts as ``{}``. A body that is not JSON, or not a JSON
    object: 400 ``bad_json``.

    Routes:

    * ``GET /auth/session``: 200 ``{"user": "local", "admin": false,
      "project": "", "memberships": [], "membership_mode": "local",
      "expires_at": null, "local": true}``.
    * ``POST /auth/logout``: 200 ``{"ok": true}`` with
      ``Set-Cookie: seam.clear_cookie_header()``.
    * ``GET SESSIONS_PREFIX``: 200 ``{"snapshots": [row, ...], "count": n}``
      of ``hub.sessions()`` rows; query ``limit`` (default 50, clamped to
      1..200; not an integer: 400 ``bad_request``) caps the list.
    * ``POST SESSIONS_PREFIX``: the hosted body ``name``, ``model``,
      ``project``, ``mode`` plus the local ``session_id`` (each optional;
      present and not a string: 400 ``bad_request``); ``name`` becomes
      ``seam.CreateParams.title``, ``project`` and ``mode`` are accepted and
      unused. ``hub.create`` -> 201 the session's ``row()`` (the hosted
      answer is the detail row too); a ``HubError`` ->
      ``error_response(e.status, e.code, e.message)``.
    * ``GET SESSIONS_PREFIX/{sid}``: 200 the session's ``row()``.
    * ``DELETE SESSIONS_PREFIX/{sid}``: ``hub.close(sid)`` True -> 200
      ``{"session_id": sid, "closed": true}``; False -> 404 ``not_found``.
    * ``POST SESSIONS_PREFIX/{sid}/archive``: waits for the bridge's
      acknowledged ``session.archive`` result; 200 ``{"session_id": sid,
      "archived": true}``. RPC errors and negative results are errors, never
      an archived success.
    * ``GET SESSIONS_PREFIX/{sid}/events``: ``SseStart(sid,
      parse_last_event_id(headers, query, session.epoch), held)``; ``held``
      is True when the request names any last event id.
    * ``POST SESSIONS_PREFIX/{sid}/queue``: ``action`` ``append``:
      ``content`` must be a string, stripped non-empty (else 400
      ``bad_request``) and at most ``MAX_TEXT_CHARS`` characters (else 413
      ``too_large``); ``send_text(content)`` ``"closed"`` -> 409
      ``session_closed``, else 202 ``{"session_id": sid, "status":
      <"sent"|"queued">}``. ``action`` ``clear``: 200 ``{"session_id": sid,
      "cleared": n}``. Any other ``action``: 400 ``bad_request``.
    * ``POST SESSIONS_PREFIX/{sid}/approvals/{aid}/decision``: ``decision``
      not one of ``APPROVAL_DECISIONS``: 400 ``invalid_decision``;
      ``answer_approval`` False: 409 ``conflict``; else 200
      ``{"session_id": sid, "approval": {"id": aid, "decision": d}}``.
    * ``POST SESSIONS_PREFIX/{sid}/questions/{qid}/answer``: ``answer``
      must be a string or null (missing counts as null; else 400
      ``bad_request``); ``answer_question`` False: 409 ``question_closed``;
      else 200 ``{"question": {"id": qid, "answer": answer}}``.
    * ``POST SESSIONS_PREFIX/{sid}/venue/start``: the bridge runs from
      create on, so 200 ``{"session_id": sid, "venue": "local", "state":
      "running"}`` (idempotent, as the hosted start of a running venue).
    * ``POST SESSIONS_PREFIX/{sid}/venue/stop``: stops the running turn
      (``cancel()``); the bridge stays. 200 ``{"session_id": sid, "venue":
      "local", "state": "running", "cancelled": <bool>}`` (idempotent, as
      the hosted stop).
    * ``POST SESSIONS_PREFIX/{sid}/tasks/{tid}/{verb}``: planned in the
      contract, served by nobody yet: 501 ``not_implemented``.

    Never raises for a request: a ``HubError`` from any hub or session call
    becomes its error response.
    """
    try:
        return _dispatch(request, hub)
    except HubError as exc:
        return error_response(exc.status, exc.code, exc.message)


# -- Routing and request validation -------------------------------------------


_MAX_EVENT_ID = 2**53 - 1
_MAX_EVENT_ID_LENGTH = len(str(_MAX_EVENT_ID))


@dataclass(frozen=True)
class _Call:
    request: HttpRequest
    hub: SessionHub
    ids: dict[str, str]
    session: LocalSession | None
    body: dict[str, Any]


_Answer = HttpResponse | SseStart
_Handler = Callable[[_Call], _Answer]


@dataclass(frozen=True)
class _Route:
    shape: tuple[str, ...]
    handlers: dict[str, _Handler]


def _parse_event_id(value: str) -> int | None:
    text = value.strip()
    if not text or not text.isascii() or not text.isdecimal():
        return None
    digits = text.lstrip("0") or "0"
    if len(digits) > _MAX_EVENT_ID_LENGTH:
        return None
    number = int(digits)
    return number if number <= _MAX_EVENT_ID else None


def _not_found() -> HttpResponse:
    return error_response(404, "not_found", "not found")


def _bad_request() -> HttpResponse:
    return error_response(400, "bad_request", "bad request")


def _valid_id(value: str) -> bool:
    return 1 <= len(value) <= 128 and all(char in ID_CHARS for char in value)


def _match_shape(shape: tuple[str, ...], parts: tuple[str, ...]) -> dict[str, str] | None:
    if len(shape) != len(parts):
        return None
    ids: dict[str, str] = {}
    for expected, actual in zip(shape, parts):
        if expected.startswith("{"):
            if not _valid_id(actual):
                return None
            ids[expected[1:-1]] = actual
        elif expected != actual:
            return None
    return ids


def _find_route(path: str) -> tuple[dict[str, _Handler], dict[str, str]] | None:
    parts = tuple(path.split("/"))
    for spec in _ROUTES:
        ids = _match_shape(spec.shape, parts)
        if ids is not None:
            return spec.handlers, ids
    return None


def _method_not_allowed(methods: tuple[str, ...]) -> HttpResponse:
    allow = ", ".join(method for method in ("GET", "POST", "DELETE") if method in methods)
    return error_response(
        405, "method_not_allowed", "method not allowed", headers=(("Allow", allow),)
    )


def _session_for(hub: SessionHub, ids: Mapping[str, str]) -> LocalSession | None:
    sid = ids.get("sid")
    return hub.get(sid) if sid is not None else None


def _require_session(call: _Call) -> LocalSession:
    if call.session is None:
        raise HubError(404, "not_found", "no such session")
    return call.session


def _parse_body(request: HttpRequest) -> dict[str, Any] | HttpResponse:
    if len(request.body) > MAX_BODY_BYTES:
        return error_response(413, "too_large", "request body is too large")
    if not request.body:
        return {}
    content_type = request.headers.get("content-type", "")
    if not content_type.lower().startswith("application/json"):
        return error_response(415, "unsupported_media", "content type must be application/json")
    try:
        payload: object = json.loads(request.body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return error_response(400, "bad_json", "body must be a JSON object")
    if not isinstance(payload, dict):
        return error_response(400, "bad_json", "body must be a JSON object")
    return payload


def _dispatch(request: HttpRequest, hub: SessionHub) -> _Answer:
    found = _find_route(request.path)
    if found is None:
        return _not_found()
    handlers, ids = found
    handler = handlers.get(request.method)
    if handler is None:
        return _method_not_allowed(tuple(handlers))
    session = _session_for(hub, ids)
    if "sid" in ids and session is None:
        return _not_found()
    body: dict[str, Any] = {}
    if request.method == "POST":
        parsed = _parse_body(request)
        if isinstance(parsed, HttpResponse):
            return parsed
        body = parsed
    return handler(_Call(request, hub, ids, session, body))


# -- Route handlers ------------------------------------------------------------


def _auth_session(_call: _Call) -> HttpResponse:
    return json_response(
        200,
        {
            "user": "local",
            "admin": False,
            "project": "",
            "memberships": [],
            "membership_mode": "local",
            "expires_at": None,
            "local": True,
        },
    )


def _auth_logout(_call: _Call) -> HttpResponse:
    return json_response(200, {"ok": True}, (("Set-Cookie", clear_cookie_header()),))


def _list_limit(request: HttpRequest) -> int | HttpResponse:
    raw = request.query.get("limit")
    if raw is None:
        return 50
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return _bad_request()
    return max(1, min(200, value))


def _list_sessions(call: _Call) -> HttpResponse:
    limit = _list_limit(call.request)
    if isinstance(limit, HttpResponse):
        return limit
    rows = [session.row() for session in call.hub.sessions()[:limit]]
    return json_response(200, {"snapshots": rows, "count": len(rows)})


_CREATE_FIELDS = ("session_id", "model", "name", "project", "mode")


def _create_params(body: Mapping[str, Any]) -> CreateParams | HttpResponse:
    values: dict[str, str] = {}
    for name in _CREATE_FIELDS:
        value = body.get(name, "")
        if not isinstance(value, str):
            return _bad_request()
        values[name] = value
    return CreateParams(
        session_id=values["session_id"], model=values["model"], title=values["name"]
    )


def _create_session(call: _Call) -> HttpResponse:
    params = _create_params(call.body)
    if isinstance(params, HttpResponse):
        return params
    return json_response(201, call.hub.create(params).row())


def _session_row(call: _Call) -> HttpResponse:
    return json_response(200, _require_session(call).row())


def _close_session(call: _Call) -> HttpResponse:
    sid = call.ids["sid"]
    if not call.hub.close(sid):
        return _not_found()
    return json_response(200, {"session_id": sid, "closed": True})


def _archive_session(call: _Call) -> HttpResponse:
    result = _require_session(call).archive()
    if result.get("archived") is not True:
        raise HubError(502, "archive_failed", "bridge did not archive the session")
    return json_response(200, result)


def _events(call: _Call) -> SseStart:
    headers, query = call.request.headers, call.request.query
    resume = parse_last_event_id(headers, query, _require_session(call).epoch)
    raw = last_event_id_text(headers, query)
    return SseStart(call.ids["sid"], resume, held=bool(raw and raw.strip()))


def _append_queue(call: _Call, session: LocalSession) -> HttpResponse:
    content = call.body.get("content")
    if not isinstance(content, str):
        return _bad_request()
    text = content.strip()
    if not text:
        return _bad_request()
    if len(text) > MAX_TEXT_CHARS:
        return error_response(413, "too_large", "message is too large")
    status = session.send_text(text)
    if status == "closed":
        return error_response(409, "session_closed", "session is closed")
    return json_response(202, {"session_id": call.ids["sid"], "status": status})


def _queue(call: _Call) -> HttpResponse:
    session = _require_session(call)
    action = call.body.get("action")
    if action == "append":
        return _append_queue(call, session)
    if action == "clear":
        return json_response(200, {"session_id": call.ids["sid"], "cleared": session.clear_queue()})
    return _bad_request()


def _approval_decision(call: _Call) -> HttpResponse:
    decision = call.body.get("decision")
    if not isinstance(decision, str) or decision not in APPROVAL_DECISIONS:
        return error_response(400, "invalid_decision", "invalid approval decision")
    session = _require_session(call)
    aid = call.ids["aid"]
    if not session.answer_approval(aid, decision):
        return error_response(409, "conflict", "approval is not open")
    return json_response(
        200, {"session_id": call.ids["sid"], "approval": {"id": aid, "decision": decision}}
    )


def _question_answer(call: _Call) -> HttpResponse:
    answer = call.body.get("answer")
    if answer is not None and not isinstance(answer, str):
        return _bad_request()
    session = _require_session(call)
    qid = call.ids["qid"]
    if not session.answer_question(qid, answer):
        return error_response(409, "question_closed", "question is not open")
    return json_response(200, {"question": {"id": qid, "answer": answer}})


def _venue_start(call: _Call) -> HttpResponse:
    _require_session(call)
    return json_response(200, {"session_id": call.ids["sid"], "venue": "local", "state": "running"})


def _venue_stop(call: _Call) -> HttpResponse:
    cancelled = _require_session(call).cancel()
    payload = {"session_id": call.ids["sid"], "venue": "local", "state": "running"}
    return json_response(200, {**payload, "cancelled": cancelled})


def _venue_pause_resume(_call: _Call) -> HttpResponse:
    return error_response(501, "not_implemented", "venue pause and resume are not served locally")


def _task_verb(_call: _Call) -> HttpResponse:
    return error_response(501, "not_implemented", "task verbs are not served yet")


_SESSIONS_SHAPE = tuple(SESSIONS_PREFIX.split("/"))
_ROUTES: tuple[_Route, ...] = (
    _Route(tuple(AUTH_SESSION_PATH.split("/")), {"GET": _auth_session}),
    _Route(tuple(AUTH_LOGOUT_PATH.split("/")), {"POST": _auth_logout}),
    _Route(_SESSIONS_SHAPE, {"GET": _list_sessions, "POST": _create_session}),
    _Route(_SESSIONS_SHAPE + ("{sid}",), {"GET": _session_row, "DELETE": _close_session}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "archive"), {"POST": _archive_session}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "events"), {"GET": _events}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "queue"), {"POST": _queue}),
    _Route(
        _SESSIONS_SHAPE + ("{sid}", "approvals", "{aid}", "decision"),
        {"POST": _approval_decision},
    ),
    _Route(
        _SESSIONS_SHAPE + ("{sid}", "questions", "{qid}", "answer"),
        {"POST": _question_answer},
    ),
    _Route(_SESSIONS_SHAPE + ("{sid}", "venue", "start"), {"POST": _venue_start}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "venue", "pause"), {"POST": _venue_pause_resume}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "venue", "resume"), {"POST": _venue_pause_resume}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "venue", "stop"), {"POST": _venue_stop}),
    _Route(_SESSIONS_SHAPE + ("{sid}", "tasks", "{tid}", "{verb}"), {"POST": _task_verb}),
)
