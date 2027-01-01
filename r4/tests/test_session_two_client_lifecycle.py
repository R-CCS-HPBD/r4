"""One remote session driven from two r4 clients of one owner (SH-V2).

A laptop starts a frontend-venue session and a desktop adopts it. Two real
bridges, each with its own scratch HOME and session store, and one real
``VenueWorker`` loop talk to one in-memory ``Server``. Only the model call and
the server are fakes; the server's answers follow UMRS
``packages/umrs-r4/tests/test_venue_lifecycle_two_clients.py``.
"""

from __future__ import annotations

import itertools
import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from test_bridge_venue_verbs import _Config

from r4._http import raise_for_status
from r4.companion import model_resolution
from r4.companion import session_store as store_module
from r4.companion.agent_settings import applied_agent_settings
from r4.companion.session import CompanionSession
from r4.companion.session_bus import SessionBusError
from r4.companion.session_bus_remote import SESSION_MESSAGE_WAKE
from r4.companion.session_models import SessionMessage
from r4.companion.session_store import CompanionSessionStore
from r4.companion.ui.bridge_server import CompanionBridgeServer
from r4.venue_rail import VenueRailClient, VenueRailError
from r4.venue_worker import (
    EXIT_LEASE_REFUSED,
    EXIT_OK,
    QUEUE_DEAD_LETTER_REPLY,
    VenueWorker,
    WorkerEnv,
)

LIVE = ("provisioning", "running", "paused")
QUEUED = {"action": "append", "content": "not yet run", "client_id": "laptop"}
START = {"source_refs": ["openai-main"], "web_policy": "public"}


# ── the server ─────────────────────────────────────────────────────────────


def _ok(**body: Any) -> httpx.Response:
    return httpx.Response(200, json=body)


def _refused(status: int, code: str, detail: str, **headers: str) -> httpx.Response:
    headers = {"x-platform-error-code": code, **headers}
    return httpx.Response(status, json={"detail": detail}, headers=headers)


def _conflict(detail: str) -> httpx.Response:
    return _refused(409, "companionvenue.conflict", detail)


class Server:
    """The venue routes, the worker rail and the journal of one session."""

    def __init__(self) -> None:
        self.row: dict[str, Any] = {}
        self.revisions = [0]
        self.refused_saves = 0
        self.venue: dict[str, Any] = {}
        self.leases: dict[str, bool] = {}
        self.settings: dict[str, Any] = {"rev": 0, "settings": {}}
        self.claims: list[tuple[str, str]] = []
        self.acks: list[str] = []
        self.beats: list[str] = []
        self.outages = 0
        self.lost_answers = 0  # of the worker's next saves, applied all the same
        self._ids = itertools.count(1)
        self._routes: dict[tuple[str, str], Callable[[dict[str, Any]], httpx.Response]] = {
            ("GET", ""): lambda _b: _ok(**self.row),
            ("POST", "/snapshot"): self._save,
            ("POST", "/queue"): self._append,
            ("GET", "/venue"): lambda _b: self._view(),
            ("POST", "/venue/start"): self._start,
            ("POST", "/venue/pause"): self._pause,
            ("POST", "/venue/resume"): self._resume,
            ("POST", "/venue/stop"): self._stop,
            ("PUT", "/venue/settings"): self._put_settings,
            ("GET", "/rail/snapshot"): lambda _b: _ok(**self.row),
            ("POST", "/rail/snapshot"): lambda b: self._save({**b, "venue": "frontend"}),
            ("GET", "/rail/settings"): lambda _b: _ok(**self.settings),
            ("POST", "/rail/heartbeat"): self._heartbeat,
            ("POST", "/rail/queue/claim"): self._claim,
            ("POST", "/rail/queue/ack"): self._ack,
        }

    def answer(self, method: str, path: str, body: Any, token: str = "") -> httpx.Response:
        tail = "/" + path.split("/companion/sessions/", 1)[1].partition("/")[2]
        tail = tail.rstrip("/")
        if tail.startswith("/rail"):
            if self.outages:
                self.outages -= 1
                return httpx.Response(503, text="gateway restarting")
            if not self.leases.get(token):
                return _refused(401, "companionvenue.unauthorized", "lease_revoked")
        route = self._routes.get((method, tail))
        reply = route(body or {}) if route else httpx.Response(404, json={"detail": "Not Found"})
        if self.lost_answers and (method, tail) == ("POST", "/rail/snapshot"):
            self.lost_answers -= 1
            return httpx.Response(502, text="bad gateway")
        return reply

    # the journal (ADR-057 D-7)

    @property
    def revision(self) -> int:
        return self.revisions[-1]

    def _save(self, body: dict[str, Any]) -> httpx.Response:
        base = body.get("base_revision")
        if base is not None and base != self.revision:
            self.refused_saves += 1
            return _refused(
                409,
                "companionsessions.revision_conflict",
                f"revision conflict: base_revision {base}, current revision {self.revision}",
                **{"x-companion-session-revision": str(self.revision)},
            )
        if base is None and self.row.get("updated_at", "") > body["updated_at"]:
            return _ok(status="ok", applied=False, revision=self.revision)
        payload = json.loads(body["payload"])
        self._write(payload, self._queue() if self.row else [])
        self.revisions.append(self.revision + 1)
        self.row.update(
            session_id=payload["id"],
            name=body["name"],
            updated_at=body["updated_at"],
            venue=body.get("venue") or self.row.get("venue") or "local",
            state=body.get("state") or self.row.get("state", ""),
            archived_at="",
            revision=self.revision,
        )
        return _ok(status="ok", applied=True, revision=self.revision)

    def _write(self, payload: dict[str, Any], queue: list[dict[str, Any]]) -> None:
        """Store a payload with the server's own queue, whatever copy it carries."""
        metadata = {**json.loads(payload["metadata"]), "chat_queue": queue}
        self.row["payload"] = json.dumps({**payload, "metadata": json.dumps(metadata)})

    def messages(self) -> list[dict[str, Any]]:
        return json.loads(json.loads(self.row["payload"])["messages"])

    def _queue(self) -> list[dict[str, Any]]:
        return json.loads(json.loads(self.row["payload"])["metadata"]).get("chat_queue") or []

    def queued(self) -> list[str]:
        return [entry["content"] for entry in self._queue()]

    def _set_queue(self, queue: list[dict[str, Any]]) -> None:
        self._write(json.loads(self.row["payload"]), queue)

    def _append(self, body: dict[str, Any]) -> httpx.Response:
        entry = {"id": f"q-a{next(self._ids)}", "added_at": "t"}
        queue = [
            *self._queue(),
            {**entry, "content": body["content"], "client_id": body["client_id"]},
        ]
        self._set_queue(queue)
        return _ok(applied=True, queue=queue, front=None)

    def message(self) -> None:
        """Another session of the owner sends this one a message."""
        entry = {"id": f"msg-{next(self._ids)}", "kind": "session_message", "content": "ping"}
        recipient = {"client_id": "peer", "recipient_id": self.row["session_id"]}
        self._set_queue([*self._queue(), {**entry, **recipient}])

    def _claim(self, _body: dict[str, Any]) -> httpx.Response:
        """The first turn, claimed before or not; a message is offered once."""
        queue = self._queue()
        front = next((entry for entry in queue if not entry.get("notified_at")), None)
        if front is None:
            return _ok(applied=True, queue=queue, front=None)
        if front.get("kind"):
            front["notified_at"] = "t"
        else:
            front.update(claim_id=f"c-{next(self._ids)}", attempts=front.get("attempts", 0) + 1)
        self._set_queue(queue)
        self.claims.append((front["content"], front["client_id"]))
        return _ok(applied=True, queue=queue, front=front)

    def _ack(self, body: dict[str, Any]) -> httpx.Response:
        queue, key = self._queue(), (body["queue_id"], body["claim_id"])
        acked = [entry for entry in queue if (entry["id"], entry.get("claim_id")) == key]
        if not acked:
            return _ok(applied=False, outcome="absent", queue=queue)
        self.acks.append(acked[0]["content"])
        queue.remove(acked[0])
        self._set_queue(queue)
        return _ok(applied=True, outcome="acked", queue=queue)

    # the runtime row

    def _view(self) -> httpx.Response:
        if not self.venue:
            return _refused(404, "companionvenue.not_found", "no venue runtime for this session")
        token = self.venue["token"]
        lease = {"expires_at": "2999-01-01T00:00:00+00:00", "is_valid": self.leases.get(token)}
        row = {key: value for key, value in self.venue.items() if key != "token"}
        return _ok(**row, lease=lease if token else None)

    def _move(self, state: str, journal_state: str, reason: str = "") -> httpx.Response:
        self.venue.update(state=state, reason=reason)
        self.row["state"] = journal_state
        return self._view()

    def _start(self, _body: dict[str, Any]) -> httpx.Response:
        if self.venue.get("state") in LIVE:
            return _refused(409, "companionvenue.already_running", "session is already running")
        self.venue = {
            "venue": "frontend",
            "source_names": ["openai-main"],
            "default_source": "openai-main",
            "web_policy": "public",
            "runtime": {},
            "token": "",
        }
        return self._move("provisioning", "ongoing")

    def provision(self) -> str:
        """The session's job came up: a sandbox with a fresh lease. Its token."""
        token = f"tok-{next(self._ids)}"
        self.leases[token] = True
        self.venue["token"] = token
        self._move("running", "ongoing")
        return token

    def _pause(self, _body: dict[str, Any]) -> httpx.Response:
        state = self.venue["state"]
        if state not in ("running", "paused"):
            return _conflict(f"cannot pause from state {state!r}")
        return self._move("paused", "paused", "paused by user")

    def _resume(self, _body: dict[str, Any]) -> httpx.Response:
        state = self.venue["state"]
        if state != "paused":
            return _conflict(f"cannot resume from state {state!r}")
        return self._move("running", "ongoing", "resumed")

    def _stop(self, _body: dict[str, Any]) -> httpx.Response:
        if self.venue["state"] in LIVE:
            self.revoke()
            self._move("stopped", "stopped", "stopped by user")
        return self._view()

    def revoke(self) -> None:
        """The standing sweep: the lease ends at once, the row does not yet."""
        self.leases[self.venue["token"]] = False

    def status_check(self) -> None:
        """One monitor cycle: a session without a valid lease ends."""
        if not self.leases[self.venue["token"]]:
            self._move("stopped", "stopped", "lease expired or revoked")

    def _put_settings(self, body: dict[str, Any]) -> httpx.Response:
        if self.settings["settings"] != body:
            self.settings = {"rev": self.settings["rev"] + 1, "settings": body}
        return _ok(rev=self.settings["rev"])

    def _heartbeat(self, body: dict[str, Any]) -> httpx.Response:
        self.beats.append(body["phase"])
        self.venue["runtime"].update(body)
        state = self.venue["state"]
        return _ok(
            ok=True, renewed=True, stop_requested=state not in LIVE, paused=state == "paused"
        )


# ── the two clients and the sandbox ────────────────────────────────────────


@contextmanager
def _home(path: Path) -> Iterator[None]:
    """Run as the machine whose HOME is ``path``."""
    with pytest.MonkeyPatch.context() as env:
        env.setenv("HOME", str(path))
        env.setenv("XDG_CONFIG_HOME", str(path / ".config"))
        yield


class Http:
    """An ``r4.client.Client`` stand-in with the real error mapping."""

    def __init__(self, server: Server | None = None) -> None:
        self.config = self._config = _Config()
        self._api_prefix = "/umrs"
        self._server = server

    def _call(self, method: str, path: str, json: Any = None, **_kw: Any) -> Any:
        if self._server is None:
            raise ConnectionError("the sandbox has no route here")
        response = self._server.answer(method, path, json)
        raise_for_status(response)
        return response.json()

    def get(self, path: str, **kw: Any) -> Any:
        return self._call("GET", path, **kw)

    def post(self, path: str, **kw: Any) -> Any:
        return self._call("POST", path, **kw)

    def put(self, path: str, **kw: Any) -> Any:
        return self._call("PUT", path, **kw)

    def readiness(self) -> dict[str, Any]:
        return {}

    def list_endpoints(self, **_kw: Any) -> dict[str, Any]:
        return {"endpoints": []}


class Client:
    """One of the owner's machines: a bridge over its own HOME and store."""

    def __init__(self, server: Server, name: str, root: Path) -> None:
        self.name, self.home = name, root / name
        with _home(self.home):
            self.store = CompanionSessionStore()
            self.bridge = CompanionBridgeServer(
                client=Http(server), store=self.store, model="gpt-x"
            )

    def open_new(self) -> str:
        with _home(self.home):
            session = self.bridge._open_session(
                session_id=None, explicit_model="gpt-x", skill=None, system_prompt=None
            )
            self.bridge._session = session
            self.bridge._configure_session(session)
        return session.session_id

    def do(self, verb: str, **params: Any) -> dict[str, Any]:
        with _home(self.home):
            return getattr(self.bridge, verb)(params)

    def sync(self) -> dict[str, Any]:
        return self.do("session_venue_sync")

    def send(self, text: str) -> dict[str, Any]:
        return self.do("send_message", text=text, client_id=self.name)

    def save(self, *drafts: str) -> dict[str, Any]:
        """Save the live copy, with local ``drafts`` added; the mirror's status."""
        with _home(self.home):
            self.session.messages += [SessionMessage(role="user", content=d) for d in drafts]
            self.store.save(self.session)
        return self.store.sync_status()

    @property
    def session(self) -> CompanionSession:
        return self.bridge.session

    @property
    def shown(self) -> str:
        """The runtime state this client displays."""
        return self.session.metadata["venue_runtime"]["state"]

    def texts(self) -> list[str]:
        return [message.content for message in self.session.messages]

    def turns(self) -> list[tuple[str, int]]:
        return _turn_index(vars(message) for message in self.session.messages)


def _turn_index(messages: Any) -> list[tuple[str, int]]:
    """The server's turn index: the rows that carry a turn id."""
    ids = [(row["metadata"] or {}).get("turn_id") for row in messages]
    return [(turn, index) for index, turn in enumerate(ids) if turn]


class _Asleep(BaseException):
    """The loop slept as often as the test asked: it is still alive."""


class Sandbox:
    """One container: a real worker loop over a real rail client."""

    def __init__(self, server: Server, sid: str, token: str, home: Path) -> None:
        def wire(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content or b"{}")
            bearer = request.headers["authorization"].removeprefix("Bearer ")
            return server.answer(request.method, request.url.path, body, bearer)

        rail = VenueRailClient(
            "http://egress:8081", sid, token, transport=httpx.MockTransport(wire)
        )
        env = WorkerEnv(
            session_id=sid,
            rail_url="http://egress:8081",
            token_file="unused",
            skip_selftest=True,
            db_path=str(home / "worker.db"),
        )
        self.home, self.now, self._sleeps = home, 0.0, 0
        self.on_sleep: Callable[[], None] = lambda: None
        self.worker = VenueWorker(env, rail, token=token, clock=lambda: self.now, sleep=self._sleep)
        with _home(home):
            assert self.worker._prelude() is None

    def _sleep(self, seconds: float) -> None:
        self.now += seconds
        self.on_sleep()
        self._sleeps -= 1
        if self._sleeps <= 0:
            raise _Asleep

    def run(self, sleeps: int = 1) -> int | None:
        """Continue the loop for ``sleeps`` sleeps; its exit code, None = alive."""
        self._sleeps = sleeps
        with _home(self.home):
            try:
                return self.worker._loop()
            except _Asleep:
                return None


@pytest.fixture
def site(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    """A session started on the laptop, up and idle, adopted by the desktop."""
    monkeypatch.setenv("R4_SESSION_BUS", "0")
    monkeypatch.setattr(model_resolution, "ensure_model_ready", lambda _session: "gpt-x")
    monkeypatch.setattr(VenueWorker, "_build_client", lambda _self, _model: Http())
    store_module.set_snapshot_enabled(True)
    env = SimpleNamespace(server=Server(), ran=[], during_turn=lambda: None)

    def model(_session: Any, *, user_message: str, **_kw: Any) -> str:
        env.ran.append(user_message)
        env.during_turn()
        return f"re: {user_message}"

    monkeypatch.setattr(CompanionSession, "_run_agent_turn", model)
    env.laptop = Client(env.server, "laptop", tmp_path)
    env.desktop = Client(env.server, "desktop", tmp_path)
    env.sid = env.laptop.open_new()
    env.sandboxes = itertools.count(1)

    def boot() -> Sandbox:
        home = tmp_path / f"sandbox-{next(env.sandboxes)}"
        return Sandbox(env.server, env.sid, env.server.provision(), home)

    env.boot = boot
    env.laptop.do("session_venue_start", **START)
    env.sandbox = boot()
    env.laptop.sync()
    env.desktop.do("load_session", session_id=env.sid)
    env.desktop.sync()
    yield env
    store_module.set_snapshot_enabled(None)


def _sync_both(site: SimpleNamespace) -> None:
    site.laptop.sync()
    site.desktop.sync()


# ── (1) one session on two machines ────────────────────────────────────────


def test_the_second_client_adopts_the_session_of_the_first(site):
    site.laptop.send("hello")
    site.sandbox.run()
    _sync_both(site)

    first, second = (c.do("session_venue_status")["venue"] for c in (site.laptop, site.desktop))
    assert first == second
    assert (second["state"], second["lease"]["is_valid"]) == ("running", True)
    assert site.desktop.session.session_id == site.sid
    assert site.laptop.store.db_path != site.desktop.store.db_path
    assert (
        site.laptop.session.metadata["venue_runtime"]
        == site.desktop.session.metadata["venue_runtime"]
    )
    assert site.laptop.texts() == site.desktop.texts() == ["hello", "re: hello"]
    assert site.laptop.turns() == site.desktop.turns() == [("t1", 0), ("t1", 1)]


# ── (2) pause and resume ───────────────────────────────────────────────────


def test_a_pause_on_one_client_shows_on_the_other_and_its_resume_clears_it(site):
    site.laptop.do("session_venue_pause")
    assert (site.laptop.shown, site.desktop.shown) == ("paused", "running")
    assert site.desktop.sync()["venue_state"] == site.desktop.shown == "paused"

    site.desktop.do("session_venue_resume")
    assert (site.laptop.shown, site.desktop.shown) == ("paused", "running")
    assert site.laptop.sync()["venue_state"] == site.laptop.shown == "running"


def test_a_paused_worker_claims_nothing_and_keeps_its_lease_warm(site):
    server = site.server
    site.laptop.do("session_venue_pause")
    site.sandbox.now += WorkerEnv.heartbeat_sec  # its next heartbeat is due
    site.sandbox.run()
    site.desktop.send("later")
    server.beats.clear()

    assert site.sandbox.run(sleeps=4) is None
    assert (server.claims, site.ran, server.queued()) == ([], [], ["later"])
    assert server.beats == ["paused"] * 3

    site.desktop.do("session_venue_resume")
    site.sandbox.run(sleeps=2)
    assert (site.ran, server.acks) == (["later"], ["later"])


def test_a_pause_the_worker_has_not_seen_yet_holds_the_next_turn(site):
    """An idle worker heartbeats every ten minutes: the pause reaches it with
    the heartbeat that accepts the turn, before the turn runs."""
    site.laptop.do("session_venue_pause")
    site.desktop.send("later")
    site.sandbox.run(sleeps=4)
    assert (site.ran, site.server.acks, site.server.queued()) == ([], [], ["later"])
    assert len(site.server.claims) == 1

    site.laptop.do("session_venue_resume")
    site.sandbox.run(sleeps=2)
    assert (site.ran, site.server.acks) == (["later"], ["later"])


QUEUED_ITEMS = {
    "turn": (lambda site: site.desktop.send("later"), "later"),
    "message": (lambda site: site.server.message(), SESSION_MESSAGE_WAKE),
}


@pytest.fixture(params=sorted(QUEUED_ITEMS))
def item(site: SimpleNamespace, request: pytest.FixtureRequest) -> SimpleNamespace:
    """One kind of queue item: how to queue it, and what the model reads."""
    queue, text = QUEUED_ITEMS[request.param]
    return SimpleNamespace(queue=lambda: queue(site), text=text)


def test_the_heartbeat_that_reports_the_pause_stops_the_claim(site, item):
    site.laptop.do("session_venue_pause")
    item.queue()
    site.sandbox.now += WorkerEnv.heartbeat_sec
    assert site.sandbox.run(sleeps=4) is None
    assert (site.server.claims, site.ran) == ([], [])

    site.desktop.do("session_venue_resume")
    site.sandbox.run(sleeps=2)
    assert site.ran == [item.text]


def _hold_a_message(site: SimpleNamespace, then: Callable[[], Any]) -> None:
    """Claim a message before the pause was seen; ``then`` happens in the wait."""
    site.laptop.do("session_venue_pause")
    site.server.message()

    def later() -> None:
        assert (len(site.server.claims), site.ran) == (1, [])
        site.sandbox.on_sleep = lambda: None
        then()

    site.sandbox.on_sleep = later


def test_a_message_claimed_before_the_pause_was_seen_waits_for_the_resume(site):
    """The server offers a message once: the worker holds it, it is not lost."""
    _hold_a_message(site, lambda: site.laptop.do("session_venue_resume"))
    assert site.sandbox.run(sleeps=3) is None
    assert (len(site.server.claims), site.ran) == (1, [SESSION_MESSAGE_WAKE])


def test_a_held_message_runs_with_the_settings_set_during_the_pause(site):
    def change_and_resume() -> None:
        site.server.settings = {"rev": 9, "settings": {"ask_user_mode": "auto"}}
        site.laptop.do("session_venue_resume")

    def note_the_mode() -> None:
        seen.append(applied_agent_settings(site.sandbox.worker.session)["ask_user_mode"])

    seen: list[str] = []
    site.during_turn = note_the_mode
    _hold_a_message(site, change_and_resume)
    site.sandbox.run(sleeps=3)
    assert seen == ["auto"]


def test_a_message_held_by_a_pause_does_not_run_after_a_stop(site):
    """The session ended, its lease is not revoked yet."""
    _hold_a_message(site, lambda: site.server.venue.update(state="stopped"))
    assert site.sandbox.run(sleeps=5) == EXIT_OK
    assert (len(site.server.claims), site.ran) == (1, [])


def test_a_pause_while_provisioning_is_refused_and_changes_nothing(site):
    site.laptop.do("session_venue_stop")
    site.laptop.do("session_venue_start", **START)
    before = json.dumps(site.laptop.store.raw_row(site.sid), sort_keys=True)
    with pytest.raises(ValueError, match="^venue.conflict: .*cannot pause from state 'provis"):
        site.laptop.do("session_venue_pause")
    assert site.laptop.shown == "provisioning"
    assert json.dumps(site.laptop.store.raw_row(site.sid), sort_keys=True) == before


def test_the_second_resume_is_refused_with_the_servers_reason(site):
    site.laptop.do("session_venue_pause")
    site.desktop.do("session_venue_resume")
    with pytest.raises(ValueError, match="^venue.conflict: .*cannot resume from state 'running'"):
        site.laptop.do("session_venue_resume")
    assert site.laptop.sync()["venue_state"] == "running"


# ── (3) turns of both clients ──────────────────────────────────────────────


def test_turns_of_both_clients_run_once_in_order_with_their_client_id(site):
    site.laptop.send("one")
    site.desktop.send("two")
    site.laptop.send("three")
    site.sandbox.run(sleeps=3)
    ran = ["one", "two", "three"]
    assert site.server.claims == [("one", "laptop"), ("two", "desktop"), ("three", "laptop")]
    assert (site.ran, site.server.acks, site.server.queued()) == (ran, ran, [])
    _sync_both(site)
    replies = [text for turn in ran for text in (turn, f"re: {turn}")]
    assert site.laptop.texts() == site.desktop.texts() == replies


# ── (4) one journal ────────────────────────────────────────────────────────


def _bases(site: SimpleNamespace) -> list[int]:
    """The journal revision each copy would base its next save on."""
    sessions = (site.laptop.session, site.desktop.session, site.sandbox.worker.session)
    return [session.metadata["_mirror_revision"] for session in sessions]


def test_the_revision_never_goes_back_and_the_turn_indexes_stay_equal(site):
    seen = [_bases(site)]
    for client, text in ((site.laptop, "one"), (site.desktop, "two")):
        client.send(text)
        site.sandbox.run()
        _sync_both(site)
        assert site.laptop.turns() == site.desktop.turns() == _turn_index(site.server.messages())
        seen.append(_bases(site))
        assert client.save()["mode"] == "mirrored"
        seen.append(_bases(site))
    for copy in zip(*seen, strict=True):
        assert list(copy) == sorted(copy)
        assert copy[0] < copy[-1] <= site.server.revision
    turns = [turn for turn, _ in site.laptop.turns()][::2]
    assert (turns, site.ran) == (["t1", "t2"], ["one", "two"])


def test_a_stale_save_is_refused_and_the_sync_keeps_the_local_draft(site):
    site.laptop.send("question")
    site.sandbox.run()
    revision = site.server.revision

    status = site.desktop.save("my draft")
    assert (status["mode"], status["journal_newer"]) == ("degraded", True)
    assert (site.server.refused_saves, site.server.revision) == (1, revision)

    assert site.desktop.sync()["adopted"] is True
    assert site.desktop.texts() == ["question", "re: question"]
    assert site.desktop.session.metadata["_mirror_revision"] == revision
    kept = site.desktop.store.raw_row(status["conflict_copy"])
    assert [m["content"] for m in json.loads(kept["messages"])] == ["my draft"]
    assert site.desktop.save()["mode"] == "mirrored"


# ── (5) the worker's own save is refused ───────────────────────────────────


def test_a_turn_whose_save_is_refused_is_not_acked_and_runs_again(site):
    def another_client_saves() -> None:
        site.during_turn = lambda: None
        site.desktop.sync()
        assert site.desktop.save()["mode"] == "mirrored"

    site.during_turn = another_client_saves
    site.server.settings = {"rev": 9, "settings": {"ask_user_mode": "auto"}}
    site.laptop.send("question")
    site.sandbox.run()
    assert (site.server.refused_saves, site.ran) == (1, ["question"])
    assert (site.server.acks, site.server.queued()) == ([], ["question"])
    assert [m["content"] for m in site.server.messages()] == ["question"]

    site.sandbox.run()
    assert (site.ran, site.server.acks) == (["question"] * 2, ["question"])
    assert site.server.refused_saves == 1
    # The restored session runs with the owner's settings, like the first one.
    assert applied_agent_settings(site.sandbox.worker.session)["ask_user_mode"] == "auto"
    _sync_both(site)
    assert site.laptop.texts() == site.desktop.texts() == ["question", "re: question"]


CLIENT_SAVES = {
    "draft": lambda client: client.save("a draft"),
    "mode": lambda client: client.do("set_interaction_mode", mode="plan"),
    "close": lambda client: client.do("shutdown"),
}


@pytest.mark.parametrize("save", sorted(CLIENT_SAVES))
def test_a_client_save_between_turns_does_not_run_the_next_turn_twice(site, item, save):
    revision = site.server.revision
    CLIENT_SAVES[save](site.desktop)
    assert site.server.revision > revision
    saved = [message["content"] for message in site.server.messages()]
    assert saved == (["a draft"] if save == "draft" else [])

    item.queue()
    site.sandbox.run(sleeps=3)
    assert (site.ran, site.server.refused_saves) == ([item.text], 1)
    texts = [message["content"] for message in site.server.messages()]
    assert texts[:-1] == [*saved, item.text]
    assert f"re: {item.text}" in texts[-1]


def test_a_turn_the_newer_journal_already_answers_does_not_run_again(site, monkeypatch):
    """A second sandbox answered the turn and died before its ack."""

    def die(*_args: Any) -> None:
        raise _Asleep

    site.laptop.send("submit job")
    second = site.boot()
    monkeypatch.setattr(second.worker, "_ack", die)
    second.run()
    assert (site.ran, site.server.acks) == (["submit job"], [])

    site.sandbox.run()
    assert (site.ran, site.server.acks) == (["submit job"], ["submit job"])
    texts = [message["content"] for message in site.server.messages()]
    assert texts == ["submit job", "re: submit job"]


def _save_during_every_turn(site: SimpleNamespace) -> None:
    def another_client_saves() -> None:
        site.desktop.sync()
        assert site.desktop.save()["mode"] == "mirrored"

    site.during_turn = another_client_saves


def test_a_redelivery_after_one_more_client_save_leaves_one_question(site):
    _save_during_every_turn(site)
    site.laptop.send("question")
    site.sandbox.run()
    site.during_turn = lambda: None
    assert site.desktop.save()["mode"] == "mirrored"

    site.sandbox.run()
    assert (site.ran, site.server.acks) == (["question"] * 2, ["question"])
    texts = [message["content"] for message in site.server.messages()]
    assert texts == ["question", "re: question"]


def test_a_message_turn_whose_save_is_refused_leaves_a_current_worker(site):
    _save_during_every_turn(site)
    site.server.message()
    site.sandbox.run()
    assert (site.ran, site.server.refused_saves) == ([SESSION_MESSAGE_WAKE], 1)
    assert _bases(site)[-1] == site.server.revision


def _journal_texts(site: SimpleNamespace) -> list[str]:
    return [message["content"] for message in site.server.messages()]


def _waiting_turns(site: SimpleNamespace) -> list[str]:
    """The queued turns; a session message stays queued until it is read."""
    return [entry["content"] for entry in site.server._queue() if not entry.get("kind")]


BIND_FAILURES = {
    "refused": VenueRailError(409, "receiver_refused"),
    "rate-limited": VenueRailError(429, "slow down"),
    "bad-receipt": SessionBusError("identity receipt does not match"),
}


@pytest.mark.parametrize("failure", sorted(BIND_FAILURES))
def test_a_turn_waits_while_the_restore_fails_and_then_runs_once(site, monkeypatch, item, failure):
    """The restore replaced the session, but its bus bind fails."""

    def refuse() -> None:
        raise BIND_FAILURES[failure]

    site.desktop.save("a draft")
    item.queue()
    with monkeypatch.context() as broken:
        broken.setattr(site.sandbox.worker, "_attach_session_bus", refuse)
        site.sandbox.run(sleeps=6)
    # One claim only: waiting does not use up the turn's delivery attempts.
    assert (site.ran, site.server.acks, len(site.server.claims)) == ([], [], 1)
    assert _journal_texts(site) == ["a draft"]

    site.sandbox.run(sleeps=3)
    assert site.ran == [item.text]
    assert _journal_texts(site)[:2] == ["a draft", item.text]
    assert _waiting_turns(site) == []


def test_a_turn_refused_twice_before_it_runs_waits_for_the_next_tick(site, monkeypatch, item):
    """The desktop saves again between the restore and the resend."""
    worker = site.sandbox.worker
    bootstrap, saves = worker.bootstrap, iter(["second"])

    def restore_then_save() -> Any:
        restored = bootstrap()
        for draft in saves:
            site.desktop.save(draft)
        return restored

    monkeypatch.setattr(worker, "bootstrap", restore_then_save)
    site.desktop.save("first")
    item.queue()
    site.sandbox.run(sleeps=4)
    assert (site.ran, site.server.refused_saves) == ([item.text], 2)
    texts = _journal_texts(site)
    assert texts[:3] == ["first", "second", item.text]


@pytest.mark.parametrize("lost", [1, 2, 3])
def test_a_lost_answer_to_the_workers_own_save_does_not_run_the_turn_twice(site, item, lost):
    """The server applied the save; its answer never came."""
    site.server.lost_answers = lost
    item.queue()
    site.sandbox.run(sleeps=3)
    assert site.ran == [item.text]
    assert _waiting_turns(site) == []
    texts = _journal_texts(site)
    assert (texts[0], len(texts)) == (item.text, 2)
    assert f"re: {item.text}" in texts[1]
    assert _bases(site)[-1] == site.server.revision


def test_a_client_save_on_a_save_whose_answer_was_lost_is_not_overwritten(site):
    """The desktop adopted the worker's row and saved it under the same marker."""

    def another_client_saves() -> None:
        site.during_turn = lambda: None
        site.desktop.sync()
        assert site.desktop.save("client words")["mode"] == "mirrored"

    site.during_turn = another_client_saves
    site.server.lost_answers = 2  # the turn-start save and its retry
    site.laptop.send("question")
    site.sandbox.run(sleeps=3)
    texts = _journal_texts(site)
    assert texts == ["client words", "question", "re: question"]


def test_a_redelivery_keeps_the_rows_a_client_saved_during_the_turn(site):
    def another_client_saves() -> None:
        site.during_turn = lambda: None
        site.desktop.sync()
        assert site.desktop.save("client words")["mode"] == "mirrored"

    site.during_turn = another_client_saves
    site.laptop.send("question")
    site.sandbox.run(sleeps=2)
    assert (site.ran, site.server.acks) == (["question"] * 2, ["question"])
    texts = _journal_texts(site)
    assert texts == ["client words", "question", "re: question"]


def test_a_pause_seen_at_the_refused_turn_start_holds_the_turn(site, monkeypatch, item):
    """The owner pauses while the turn waits for its model."""

    def pause_meanwhile(_session: Any) -> str:
        if site.server.venue["state"] == "running" and not paused:
            paused.append(site.laptop.do("session_venue_pause"))
        return "gpt-x"

    paused: list[Any] = []
    monkeypatch.setattr(model_resolution, "ensure_model_ready", pause_meanwhile)
    site.desktop.save("a draft")
    item.queue()
    site.sandbox.run(sleeps=4)
    assert (len(paused), site.ran, site.server.acks) == (1, [], [])

    site.laptop.do("session_venue_resume")
    site.sandbox.run(sleeps=3)
    assert site.ran == [item.text]


def test_a_stop_seen_at_the_refused_turn_start_ends_the_worker(site, monkeypatch, item):
    """The session ended, its lease is not revoked yet."""

    def stop_meanwhile(_session: Any) -> str:
        site.server.venue["state"] = "stopped"
        return "gpt-x"

    monkeypatch.setattr(model_resolution, "ensure_model_ready", stop_meanwhile)
    site.desktop.save("a draft")
    item.queue()
    assert site.sandbox.run(sleeps=5) == EXIT_OK
    assert (site.ran, site.server.acks) == ([], [])


def test_the_dead_letter_of_a_turn_that_ran_does_not_say_it_never_ran(site):
    _save_during_every_turn(site)
    site.laptop.send("long")
    site.sandbox.run(sleeps=5)
    assert (site.ran, site.server.acks) == (["long"] * 3, ["long"])
    reply = site.server.messages()[-1]["content"]
    assert reply == QUEUE_DEAD_LETTER_REPLY
    assert "may have run" in reply
    assert "was not run" not in reply


# ── (6) stop and restore ───────────────────────────────────────────────────


def test_a_stop_on_one_client_ends_the_worker_and_shows_on_the_other(site):
    site.laptop.do("session_venue_stop")
    assert (site.laptop.shown, site.desktop.shown) == ("stopped", "running")
    assert site.sandbox.run() == EXIT_LEASE_REFUSED
    assert site.desktop.sync()["venue_state"] == site.desktop.shown == "stopped"


def test_a_start_from_the_other_client_restores_the_journal(site):
    site.laptop.send("before")
    site.sandbox.run()
    site.laptop.do("session_venue_stop")
    site.desktop.sync()

    site.desktop.do("session_venue_start", **START)
    restored = site.boot()
    history = [message.content for message in restored.worker.session.messages]
    assert history == ["before", "re: before"]
    _sync_both(site)
    assert (site.laptop.shown, site.desktop.shown) == ("running", "running")

    site.desktop.send("after")
    restored.run()
    _sync_both(site)
    assert site.ran == ["before", "after"]
    assert site.laptop.texts() == site.desktop.texts() == [*history, "after", "re: after"]
    assert [turn for turn, _ in site.laptop.turns()] == ["t1", "t1", "t2", "t2"]


# ── (7) revocation ─────────────────────────────────────────────────────────


@pytest.fixture(params=["running", "paused"])
def revoked(site: SimpleNamespace, request: pytest.FixtureRequest) -> SimpleNamespace:
    """The account was disabled and swept; no status check has run yet."""
    site.before = request.param
    if site.before == "paused":
        site.laptop.do("session_venue_pause")
        site.sandbox.now += WorkerEnv.heartbeat_sec
    assert site.sandbox.run(sleeps=2) is None
    site.server.answer("POST", f"/companion/sessions/{site.sid}/queue", dict(QUEUED))
    site.server.revoke()
    return site


def test_a_revoked_lease_ends_the_worker(revoked):
    beats = len(revoked.server.beats)
    assert revoked.sandbox.run(sleeps=5) == EXIT_LEASE_REFUSED
    assert (len(revoked.server.beats), revoked.server.claims, revoked.ran) == (beats, [], [])
    assert revoked.server.queued() == ["not yet run"]


def test_a_revocation_shows_on_both_clients(revoked):
    for client in (revoked.laptop, revoked.desktop):
        venue = client.do("session_venue_status")["venue"]
        assert (venue["state"], venue["lease"]["is_valid"]) == (revoked.before, False)

    revoked.server.status_check()
    _sync_both(revoked)
    assert (revoked.laptop.shown, revoked.desktop.shown) == ("stopped", "stopped")
    reason = revoked.desktop.session.metadata["venue_runtime"]["reason"]
    assert reason == "lease expired or revoked"
    with pytest.raises(ValueError, match="^venue.not_running: remote runtime is stopped"):
        revoked.desktop.send("too late")


def test_a_paused_worker_outlives_a_rail_outage(site):
    site.laptop.do("session_venue_pause")
    site.sandbox.now += WorkerEnv.heartbeat_sec
    site.sandbox.run()
    site.server.beats.clear()
    site.server.outages = 2
    assert site.sandbox.run(sleeps=4) is None
    assert (site.server.outages, site.server.beats) == (0, ["paused"])


def test_a_stop_while_paused_ends_the_worker(site):
    """The stop answers the next heartbeat with 401 or ``stop_requested``."""
    site.laptop.do("session_venue_pause")
    site.sandbox.now += WorkerEnv.heartbeat_sec
    site.sandbox.run()
    site.server.venue["state"] = "stopped"  # ended, its lease not revoked yet
    assert site.sandbox.run(sleeps=5) == EXIT_OK
