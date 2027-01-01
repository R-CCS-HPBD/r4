"""The site tokens of one login: kept with it, renewed in time (ADR-137 D-4).

A login at the login service is one entry in ``tokens.json``
(:class:`r4.auth.LoginGrant`). Each site it opens is a stored login of its own
beside it, under a profile, with a short token and the site's gateway as its
home. So every rule about where a stored login may go holds for a site token
too (:func:`r4.source_context.login_may_go`); this module only answers "the
stored token, or the one after it".

One request at a time asks for a new token, across threads and processes: the
others wait for it and use what it stored.
"""

from __future__ import annotations

import hashlib
import logging
import time
from typing import TYPE_CHECKING, Any, Optional

from .auth import LOCK_SEC, LoginGrant, TokenInfo, TokenStore, decode_jwt_claims
from .login_service import LoginRefused, is_site_token, next_step, site_token

if TYPE_CHECKING:
    from typing_extensions import TypeGuard

logger = logging.getLogger(__name__)

#: A token is renewed when this much of it is left, or a fifth if that is less.
RENEW_BEFORE_SEC = 300.0
#: :attr:`r4.auth.TokenInfo.is_expired` holds a token back this long before its end.
_EXPIRY_MARGIN_SEC = 60.0
#: A site that refuses a token this new refuses the next one too.
_NEW_SEC = 30.0
#: How long a request waits for another process that has the login while its own
#: token is still good.
_SHORT_WAIT_SEC = 2.0
#: After a refusal the service is not asked again for this long.
RETRY_SEC = 30.0
#: How far the clock may go back before the stored times count as wrong.
_CLOCK_SET_BACK_SEC = 60.0

#: (login, site) -> when it may be asked again, and what it said.
_refusals: dict[tuple[str, str], tuple[float, LoginRefused]] = {}


def pending(grant: LoginGrant, site: str) -> TokenInfo:
    """The entry of a site whose first token is still to come."""
    return TokenInfo("", expires_at=0.0, login_url=grant.url, site=site)


def _is_due(token: TokenInfo, refused: str) -> bool:
    now, came, ends = time.time(), token.received_at or 0.0, token.expires_at or 0.0
    if refused:
        return token.access_token == refused and abs(now - came) >= _NEW_SEC
    if now < came - _CLOCK_SET_BACK_SEC:
        return True
    margin = max(_EXPIRY_MARGIN_SEC, min(RENEW_BEFORE_SEC, (ends - came) / 5))
    return ends - now < margin and now - came > 5


def _wants_another(token: Optional[TokenInfo], refused: str) -> TypeGuard[TokenInfo]:
    if token is None or not token.site or not token.login_url:
        return False
    return _is_due(token, refused)


def fresh(profile: Any, token: Optional[TokenInfo], *, refused: str = "") -> Optional[TokenInfo]:
    """``token``, stored for ``profile``, or its successor when it is a site token
    that ends soon or that its site ``refused``. The caller still checks whether
    it has expired. Any other token is returned as it is."""
    store = TokenStore()
    if not _wants_another(token, refused) or store.grant(token.login_url) is None:
        return token
    still_good = not refused and not token.is_expired
    try:
        with store.login_lock(_SHORT_WAIT_SEC if still_good else LOCK_SEC):
            now = store.load(profile)
            if not _wants_another(now, refused):
                return now
            return _renewed(store, profile, now) or now
    except OSError as exc:  # LoginBusy too
        logger.warning("the site token was not renewed: %s", exc)
        return token


def _renewed(store: TokenStore, profile: str, token: TokenInfo) -> Optional[TokenInfo]:
    grant, site = store.grant(token.login_url), str(token.site)
    if grant is None or _asked_lately(grant, site):
        return None
    try:
        renewed = site_token(grant, site)
    except LoginRefused as exc:
        _refusals[_key(grant, site)] = (time.monotonic() + (exc.retry_after or RETRY_SEC), exc)
        if exc.ended:
            store.drop_grant(grant)
        return None
    _refusals.pop(_key(grant, site), None)
    _note_lost_admin(token, renewed)
    return renewed if store.renew(grant, profile, renewed) else store.load(profile)


def _key(grant: LoginGrant, site: str) -> tuple[str, str]:
    return hashlib.sha256(grant.grant.encode()).hexdigest(), site


def _asked_lately(grant: LoginGrant, site: str) -> bool:
    until, _refusal = _refusals.get(_key(grant, site), (0.0, None))
    return time.monotonic() < until


def is_admin(token: TokenInfo) -> bool:
    roles = (decode_jwt_claims(token.access_token) or {}).get("roles")
    return isinstance(roles, list) and "admin" in roles


def _note_lost_admin(before: TokenInfo, after: TokenInfo) -> None:
    if is_admin(before) and not is_admin(after):
        logger.warning(
            "Your administrator rights at %s have ended for this login; you go on as an "
            "ordinary user. To have them again, log in again: r4 auth login",
            after.site,
        )


# ── what a person sees ───────────────────────────────────────────────────────


def login_command(profile: Any) -> str:
    """How to log in again to the site login ``profile``."""
    from .config import ProfileConfigStore

    home = ProfileConfigStore().load(profile).get("login_gateway_url")
    return f"r4 auth login --gateway-url {home}" if home else "r4 auth login"


def grant_of(profile: Any) -> Optional[LoginGrant]:
    """The login that the site login ``profile`` belongs to, while it is stored."""
    token = TokenStore().load(profile) if profile else None
    return TokenStore().grant(token.login_url) if token is not None and token.login_url else None


def grant_behind(name: str) -> Optional[LoginGrant]:
    """The stored login that serves the source or profile ``name``: that of its
    site token, else the one at the origin of its gateway, or at the host ``name``.
    So a site that has no token now, or lost it, still leads to the login."""
    from .config import ProfileConfigStore
    from .source import get_source_store
    from .source_context import same_origin, url_host

    row, stored = get_source_store().get(name), ProfileConfigStore().load(name)
    homes = (getattr(row, "url", None), stored.get("login_gateway_url"), stored.get("gateway_url"))
    near = (
        grant
        for grant in TokenStore().grants()
        if url_host(grant.url) == name or any(same_origin(home, grant.url) for home in homes)
    )
    return grant_of(getattr(row, "login_profile", None) or name) or next(near, None)


def login_user(profile: Any) -> Optional[str]:
    """The user of the site login ``profile``, whether or not a token is there."""
    grant = grant_of(profile)
    return grant.username if grant is not None else None


def why_no_token(profile: Any) -> Optional[str]:
    """Why the site login ``profile`` gives no token now, with the next command;
    None when it is no site login or nothing is wrong with it."""
    token = TokenStore().load(profile) if profile else None
    if token is None or not token.site:
        return None
    grant, command = TokenStore().grant(token.login_url), login_command(profile)
    if grant is None:
        return next_step(LoginRefused("login.grant_unknown", ""), command)
    refusal = _refusals.get(_key(grant, token.site))
    return next_step(refusal[1], command) if refusal else None


__all__ = [
    "fresh",
    "grant_behind",
    "grant_of",
    "is_admin",
    "is_site_token",
    "login_command",
    "login_user",
    "pending",
    "why_no_token",
]
