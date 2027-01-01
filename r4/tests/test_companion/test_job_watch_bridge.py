"""ADR-105 S2 / D-66: idle, non-consuming job-notification bridge lines."""

from __future__ import annotations

import json
import threading
from types import SimpleNamespace
from typing import Any

from r4.companion import job_watch as jw
from r4.companion.ui import job_watch_bridge as jb


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


class FakeFeed:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []
        self.reads = 0
        self.fail = False

    def add(self, kind: str, **detail: Any) -> None:
        self.rows.append(
            {
                "id": len(self.rows) + 1,
                "kind": kind,
                "title": f"{kind} {detail}",
                "detail": detail,
            }
        )

    def events(self, *, after=0, limit=50, tail=False, session_id=None):
        self.reads += 1
        if self.fail:
            raise RuntimeError("feed unavailable")
        if tail:
            return {"events": [], "cursor": len(self.rows)}
        page = [row for row in self.rows if row["id"] > after][:limit]
        return {"events": page, "cursor": page[-1]["id"] if page else after}


class FakeClient:
    def __init__(self, feed: FakeFeed) -> None:
        self.jobs = feed
        self.companion_session_id = ""


def _session(sid: str, feed: FakeFeed, clock: FakeClock) -> SimpleNamespace:
    client = FakeClient(feed)
    client.companion_session_id = sid
    watch = jw.JobWatch(client, clock=clock)
    client._r4_job_watch = watch
    return SimpleNamespace(session_id=sid, client=client, agent=None)


def _watch(session: SimpleNamespace) -> jw.JobWatch:
    return session.client._r4_job_watch


def _observe_run(session: SimpleNamespace, execution_id: str = "wf-1") -> None:
    _watch(session).observe("workflow_run", json.dumps({"execution_id": execution_id}))


def _bridge(
    session: SimpleNamespace,
    lines: list[dict[str, Any]],
    *,
    idle: bool = True,
    session_getter=None,
) -> jb.JobWatchBridge:
    return jb.JobWatchBridge(
        lines.append,
        session_getter=session_getter or (lambda: session),
        idle=lambda: idle,
        clock=session.client._r4_job_watch._clock.monotonic,
    )


def test_idle_emission_is_bounded_and_deduplicated() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add(
        "job.succeeded",
        execution_id="wf-1",
        session_id="sess-active",
        result_body="must never cross the bridge",
        credential="must never cross the bridge",
    )
    clock.now = 10

    emitted = bridge.tick()
    assert len(emitted) == len(lines) == 1
    assert emitted == lines
    assert bridge.tick() == []
    expected = {
        "job_notification": {
            "session_id": "sess-active",
            "execution_id": "wf-1",
            "status": "succeeded",
        }
    }
    assert lines == [expected]
    serialized = json.dumps(lines)
    assert "result_body" not in serialized
    assert "credential" not in serialized


def test_idle_emission_does_not_consume_the_agents_note() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add("job.succeeded", execution_id="wf-1", session_id="sess-active")
    clock.now = 10
    bridge.tick()

    (note,) = _watch(session).drain()
    assert "<job-notification>" in note
    assert "wf-1" in note
    assert not _watch(session).drain()
    assert not _watch(session).pending()


def test_job_id_and_terminal_status_are_projected_without_detail() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    watch = _watch(session)
    watch.observe("hpc_submit", "durable job job-123456abcdef")
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add(
        "job.failed",
        job_id="job-123456abcdef",
        session_id="sess-active",
        status="failed",
        output="private result",
    )
    clock.now = 10

    assert len(bridge.tick()) == 1
    assert lines[0]["job_notification"] == {
        "session_id": "sess-active",
        "job_id": "job-123456abcdef",
        "status": "failed",
    }


def test_only_the_active_sessions_watched_events_are_emitted() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    first = _session("sess-first", feed, clock)
    second = _session("sess-second", feed, clock)
    _observe_run(first, "wf-first")
    _observe_run(second, "wf-second")
    lines: list[dict[str, Any]] = []
    active = {"session": first}
    bridge = _bridge(first, lines, session_getter=lambda: active["session"])
    bridge.attach(first)
    feed.add("job.succeeded", execution_id="wf-first", session_id="sess-first")
    feed.add("job.succeeded", execution_id="wf-second", session_id="sess-second")
    clock.now = 10

    assert len(bridge.tick()) == 1
    assert [line["job_notification"]["execution_id"] for line in lines] == ["wf-first"]

    # A session switch resets UI dedupe and cannot leak the old session's
    # still-pending event into the newly active tab.
    active["session"] = second
    bridge.attach(second)
    assert len(bridge.tick()) == 1
    assert [line["job_notification"]["session_id"] for line in lines] == [
        "sess-first",
        "sess-second",
    ]
    assert lines[-1]["job_notification"]["execution_id"] == "wf-second"


def test_shared_client_unstamped_events_stay_with_their_submission_session() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    client = FakeClient(feed)
    client.companion_session_id = "sess-first"
    watch = jw.JobWatch(client, clock=clock)
    client._r4_job_watch = watch
    first = SimpleNamespace(session_id="sess-first", client=client, agent=None)
    second = SimpleNamespace(session_id="sess-second", client=client, agent=None)
    watch.observe("workflow_run", json.dumps({"execution_id": "wf-first"}))
    client.companion_session_id = "sess-second"
    watch.observe("workflow_run", json.dumps({"execution_id": "wf-second"}))
    lines: list[dict[str, Any]] = []
    active = {"session": first}
    bridge = jb.JobWatchBridge(
        lines.append,
        session_getter=lambda: active["session"],
        idle=lambda: True,
        clock=clock,
    )
    bridge.attach(first)
    feed.add("job.succeeded", execution_id="wf-second")
    clock.now = 10

    assert bridge.tick() == []
    assert len(watch.snapshot()) == 1

    active["session"] = second
    bridge.attach(second)
    clock.now += jb.POLL_EVERY_SEC
    (line,) = bridge.tick()
    assert line["job_notification"] == {
        "session_id": "sess-second",
        "execution_id": "wf-second",
        "status": "succeeded",
    }
    assert len(watch.drain()) == 1


def test_session_stamped_but_unwatched_events_are_not_emitted() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session, "wf-watched")
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add("job.succeeded", execution_id="wf-watched", session_id="sess-active")
    feed.add("job.succeeded", execution_id="wf-not-watched", session_id="sess-active")
    clock.now = 10

    emitted = bridge.tick()

    assert [line["job_notification"]["execution_id"] for line in emitted] == ["wf-watched"]
    assert {event["detail"]["execution_id"] for event in _watch(session).snapshot()} == {
        "wf-watched",
        "wf-not-watched",
    }


def test_no_watched_jobs_and_busy_turns_do_not_poll() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines, idle=False)
    bridge.attach(session)
    clock.now = 10

    assert bridge.tick() == []
    assert feed.reads == 0

    bridge._idle = lambda: True
    assert bridge.tick() == []
    assert feed.reads == 0
    _observe_run(session)
    clock.now += jb.POLL_EVERY_SEC
    assert bridge.tick() == []
    assert feed.reads == 2  # one cursor prime and one empty idle poll


def test_a_turn_starting_during_a_poll_defers_the_line() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add("job.succeeded", execution_id="wf-1", session_id="sess-active")
    clock.now = 10
    original_pending = bridge._pending

    def turn_started_before_emit(watch):
        bridge._idle = lambda: False
        return original_pending(watch)

    bridge._pending = turn_started_before_emit
    assert bridge.tick() == []
    assert lines == []
    bridge._idle = lambda: True
    bridge._pending = original_pending
    clock.now += jb.POLL_EVERY_SEC
    assert len(bridge.tick()) == 1


def test_feed_errors_back_off_then_recover_without_raising() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.fail = True
    clock.now = 10

    assert bridge.tick() == []
    reads = feed.reads
    assert bridge._backoff_until == clock.now + jb.POLL_EVERY_SEC
    assert bridge.tick() == []
    assert feed.reads == reads
    assert bridge._backoff_until == clock.now + jb.POLL_EVERY_SEC

    clock.now = max(bridge._backoff_until, clock.now + jw._MIN_READ_INTERVAL_SEC)
    feed.fail = False
    feed.add("job.cancelled", execution_id="wf-1", session_id="sess-active")
    assert len(bridge.tick()) == 1
    assert bridge._backoff_until == 0.0
    assert lines[0]["job_notification"]["status"] == "cancelled"


def test_detach_stops_the_fake_clock_watcher_cleanly() -> None:
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add("job.succeeded", execution_id="wf-1", session_id="sess-active")
    clock.now = 10

    # A deterministic fake wait: each call runs one watcher iteration and
    # advances the clock; no wall-clock sleep or live UMRS is involved.
    bridge._wait = lambda seconds: clock.sleep(seconds) or False
    thread = threading.Thread(target=bridge._run, name="fake-job-watch-test")
    thread.start()
    for _ in range(3):
        if lines:
            break
        clock.sleep(jb.POLL_EVERY_SEC)
    bridge.detach()
    thread.join(timeout=1)

    assert not thread.is_alive()
    assert len(lines) == 1
    assert bridge._thread is None


def test_bridge_lifecycle_hooks_attach_start_and_shutdown(monkeypatch) -> None:
    calls: list[str] = []

    class FakeAttachment:
        def __init__(self, emit, *, session_getter, idle) -> None:
            calls.append("create")

        def attach(self, session) -> None:
            calls.append(f"attach:{session.session_id}")

        def start(self) -> None:
            calls.append("start")

        def detach(self) -> None:
            calls.append("detach")

    monkeypatch.setattr(jb, "JobWatchBridge", FakeAttachment)
    monkeypatch.setattr(jb.atexit, "register", lambda callback: calls.append("atexit"))
    session = SimpleNamespace(session_id="sess-active")
    server = SimpleNamespace(
        _session=session,
        _active_turn_cancel=None,
        _emit_line=lambda line: None,
    )

    attachment = jb.start_job_watch_bridge(server)
    assert attachment is server._job_watch_attachment
    jb.attach_job_watch_session(server, session)
    jb.detach_job_watch_bridge(server)
    jb.detach_job_watch_bridge(server)
    assert calls == [
        "create",
        "attach:sess-active",
        "start",
        "atexit",
        "attach:sess-active",
        "detach",
    ]


def test_main_detaches_the_watcher_when_the_serve_loop_exits(monkeypatch) -> None:
    from r4.companion.ui import bridge_server as bs

    calls: list[str] = []
    server = SimpleNamespace(
        _mount_view_ops=lambda mux: None,
        _start_plan_event_stream=lambda: None,
    )
    mux = SimpleNamespace(start=lambda: None)
    monkeypatch.setattr(bs, "CompanionBridgeServer", lambda **kwargs: server)
    monkeypatch.setattr(bs, "StdinMultiplexer", lambda: mux)
    monkeypatch.setattr(bs, "_start_parent_watchdog", lambda mux: None)
    monkeypatch.setattr(bs, "start_bridge_bus", lambda server: None)
    monkeypatch.setattr(bs, "start_job_watch_bridge", lambda server: calls.append("start"))
    monkeypatch.setattr(bs, "detach_job_watch_bridge", lambda server: calls.append("detach"))
    monkeypatch.setattr(bs, "_serve", lambda server, mux: None)
    monkeypatch.setattr(bs, "install_signal_cleanup", lambda: None, raising=False)

    assert bs.main([]) == 0
    assert calls == ["start", "detach"]


def _cancel_line(**detail: Any) -> dict[str, Any]:
    """The idle line for one ``job.cancelled`` event of a watched run."""
    clock = FakeClock()
    feed = FakeFeed()
    session = _session("sess-active", feed, clock)
    _observe_run(session)
    lines: list[dict[str, Any]] = []
    bridge = _bridge(session, lines)
    bridge.attach(session)
    feed.add("job.cancelled", execution_id="wf-1", status="cancelled", **detail)
    clock.now = 10
    bridge.tick()
    return lines[0]["job_notification"]


def test_a_cancel_events_state_is_passed_to_the_console() -> None:
    """ADR-139 D-5: ``status`` stays ``cancelled`` on the event; the state
    beside it says whether the work may still run."""
    states = ["cancel_requested", "cancel_acknowledged", "cancelled"]
    lines = [_cancel_line(cancel_state=state) for state in states]
    assert [(line["status"], line["cancel_state"]) for line in lines] == [
        ("cancelled", state) for state in states
    ]


def test_an_older_servers_cancel_event_adds_no_state() -> None:
    assert [_cancel_line(), _cancel_line(cancel_state=None)] == [
        {"session_id": "sess-active", "status": "cancelled", "execution_id": "wf-1"}
    ] * 2
