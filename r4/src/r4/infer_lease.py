"""Workstation inference leases: public providers through the relay (D-37, C-6a-2).

ADR-062 amendment 2026-11-24 (DEC-037): when the platform serving a
platform-bound project advertises ``public_via_proxy`` (stored on the
platform source by ``r4 login``, C-6a-1), a public-locality route no longer
dials the provider with a key held on the workstation. R4 mints a
workstation lease (``POST <prefix>/infer/leases``, UMRS S-D37-3) for the
route's source, which must be the caller's own source sealed on the server
(``r4 source push``), and sends the provider call to the edge relay
(the reply's ``relay_path``, ``<gateway>/gw/infer/<session_id>``)
with the lease token as its API key;
``umrs-infer`` unseals the provider key server-side.

Rules kept here:

- one lease per (source, project), cached until shortly before it expires,
  then minted again; revoked on :meth:`WorkstationLeases.revoke_all`
  (``Client.close`` and process exit);
- a route that names no source, or a source not sealed on the server, is
  refused by name with the sealing command: never a direct call;
- a :class:`LeaseRelayRoute` carries the lease token only; ``r4.client``
  gives it no provider object and no provider key.
"""

from __future__ import annotations

import atexit
import logging
import threading
import time
import weakref
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Optional

from .errors import ModelRouteRefusedError, R4Error
from .model_routing import ModelRoute

if TYPE_CHECKING:
    from .client import Client

logger = logging.getLogger(__name__)

LEASE_TTL_SECONDS = 900  # the server's default; it caps the lifetime at issue
REFRESH_MARGIN_SECONDS = 60.0  # mint a new lease this long before expiry

_NO_FALLBACK = " R4 does not fall back to a direct call with a workstation key."


@dataclass(frozen=True)
class LeaseRelayRoute(ModelRoute):
    """A public route sent through the deployment's relay on a lease."""

    lease_token: str = field(default="", repr=False, compare=False)

    def auth_headers(self) -> dict[str, str]:
        """The only credential the call carries: the lease token."""
        return {"Authorization": f"Bearer {self.lease_token}"}


@dataclass(frozen=True)
class WorkstationLease:
    """One minted lease; ``expires_at`` is on the ``time.monotonic`` clock."""

    lease_id: str
    token: str = field(repr=False)
    relay_url: str
    expires_at: float

    def fresh(self, now: float) -> bool:
        return now < self.expires_at - REFRESH_MARGIN_SECONDS


def unsealed_source_refusal(source: str) -> ModelRouteRefusedError:
    """The refusal for a source the server holds no sealed key for."""
    return ModelRouteRefusedError(
        f"Public inference route '{source}' refused: this deployment relays public "
        "providers (public_via_proxy), so the provider key must be sealed on the "
        f"server, and source '{source}' is not. Seal it with "
        f"`r4 source push {source}`, then retry.{_NO_FALLBACK}"
    )


def unnamed_route_refusal(target: str) -> ModelRouteRefusedError:
    """The refusal for a public route that names no source to lease."""
    return ModelRouteRefusedError(
        f"Public inference route '{target}' refused: this deployment relays public "
        "providers (public_via_proxy), and the route names no source to seal. "
        "Register the provider with `r4 source add <name> --kind public --url "
        "<url> --api-key-env <VAR>`, seal it with `r4 source push <name>`, and "
        f"use `<model>@<name>`.{_NO_FALLBACK}"
    )


class WorkstationLeases:
    """Mint, cache and revoke one client's workstation leases."""

    def __init__(self, client: "Client") -> None:
        self._client = client
        self._lock = threading.Lock()
        self._leases: dict[tuple[str, str], WorkstationLease] = {}
        self._exit_hook = False

    def relay_route(self, route: ModelRoute, project: str) -> LeaseRelayRoute:
        """``route`` rewritten to the relay, on a cached or new lease."""
        if not route.source_name:
            from .source_locality import display_url

            raise unnamed_route_refusal(display_url(route.base_url))
        lease = self._lease_for(route.source_name, project)
        return LeaseRelayRoute(
            kind="public",
            base_url=lease.relay_url,
            source_name=route.source_name,
            lease_token=lease.token,
        )

    def _lease_for(self, source: str, project: str) -> WorkstationLease:
        key = (source, project)
        with self._lock:
            lease = self._leases.get(key)
            if lease is None or not lease.fresh(time.monotonic()):
                lease = self._mint(source, project)
                self._leases[key] = lease
        self._register_exit_revoke()
        return lease

    def _url(self, tail: str) -> str:
        return f"{self._client._api_prefix}/infer/leases{tail}"

    def _require_sealed(self, source: str) -> None:
        from .user_sources import UserSourcesClient

        rows = UserSourcesClient(self._client).list_mine()
        if source not in {row.get("name") for row in rows if isinstance(row, dict)}:
            raise unsealed_source_refusal(source)

    def _mint(self, source: str, project: str) -> WorkstationLease:
        self._require_sealed(source)
        started = time.monotonic()
        reply = self._client.post(
            self._url(""),
            json={
                "project": project,
                "sources": [source],
                "default_source": source,
                "ttl_seconds": LEASE_TTL_SECONDS,
            },
        )
        return self._lease_from(reply, started + LEASE_TTL_SECONDS)

    def _lease_from(self, reply: Any, expires_at: float) -> WorkstationLease:
        data = reply if isinstance(reply, dict) else {}
        lease_id, token, relay_path = (
            str(data.get(name) or "") for name in ("lease_id", "token", "relay_path")
        )
        if not (lease_id and token and relay_path.startswith("/")):
            raise R4Error(
                "The platform's workstation-lease reply lacks its lease id, token or "
                f"relay path.{_NO_FALLBACK}"
            )
        gateway = str(getattr(self._client.config, "gateway_url", "") or "").rstrip("/")
        return WorkstationLease(lease_id, token, f"{gateway}{relay_path.rstrip('/')}", expires_at)

    def revoke_all(self) -> None:
        """Revoke every cached lease (best effort; each expires on its own)."""
        with self._lock:
            leases = list(self._leases.values())
            self._leases.clear()
        for lease in leases:
            try:
                self._client.delete(self._url(f"/{lease.lease_id}"), timeout=5)
            except Exception as exc:  # noqa: BLE001 — revocation must never fail a caller
                logger.debug("workstation lease %s not revoked: %s", lease.lease_id, exc)

    def _register_exit_revoke(self) -> None:
        if self._exit_hook:
            return
        self._exit_hook = True
        atexit.register(_revoke_at_exit, weakref.ref(self))


def _revoke_at_exit(ref: "weakref.ReferenceType[WorkstationLeases]") -> None:
    leases: Optional[WorkstationLeases] = ref()
    if leases is not None:
        leases.revoke_all()
