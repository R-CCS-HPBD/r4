"""Work-level scope tokens on the client (ADR-108 D-3 W2b, D-7 W4).

UMRS issues a token for a work level (a loop, a teamup run) on the caller's
verified identity (``POST /gw/scopes``). The client keeps it opaque: inside
:func:`acting_in_scope` every platform request carries it as ``X-R4-Scope``,
so UMRS checks the level's grants and stamps its path on what it writes.
Stopping the level revokes it and everything beneath it (``revoke``).

W4 (S-W4a): a local loop and a teamup run open their level with
:class:`LevelScopes` at start. The grants are fixed then (D-7): a level
declares them, or inherits its parent level's; a top level that declares
none gets none, so its writes are refused by name (``scopes.grant_missing``).
A level started inside another level is that level's child (beneath its
path, never wider). A session without a platform (:func:`level_scopes_for`
is None) starts levels without tokens, as before. A request outside any
scope is unchanged.
"""

from __future__ import annotations

import contextlib
import contextvars
import logging
import os
import re
from dataclasses import dataclass
from typing import Any, Dict, Iterable, Iterator, List, Optional

from .errors import R4Error

logger = logging.getLogger(__name__)

HEADER = "X-R4-Scope"

# The server's grant vocabulary (umrs ``scopes/tokens.py``): checked here too,
# so a level asking for an unknown grant is refused by name before it starts.
PLAIN_GRANTS = frozenset({"ingest", "upload", "web"})
_WORKFLOW_GRANT = re.compile(r"^workflow:(\*|[A-Za-z0-9][A-Za-z0-9._-]{0,127})$")
_SEGMENT_CHARS = re.compile(r"[^A-Za-z0-9._-]+")
_SEGMENT_MAX = 64
_SCOPE_CODE = re.compile(r"\bscopes\.[a-z_]+\b")


@dataclass(frozen=True)
class LevelScope:
    """One level's scope: its path, its opaque token and its grants."""

    path: str
    token: str
    grants: tuple[str, ...] = ()


_CURRENT: contextvars.ContextVar[Optional[LevelScope]] = contextvars.ContextVar(
    "r4_scope", default=None
)


class LevelScopeError(R4Error):
    """A level's scope could not be opened; ``code`` names why (the
    server's ``scopes.*`` code when it gave one)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}", {"code": code})
        self.code = code


def current_scope() -> Optional[LevelScope]:
    """The level the requests in this context act in (None = none)."""
    return _CURRENT.get()


def current_scope_token() -> str:
    """The scope token the requests in this context carry ("" = none)."""
    level = _CURRENT.get()
    return level.token if level is not None else ""


@contextlib.contextmanager
def acting_in_scope(
    token: "str | LevelScope | None", *, path: str = "", grants: Iterable[str] = ()
) -> Iterator[None]:
    """Make every platform request inside carry the level's token.

    ``token`` is a :class:`LevelScope` or a bare token; empty or None means
    no scope, so a caller without a level can use it unconditionally.
    """
    reset = _CURRENT.set(_as_level(token, path, grants))
    try:
        yield
    finally:
        _CURRENT.reset(reset)


def adopt(level: Optional[LevelScope]) -> None:
    """Act in ``level`` for the rest of this context (a task's own copy:
    an asyncio task or a thread started with its own context)."""
    _CURRENT.set(level)


def _as_level(
    token: "str | LevelScope | None", path: str, grants: Iterable[str]
) -> Optional[LevelScope]:
    if isinstance(token, LevelScope):
        return token
    text = str(token or "").strip()
    return LevelScope(path=path, token=text, grants=tuple(grants)) if text else None


def scope_headers() -> Dict[str, str]:
    """``{X-R4-Scope: token}`` inside a scope, else ``{}``."""
    token = current_scope_token()
    return {HEADER: token} if token else {}


class ScopeClient:
    """``/gw/scopes``: issue and revoke work-level tokens."""

    def __init__(self, client: Any) -> None:
        self._client = client

    def issue(
        self,
        path: str,
        grants: List[str],
        *,
        parent_token: Optional[str] = None,
        ttl_seconds: Optional[int] = None,
        provenance: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """``{"token", "scope"}`` for a level at ``path`` (a child when a
        ``parent_token`` is given: beneath it, never wider)."""
        body: Dict[str, Any] = {"path": path, "grants": list(grants)}
        if parent_token:
            body["parent_token"] = parent_token
        if ttl_seconds:
            body["ttl_seconds"] = int(ttl_seconds)
        for key in ("repo", "branch", "commit"):
            if provenance and provenance.get(key):
                body[key] = provenance[key]
        reply: Dict[str, Any] = self._client.post(
            f"{self._client._api_prefix}/scopes", json=body, timeout=15
        )
        return reply

    def revoke(self, path: str) -> Dict[str, Any]:
        """Revoke ``path`` and every level beneath it."""
        reply: Dict[str, Any] = self._client.post(
            f"{self._client._api_prefix}/scopes/revoke", json={"path": path}, timeout=15
        )
        return reply

    def merge(self, token: str, *, include_beneath: bool = False) -> Dict[str, Any]:
        """Move what the token's level proposed to the level above (D-5)."""
        return self._decide("merge", token=token, include_beneath=include_beneath)

    def discard(self, token: str, reason: str) -> Dict[str, Any]:
        """Archive what the token's level and those beneath it proposed."""
        return self._decide("discard", token=token, reason=reason)

    def _decide(self, action: str, **body: Any) -> Dict[str, Any]:
        reply: Dict[str, Any] = self._client.post(
            f"{self._client._api_prefix}/scopes/{action}", json=body, timeout=30
        )
        return reply


# ── W4: levels open and close their scope ──────────────────────────────────


def check_grants(grants: Iterable[str]) -> tuple[str, ...]:
    """The grants, deduplicated; an unknown one is refused by name."""
    out: List[str] = []
    for grant in grants:
        text = str(grant).strip()
        if text not in PLAIN_GRANTS and not _WORKFLOW_GRANT.match(text):
            raise LevelScopeError("scopes.bad_request", f"unknown grant {text!r}")
        if text not in out:
            out.append(text)
    return tuple(out)


def start_grants(
    declared: Optional[Iterable[str]], parent: Optional[LevelScope]
) -> tuple[str, ...]:
    """A level's start-time grants (D-7): what it declares, else its
    parent level's, else none."""
    if declared is not None:
        return check_grants(declared)
    return parent.grants if parent is not None else ()


def level_segment(prefix: str, ident: str) -> str:
    """One path segment ``<prefix>-<ident>`` in the server's alphabet."""
    clean = _SEGMENT_CHARS.sub("-", str(ident or "")).strip("-.") or "x"
    return f"{prefix}-{clean}"[:_SEGMENT_MAX]


def child_path(parent: Optional[LevelScope], segment: str, root: str = "") -> str:
    """``segment`` beneath the parent level's path, else beneath ``root``."""
    base = parent.path if parent is not None else root
    return f"{base}/{segment}" if base else segment


def scope_error_code(exc: BaseException) -> str:
    """The ``scopes.*`` code a refused call carried (``scopes.unavailable``
    when it named none: the platform could not answer)."""
    details = getattr(exc, "details", None) or {}
    code = str(details.get("code") or "") if isinstance(details, dict) else ""
    if code.startswith("scopes."):
        return code
    found = _SCOPE_CODE.search(str(exc))
    return found.group(0) if found else "scopes.unavailable"


def server_url(client: Any) -> str:
    """The platform ``client`` talks to."""
    config = getattr(client, "config", None)
    return str(getattr(config, "gateway_url", None) or "").rstrip("/")


class LevelScopes:
    """Open and revoke level scopes through one platform client."""

    def __init__(self, client: Any) -> None:
        self._api = ScopeClient(client)
        self._project = str(getattr(getattr(client, "config", None), "project_id", None) or "")
        self._server = server_url(client)

    def worktree_root(self) -> str:
        """The scope of the r4 worktree this process works in, "" outside one:
        a level started there belongs to its branch (D-5)."""
        from .worktrees import WorkspaceError, knowledge_scope

        try:
            return knowledge_scope(os.getcwd())
        except (WorkspaceError, OSError) as exc:
            logger.debug("no worktree scope: %s", exc)
            return ""

    def open(
        self,
        path: str,
        grants: Iterable[str],
        *,
        parent: Optional[LevelScope] = None,
        provenance: Optional[Dict[str, Any]] = None,
    ) -> LevelScope:
        """The new level's scope; refused by name (``LevelScopeError``)."""
        wanted = check_grants(grants)
        try:
            reply = self._api.issue(
                path,
                list(wanted),
                parent_token=parent.token if parent is not None else None,
                provenance=provenance,
            )
        except Exception as exc:  # noqa: BLE001 — every failure is refused by name
            raise LevelScopeError(scope_error_code(exc), f"scope {path} not issued: {exc}") from exc
        level = _issued(path, reply or {}, wanted)
        self._record(path)
        return level

    def _record(self, path: str) -> None:
        """Note the level on the r4 worktree it is beneath. A level that no
        merge or discard of the worktree would find does not start."""
        if not path.startswith("wt-"):
            return
        from .worktrees import WorkspaceError, record_level

        try:
            record_level(os.getcwd(), path, self._project, self._server)
        except (WorkspaceError, OSError) as exc:
            raise LevelScopeError("worktree.not_recorded", f"scope {path}: {exc}") from exc

    def open_child(
        self, prefix: str, ident: str, declared: Optional[Iterable[str]]
    ) -> Optional[LevelScope]:
        """A level's scope beneath the level this context acts in (a teamup
        run inside a loop), or a top level that declared its grants; None
        for an undeclared top level, which stays unscoped. The caller acts
        in it with :meth:`adopt` (a plan engine holds no r4 import)."""
        parent = current_scope()
        if parent is None and declared is None:
            return None
        root = "" if parent is not None else self.worktree_root()
        path = child_path(parent, level_segment(prefix, ident), root)
        return self.open(path, start_grants(declared, parent), parent=parent)

    @staticmethod
    def adopt(level: Optional[LevelScope]) -> None:
        """:func:`adopt`, reachable through the broker."""
        adopt(level)

    def revoke(self, path: str) -> str:
        """Revoke ``path`` and its subtree; "" when done, else why not
        (never raises: a stop must not fail on its revocation)."""
        try:
            self._api.revoke(path)
        except Exception as exc:  # noqa: BLE001 — reported, never raised
            logger.warning("scope %s not revoked: %s", path, exc)
            return f"{scope_error_code(exc)}: {exc}"[:300]
        return ""


def _issued(path: str, reply: Dict[str, Any], wanted: tuple[str, ...]) -> LevelScope:
    """The level an issue reply describes; a reply without a token is refused."""
    token = str(reply.get("token") or "")
    if not token:
        raise LevelScopeError("scopes.invalid", f"scope {path}: the platform returned no token")
    held = (reply.get("scope") or {}).get("grants")
    return LevelScope(path=path, token=token, grants=tuple(held if held is not None else wanted))


def level_scopes_for(client: Any) -> Optional[LevelScopes]:
    """:class:`LevelScopes` when ``client`` talks to a platform, else None
    (no platform: levels start without tokens, DEC-108W4)."""
    if client is None or not callable(getattr(client, "post", None)):
        return None
    config = getattr(client, "config", None)
    if not getattr(config, "gateway_url", None):
        return None
    return LevelScopes(client) if platform_configured() else None


def platform_configured() -> bool:
    """A platform is configured: ``R4_GATEWAY_URL`` or a platform source."""
    if os.environ.get("R4_GATEWAY_URL"):
        return True
    try:
        from .source import resolve_active_platform_source

        source = resolve_active_platform_source()
    except Exception:  # noqa: BLE001 — an unreadable source store is no source
        return False
    return source is not None
