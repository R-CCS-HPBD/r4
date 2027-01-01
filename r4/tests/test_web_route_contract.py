"""The server side of contracts/web/v1/routes.json (the web join, 2026-11-27).

One table pins three parties: the browser client
(``packages/r4-console-ui/tests/transport/contract.test.ts`` reads the same
file), ``r4 web`` (``r4.web_local.api``) and the hosted UMRS routes of the
umrs-r4 extension (read from its source, so no UMRS import is needed). Where
a hosted route exists it wins; a route the table marks ``planned`` is served
by nobody yet, answers 501 in ``r4 web`` and must still be missing upstream
(when UMRS adds it, flip the table).
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path
from typing import Any

import pytest

from r4.web_local import api, sse
from r4.web_local.seam import (
    HEARTBEAT_S,
    RETRY_MS,
    SESSIONS_PREFIX,
    HttpRequest,
    HttpResponse,
    SseStart,
)

REPO = Path(__file__).resolve().parents[2]
CONTRACT = json.loads((REPO / "contracts" / "web" / "v1" / "routes.json").read_text("utf-8"))
HOSTED_API = REPO / "umrs" / "packages" / "umrs-r4" / "src" / "umrs_r4" / "api"
ROUTES: list[dict[str, str]] = CONTRACT["routes"]


def _shape(path: str) -> str:
    """``path`` with every ``{name}`` as ``{}``."""
    return re.sub(r"\{[^}]+\}", "{}", path)


def _table(side: str, states: tuple[str, ...]) -> set[tuple[str, str]]:
    return {(r["method"], _shape(r["path"])) for r in ROUTES if r[side] in states}


def _local_routes() -> set[tuple[str, str]]:
    """(method, base-relative shape) of every session route ``r4 web`` serves."""
    found: set[tuple[str, str]] = set()
    prefix = tuple(SESSIONS_PREFIX.split("/"))
    for spec in api._ROUTES:
        if spec.shape[: len(prefix)] != prefix:
            continue
        rest = "/".join(spec.shape[len(prefix) - 1 :])
        found |= {(method, _shape("/" + rest)) for method in spec.handlers}
    return found


# -- r4 web ------------------------------------------------------------------------------


def test_the_base_is_the_prefix_r4_web_serves() -> None:
    assert CONTRACT["base"] + "/sessions" == SESSIONS_PREFIX


def test_r4_web_serves_exactly_the_table() -> None:
    assert _local_routes() == _table("local", ("served", "planned"))


class _Session:
    """Answers every LocalSession call as an open session would."""

    sid = "s1"
    epoch = "e1"
    closed = False

    def row(self) -> dict[str, Any]:
        return {"session_id": "s1", "venue": "local"}

    def send_text(self, text: str) -> str:
        return "sent"

    def answer_approval(self, approval_id: str, decision: str) -> bool:
        return True

    def answer_question(self, question_id: str, answer: str | None) -> bool:
        return True

    def cancel(self) -> bool:
        return True

    def archive(self) -> dict[str, Any]:
        return {"session_id": "s1", "archived": True}


class _Hub:
    def get(self, sid: str) -> _Session | None:
        return _Session() if sid == "s1" else None

    def create(self, params: Any) -> _Session:
        return _Session()


def _route_of(name: str) -> dict[str, str]:
    return next(r for r in ROUTES if r["name"] == name)


def _post(path: str, body: Any) -> HttpResponse | SseStart:
    raw = json.dumps(body).encode()
    request = HttpRequest("POST", path, {}, {"content-type": "application/json"}, raw)
    return api.route(request, _Hub())  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "example", CONTRACT["commands"], ids=lambda e: f"{e['command']['kind']}-{e['route']}"
)
def test_each_command_body_is_accepted_by_r4_web(example: dict[str, Any]) -> None:
    answer = _post(CONTRACT["base"] + example["url"], example["body"])
    assert isinstance(answer, HttpResponse)
    planned = _route_of(example["route"])["local"] == "planned"
    expected = {501} if planned else {200, 201, 202}
    assert answer.status in expected, answer.body


def test_the_events_route_resumes_by_the_contract_id() -> None:
    events = CONTRACT["events"]
    assert _route_of(events["route"])["method"] == "GET"
    path = CONTRACT["base"] + "/sessions/s1/events"
    by_header = HttpRequest("GET", path, {}, {events["resume_header"].lower(): "e1:4"})
    assert api.route(by_header, _Hub()) == SseStart("s1", 4, held=True)  # type: ignore[arg-type]
    by_query = HttpRequest("GET", path, {events["resume_query"]: "4"}, {})
    assert api.route(by_query, _Hub()) == SseStart("s1", 4, held=True)  # type: ignore[arg-type]


def test_the_sse_frames_follow_the_contract() -> None:
    events = CONTRACT["events"]
    assert sse.RESET_FRAME.startswith(f"event: {events['reset_event']}\n".encode())
    assert sse.END_FRAME.startswith(f"event: {events['end_event']}\n".encode())
    assert events["op_event"] == "message"
    assert not sse.frame({"seq": 3}, "e1").startswith(b"event:")
    assert sse.frame({"seq": 3}, "e1").startswith(b"id: e1:3\n")
    assert (RETRY_MS, HEARTBEAT_S) == (events["retry_ms"], events["heartbeat_s"])


# -- the hosted routes (umrs-r4, read from source) ----------------------------------------


def _decorated(tree: ast.Module) -> set[tuple[str, str]]:
    """(METHOD, path) of every ``@router.<method>("<path>")`` in ``tree``."""
    found: set[tuple[str, str]] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            continue
        owner, method = node.func.value, node.func.attr
        if isinstance(owner, ast.Name) and owner.id == "router" and node.args:
            path = node.args[0]
            if isinstance(path, ast.Constant) and isinstance(path.value, str):
                found.add((method.upper(), path.value))
    return found


def _prefix(tree: ast.Module) -> str | None:
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "APIRouter":
            for keyword in node.keywords:
                if keyword.arg == "prefix" and isinstance(keyword.value, ast.Constant):
                    return str(keyword.value.value)
    return None


def _hosted_routes() -> set[tuple[str, str]]:
    """(method, shape relative to the hosted prefix) of the umrs-r4 API."""
    root = CONTRACT["hosted_prefix"]
    found: set[tuple[str, str]] = set()
    for module in sorted(HOSTED_API.glob("*.py")):
        tree = ast.parse(module.read_text("utf-8"))
        prefix = _prefix(tree)
        if prefix is None or not prefix.startswith(root):
            continue
        for method, path in _decorated(tree):
            found.add((method, _shape(prefix[len(root) :] + path)))
    return found


needs_umrs = pytest.mark.skipif(not HOSTED_API.is_dir(), reason="umrs submodule not checked out")

# 2026-12-24 (task 3977): the legacy UMRS trust router already exposed
# archive before this local-only web contract row was added. The task keeps
# hosted=planned deliberately; retain this one documented exception while
# still failing on every other planned route that appears upstream.
_LEGACY_HOSTED_IMPLEMENTATIONS = {("POST", "/sessions/{}/archive")}


@needs_umrs
def test_every_hosted_route_of_the_table_exists_upstream() -> None:
    missing = _table("hosted", ("served",)) - _hosted_routes()
    assert not missing, f"the table names hosted routes UMRS does not serve: {sorted(missing)}"


@needs_umrs
def test_planned_routes_are_still_missing_upstream() -> None:
    served = _table("hosted", ("planned",)) & _hosted_routes()
    assert served == _LEGACY_HOSTED_IMPLEMENTATIONS, (
        "planned routes must be absent upstream except the documented legacy archive "
        f"implementation; found {sorted(served)}"
    )


@needs_umrs
def test_the_hosted_stream_frames_match_r4_web() -> None:
    source = (HOSTED_API / "companion_view_events.py").read_text("utf-8")
    reset = re.search(r"^RESET_FRAME = '(.*)'$", source, re.MULTILINE)
    assert reset is not None
    assert reset.group(1).encode().decode("unicode_escape").encode() == sse.RESET_FRAME
    heartbeat = re.search(r"^HEARTBEAT_SECONDS = ([0-9.]+)$", source, re.MULTILINE)
    assert heartbeat is not None and float(heartbeat.group(1)) == HEARTBEAT_S
    assert 'yield "retry: 3000' in source and RETRY_MS == 3000
    assert 'f"id: {epoch}:{seq}' in source
