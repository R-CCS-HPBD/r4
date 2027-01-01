"""Worker rail client for frontend-venue sessions (wave 2026-09-21).

The sandbox worker holds exactly one credential — its session token — and
reaches the platform only through the egress sidecar's rail listener
(``R4_VENUE_RAIL_URL``, ``http://egress:8081``). Every call is
``Authorization: Bearer <token>``; the sidecar strips identity headers and
path-anchors the request to this session's rail prefix, and the API
authenticates the lease alone (``umrs/api/_rail_identity.py``).

Never logs the token; never reads env proxies (``trust_env=False`` so the
rail bypasses the web proxy the worker uses for public egress).
"""

from __future__ import annotations

import time
from typing import Any, cast

import httpx

from .client import _MODEL_ENTRIES_TTL_SEC, Client, _model_ids
from .errors import R4Error
from .model_routing import gateway_llm_endpoint, public_endpoint

#: The reserved venue source standing for the site's own EndpointRegistry
#: rows (ADR-092 slice 8b; UMRS ``umrs.shared.site_source``): ``--source
#: site`` at start, ``model@site`` in a plan.
SITE_SOURCE = "site"


class VenueRailError(R4Error):
    """Rail refusal: ``status`` + the server's named reason (never a token)."""

    def __init__(
        self, status: int, reason: str, *, code: str = "", current_revision: int | None = None
    ) -> None:
        super().__init__(
            f"venue rail {status}: {reason}",
            {"status_code": status, "reason": reason, "code": code},
        )
        self.status = status
        self.reason = reason
        self.code = code
        #: The journal's revision on a typed 409 revision conflict (ADR-057
        #: D-7, header ``x-companion-session-revision``); None otherwise.
        self.current_revision = current_revision


#: Header carrying the journal's current revision on a refused CAS write.
REVISION_HEADER = "x-companion-session-revision"


def rail_gateway_base(rail_url: str, session_id: str) -> str:
    """Base URL for platform verbs routed through the rail (workflows, jobs).

    The sidecar proxies ``/umrs/companion/sessions/<sid>/rail/`` to the API,
    which re-dispatches ``…/rail/gw/<family>/…`` to ``/umrs/<family>/…`` with
    the lease owner's identity minted server-side (ADR-046 A2, rail gw).
    """
    return f"{rail_url.rstrip('/')}/umrs/companion/sessions/{session_id}/rail/gw"


class VenueRailClient:
    def __init__(
        self,
        base_url: str,
        session_id: str,
        token: str,
        *,
        timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not base_url or not session_id or not token:
            raise R4Error("venue rail requires base_url, session_id and a session token")
        self.session_id = session_id
        # Saves without an answer, as (marker, the revision they would have made).
        self._unanswered_saves: set[tuple[str, int]] = set()
        self._client = httpx.Client(
            base_url=base_url.rstrip("/"),
            timeout=timeout,
            transport=transport,
            headers={"Authorization": f"Bearer {token}"},
            trust_env=False,
        )

    # ── plumbing ──────────────────────────────────────────────────────

    def _url(self, tail: str) -> str:
        return f"/umrs/companion/sessions/{self.session_id}/rail/{tail.lstrip('/')}"

    def _call(self, method: str, tail: str, json: Any = None) -> dict[str, Any]:
        try:
            response = self._client.request(method, self._url(tail), json=json)
        except httpx.HTTPError as exc:
            raise VenueRailError(0, f"rail unreachable: {type(exc).__name__}") from exc
        if response.status_code >= 400:
            raise _rail_error(response)
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        return payload if isinstance(payload, dict) else {}

    def close(self) -> None:
        self._client.close()

    # ── verbs ─────────────────────────────────────────────────────────

    def get_snapshot(self) -> dict[str, Any]:
        return self._call("GET", "snapshot")

    def put_snapshot(
        self,
        *,
        name: str,
        updated_at: str,
        payload: str,
        state: str = "",
        venue: str = "",
        base_revision: int | None = None,
    ) -> dict[str, Any]:
        """Mirror the worker's copy (ADR-057 D-7 when ``base_revision`` is set).

        ``base_revision`` None sends the legacy body (no ``base_revision``
        key: marker last-writer-wins). An int is sent as ``base_revision``:
        the journal applies it only on that revision, else answers the typed
        409 ``companionsessions.revision_conflict`` (a :class:`VenueRailError`
        with ``status`` 409 and ``current_revision`` from the header). A save
        without an answer is sent once more, and a 409 that only this client's
        own unanswered save caused moves to that revision.
        """
        del venue  # the rail pins venue=frontend server-side; never body-chosen
        body: dict[str, Any] = {
            "name": name,
            "updated_at": updated_at,
            "payload": payload,
            "state": state,
        }
        if base_revision is None:
            return self._call("POST", "snapshot", json=body)
        try:
            return self._put_on_base(body, base_revision)
        except VenueRailError as exc:
            if not _unanswered(exc):
                raise
        # Ask again: the answer tells whether the first request was applied.
        return self._put_on_base(body, base_revision)

    def _put_on_base(self, body: dict[str, Any], base: int) -> dict[str, Any]:
        """Save on ``base``, or on this client's own newer save of it."""
        from .companion.journal_revision import is_revision_conflict

        try:
            return self._put_once(body, base)
        except VenueRailError as exc:
            own = self._own_saved_revision() if is_revision_conflict(exc) else None
            if own is None:
                raise
        return self._put_once(body, own)

    def _put_once(self, body: dict[str, Any], base: int) -> dict[str, Any]:
        try:
            reply = self._call("POST", "snapshot", json={**body, "base_revision": base})
        except VenueRailError as exc:
            if _unanswered(exc):
                self._unanswered_saves.add((body["updated_at"], base + 1))
            raise
        self._unanswered_saves.clear()
        return reply

    def _own_saved_revision(self) -> int | None:
        """The journal's revision when its row is a save of this client whose
        answer was lost; None when another client wrote it.

        The marker alone does not tell: a client that adopted the row can save
        it again under the same marker, one revision later.
        """
        if not self._unanswered_saves:
            return None
        row = self.get_snapshot()
        saved = (str(row.get("updated_at") or ""), row.get("revision"))
        return row["revision"] if saved in self._unanswered_saves else None

    def put_subagent_snapshot(self, child_session_id: str, *, payload: str) -> dict[str, Any]:
        """Create/advance a server-bound child through this parent's lease rail."""
        return self._call(
            "PUT", f"subagents/{child_session_id}/snapshot", json={"payload": payload}
        )

    def append_subagent_event(
        self, child_session_id: str, *, source_event_id: int, event: dict[str, Any]
    ) -> dict[str, Any]:
        """Append one actual event to the same bound child, never to its parent."""
        return self._call(
            "POST",
            f"subagents/{child_session_id}/events",
            json={"source_event_id": source_event_id, "event": event},
        )

    def pop_queue(self) -> dict[str, Any] | None:
        """Next queued turn or unnotified ADR-114 session message, else None.

        Legacy alias (ADR-057 D-8): the turn leaves the queue before it runs.
        Workers use :meth:`claim_queue` + :meth:`ack_queue` where the server has them.
        """
        return _front(self._call("POST", "queue/pop", json={}))

    def claim_queue(self) -> dict[str, Any] | None:
        """Claim the next queued turn (ADR-057 D-8); it stays queued until acked.

        A claimed turn carries ``id`` (the ``queue_id``) and ``claim_id``; an
        unacked one is offered again to the next claim. A server without the
        verb answers an untyped 404/405 (:func:`claim_unsupported`).
        """
        return _front(self._call("POST", "queue/claim", json={}))

    def ack_queue(self, queue_id: str, claim_id: str) -> dict[str, Any]:
        """Remove a claimed turn once its reply is in the journal.

        ``outcome`` is ``acked``, or ``superseded``/``absent``/``not_a_turn``
        when nothing was removed (a repeated or stale ack is harmless).
        """
        return self._call("POST", "queue/ack", json={"queue_id": queue_id, "claim_id": claim_id})

    def session_bus_request(self, method: str, tail: str, json: Any = None) -> dict[str, Any]:
        """ADR-114 bus verbs on this lease's path-anchored session rail."""
        suffix = f"/{tail.lstrip('/')}" if tail else ""
        return self._call(method, f"session-bus{suffix}", json=json)

    def heartbeat(
        self,
        *,
        phase: str,
        turn_seq: int = 0,
        partial: str = "",
        detail: str = "",
        extend_seconds: int = 0,
        tool_activity: list[str] | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "phase": phase,
            "turn_seq": int(turn_seq),
            "partial": partial,
            "detail": detail,
            "extend_seconds": int(extend_seconds),
        }
        if tool_activity is not None:
            # Bounded strings only; older servers drop the unknown key.
            body["tool_activity"] = [str(line)[:200] for line in tool_activity[:24]]
        return self._call(
            "POST",
            "heartbeat",
            json=body,
        )

    def request_approval(
        self, *, turn_id: str, action: dict[str, Any], approval_id: str | None = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"turn_id": turn_id, "action": action}
        if approval_id:
            body["approval_id"] = approval_id
        result = self._call("POST", "approvals", json=body)
        approval = result.get("approval")
        return approval if isinstance(approval, dict) else {}

    def get_approval(self, approval_id: str) -> dict[str, Any]:
        result = self._call("GET", f"approvals/{approval_id}")
        approval = result.get("approval")
        return approval if isinstance(approval, dict) else {}

    # ── agent settings and questions (ADR-099 D-8): read, raise, never answer ─

    def get_settings(self) -> dict[str, Any]:
        """The owner's agent settings ``{session_id, rev, settings}`` (rev 0 = none)."""
        return self._call("GET", "settings")

    def ask_question(self, *, turn_id: str, question: str, options: list[str]) -> dict[str, Any]:
        """Raise a durable ask_user question for the owner; the pending record."""
        body = {"turn_id": turn_id, "question": question, "options": list(options)}
        record = self._call("POST", "questions", json=body).get("question")
        return record if isinstance(record, dict) else {}

    def get_question(self, question_id: str) -> dict[str, Any]:
        record = self._call("GET", f"questions/{question_id}").get("question")
        return record if isinstance(record, dict) else {}

    def expire_question(self, question_id: str) -> dict[str, Any]:
        """Give up waiting: a pending question becomes ``expired``."""
        record = self._call("POST", f"questions/{question_id}/expire", json={}).get("question")
        return record if isinstance(record, dict) else {}

    # ── plan gates (ADR-092 slice 8): raise and read, never decide ────────

    def request_plan_gate(self, *, gate: str, trigger_class: str, prompt: str) -> dict[str, Any]:
        """Raise a plan gate as an intent in the UMRS approvals inbox (ADR-066)."""
        body = {"gate": gate, "trigger_class": trigger_class, "prompt": prompt}
        approval = self._call("POST", "plan-gates", json=body).get("approval")
        return approval if isinstance(approval, dict) else {}

    def get_plan_gate(self, approval_id: str) -> dict[str, Any]:
        approval = self._call("GET", f"plan-gates/{approval_id}").get("approval")
        return approval if isinstance(approval, dict) else {}


def _front(result: dict[str, Any]) -> dict[str, Any] | None:
    front = result.get("front")
    return front if isinstance(front, dict) and front.get("content") else None


def claim_unsupported(exc: VenueRailError) -> bool:
    """True when the rail has no ``queue/claim`` route (a server before SH-J3).

    The router's own 404/405 carries no ``x-platform-error-code``; a typed
    404 (the session is gone) is a real refusal.
    """
    return exc.status in (404, 405) and not exc.code


def _unanswered(exc: VenueRailError) -> bool:
    """The rail gave no verdict: the server may have applied the request."""
    return exc.status == 0 or exc.status >= 500


def _rail_error(response: httpx.Response) -> VenueRailError:
    """Named refusal from a 4xx/5xx rail answer (detail/error field, then text)."""
    try:
        body = response.json()
        # UMRS typed errors carry the named reason in "message" (e.g.
        # ip_mismatch); older shapes use "detail"/"error".
        reason = str(body.get("detail") or body.get("message") or body.get("error") or "")[:200]
    except ValueError:
        reason = (response.text or "")[:200]
    return VenueRailError(
        response.status_code,
        reason or f"http {response.status_code}",
        code=response.headers.get("x-platform-error-code", ""),
        current_revision=_conflict_revision(response) if response.status_code == 409 else None,
    )


def _conflict_revision(response: httpx.Response) -> int | None:
    """The journal's current revision from a 409's ``REVISION_HEADER``.

    A non-negative decimal integer header value (surrounding whitespace
    allowed) → that int; absent, empty, negative or not an integer → None.
    Never raises.
    """
    try:
        value = response.headers.get(REVISION_HEADER, "").strip()
        return int(value) if value.isascii() and value.isdigit() else None
    except (AttributeError, TypeError, ValueError):
        return None


class _RailMetadataMixin(Client):
    """Active-route model metadata for the venue rail adapter."""

    def list_models(self) -> list[str]:
        """List models through the active route's governed rail path."""
        route = self._resolve_gated_route(self._config.model)
        if route.kind == "public":
            return self.list_public_models()
        return self.list_gateway_models()

    def _public_models_get(self, route: Any, *, timeout: float) -> tuple[str, dict[str, Any]]:
        """Read site metadata through the rail, never a source registry."""
        if route.kind == "public" and route.base_url == f"{public_endpoint(self._config)}/site":
            url = f"{route.base_url}/v1/models"
            data = self._http_for_route(route).get(
                url,
                headers=self._headers_for_route(route),
                timeout=timeout,
                provider_request=True,
            )
            return url, data
        return super()._public_models_get(route, timeout=timeout)

    def model_entries(self, *, timeout: float = 10) -> list[dict[str, Any]]:
        """Raw model entries for the active route, using the venue gate."""
        route = self._resolve_gated_route(self._config.model)
        key = (route.kind, self._config.model, route.source_name, route.base_url)
        cached = getattr(self, "_model_entries_cache", None)
        if cached and cached[0] == key and time.monotonic() - cached[1] < _MODEL_ENTRIES_TTL_SEC:
            return cast(list[dict[str, Any]], cached[2])
        if route.kind == "public":
            if not self._public_models_available(route):
                return []
            _url, data = self._public_models_get(route, timeout=timeout)
        else:
            data = self.platform_http.get(
                f"{gateway_llm_endpoint(self._config)}/v1/models", timeout=timeout
            )
        entries = data.get("data", []) if isinstance(data, dict) else []
        result = [entry for entry in entries if isinstance(entry, dict)]
        self._model_entries_cache = (key, time.monotonic(), result)
        return result

    def list_public_models(self, *, timeout: float = 30) -> list[str]:
        """List models through the active route's governed public path."""
        route = self._resolve_gated_route(self._config.model)
        if not self._public_models_available(route):
            return []
        url, data = self._public_models_get(route, timeout=timeout)
        return _model_ids(url, data)


def build_rail_platform_client(
    *, rail_url: str, session_id: str, token: str, endpoint_url: str, model: str
):
    """An r4 ``Client`` whose platform surface rides the rail gw prefix.

    - ``gateway_url`` = the rail gw base → ``client.workflows`` / jobs URLs land on
      ``…/rail/gw/workflows|jobs/…`` (sidecar-proxied, lease-authenticated);
    - ``api_key`` = the session token → ``Authorization: Bearer`` on every call;
    - ``endpoint_url``/``endpoint_api_key`` = the inference sidecar + token, so
      the LLM route stays the credential-injecting proxy (never the gw prefix);
    - the ``/gw``/``/umrs`` prefix probe is short-circuited to ``""`` because the
      rail base already carries the full prefix.
    """
    from .config import Config, TransportMode
    from .model_routing import ModelRoute, parse_model_ref

    class RailClient(_RailMetadataMixin):
        @property
        def _api_prefix(self) -> str:  # type: ignore[override]
            return ""

        def _resolve_gated_route(self, raw_model: str) -> Any:  # type: ignore[override]
            """``model@site`` (ADR-092 slice 8b): the site's own registry rows,
            through the same sidecar under its ``site/`` prefix; the session's
            lease must carry the site source, and ``umrs-infer`` applies the
            ADR-062 gate server-side. Any other ref resolves as before."""
            if parse_model_ref(raw_model).source == SITE_SOURCE:
                return ModelRoute(kind="public", base_url=f"{public_endpoint(self._config)}/site")
            return super()._resolve_gated_route(raw_model)

    config = Config(
        profile="venue",
        gateway_url=rail_gateway_base(rail_url, session_id),
        api_key=token,
        endpoint_url=endpoint_url,
        endpoint_api_key=token,
        model=model,
        # The sandbox has no ZMQ path: every platform verb is HTTP over the rail.
        use_umrs_transport=False,
        transport_mode=TransportMode.GATEWAY,
    )
    return RailClient(config=config)
