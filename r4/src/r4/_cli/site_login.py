"""One login for every site of a UMRS institution (ADR-137 D-4).

``r4 auth login`` comes here when the server names a login service
(:func:`r4.login_service.discover`). The login gives one grant; each site it
opens gets a row in the source list, a login of its own and a short token.
"""

from __future__ import annotations

import os
import sys
import time
from argparse import Namespace
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Optional

from ..login_service import ENABLED, LoginRefused, Site, account_step, login_step, next_step, sites

if TYPE_CHECKING:
    from ..auth import LoginGrant, TokenInfo, TokenStore
    from ..security_key import SecurityKey
    from ..source import Source


# ── the login ────────────────────────────────────────────────────────────────


def offer_login(args: Namespace) -> None:
    """Note the login service of the gateway this login is for in ``args``. A
    login that brings its key, or names its own provider, does not need one."""
    from ..login_service import discover
    from .login import _login_home

    args.login_service = None
    if getattr(args, "api_key", None) or _own_provider(args):
        return
    if not (getattr(args, "oidc", False) or sys.stdin.isatty()):
        return
    gateway = _login_home(args) or getattr(args, "gateway_url", None)
    args.login_service = discover(gateway) if gateway else None
    args.login_service_gateway = gateway


def _own_provider(args: Namespace) -> bool:
    return bool(getattr(args, "oidc_issuer", None) or getattr(args, "oidc_client_id", None))


def log_in_once(args: Namespace) -> Optional[bool]:
    """Log in at the login service and record every site; ``args`` then names the
    login of the site it was for. None = the server names no login service."""
    from .login_key import key_flag, no_service_for_key, path_argument

    url = getattr(args, "login_service", None)
    if not url:
        return no_service_for_key(args)
    command = f"r4 auth login --gateway-url {args.login_service_gateway}{key_flag(args)}"
    try:
        grant = _new_grant(url, args)
        recorded = _record_or_end(grant, args)
    except LoginRefused as exc:
        step = login_step(exc, command, path_argument(getattr(args, "login_key", None)))
        print(f"✗ Login failed: {exc}\n  {step}", file=sys.stderr)
        return False
    until = time.strftime("%Y-%m-%d %H:%M", time.localtime(grant.expires_at))
    print(f"✓ Logged in as {grant.username}, for every site, until {until}")
    recorded.show()
    return _go_on_with(args, recorded)


def _record_or_end(grant: LoginGrant, args: Namespace) -> Recorded:
    """Record the new ``grant``. When that fails it is ended again: nothing here
    would know it, and what was stored before is still there."""
    from ..login_service import logout

    profile = args.profile if getattr(args, "profile_explicit", False) else None
    try:
        return record_sites(grant, gateway=args.login_service_gateway, profile=profile)
    except LoginRefused:
        _quietly(logout, grant)
        raise


def _go_on_with(args: Namespace, recorded: Recorded) -> bool:
    chosen = recorded.chosen(args.login_service_gateway)
    if not recorded.has_gateway:
        _say_not_served(args.login_service_gateway)
    if chosen is None and recorded.kept:
        args.login_kept_key = recorded.kept_here
        print(f"  The login is stored. To go on with that key: r4 source use {recorded.kept[0]}")
        return False
    if chosen is None:
        print("✗ No site gave this login a token.", file=sys.stderr)
        return False
    profile, site = chosen
    _say_other_site(args.login_service_gateway, site)
    args.profile, args.gateway_url, args.login_gateway = profile, site.url, site.url
    args._home = site.url
    args.oidc, args.prior_credentials = True, ()
    return True


def _say_not_served(gateway: str) -> None:
    print(
        f"⚠ The login service does not serve {gateway}. To log in there: "
        f"r4 auth login --gateway-url {gateway} --api-key-stdin, or with --oidc-issuer and "
        "--oidc-client-id",
        file=sys.stderr,
    )


def _say_other_site(gateway: str, site: Site) -> None:
    from ..source_context import same_deployment

    if not same_deployment(site.url, gateway):
        print(f"⚠ No new token for {gateway}; going on with {site.url}", file=sys.stderr)


def _new_grant(url: str, args: Namespace) -> LoginGrant:
    """A login with the token an older login left, when the service takes one,
    else in the browser."""
    from ..login_service import login_methods

    if getattr(args, "login_key", None) is not None:
        return _by_security_key(url, args.login_key)
    methods = login_methods(url)
    old = _older_token(args) if "old_token" in methods else None
    if old:
        grant = _by_older_token(url, old, browser="provider" in methods)
        if grant is not None:
            return grant
    if "provider" not in methods and "security_key" in methods:
        raise LoginRefused("login.key_only", "This login service takes security keys only")
    if "provider" not in methods:
        raise LoginRefused(
            "login.method_off",
            "This login service takes a platform token only. Save one with "
            "`r4 auth login --api-key-stdin`, then run `r4 auth login` again",
        )
    return _in_browser(url, args.timeout)


def _by_security_key(url: str, key: SecurityKey) -> LoginGrant:
    from ..login_service import key_login
    from ..security_key import SecurityKeyError

    try:
        return key_login(url, key.sign)
    except SecurityKeyError as exc:
        raise LoginRefused("login.not_signed", str(exc)) from None


def _older_token(args: Namespace) -> Optional[str]:
    """The platform token an earlier login stored for this very gateway."""
    from ..auth import AuthManager, decode_jwt_claims
    from ..login_service import is_site_token
    from ..source_context import proven_login_home, same_deployment

    gateway = args.login_service_gateway
    row = _platform_row_at(gateway)
    stored = AuthManager(profile=args.profile).stored_api_key()
    if stored and not same_deployment(_home(args.profile, stored, proven_login_home), gateway):
        stored = ""
    for key in (getattr(row, "api_key", None), stored):
        if key and decode_jwt_claims(key) and not is_site_token(key):
            return str(key)
    return None


def _home(profile: str, key: str, home_of: Any) -> Optional[str]:
    from ..config import ProfileConfigStore

    found = home_of(ProfileConfigStore().load(profile), key)
    return str(found) if found else None


def _by_older_token(url: str, token: str, *, browser: bool) -> Optional[LoginGrant]:
    """None = the service refused it, and a login in the ``browser`` can help."""
    from ..login_service import use_old_token

    try:
        grant = use_old_token(url, token)
    except LoginRefused as exc:
        if not (browser and exc.cured_by_browser):
            raise
        print(f"  Your earlier login is not taken over ({exc}). Log in in the browser.")
        return None
    print("  Your earlier login was taken over; no new login is needed.")
    return grant


def _in_browser(url: str, timeout: int) -> LoginGrant:
    from .. import oidc
    from ..login_service import OTHER_SERVICE, complete, start
    from ..sites import safe_text

    begun = start(url)
    port = int(os.environ.get("R4_OIDC_CALLBACK_PORT", str(oidc.DEFAULT_CALLBACK_PORT)))
    print("Opening the browser for the login. If none opens, open this address on this computer:")
    print(f"  {begun['authorize_url']}")
    page = begun["authorize_url"]
    answer, error = oidc.await_callback(port, begun["state"], page, timeout, login_service=url)
    if error:
        other = error.error == oidc.OTHER_SERVICE
        code = OTHER_SERVICE if other else "login.provider_refused"
        raise LoginRefused(code, safe_text(error.error_description))
    return complete(url, begun["login"], begun["state"], answer["code"])


# ── the sites of a login ─────────────────────────────────────────────────────


@dataclass
class Recorded:
    """What :func:`record_sites` stored: the login of each site that is open."""

    logins: dict[str, Site] = field(default_factory=dict)
    tokens: dict[str, TokenInfo] = field(default_factory=dict, repr=False)
    #: What happened at each site, by its name.
    lines: dict[str, str] = field(default_factory=dict)
    #: The logins that got a new token now.
    renewed: set[str] = field(default_factory=set)
    #: The rows that keep a key stored while the login waited for its token.
    kept: list[str] = field(default_factory=list)
    #: Whether one of them is the site that the login was asked for.
    kept_here: bool = False
    #: The names, of rows and logins, of every site, and of those that can go on:
    #: with a new token, or a key of the person's own.
    names: set[str] = field(default_factory=set)
    served: set[str] = field(default_factory=set)
    #: Whether the gateway that the login was asked for is one of the sites.
    has_gateway: bool = False

    def show(self) -> None:
        for line in self.lines.values():
            print(f"  {line}")

    def serves(self, name: str) -> bool:
        """Whether the site ``name`` can go on; a name of no site asks for any."""
        return name in self.served if name in self.names else bool(self.renewed)

    def chosen(self, gateway: Any) -> Optional[tuple[str, Site]]:
        """The site at ``gateway``, else the first one with a token."""
        from ..source_context import same_deployment

        usable = [item for item in self.logins.items() if item[0] in self.renewed]
        here = [item for item in usable if same_deployment(item[1].url, gateway)]
        return next(iter(here or usable), None)


def record_sites(
    grant: LoginGrant,
    *,
    gateway: Any = None,
    profile: Optional[str] = None,
    renewing: bool = False,
) -> Recorded:
    """Store ``grant`` and its sites: a row for each, and a login with a token
    where the account is enabled. The site at ``gateway`` is stored under
    ``profile`` when that is given. The login it replaces is ended. ``renewing``:
    ``grant`` is the stored one, and nothing is written once it is not."""
    from ..auth import LoginBusy, TokenStore
    from ..login_service import logout

    store = TokenStore()
    try:
        with store.login_lock():
            recorded, replaced = _record(store, grant, _Asked(gateway, profile, renewing))
    except LoginBusy as exc:
        raise LoginRefused("login.busy", f"{exc}; nothing was changed") from None
    for old in replaced:
        _quietly(logout, old)
    for name in recorded.renewed:
        _learn_endpoint(recorded.logins[name], recorded.tokens[name].access_token)
    return recorded


@dataclass(frozen=True)
class _Asked:
    """The gateway and the profile that a login was asked for."""

    gateway: Any
    profile: Optional[str]
    renewing: bool

    def is_here(self, site: Site) -> bool:
        from ..source_context import same_deployment

        return bool(self.gateway) and same_deployment(site.url, self.gateway)


def _record(
    store: TokenStore, grant: LoginGrant, asked: _Asked
) -> tuple[Recorded, list[LoginGrant]]:
    """Ask first, then store the login at one stroke, then change the rows."""
    from .logout import _forget_ended_logins

    if asked.renewing and store.grant(grant.url) != grant:
        raise _changed_meanwhile()
    before = store.site_logins(grant.url)
    visits = [_Visit(grant, site, asked, before) for site in sites(grant)]
    recorded = Recorded(has_gateway=any(visit.here for visit in visits))
    for visit in visits:
        visit.ask(recorded)
    replaced = store.save_grant(grant, recorded.tokens, renewing=asked.renewing)
    if replaced is None:
        raise _changed_meanwhile()
    for visit in visits:
        visit.write_row(recorded)
    _forget_ended_logins()
    return recorded, replaced


def _changed_meanwhile() -> LoginRefused:
    message = "The login was ended or replaced meanwhile; nothing was changed"
    return LoginRefused("login.changed", message)


class _Visit:
    """One site of a login: the token it gets, and then its row."""

    def __init__(
        self, grant: LoginGrant, site: Site, asked: _Asked, before: dict[str, TokenInfo]
    ) -> None:
        self.grant, self.site = grant, site
        self.row = _row_for(site)
        self.here = asked.is_here(site)
        known = next((name for name, token in before.items() if token.site == site.name), None)
        self.name = (asked.profile if self.here else None) or known or self.row.name
        self.stored = before.get(self.name)
        #: A key the person stored for this site. Only a login that names the
        #: site replaces it, and only when a token has come.
        self.keys = _keys_of(self.row, self.name)
        self.opens = False

    def ask(self, recorded: Recorded) -> None:
        recorded.names |= {self.name, self.row.name}
        if self.site.account != ENABLED:
            step = account_step(self.site.account) or f"account {self.site.account}"
            recorded.lines[self.site.name] = f"- {self.site.name}: {step}"
        elif self.keys and not self.here:
            self._keep_key(recorded)
        else:
            self._ask_token(recorded)

    def _keep_key(self, recorded: Recorded) -> None:
        recorded.lines[self.site.name] = (
            f"- {self.site.name}: source '{self.row.name}' keeps the key you gave it. To use "
            f"this login there instead: r4 auth login --gateway-url {self.site.url}"
        )
        recorded.served |= {self.name, self.row.name}
        if self.stored is not None:
            recorded.tokens[self.name] = self.stored

    def _ask_token(self, recorded: Recorded) -> None:
        from ..login_service import site_token

        try:
            token = site_token(self.grant, self.site.name)
        except LoginRefused as exc:
            self._go_on_without(exc, recorded)
            return
        replaces = "; it replaces the key you gave it" if self.keys else ""
        recorded.lines[self.site.name] = f"✓ {self.site.name}: {self.site.url}{replaces}"
        recorded.renewed.add(self.name)
        recorded.served |= {self.name, self.row.name}
        self._open(token, recorded)

    def _go_on_without(self, refused: LoginRefused, recorded: Recorded) -> None:
        """No token now: what works stays, else the first request asks again."""
        from ..site_tokens import pending

        step = next_step(refused, "r4 auth login")
        recorded.lines[self.site.name] = f"⚠ {self.site.name}: {step}"
        if self.keys:
            if self.stored is not None:
                recorded.tokens[self.name] = self.stored
            return
        self._open(self._still_good() or pending(self.grant, self.site.name), recorded)

    def _still_good(self) -> Optional[TokenInfo]:
        """The stored token of this very user, bound to the login that follows."""
        from ..source_context import identity_of

        token = self.stored
        if token is None or token.is_expired:
            return None
        if identity_of(token.access_token) != self.grant.username:
            return None
        return replace(token, login_url=self.grant.url)

    def _open(self, token: TokenInfo, recorded: Recorded) -> None:
        self.opens = True
        recorded.tokens[self.name] = token
        recorded.logins[self.name] = self.site

    def write_row(self, recorded: Recorded) -> None:
        """Change the row as it is now: the service took its time to answer, and a
        login with a key of the person's own does not wait for this one."""
        from ..source import get_source_store

        row = _row_for(self.site)
        row.account_state = self.site.account
        if self.opens and not _keys_of(row, self.name) - self.keys:
            _record_open(row, self.site, self.name, self.grant)
            return
        if self.opens:
            recorded.renewed.discard(self.name)
            recorded.kept.append(row.name)
            recorded.kept_here = recorded.kept_here or self.here
            recorded.lines[self.site.name] = (
                f"- {self.site.name}: source '{row.name}' keeps the key that was stored meanwhile"
            )
        if self.site.account != ENABLED:
            row.login_profile = None
        get_source_store().add(row)


def _quietly(end: Any, grant: LoginGrant) -> bool:
    try:
        end(grant)
    except LoginRefused:
        return False
    return True


def _platform_row_at(url: Any) -> Optional[Source]:
    from ..source import get_platform_sources
    from ..source_context import same_deployment

    return next((row for row in get_platform_sources() if same_deployment(row.url, url)), None)


def _row_for(site: Site) -> Source:
    """The row of this site's gateway, else a new one under a free name."""
    from ..source import Source

    row = _platform_row_at(site.url)
    if row is not None:
        return row
    return Source(_free_name(site), "platform", site.url, description=site.label)


def _free_name(site: Site) -> str:
    """The site's name; with a number when a source, or a login made for another
    gateway, has it already."""
    from itertools import count

    names = (site.name if n == 1 else f"{site.name}-{n}" for n in count(1))
    return next(name for name in names if not _is_taken(name, site.url))


def _is_taken(name: str, url: str) -> bool:
    from ..config import ProfileConfigStore
    from ..source import get_source_store, is_reserved_source_name
    from ..source_context import same_deployment

    if is_reserved_source_name(name) or get_source_store().get(name) is not None:
        return True
    home = ProfileConfigStore().load(name).get("login_gateway_url")
    return bool(home) and not same_deployment(home, url)


def _keys_of(row: Source, name: str) -> set[str]:
    """The keys the person stored for this site: in its row and in its login."""
    return {key for key in (row.api_key, _stored_key(name)) if key}


def _stored_key(name: str) -> str:
    from ..auth import AuthManager

    return AuthManager(profile=name).stored_api_key()


def _record_open(row: Source, site: Site, name: str, grant: LoginGrant) -> None:
    from ..config import ProfileConfigStore
    from ..source import get_source_store, sync_umrs_connection_profile

    row.account_state, row.login_profile, row.api_key = site.account, name, None
    get_source_store().add(row)
    ProfileConfigStore().save(
        name,
        gateway_url=site.url,
        login_gateway_url=site.url,
        umrs_username=grant.username,
        api_key=None,
    )
    sync_umrs_connection_profile(row, username=grant.username)


def _learn_endpoint(site: Site, token: str) -> None:
    from .login import _autodiscover_zmq_ports

    row = _platform_row_at(site.url)
    if row is not None:
        _autodiscover_zmq_ports(row.name, site.url, token)


# ── later ────────────────────────────────────────────────────────────────────


def refresh_sites(name: str) -> Optional[int]:
    """``r4 auth refresh`` for the source or profile ``name``: read the sites and
    accounts of its login again and take new tokens. None = it has no such login."""
    from ..site_tokens import grant_behind, login_command, why_no_token

    grant = grant_behind(name)
    if grant is None:
        why = why_no_token(name)
        if why:
            print(f"✗ {why}", file=sys.stderr)
        return 1 if why else None
    try:
        recorded = record_sites(grant, renewing=True)
    except LoginRefused as exc:
        print(f"✗ {next_step(exc, login_command(name))}", file=sys.stderr)
        return 1
    if recorded.renewed:
        until = time.strftime("%Y-%m-%d %H:%M", time.localtime(grant.expires_at))
        print(f"✓ New site tokens for {grant.username}; the login ends {until}")
    recorded.show()
    return 0 if recorded.serves(name) else 1


@contextmanager
def ending_login(name: str) -> Iterator[Optional[list[str]]]:
    """End the login that serves the source or profile ``name`` at its service and
    forget it; the body gets its site logins, to clear their local copies, and no
    other r4 process stores a login meanwhile. None = no login serves ``name``,
    or ``name`` has a key of somebody else, which is what is logged out then."""
    from ..auth import TokenStore
    from ..login_service import logout
    from ..site_tokens import grant_behind

    if grant_behind(name) is None:
        yield _left_tokens(name)
        return
    with _lock_or_go_on(TokenStore()):
        grant = grant_behind(name)
        if grant is None or _has_key_of_another(name, grant):
            yield _left_tokens(name)
            return
        _report_end(_quietly(logout, grant), grant)
        TokenStore().drop_grant(grant)
        yield list(TokenStore().site_logins(grant.url))


@contextmanager
def _lock_or_go_on(store: TokenStore) -> Iterator[None]:
    """The lock of the login; a logout does not wait for ever for a stopped one."""
    from ..auth import LoginBusy

    with ExitStack() as held:
        try:
            held.enter_context(store.login_lock())
        except LoginBusy as exc:
            print(f"⚠ {exc}; logging out all the same", file=sys.stderr)
        yield


def _left_tokens(name: str) -> Optional[list[str]]:
    """The site logins left of a login that has ended already; None = none."""
    from ..auth import TokenStore

    token = TokenStore().load(name)
    if token is None or not token.login_url or TokenStore().grant(token.login_url):
        return None
    return list(TokenStore().site_logins(token.login_url))


def _has_key_of_another(name: str, grant: LoginGrant) -> bool:
    from ..source import get_source_store
    from ..source_context import identity_of

    row = get_source_store().get(name)
    key = getattr(row, "api_key", None) or _stored_key(name)
    return bool(key) and identity_of(key) != grant.username


def _report_end(ended: bool, grant: LoginGrant) -> None:
    if ended:
        print("✓ Login ended at the login service, for every site")
        return
    until = time.strftime("%Y-%m-%d %H:%M", time.localtime(grant.expires_at))
    print(
        "⚠ The login service could not be asked. The login is deleted on this computer "
        f"and ends there by itself on {until}. To end it now, ask an administrator.",
        file=sys.stderr,
    )
