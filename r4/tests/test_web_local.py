"""``r4 web`` end to end over HTTP (lane UX-W3; plan acceptance: create, a
turn, an ask, reconnect; binds 127.0.0.1 only).

A real ``LocalWebServer`` and ``LocalHub`` run on 127.0.0.1 with a scripted
bridge that replays the recorded fixture stream ``fx-rich`` (a turn with
tools, an approval, a question and a sub-agent) line by line as the link
writes its requests and answers. The ops come from the native projection
of lane UX-V1 (``r4.companion.ui.view_ops``).
"""

from __future__ import annotations

import http.client
import json
import queue
import socket
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from r4.web_local.process import VIEW_OPS_ENV, bridge_argv, bridge_env

REPO = Path(__file__).resolve().parents[2]
RECORDING = (
    REPO
    / "packages"
    / "r4-tui-v3"
    / "tests"
    / "pty-live"
    / "fixture-bridge"
    / "recordings"
    / "fx-rich.jsonl"
)
TOKEN = "integration-token-0123456789abcdefghijklmnopqrstuv"


# -- the process helpers (no server needed) -------------------------------------------


def test_bridge_argv_is_the_tui_command() -> None:
    assert bridge_argv("/py", "/ws") == [
        "/py",
        "-m",
        "r4.companion.ui.bridge_server",
        "--fs-root",
        "/ws",
    ]


def test_bridge_env_turns_native_emission_off() -> None:
    env = bridge_env({VIEW_OPS_ENV: "1", "PATH": "/bin"})
    assert env == {"PATH": "/bin"}


# -- the scripted bridge -----------------------------------------------------------------


def _segments() -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
    """The recording as (line the console wrote, lines the bridge wrote after it)."""
    segments: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
    for raw in RECORDING.read_text().splitlines():
        entry = json.loads(raw)
        if entry["dir"] == "in":
            segments.append((entry["line"], []))
        else:
            segments[-1][1].append(entry["line"])
    return [seg for seg in segments if seg[0].get("method") != "inspect_subagent"]


def _key(line: dict[str, Any]) -> str:
    return str(line.get("method") or next(iter(line)))


class ScriptedBridge:
    """A ``BridgeChannel``: each line the link writes releases the recorded
    output that followed the same line, from a thread, like a process."""

    def __init__(
        self, on_line: Callable[[object], None], on_exit: Callable[[int | None], None]
    ) -> None:
        self.on_line = on_line
        self.on_exit = on_exit
        self.written: list[dict[str, Any]] = []
        self._script = _segments()
        self._out: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self._thread = threading.Thread(target=self._pump, daemon=True)
        self._thread.start()

    def _pump(self) -> None:
        while (line := self._out.get()) is not None:
            self.on_line(json.dumps(line))
        self.on_exit(0)

    def write_line(self, line: str) -> None:
        sent = json.loads(line)
        self.written.append(sent)
        if self._script and _key(self._script[0][0]) == _key(sent):
            for out in self._script.pop(0)[1]:
                self._out.put(out)

    def close(self) -> None:
        self._out.put(None)


# -- HTTP helpers ------------------------------------------------------------------------


class Client:
    def __init__(self, port: int) -> None:
        self.port = port
        self.cookie = ""

    def request(
        self, method: str, path: str, body: Any = None, **headers: str
    ) -> tuple[int, dict[str, str], bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        send = {
            "Host": f"127.0.0.1:{self.port}",
            **{k.replace("_", "-"): v for k, v in headers.items()},
        }
        if self.cookie:
            send.setdefault("Cookie", self.cookie)
        raw = json.dumps(body).encode() if body is not None else None
        if raw is not None:
            send["Content-Type"] = "application/json"
        conn.request(method, path, body=raw, headers=send)
        response = conn.getresponse()
        data = response.read()
        conn.close()
        return response.status, {k.lower(): v for k, v in response.getheaders()}, data

    def login(self) -> None:
        status, headers, _ = self.request("GET", f"/?token={TOKEN}")
        assert status == 303
        assert headers["location"] == "/"
        self.cookie = headers["set-cookie"].split(";", 1)[0]

    def events(self, sid: str, last_event_id: int | str | None = None) -> EventStream:
        return EventStream(self, sid, last_event_id)


class EventStream:
    """One SSE connection. ``ops`` are the op events read so far, ``named``
    the named events (``reset``, ``end``), ``epoch`` the ``<epoch>`` of the
    op ids (one per stream)."""

    def __init__(self, client: Client, sid: str, last_event_id: int | str | None) -> None:
        self.conn = http.client.HTTPConnection("127.0.0.1", client.port, timeout=10)
        headers = {
            "Host": f"127.0.0.1:{client.port}",
            "Cookie": client.cookie,
            "Accept": "text/event-stream",
        }
        if last_event_id is not None:
            headers["Last-Event-ID"] = str(last_event_id)
        self.conn.request("GET", f"/gw/companion/sessions/{sid}/events", headers=headers)
        self.response = self.conn.getresponse()
        assert self.response.status == 200
        assert self.response.getheader("content-type", "").startswith("text/event-stream")
        self.ops: list[dict[str, Any]] = []
        self.named: list[str] = []
        self.epoch = ""

    def _frames(self) -> Iterator[dict[str, str]]:
        fields: dict[str, str] = {}
        while True:
            line = self.response.fp.readline().decode("utf-8")
            if line == "":
                return
            if line == "\n":
                if fields:
                    yield fields
                fields = {}
                continue
            key, _, value = line.rstrip("\n").partition(": ")
            fields[key] = value

    def _op_of(self, fields: dict[str, str]) -> dict[str, Any]:
        op: dict[str, Any] = json.loads(fields["data"])
        epoch, _, seq = fields["id"].rpartition(":")
        assert seq == str(op["seq"]) and epoch
        assert self.epoch in ("", epoch)
        self.epoch = epoch
        return op

    def until(self, done: Callable[[dict[str, Any]], bool]) -> dict[str, Any]:
        for fields in self._frames():
            if "event" in fields:
                self.named.append(fields["event"])
                continue
            if "data" not in fields:
                continue
            op = self._op_of(fields)
            self.ops.append(op)
            if done(op):
                return op
        raise AssertionError("stream ended before the expected op")

    def close(self) -> None:
        self.conn.close()


@pytest.fixture
def served() -> Iterator[tuple[Client, list[ScriptedBridge]]]:
    from r4.web_local.hub import LocalHub
    from r4.web_local.server import launch_url, make_server

    bridges: list[ScriptedBridge] = []

    def spawn(
        on_line: Callable[[object], None], on_exit: Callable[[int | None], None]
    ) -> ScriptedBridge:
        bridges.append(ScriptedBridge(on_line, on_exit))
        return bridges[-1]

    hub = LocalHub(spawn, create_timeout=10, capacity=8)
    server = make_server(hub, token=TOKEN, port=0)
    assert server.server_address[0] == "127.0.0.1"
    assert launch_url(server) == f"http://127.0.0.1:{server.config.port}/?token={TOKEN}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield Client(server.config.port), bridges
    finally:
        server.stopping.set()
        server.shutdown()
        server.server_close()
        hub.close_all()


def _is(name: str, **fields: Any) -> Callable[[dict[str, Any]], bool]:
    def match(op: dict[str, Any]) -> bool:
        return op["op"] == name and all(
            op.get(k) == v or op.get("ask", {}).get(k) == v for k, v in fields.items()
        )

    return match


def _assert_media_csp(headers: dict[str, str]) -> None:
    csp = headers["content-security-policy"]
    directives = dict(directive.strip().split(" ", 1) for directive in csp.split(";"))
    assert directives["media-src"] == "'self' blob:"
    assert directives["script-src"] == "'self'"
    # object-src is intentionally inherited from the restrictive default.
    assert directives.get("object-src", directives["default-src"]) == "'self'"


# -- the journey -------------------------------------------------------------------------


def test_guard_refuses_foreign_host_origin_and_missing_token(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    client, _ = served
    assert client.request("GET", "/auth/session", Host="evil.example")[0] == 421
    assert client.request("GET", "/auth/session")[0] == 401
    assert client.request("GET", "/?token=wrong")[0] == 403
    client.login()
    assert client.request("GET", "/auth/session", Origin="http://evil.example")[0] == 403
    status, headers, body = client.request("GET", "/auth/session")
    assert status == 200 and json.loads(body)["local"] is True
    assert "access-control-allow-origin" not in headers
    _assert_media_csp(headers)


def test_placeholder_page_after_login(served: tuple[Client, list[ScriptedBridge]]) -> None:
    client, _ = served
    client.login()
    status, headers, body = client.request("GET", "/app/")
    assert status == 200
    assert headers["content-type"].startswith("text/html")
    assert b"<title>r4 web</title>" in body


def _create(client: Client) -> str:
    client.login()
    status, _, body = client.request("POST", "/gw/companion/sessions", {})
    assert status == 201
    sid: str = json.loads(body)["session_id"]
    return sid


def _post(client: Client, path: str, body: dict[str, Any]) -> tuple[int, Any]:
    status, _, raw = client.request("POST", path, body)
    return status, json.loads(raw)


def _run_turn(client: Client, sid: str) -> EventStream:
    """One turn over HTTP: send, approve, answer, until the turn closes."""
    base = f"/gw/companion/sessions/{sid}"
    stream = client.events(sid)
    assert stream.until(_is("session.snapshot"))["seq"] == 1
    sent = _post(client, f"{base}/queue", {"action": "append", "content": "fx rich"})
    assert sent == (202, {"session_id": sid, "status": "sent"})
    stream.until(_is("ask.open", id="approval:1"))
    assert _post(client, f"{base}/approvals/1/decision", {"decision": "once"})[0] == 200
    stream.until(_is("ask.open", id="question:1"))
    assert _post(client, f"{base}/questions/1/answer", {"answer": "1-D ak135"})[0] == 200
    stream.until(_is("turn.close"))
    stream.close()
    return stream


def _main_statuses(snapshot: dict[str, Any]) -> list[str]:
    return [turn["status"] for turn in snapshot["turns"] if "taskId" not in turn]


def test_create_and_one_turn_with_both_asks(served: tuple[Client, list[ScriptedBridge]]) -> None:
    client, bridges = served
    sid = _create(client)
    assert sid == "fx-frozen"
    closed = _run_turn(client, sid).ops[-1]
    assert (closed["op"], closed["status"]) == ("turn.close", "done")
    written = bridges[0].written
    assert written[1] == {"id": 2, "method": "send_message", "params": {"text": "fx rich"}}
    assert {"approval_response": {"id": 1, "decision": "once"}} in written
    assert {"ask_user_response": {"id": 1, "answer": "1-D ak135"}} in written


def test_reconnect_inside_the_ring_resumes_after_last_event_id(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    client, _ = served
    sid = _create(client)
    seen = _run_turn(client, sid).ops
    head = seen[-1]["seq"]
    resumed = client.events(sid, head - 2)
    first = resumed.until(lambda op: True)
    resumed.close()
    assert (first["op"], first["seq"]) == (seen[-2]["op"], head - 1)
    assert resumed.named == []


def test_reconnect_past_the_ring_gets_a_snapshot(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    client, _ = served
    sid = _create(client)
    head = _run_turn(client, sid).ops[-1]["seq"]
    behind = client.events(sid, 1)
    again = behind.until(lambda op: True)
    behind.close()
    assert behind.named == ["reset"]
    assert again["op"] == "session.snapshot"
    assert again["seq"] >= head
    assert _main_statuses(again)[-1] == "done"


def _drain(stream: EventStream) -> None:
    """Read the stream to its end, keeping its named events."""
    for fields in stream._frames():
        if "event" in fields:
            stream.named.append(fields["event"])


def _contract_session(client: Client) -> tuple[str, EventStream]:
    """Create by the hosted body, start the venue, run one turn: the
    session path and the turn's stream."""
    client.login()
    status, _, raw = client.request("POST", "/gw/companion/sessions", {"name": "Notes"})
    row = json.loads(raw)
    assert (status, row["venue"]) == (201, "local")
    base = f"/gw/companion/sessions/{row['session_id']}"
    assert _post(client, f"{base}/venue/start", {})[0] == 200
    return base, _run_turn(client, row["session_id"])


def test_the_web_contract_resumes_by_epoch_and_resets_another(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    """contracts/web/v1 (the web join): ``<epoch>:<seq>`` resumes with no
    reset; an id of another epoch gets ``event: reset`` and a snapshot."""
    client, _ = served
    base, stream = _contract_session(client)
    sid, head = base.rsplit("/", 1)[1], stream.ops[-1]["seq"]
    resumed = client.events(sid, f"{stream.epoch}:{head - 1}")
    assert resumed.until(lambda op: True)["seq"] == head
    resumed.close()
    assert resumed.named == []
    other = client.events(sid, f"another-run:{head}")
    assert other.until(lambda op: True)["op"] == "session.snapshot"
    other.close()
    assert other.named == ["reset"]


def test_the_web_contract_stop_planned_route_and_end(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    """The hosted Stop is idempotent, a planned route answers 501, and a
    stream whose session closes ends with ``event: end``."""
    client, _ = served
    base, stream = _contract_session(client)
    assert _post(client, f"{base}/venue/stop", {})[1]["cancelled"] is False
    assert _post(client, f"{base}/tasks/t1/pause", {})[0] == 501
    sid = base.rsplit("/", 1)[1]
    ending = client.events(sid, f"{stream.epoch}:{stream.ops[-1]['seq']}")
    assert client.request("DELETE", base)[0] == 200
    _drain(ending)
    assert ending.named == ["end"]


def test_session_list_after_create(served: tuple[Client, list[ScriptedBridge]]) -> None:
    client, _ = served
    sid = _create(client)
    status, _, body = client.request("GET", "/gw/companion/sessions")
    assert status == 200
    assert [row["session_id"] for row in json.loads(body)["snapshots"]] == [sid]


# -- request framing ---------------------------------------------------------------------


def _raw_exchange(port: int, head: str, body: bytes = b"") -> bytes:
    """Send one raw request and read every byte until the server closes."""
    with socket.create_connection(("127.0.0.1", port), timeout=10) as sock:
        sock.sendall(head.encode("latin-1") + body)
        chunks: list[bytes] = []
        while chunk := sock.recv(65536):
            chunks.append(chunk)
    return b"".join(chunks)


def _post_head(client: Client, length: str) -> str:
    return (
        f"POST /gw/companion/sessions HTTP/1.1\r\nHost: 127.0.0.1:{client.port}\r\n"
        f"Cookie: {client.cookie}\r\nContent-Type: application/json\r\n"
        f"Content-Length: {length}\r\n\r\n"
    )


def test_a_bad_content_length_is_answered_400(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    # int("abc") raised inside the handler: no answer at all, a traceback.
    client, _ = served
    client.login()
    answer = _raw_exchange(client.port, _post_head(client, "abc"))
    assert answer.startswith(b"HTTP/1.1 400 ")
    assert b'"code":"bad_request"' in answer


def test_an_oversized_body_gets_one_413_and_the_connection_closes(
    served: tuple[Client, list[ScriptedBridge]],
) -> None:
    # The server read MAX_BODY_BYTES + 1 bytes and kept the connection, so
    # the unread rest of the body was parsed as a second request.
    from r4.web_local.seam import MAX_BODY_BYTES

    client, _ = served
    client.login()
    size = MAX_BODY_BYTES + 70_000
    answer = _raw_exchange(client.port, _post_head(client, str(size)), b"a" * size)
    assert answer.startswith(b"HTTP/1.1 413 ")
    assert answer.count(b"HTTP/1.1 ") == 1
