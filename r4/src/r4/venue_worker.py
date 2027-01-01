"""Frontend-venue worker loop (wave 2026-09-21, ADR-046 A2; G-RS-13).

Runs inside the sandbox container (``r4 venue worker``):

1. D-7 isolation self-test — direct egress and external DNS must fail,
   ``egress`` must resolve; otherwise exit 78 ``venue_isolation_failed``.
2. Bootstrap — pull the owner's mirrored snapshot through the rail, restore
   it into a throw-away local store, load the CompanionSession, point its
   LLM route at the sidecar (``R4_ENDPOINT_URL``; api key = session token).
3. Loop — heartbeat (lease renew + runtime projection), claim the next
   queued turn (F9 owner-scope queue), run it with streaming so partial text
   rides the heartbeats, mirror the snapshot through the rail, ack the turn,
   repeat.

Exactly-once queued turns (ADR-057 D-8, SH-J3): a claimed turn stays queued
until the worker acks it after the reply is mirrored, so a worker that dies
mid-turn leaves it to the next attempt. The turn and its reply carry
``metadata.queue_id`` in the journal: a redelivered turn whose reply is
already there is skipped (and acked), and the unanswered user row a dead
attempt left behind is dropped before an ordinary retry runs again. At
``QUEUE_TURN_ATTEMPT_CAP`` deliveries the user row is preserved and a
terminal dead-letter reply is journaled before the ack. A server without
``claim`` keeps the legacy ``pop`` (no redelivery, so no dedup either).

Tool approvals become durable T4 intents raised through the rail; the
worker polls the decision the owner makes from any client. ``ask_user``
questions become durable questions the owner answers from any client
(ADR-099 D-8), unless the user's own ``ask_user_mode`` is ``auto``. The
owner's agent settings (permission and interaction mode, workflow arming,
approved tools) are read through the rail at bootstrap and before each
queued turn, and applied with the local bridge's own rule
(``r4.companion.agent_settings``). The worker never holds a user JWT or a
provider key.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from .companion.session_models import SessionConflictError, SessionMessage
from .errors import R4Error
from .venue_rail import SITE_SOURCE, VenueRailClient, VenueRailError, claim_unsupported

logger = logging.getLogger(__name__)

EXIT_OK = 0
EXIT_LEASE_REFUSED = 3
EXIT_BOOTSTRAP_FAILED = 4
EXIT_ISOLATION_FAILED = 78

DEFAULT_POLL_SEC = 2.0
DEFAULT_HEARTBEAT_SEC = 600.0
DEFAULT_APPROVAL_TIMEOUT_SEC = 900.0
DEFAULT_APPROVAL_POLL_SEC = 2.0
DEFAULT_QUESTION_TIMEOUT_SEC = 1800.0
# A client that never sent agent settings (rev 0) predates remote questions
# and cannot answer one: wait this long, then say so (ADR-099 D-8).
DEFAULT_QUESTION_TIMEOUT_OLD_CLIENT_SEC = 120.0
DEFAULT_QUESTION_POLL_SEC = 2.0
QUESTION_POLL_MAX_BACKOFF_SEC = 30.0
# Poll refusals that end the wait: the lease is gone or the question is.
_QUESTION_POLL_FATAL = (401, 404)
PARTIAL_FLUSH_SEC = 1.0
RAIL_BACKOFF_SEC = 5.0

# The first three deliveries may run normally; the fourth is a dead letter.
# The cap is deliberately client-side and needs no wire/API change.
QUEUE_TURN_ATTEMPT_CAP = 4
QUEUE_DEAD_LETTER_REPLY = (
    "Dead letter: this queued turn reached its delivery-attempt limit and will not be run "
    "again. An earlier attempt may have run, tools included, without its reply being saved: "
    "check for work it already started before you send the turn again."
)


@dataclass(frozen=True)
class WorkerEnv:
    session_id: str
    rail_url: str
    token_file: str
    endpoint_url: str = "http://egress:8080"
    poll_sec: float = DEFAULT_POLL_SEC
    heartbeat_sec: float = DEFAULT_HEARTBEAT_SEC
    approval_timeout_sec: float = DEFAULT_APPROVAL_TIMEOUT_SEC
    question_timeout_sec: float = DEFAULT_QUESTION_TIMEOUT_SEC
    question_timeout_old_client_sec: float = DEFAULT_QUESTION_TIMEOUT_OLD_CLIENT_SEC
    skip_selftest: bool = False
    db_path: str = "/tmp/home/venue-sessions.db"
    # ADR-099 D-9: the web access the server started the sandbox with
    # (``R4_WEB_ACCESS``, ``MODE[:d1,d2]``; "" from a server before RS-1).
    web_access: str = ""

    @classmethod
    def from_environ(cls, env: Mapping[str, str] | None = None) -> WorkerEnv:
        env = os.environ if env is None else env
        session_id = env.get("R4_VENUE_SESSION_ID", "").strip()
        rail_url = env.get("R4_VENUE_RAIL_URL", "").strip()
        token_file = env.get("R4_VENUE_SESSION_TOKEN_FILE", "").strip()
        missing = [
            name
            for name, value in (
                ("R4_VENUE_SESSION_ID", session_id),
                ("R4_VENUE_RAIL_URL", rail_url),
                ("R4_VENUE_SESSION_TOKEN_FILE", token_file),
            )
            if not value
        ]
        if missing:
            raise R4Error("venue worker env incomplete: " + ", ".join(missing))

        def _float(name: str, default: float) -> float:
            try:
                return float(env.get(name, "") or default)
            except ValueError:
                return default

        return cls(
            session_id=session_id,
            rail_url=rail_url,
            token_file=token_file,
            endpoint_url=env.get("R4_ENDPOINT_URL", "").strip() or "http://egress:8080",
            poll_sec=_float("R4_VENUE_POLL_SEC", DEFAULT_POLL_SEC),
            heartbeat_sec=_float("R4_VENUE_HEARTBEAT_SEC", DEFAULT_HEARTBEAT_SEC),
            approval_timeout_sec=_float(
                "R4_VENUE_APPROVAL_TIMEOUT_SEC", DEFAULT_APPROVAL_TIMEOUT_SEC
            ),
            question_timeout_sec=_float(
                "R4_VENUE_QUESTION_TIMEOUT_SEC", DEFAULT_QUESTION_TIMEOUT_SEC
            ),
            question_timeout_old_client_sec=_float(
                "R4_VENUE_QUESTION_TIMEOUT_OLD_CLIENT_SEC",
                DEFAULT_QUESTION_TIMEOUT_OLD_CLIENT_SEC,
            ),
            skip_selftest=env.get("R4_VENUE_SKIP_SELFTEST", "").strip() in {"1", "true", "yes"},
            db_path=env.get("R4_COMPANION_DB", "").strip() or "/tmp/home/venue-sessions.db",
            web_access=env.get("R4_WEB_ACCESS", "").strip(),
        )


def isolation_selftest(
    *,
    connect: Callable[..., Any] = socket.create_connection,
    resolve: Callable[..., Any] = socket.getaddrinfo,
    timeout: float = 3.0,
) -> str | None:
    """D-7: return the failure reason, or None when the sandbox is isolated."""
    try:
        conn = connect(("1.1.1.1", 443), timeout=timeout)
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass
        return "direct tcp to 1.1.1.1:443 succeeded"
    except OSError:
        pass
    try:
        resolve("example.com", 443)
        return "external DNS resolved"
    except OSError:
        pass
    try:
        resolve("egress", 8080)
    except OSError:
        return "egress does not resolve"
    return None


class _TurnNotRun(Exception):
    """The turn never reached the model: it waits, unanswered, for a later tick."""


class VenueWorker:
    """One session's sandbox loop; every collaborator is injectable."""

    def __init__(
        self,
        env: WorkerEnv,
        rail: VenueRailClient,
        *,
        token: str,
        store: Any | None = None,
        session_loader: Callable[[], Any] | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.env = env
        self.rail = rail
        self._token = token
        self.store = store
        self._session_loader = session_loader
        self._clock = clock
        self._sleep = sleep
        self.session: Any = None
        self._stop = False
        self._paused = False
        self._last_heartbeat = -1e9
        self._last_partial_flush = -1e9
        self._partial = ""
        # Bounded live tool-activity lines the owner sees next to the remote
        # partial text (TUI visibility, 2026-09-27). Cap 12; result events
        # update their call line in place. [] on a fresh turn (response_start).
        self._tool_activity: list[str] = []
        # The owner's agent-settings revision applied last (-1 = none yet:
        # the first read applies the local rule's defaults even at rev 0).
        self._settings_rev = -1
        self._remote_bus: Any = None
        # ADR-057 D-8: the queue_id of the running turn ("" = not a claimed
        # turn) and whether the server lacks claim/ack (legacy pop).
        self._queue_id = ""
        self._legacy_pop = False
        # A session message (or a legacy pop) that did not run: nothing offers
        # it again, so the worker keeps it for a later tick.
        self._held: dict[str, Any] | None = None
        # The journal refused a save as stale and its row is not restored yet.
        self._restore_due = False
        self.exit_code = EXIT_OK

    # ── bootstrap ─────────────────────────────────────────────────────

    def _build_client(self, model: str) -> Any:
        """Platform verbs (workflows, jobs) ride the rail gw prefix with the
        session token; inference rides the sidecar proxy — the sandbox holds
        no JWT and no provider key either way."""
        from .venue_rail import build_rail_platform_client

        return build_rail_platform_client(
            rail_url=self.env.rail_url,
            session_id=self.env.session_id,
            token=self._token,
            endpoint_url=self.env.endpoint_url,
            model=model,
        )

    def bootstrap(self) -> Any:
        if self._session_loader is not None:
            self.session = self._session_loader()
        else:
            self.session = self._bootstrap_from_rail()
        restore_started_web_access(self.session, self.env.web_access)
        self._configure(self.session)
        self._attach_session_bus()
        return self.session

    def _snapshot_payload(self) -> tuple[dict[str, Any], dict[str, Any]]:
        """Rail snapshot → (detail, parsed payload); typed refusals on mismatch."""
        detail = self.rail.get_snapshot()
        if str(detail.get("session_id") or "") != self.env.session_id:
            raise R4Error("venue worker: snapshot for this session is not mirrored")
        try:
            payload = json.loads(detail.get("payload") or "{}")
        except json.JSONDecodeError as exc:
            raise R4Error("venue worker: snapshot payload is not JSON") from exc
        return detail, payload

    def _bootstrap_from_rail(self) -> Any:
        from .companion.session_store import CompanionSessionStore
        from .model_routing import parse_model_ref

        detail, payload = self._snapshot_payload()
        sid = self.env.session_id
        store = self.store or CompanionSessionStore(db_path=self.env.db_path)
        self.store = store
        if not store.adopt_remote_detail(sid, {**detail, "payload": json.dumps(payload)}):
            raise R4Error("venue worker: could not restore the snapshot locally")
        raw_model = str(payload.get("model") or "")
        model_ref = parse_model_ref(raw_model)
        model = raw_model if model_ref.source == SITE_SOURCE else model_ref.model
        client = self._build_client(model)
        session = store.load(sid, client)
        if session is None:
            raise R4Error("venue worker: restored row did not load")
        # The sidecar is the only LLM route: strip client-side sources that
        # cannot resolve here (no sources.json), but keep model@site for the
        # rail client's registry-backed site route.
        session.agent.model = model or session.agent.model
        session.metadata["venue"] = "frontend"
        return session

    def _configure(self, session: Any) -> None:
        permissions = getattr(session, "permissions", None)
        if permissions is not None and hasattr(permissions, "set_approval_callback"):
            permissions.set_approval_callback(self._approve)
        try:
            from .agent.tools import set_ask_user_callback

            set_ask_user_callback(self._ask_user)
        except Exception:  # noqa: BLE001 — optional in test doubles
            logger.debug("ask_user callback not wired", exc_info=True)
        agent = getattr(session, "agent", None)
        if agent is not None and hasattr(agent, "on_event"):
            agent.on_event(self._on_event)
        if self.store is not None and hasattr(self.store, "set_mirror_poster"):
            self.store.set_mirror_poster(self._rail_poster, getattr(session, "client", None))
        self._attach_subagent_remote(agent)
        # Mirror the user row as soon as a turn starts so the TUI adopts it
        # (F7 hook — same durability window the local bridge covers).
        session._on_turn_started_hook = self._start_turn_on_current_base
        self._sync_settings()

    def _attach_subagent_remote(self, agent: Any) -> None:
        recorder = getattr(agent, "_subagent_sessions", None)
        if recorder is None or not callable(getattr(self.rail, "put_subagent_snapshot", None)):
            return
        from .companion.subagent_remote import VenueSubagentRemote

        recorder.remote = VenueSubagentRemote(self.rail)

    def _attach_session_bus(self) -> None:
        """ADR-114 S2.1: explicitly bind this venue's exact durable identity."""
        from .companion.session_bus import LiveSession
        from .companion.session_bus_remote import for_venue_rail
        from .companion.session_bus_tools import BusPresence
        from .companion.ui.session_bus_bridge import bus_enabled

        if not bus_enabled():
            return
        sid = self.env.session_id
        if str(getattr(self.session, "session_id", "") or "") != sid:
            raise R4Error("venue worker: local and durable session ids do not match")
        entry = LiveSession(
            session_id=sid,
            name=str(getattr(self.session, "name", "") or ""),
            host=socket.gethostname(),
            venue="frontend",
        )
        if not callable(getattr(self.rail, "session_bus_request", None)):
            # Pre-S2.1 rail doubles cannot express presence; never synthesize it.
            logger.debug("venue rail has no session-bus endpoint")
            return
        remote = for_venue_rail(self.rail, self.session, entry)
        remote.clock = self._clock
        try:
            remote.bind()
        except VenueRailError as exc:
            if 0 < exc.status < 500:
                raise
            logger.warning("venue session bus unavailable; continuing without remote presence")
            return
        self._remote_bus = remote
        self.session.bus_presence = BusPresence(None, sid, entry.name, remote=remote)

    # ── the owner's agent settings (ADR-099 D-8) ──────────────────────

    def _read_settings(self) -> tuple[int, dict[str, Any]] | None:
        """``(rev, settings)`` from the rail; None when unreadable (kept as is).
        A refused lease (401) propagates: the loop exits on it."""
        try:
            answer = self.rail.get_settings()
        except VenueRailError as exc:
            if exc.status == 401:
                raise
            logger.warning("agent settings unreadable (%s); keeping the current ones", exc.reason)
            return None
        settings = answer.get("settings")
        rev = answer.get("rev")
        pushed = settings if isinstance(settings, dict) else {}
        return (rev if isinstance(rev, int) else 0), pushed

    def _sync_settings(self) -> bool:
        """Apply the owner's settings when their ``rev`` grew. True = applied."""
        from .companion.agent_settings import apply_agent_settings, effective_agent_settings

        read = self._read_settings()
        if read is None and self._settings_rev >= 0:
            return False
        rev, pushed = read if read is not None else (0, {})
        if rev <= self._settings_rev:
            return False
        apply_agent_settings(self.session, {**effective_agent_settings(self.session), **pushed})
        self._settings_rev = rev
        return True

    # ── rail glue ─────────────────────────────────────────────────────

    def _rail_poster(self, _url: str, json: Any = None, **_kw: Any) -> dict[str, Any]:
        body = dict(json or {})
        # ADR-057 D-7 (SH-J2): the store's base_revision rides the rail too;
        # absent (a journal without revisions) the legacy body goes out.
        base = body.get("base_revision")
        return self.rail.put_snapshot(
            name=str(body.get("name") or ""),
            updated_at=str(body.get("updated_at") or ""),
            payload=str(body.get("payload") or ""),
            state=str(body.get("state") or ""),
            base_revision=base if type(base) is int else None,
        )

    def _turn_seq(self) -> int:
        try:
            return int((getattr(self.session, "metadata", None) or {}).get("turn_seq") or 0)
        except (TypeError, ValueError):
            return 0

    def _heartbeat(self, phase: str, *, detail: str = "", partial: str | None = None) -> None:
        response = self.rail.heartbeat(
            phase=phase,
            turn_seq=self._turn_seq(),
            partial=self._partial if partial is None else partial,
            detail=detail,
            tool_activity=list(self._tool_activity),
        )
        self._last_heartbeat = self._clock()
        if self._remote_bus is not None:
            # Long model turns renew presence through these existing heartbeats too.
            self._remote_bus.heartbeat()
        if response.get("stop_requested"):
            self._stop = True
        self._paused = bool(response.get("paused"))

    def _bump_marker(self) -> None:
        from .companion.session import _now_marker

        marker = getattr(self.session, "updated_at", None)
        if marker is not None:
            self.session.updated_at = _now_marker(str(marker or ""))

    def _save(self) -> None:
        if self.store is not None and self.session is not None:
            self.store.save(self.session)

    def _on_turn_started(self, _turn_id: str) -> None:
        try:
            _stamp_queue_id(self.session, self._queue_id, role="user")
            self._save()
            self._heartbeat("running", detail="turn started")
        except Exception:  # noqa: BLE001 — never blocks a turn
            logger.debug("turn-start mirror skipped", exc_info=True)

    def _start_turn_on_current_base(self, turn_id: str) -> None:
        """Turn-start hook: end the turn before the model runs when the journal
        refused the turn-start save as stale (``_send`` restores and resends)."""
        self._on_turn_started(turn_id)
        if self._journal_is_newer():
            self._restore_due = True
            raise SessionConflictError(self.env.session_id, stage="before_turn")

    # ── live tool-activity (TUI visibility, 2026-09-27) ─────────────────

    _TOOL_ACTIVITY_CAP = 12
    _TOOL_ARGS_CLIP = 72

    def _tool_call_line(self, data: dict[str, Any]) -> str:
        """One bounded 'tool_name args-clip' line from a tool_call payload."""
        name = str(data.get("name") or "?")
        raw = data.get("arguments")
        summary = str(raw)
        if len(summary) > self._TOOL_ARGS_CLIP:
            summary = summary[: self._TOOL_ARGS_CLIP - 1] + "…"
        flat = summary.replace("\n", " ").strip()
        return f"▸ {name} {flat}".rstrip()

    def _on_tool_call(self, data: dict[str, Any]) -> None:
        self._tool_activity.append(self._tool_call_line(data))
        if len(self._tool_activity) > self._TOOL_ACTIVITY_CAP:
            self._tool_activity = self._tool_activity[-self._TOOL_ACTIVITY_CAP :]

    def _on_tool_result(self, data: dict[str, Any]) -> None:
        """Mark the most recent call line with its real outcome, never invented."""
        if not self._tool_activity:
            return
        status = str(data.get("status") or "")
        dur = data.get("duration_ms")
        tail = ""
        if status:
            glyph = {"ok": "✓", "done": "✓", "error": "✗", "cancelled": "⛔"}.get(status, status)
            tail = f" {glyph}"
        if isinstance(dur, (int, float)) and dur >= 0:
            tail += f" {dur / 1000:.1f}s"
        if tail:
            self._tool_activity[-1] = self._tool_activity[-1] + tail

    def _apply_event(self, event_type: str, event: Any) -> bool:
        """Fold one companion event into partial/activity state. False = ignore."""
        data = getattr(event, "data", None) or {}
        if event_type == "response_chunk":
            self._partial += str(getattr(event, "message", "") or "")
            return True
        if event_type == "tool_call":
            self._on_tool_call(data if isinstance(data, dict) else {})
            return True
        if event_type == "tool_result":
            self._on_tool_result(data if isinstance(data, dict) else {})
            return True
        return False

    def _flush_partial_tick(self) -> None:
        now = self._clock()
        if now - self._last_partial_flush < PARTIAL_FLUSH_SEC:
            return
        self._last_partial_flush = now
        try:
            self._heartbeat("running", detail="streaming")
        except VenueRailError:
            logger.debug("partial heartbeat refused", exc_info=True)

    def _on_event(self, event: Any) -> None:
        event_type = str(getattr(getattr(event, "event_type", None), "value", "") or "")
        if event_type == "response_start":
            self._partial = ""
            self._tool_activity = []
            return
        if self._apply_event(event_type, event):
            self._flush_partial_tick()

    # ── approvals / ask_user ──────────────────────────────────────────

    def _register_intent(self, tool_name: str, description: str, arguments: Any) -> str:
        """Raise the durable T4 intent through the rail; "" when refused.

        A fenced ask (fix 2026-10-30) carries ``fenced`` + ``fence_reason`` in
        the action, so the owner's card offers no a/p and the owner's bridge
        turns no "always" on it into a session grant. The callback runs
        inside the fence context, so :func:`approval_fence` names it here.
        """
        from .companion.permissions import approval_fence

        turn_id = str(getattr(self.session, "_current_turn_id", "") or "")
        fence = approval_fence()
        action = {
            "tool": tool_name,
            "description": description,
            "arguments": arguments if isinstance(arguments, dict) else {"value": str(arguments)},
            "fenced": bool(fence),
            "fence_reason": fence,
        }
        try:
            record = self.rail.request_approval(turn_id=turn_id, action=action)
        except VenueRailError as exc:
            logger.warning("approval intent refused by the rail: %s", exc.reason)
            return ""
        return str(record.get("approval_id") or "")

    def _settle_decision(self, tool_name: str, current: dict[str, Any]) -> bool:
        status = str(current.get("status") or "pending")
        decision = str(current.get("decision") or "")
        if decision == "always" and hasattr(self.session, "permissions"):
            self.session.permissions.approve_for_session(tool_name)
        self._heartbeat("running", detail=f"approval {decision or status}")
        return status == "approved"

    def _await_decision(self, approval_id: str, tool_name: str) -> bool:
        """Poll the owner's decision until decided, stop, or timeout (= denied)."""
        deadline = self._clock() + self.env.approval_timeout_sec
        while self._clock() < deadline and not self._stop:
            try:
                current = self.rail.get_approval(approval_id)
            except VenueRailError as exc:
                logger.warning("approval poll refused: %s", exc.reason)
                return False
            if str(current.get("status") or "pending") != "pending":
                return self._settle_decision(tool_name, current)
            self._sleep(DEFAULT_APPROVAL_POLL_SEC)
        self._heartbeat("running", detail="approval timed out (denied)")
        return False

    def _approve(self, tool_name: str, description: str, arguments: Any) -> bool:
        approval_id = self._register_intent(tool_name, description, arguments)
        if not approval_id:
            return False
        # The detail names the tool and the intent, never the description:
        # admin views show the runtime row, and a description carries the
        # call's arguments (a shell command, an ask_user question).
        self._quiet_heartbeat("awaiting_approval", detail=_approval_detail(tool_name, approval_id))
        return self._await_decision(approval_id, tool_name)

    def _ask_user(self, question: str, options: list[str]) -> str:
        """Ask the owner through a durable question (ADR-099 D-8); auto-answer
        only when the user's own ``ask_user_mode`` is ``auto``."""
        from .companion.agent_mode import session_mode
        from .companion.agent_settings import (
            applied_agent_settings,
            ask_user_auto_answer,
            normalize_ask_user_mode,
        )

        mode = applied_agent_settings(self.session).get("ask_user_mode")
        automatic = session_mode(self.session) == "autopilot"
        if automatic or normalize_ask_user_mode(mode) == "auto":
            return ask_user_auto_answer()
        turn_id = str(getattr(self.session, "_current_turn_id", "") or "")
        try:
            record = self.rail.ask_question(
                turn_id=turn_id, question=_clip_question(question), options=_clip_options(options)
            )
        except VenueRailError as exc:
            logger.warning("question refused by the rail: %s", exc.reason)
            return _unasked(f"the rail refused it: {exc.reason}")
        question_id = str(record.get("question_id") or "")
        if not question_id:
            return _unasked("the rail returned no question id")
        old_client = not self._client_answers_questions()
        # The detail names the question, never its text: admin views show
        # the runtime row (ADR-099 D-8; the text is conversation content).
        # A refused heartbeat never orphans the question: the wait below
        # retries, and every exit without an answer expires it.
        self._quiet_heartbeat("awaiting_user", detail=_question_detail(question_id))
        return self._await_answer(question_id, old_client=old_client)

    def _client_answers_questions(self) -> bool:
        """False when no RS-1 client ever sent this session's settings (rev
        0): such a client predates remote questions and never shows them.
        Read without applying (a change applies from the next turn)."""
        if self._settings_rev > 0:
            return True
        try:
            read = self._read_settings()
        except VenueRailError:
            return False
        return read is not None and read[0] > 0

    def _await_answer(self, question_id: str, *, old_client: bool = False) -> str:
        """Poll until answered, closed, stop, or the timeout. A transient
        poll failure (rail unreachable, 5xx) is retried with backoff; only a
        refused lease or a vanished question ends the wait early. Every exit
        without an answer expires the question and reports ``running``."""
        timeout = (
            self.env.question_timeout_old_client_sec
            if old_client
            else self.env.question_timeout_sec
        )
        deadline = self._clock() + timeout
        delay = DEFAULT_QUESTION_POLL_SEC
        while self._clock() < deadline and not self._stop:
            try:
                current = self.rail.get_question(question_id)
            except VenueRailError as exc:
                if exc.status in _QUESTION_POLL_FATAL:
                    logger.warning("question poll refused: %s", exc.reason)
                    break
                logger.info("question poll failed (%s); retrying", exc.reason)
                self._sleep(min(delay, max(deadline - self._clock(), 0.0)))
                delay = min(delay * 2, QUESTION_POLL_MAX_BACKOFF_SEC)
                continue
            delay = DEFAULT_QUESTION_POLL_SEC
            status = str(current.get("status") or "pending")
            if status != "pending":
                return self._settle_answer(status, current)
            self._keep_alive_awaiting(question_id)
            self._sleep(DEFAULT_QUESTION_POLL_SEC)
        return self._give_up_question(question_id, old_client=old_client)

    def _settle_answer(self, status: str, record: dict[str, Any]) -> str:
        from .companion.agent_settings import ASK_USER_NO_ANSWER

        self._quiet_heartbeat("running", detail=f"question {status}")
        if status == "answered":
            return str(record.get("answer") or "")
        return ASK_USER_NO_ANSWER

    def _keep_alive_awaiting(self, question_id: str) -> None:
        """A long wait still renews the lease and notices a stop request."""
        if self._clock() - self._last_heartbeat >= self.env.heartbeat_sec:
            self._quiet_heartbeat("awaiting_user", detail=_question_detail(question_id))

    def _give_up_question(self, question_id: str, *, old_client: bool) -> str:
        """Expire the question; an answer that won the race still counts."""
        from .companion.agent_settings import ASK_USER_NO_ANSWER, ASK_USER_OLD_CLIENT

        record = self._expire_question(question_id)
        if str(record.get("status") or "") == "answered":
            return str(record.get("answer") or "")
        return ASK_USER_OLD_CLIENT if old_client else ASK_USER_NO_ANSWER

    def _expire_question(self, question_id: str) -> dict[str, Any]:
        """The server's record after the expiry ({} when refused)."""
        record: dict[str, Any] = {}
        try:
            record = self.rail.expire_question(question_id)
        except VenueRailError as exc:
            logger.warning("question expiry refused: %s", exc.reason)
        answered = str(record.get("status") or "") == "answered"
        detail = "question answered" if answered else "question expired (no answer)"
        self._quiet_heartbeat("running", detail=detail)
        return record

    def _quiet_heartbeat(self, phase: str, *, detail: str = "") -> None:
        try:
            self._heartbeat(phase, detail=detail)
        except VenueRailError:
            logger.debug("heartbeat refused", exc_info=True)

    # ── loop ──────────────────────────────────────────────────────────

    def run_once(self) -> bool:
        """One tick: heartbeat when due, pop one turn, run it. True = progressed."""
        if not self._ready():
            return False
        item = self._next_item()
        if item is None:
            return False
        queue_id = _claimed_queue_id(item)
        try:
            journaled = self._run_item(item, queue_id)
        except _TurnNotRun:
            self._held = None if queue_id else item
            return False
        if not journaled:
            self._restore_newer_journal()
        if not journaled and queue_id:
            # The reply is not in the journal: the turn stays queued and the
            # redelivery mirrors it first; back off instead of spinning.
            logger.warning("queued turn %s not journaled; ack deferred", queue_id)
            return False
        self._ack(item, queue_id)
        return True

    def _ready(self) -> bool:
        """Heartbeat, restore and settings before a claim. False = claim nothing."""
        if self._clock() - self._last_heartbeat >= self.env.heartbeat_sec:
            self._heartbeat("idle")
        if self._stop or self._paused:
            return False
        # An earlier restore failed: a claim now would only use up an attempt.
        if self._restore_due and not self._restore_newer_journal():
            return False
        # A settings change between turns applies from the next turn (ADR-099
        # D-8). Read BEFORE the pop: a refused lease (401) then exits with the
        # turn still queued instead of losing a popped one.
        self._sync_settings()
        if self._remote_bus is not None:
            self._remote_bus.heartbeat()
        return True

    # ── exactly-once queued turns (ADR-057 D-8) ─────────────────────────

    def _next_item(self) -> dict[str, Any] | None:
        """The held item, else claim the next turn (or the legacy pop)."""
        if self._held is not None:
            item, self._held = self._held, None
            return item
        if self._legacy_pop or not callable(getattr(self.rail, "claim_queue", None)):
            return self.rail.pop_queue()
        try:
            return self.rail.claim_queue()
        except VenueRailError as exc:
            if not claim_unsupported(exc):
                raise
        logger.info("venue worker: the rail has no queue claim; using the legacy pop")
        self._legacy_pop = True
        return self.rail.pop_queue()

    def _run_item(self, item: dict[str, Any], queue_id: str) -> bool:
        """Run or settle one queue item, returning whether it is journaled."""
        if queue_id and _delivery_attempts(item) >= QUEUE_TURN_ATTEMPT_CAP:
            return self._dead_letter(item, queue_id)
        if self._settle_redelivery(queue_id):
            return self._journal_holds_session() or self._post_turn_save()
        return self._run_turn(self._turn_content(item), queue_id=queue_id)

    def _journal_is_newer(self) -> bool:
        """True when the journal refused the last save as stale."""
        status = getattr(self.store, "sync_status", None)
        return callable(status) and bool((status() or {}).get("journal_newer"))

    def _restore_newer_journal(self) -> bool:
        """After a save the journal refused as stale, restart from its row.

        Every later save on the old base would be refused too, so the turn
        could never be acked. The store kept the refused reply as a copy; the
        redelivered turn runs again on the restored session. True = restored.
        """
        if not (self._restore_due or self._journal_is_newer()):
            return False
        self._restore_due = True  # until the whole bootstrap succeeded
        self._settings_rev = -1  # the restored session has no settings applied yet
        try:
            self.bootstrap()
        except VenueRailError:
            raise  # the loop exits on a refused lease and backs off otherwise
        except Exception:  # noqa: BLE001 — the next delivery tries again
            logger.exception("venue worker: could not restore the newer journal row")
            return False
        self._restore_due = False
        return True

    def _dead_letter(self, item: dict[str, Any], queue_id: str) -> bool:
        """Journal one terminal reply for a turn that reached the attempt cap."""
        messages = getattr(self.session, "messages", None)
        if not isinstance(messages, list):
            logger.error("venue worker: cannot dead-letter %s without a message journal", queue_id)
            return False
        index = _queue_turn_index(messages, queue_id)
        if index is not None and _answered(messages[index + 1 :], queue_id):
            # A previous save may have raised without changing mirror status;
            # always save this terminal snapshot again before acknowledging.
            return self._post_turn_save()
        if index is None:
            messages.append(
                SessionMessage(
                    role="user",
                    content=self._turn_content(item),
                    metadata={"queue_id": queue_id},
                )
            )
            # Keep the same turn-start mirror boundary as session.send().
            self._queue_id = queue_id
            try:
                self._on_turn_started("dead-letter")
            finally:
                self._queue_id = ""
        messages.append(
            SessionMessage(
                role="assistant",
                content=QUEUE_DEAD_LETTER_REPLY,
                metadata={
                    "queue_id": queue_id,
                    "dead_letter": True,
                    "outcome": "dead_letter",
                    "attempts": _delivery_attempts(item),
                },
            )
        )
        return self._post_turn_save()

    def _settle_redelivery(self, queue_id: str) -> bool:
        """True = the journal already answers this turn (skip it).

        An unanswered user row with this ``queue_id`` is what a dead attempt
        left behind: it is dropped so the rerun leaves one turn, one reply.
        Rows a client saved after it stay.
        """
        messages = getattr(self.session, "messages", None)
        if not queue_id or not isinstance(messages, list):
            return False
        index = _queue_turn_index(messages, queue_id)
        if index is None:
            return False
        if _answered(messages[index + 1 :], queue_id):
            logger.info("venue worker: queued turn %s already answered; skipped", queue_id)
            return True
        turn_id = _message_metadata(messages[index]).get("turn_id")
        messages[index:] = [
            row for row in messages[index:] if not _row_of_turn(row, queue_id, turn_id)
        ]
        return False

    def _ack(self, item: dict[str, Any], queue_id: str) -> None:
        """Remove the claimed turn; a failed ack only means a skipped redelivery."""
        if not queue_id:
            return
        try:
            self.rail.ack_queue(queue_id, str(item.get("claim_id") or ""))
        except VenueRailError as exc:
            if exc.status == 401:
                raise
            logger.warning("queue ack refused (%s); the redelivery is skipped", exc.reason)

    def _turn_content(self, item: dict[str, Any]) -> str:
        """A session message wakes R4's own turn, never the sender's text."""
        if item.get("kind") != "session_message":
            return str(item.get("content") or "")
        from .companion.session_bus_remote import SESSION_MESSAGE_WAKE

        if str(item.get("recipient_id") or "") != self.env.session_id:
            raise R4Error("venue worker: queued message recipient does not match this session")
        return SESSION_MESSAGE_WAKE

    def _send(self, content: str, queue_id: str) -> bool:
        """Send one turn. When a client saved since the last turn, restore that
        save first, so the model runs once and on the current conversation.
        False = the turn did not run and is not answered."""
        for _attempt in range(2):
            try:
                self.session.send(content, stream=True)
            except SessionConflictError:
                if not self._restore_due:
                    raise
                if not self._restored_for_resend():
                    return False
                if self._settle_redelivery(queue_id):
                    return True
            else:
                _stamp_queue_id(self.session, queue_id, role="assistant")
                return True
        return False

    def _restored_for_resend(self) -> bool:
        """Restore the newer row before the model ran. False = do not send now:
        the restore failed, or the owner paused or stopped the session."""
        try:
            restored = self._restore_newer_journal()
        except VenueRailError as exc:
            logger.warning("restore refused (%s); the turn waits", exc.reason)
            return False
        return restored and not (self._paused or self._stop)

    def _run_turn(self, content: str, *, queue_id: str = "") -> bool:
        """Run one turn; True when its post-turn copy reached the journal.

        Raises :class:`_TurnNotRun` when the turn did not run: nothing is saved
        then, because a saved copy without the turn must not count as its answer.
        """
        self._partial = ""
        self._heartbeat("running", detail="turn accepted")
        if self._paused:  # the owner paused since the last heartbeat
            raise _TurnNotRun
        self._queue_id = queue_id
        error = ""
        journaled = False
        sent = True
        try:
            sent = self._send(content, queue_id)
        except Exception as exc:  # noqa: BLE001 — the loop reports, never dies
            error = f"{type(exc).__name__}: {str(exc)[:200]}"
            logger.exception("remote turn failed")
        finally:
            self._queue_id = ""
            # A failed or cancelled turn never reached _finish_turn: the
            # post-turn copy still outranks the turn-start one.
            if sent:
                journaled = self._post_turn_save()
        if not sent:
            self._quiet_heartbeat("idle", detail="turn waiting; it did not run yet")
            raise _TurnNotRun
        if error:
            self._heartbeat("error", detail=error, partial="")
        else:
            self._heartbeat("idle", detail="turn complete", partial="")
        self._partial = ""
        return journaled

    def _post_turn_save(self) -> bool:
        """Save + mirror the post-turn copy; True when the journal took it."""
        try:
            self._bump_marker()
            self._save()
        except Exception:  # noqa: BLE001 — reported, never kills the loop
            logger.exception("post-turn mirror failed")
            return False
        return self._journal_holds_session()

    def _journal_holds_session(self) -> bool:
        """False when the store's last mirror failed (ADR-057 D-8: ack waits).

        ``save()`` never raises on a mirror failure; it records
        ``sync_status()["mode"] == "degraded"`` instead.
        """
        status = getattr(self.store, "sync_status", None)
        if not callable(status):
            return True
        return str((status() or {}).get("mode") or "") != "degraded"

    @staticmethod
    def _rail_exit_code(exc: VenueRailError) -> int:
        return EXIT_LEASE_REFUSED if exc.status == 401 else EXIT_BOOTSTRAP_FAILED

    def _prelude(self) -> int | None:
        """Self-test + bootstrap + ready heartbeat; an exit code when refused."""
        if not self.env.skip_selftest:
            reason = isolation_selftest()
            if reason:
                print(f"venue_isolation_failed: {reason}", file=sys.stderr)
                return EXIT_ISOLATION_FAILED
        try:
            self.bootstrap()
            self._heartbeat("idle", detail="worker ready")
        except VenueRailError as exc:
            print(f"venue worker: rail refused bootstrap ({exc.reason})", file=sys.stderr)
            return self._rail_exit_code(exc)
        except Exception as exc:  # noqa: BLE001 — every bootstrap failure is reported, not hidden
            reason = f"{type(exc).__name__}: {str(exc)[:200]}"
            print(f"venue worker: bootstrap failed — {reason}", file=sys.stderr)
            self._report_exit(reason)
            return EXIT_BOOTSTRAP_FAILED
        return None

    def _report_exit(self, reason: str) -> None:
        """Best-effort `exited` heartbeat so the owner sees WHY the worker left
        (podman logs are not reachable from the client side)."""
        try:
            self.rail.heartbeat(
                phase="exited", turn_seq=self._turn_seq(), partial="", detail=reason
            )
        except Exception:  # noqa: BLE001
            logger.debug("exit report skipped", exc_info=True)

    def _wait_while_paused(self) -> None:
        """D-09 pause: wait between turns until resumed; keep the lease warm
        (heartbeats renew it) and honor stop at any moment. A refused lease
        (401) propagates: the loop exits on it."""
        first = True
        while self._paused and not self._stop:
            if first:
                logger.info("venue worker: paused between turns (D-09)")
                first = False
            self._sleep(self.env.poll_sec)
            try:
                self._heartbeat("paused", detail="waiting for resume")
            except VenueRailError as exc:
                if exc.status == 401:
                    raise
                logger.debug("paused heartbeat refused", exc_info=True)

    def _loop(self) -> int:
        while not self._stop:
            try:
                self._wait_while_paused()
                if self._stop:
                    break
                progressed = self.run_once()
            except VenueRailError as exc:
                if exc.status == 401:
                    print(f"venue worker: lease refused ({exc.reason}); exiting", file=sys.stderr)
                    return EXIT_LEASE_REFUSED
                logger.warning("rail error (%s); backing off", exc.reason)
                self._sleep(RAIL_BACKOFF_SEC)
                continue
            if not progressed:
                self._sleep(self.env.poll_sec)
        return EXIT_OK

    def run(self) -> int:
        try:
            refused = self._prelude()
            self.exit_code = self._loop() if refused is None else refused
            return self.exit_code
        finally:
            self._withdraw_session_bus()

    def _withdraw_session_bus(self) -> None:
        if self._remote_bus is None:
            return
        from .companion.session_bus import SessionBusError

        try:
            self._remote_bus.withdraw()
        except (SessionBusError, VenueRailError):
            logger.debug("session bus withdrawal failed", exc_info=True)
        self._remote_bus = None
        if self.session is not None:
            self.session.bus_presence = None


def _claimed_queue_id(item: dict[str, Any]) -> str:
    """The idempotency key of a claimed turn; "" for a message or a legacy pop.

    Only a claim carries ``claim_id``; a legacy pop's ``q-<n>`` ids repeat,
    so they never key a skip.
    """
    if item.get("kind") == "session_message" or not item.get("claim_id"):
        return ""
    return str(item.get("id") or "")


def _delivery_attempts(item: dict[str, Any]) -> int:
    """The server's delivery count, or zero for a legacy/ill-formed item."""
    try:
        return max(0, int(item.get("attempts") or 0))
    except (TypeError, ValueError):
        return 0


def _message_field(message: Any, name: str) -> Any:
    if isinstance(message, dict):
        return message.get(name)
    return getattr(message, name, None)


def _message_metadata(message: Any) -> dict[str, Any]:
    metadata = _message_field(message, "metadata")
    return metadata if isinstance(metadata, dict) else {}


def _queue_turn_index(messages: list[Any], queue_id: str) -> int | None:
    for index, message in enumerate(messages):
        if _message_field(message, "role") != "user":
            continue
        if _message_metadata(message).get("queue_id") == queue_id:
            return index
    return None


def _answered(messages: list[Any], queue_id: str) -> bool:
    return any(
        _message_field(message, "role") == "assistant"
        and _message_metadata(message).get("queue_id") == queue_id
        for message in messages
    )


def _row_of_turn(message: Any, queue_id: str, turn_id: Any) -> bool:
    """Whether a row belongs to the turn with this ``queue_id`` or ``turn_id``."""
    metadata = _message_metadata(message)
    if metadata.get("queue_id") == queue_id:
        return True
    return bool(turn_id) and metadata.get("turn_id") == turn_id


def _stamp_queue_id(session: Any, queue_id: str, *, role: str) -> None:
    """Stamp ``metadata.queue_id`` on the session's last message of ``role``."""
    messages = getattr(session, "messages", None)
    if not queue_id or not isinstance(messages, list) or not messages:
        return
    last = messages[-1]
    if _message_field(last, "role") != role:
        return
    if isinstance(last, dict):
        last.setdefault("metadata", {})
    metadata = _message_field(last, "metadata")
    if isinstance(metadata, dict):
        metadata["queue_id"] = queue_id


def restore_started_web_access(session: Any, spec: str) -> None:
    """A restored copy without a web choice gets the one the sandbox was
    started with (RS-1 fix W1): ``spec`` (the server's ``R4_WEB_ACCESS``),
    else the runtime row the owner recorded. Recorded on the session, so its
    web tools and the mirrored copy the owner adopts carry it; a copy with
    its own choice keeps it.
    """
    from dataclasses import replace

    from .companion.web_access import WEB_ACCESS_ENV, WebAccess, session_web_access

    metadata = getattr(session, "metadata", None)
    if not isinstance(metadata, dict) or WebAccess.from_metadata(metadata).chosen:
        return
    started = session_web_access(metadata, {WEB_ACCESS_ENV: spec} if spec else {})
    if started.chosen:
        metadata["web_access"] = replace(started, source="server").to_metadata()


# The rail's bounds on a question (umrs ``chat_turn_questions``): the worker
# clips to them, the way a local overlay shows a long question, instead of
# letting the rail refuse it (a 422 read as "could not reach the user").
QUESTION_MAX_CHARS = 4000
QUESTION_MAX_OPTIONS = 24
OPTION_MAX_CHARS = 500
_CLIPPED = "…"


def _clip_question(question: str) -> str:
    text = str(question or "").strip() or "(no question text)"
    if len(text) <= QUESTION_MAX_CHARS:
        return text
    return text[: QUESTION_MAX_CHARS - len(_CLIPPED)] + _CLIPPED


def _clip_options(options: Any) -> list[str]:
    cleaned = [str(o)[:OPTION_MAX_CHARS] for o in (options or []) if str(o).strip()]
    return cleaned[:QUESTION_MAX_OPTIONS]


def _approval_detail(tool_name: str, approval_id: str) -> str:
    """The heartbeat detail while an approval waits: tool + intent id only."""
    return f"{tool_name} (approval {approval_id})"[:400]


def _question_detail(question_id: str) -> str:
    """The heartbeat detail while waiting: the question's id, never its text."""
    return f"question {question_id}"[:400]


def _unasked(reason: str) -> str:
    """The tool result when the question never reached the user."""
    return (
        f"[ask_user: the question could not reach the user ({reason[:200]}); "
        "do not assume an answer: end the turn and restate the question]"
    )


def main(argv: list[str] | None = None) -> int:
    """``r4 venue worker`` / ``python -m r4.venue_worker`` entrypoint."""
    del argv
    from .venue import read_venue_token

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    try:
        env = WorkerEnv.from_environ()
    except R4Error as exc:
        print(f"venue worker: {exc}", file=sys.stderr)
        return EXIT_BOOTSTRAP_FAILED
    token = read_venue_token()
    if not token:
        print("venue worker: session token file unreadable", file=sys.stderr)
        return EXIT_BOOTSTRAP_FAILED
    rail = VenueRailClient(env.rail_url, env.session_id, token)
    worker = VenueWorker(env, rail, token=token)
    try:
        return worker.run()
    finally:
        rail.close()


if __name__ == "__main__":
    raise SystemExit(main())
