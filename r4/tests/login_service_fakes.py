"""An institution for the login tests: one origin with a login service and two sites.

The login service is the real one (``umrs.issuer``) where that package has it,
else :class:`FakeIssuer`; the same tests run over both, so the fake cannot
drift from it. The sites answer like a gateway: 401 for any credential that is
not a live token of that very site. Every request is kept, to see what went
where.
"""

from __future__ import annotations

import base64
import json
import random
import secrets
import socket
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field, replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import pytest

SITES = ("site-a", "site-b")
OLD_SECRET = "older-platform-tokens-of-the-tests-only"
ISSUER = "https://login.example.org/umrs"


class Clock:
    def __init__(self) -> None:
        self.ahead = 0.0

    def __call__(self) -> float:
        return time.time() + self.ahead


def _b64(value: Any) -> str:
    raw = json.dumps(value).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def unsigned(claims: dict[str, Any], **header: Any) -> str:
    """A token with these claims; nobody here checks a signature."""
    return ".".join((_b64({"alg": "HS256", **header}), _b64(claims), "c2ln"))


def claims_of(token: str, part: int = 1) -> dict[str, Any]:
    text = token.split(".")[part]
    return json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)))


def old_token(user: str, gateway: str, **claims: Any) -> str:
    """A platform token from before the login service, signed as the server did."""
    now = int(time.time())
    body = {"sub": user, "gateway_url": gateway, "iat": now, "exp": now + 86400, **claims}
    try:
        import jwt
    except ImportError:
        return unsigned(body)
    return jwt.encode(body, OLD_SECRET, algorithm="HS256")


@dataclass(frozen=True)
class Account:
    site: str
    username: str
    role: str = "user"
    disabled: bool = False
    subject: str = "alice"


class Refused(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status, self.code = status, code


@dataclass
class FakeIssuer:
    """The contract of ``umrs.issuer.app``, as far as a client sees it."""

    accounts: dict[tuple[str, str], Account]
    clock: Clock
    callback: str
    methods: tuple[str, ...]
    admins_prove: bool = False
    who: str = "alice"
    second_factor: bool = False
    #: Where the service is; the provider sends its answers there and nowhere else.
    address: str = ""
    grants: dict[str, SimpleNamespace] = field(default_factory=dict)
    logins: dict[str, str] = field(default_factory=dict)
    used: set[str] = field(default_factory=set)

    def answer(self, method: str, route: str, query: str, body: Any) -> tuple[int, dict, Any]:
        try:
            if method == "GET":
                return self._get(route, query)
            handler = getattr(self, "_" + route.replace("-", "_"))
            return 200, {}, handler(**body)
        except Refused as exc:
            code = f"login.{exc.code}"
            return exc.status, {"x-platform-error-code": code}, {"error_id": code, "message": "No"}

    def _get(self, route: str, query: str) -> tuple[int, dict, Any]:
        if route == "info":
            return 200, {}, {"issuer": ISSUER, "login_methods": list(self.methods)}
        assert route == "callback"
        named = f"{query}&{urlencode({'iss': self.address})}"
        return 303, {"location": f"{self.callback}?{named}"}, None

    def _start(self) -> dict[str, Any]:
        login, state = secrets.token_urlsafe(8), secrets.token_urlsafe(8)
        self.logins[login] = state
        asked = urlencode({"redirect_uri": f"{self.address}/callback", "state": state})
        url = f"https://idp.example.org/authorize?{asked}"
        return {"login": login, "state": state, "authorize_url": url, "expires_in": 600}

    def _complete(self, login: str, state: str, code: str) -> dict[str, Any]:
        if self.logins.pop(login, None) != state or not code:
            raise Refused(401, "not_started")
        return self._grant(self.who, 7 * 86400, self.second_factor)

    def _old_token(self, token: str) -> dict[str, Any]:
        if "old_token" not in self.methods:
            raise Refused(403, "method_off")
        claims = claims_of(token)
        if claims["exp"] <= self.clock():
            raise Refused(401, "old_token_refused")
        if token in self.used:
            raise Refused(409, "old_token_used")
        answer = self._grant(claims["sub"], claims["exp"] - self.clock(), False)
        self.used.add(token)
        return answer

    def _grant(self, user: str, lasts: float, second_factor: bool) -> dict[str, Any]:
        mine = [a for a in self.accounts.values() if a.username == user and not a.disabled]
        if not mine:
            raise Refused(403, "identity_unknown")
        if any(a.role == "admin" for a in mine) and self.admins_prove and not second_factor:
            raise Refused(403, "second_factor_required")
        grant, now = "umrs-grant-" + secrets.token_urlsafe(8), self.clock()
        self.grants[grant] = SimpleNamespace(user=user, ends=now + lasts, live=True, began=now)
        ends = int(now + lasts)
        return {"grant": grant, "username": user, "second_factor": False, "expires_at": ends}

    def _live(self, grant: str) -> SimpleNamespace:
        found = self.grants.get(grant)
        if found is None:
            raise Refused(401, "grant_unknown")
        if not found.live:
            raise Refused(401, "grant_revoked")
        if found.ends <= self.clock():
            raise Refused(401, "grant_expired")
        return found

    def _state(self, site: str, user: str) -> str:
        account = self.accounts.get((site, user))
        if account is None:
            return "absent"
        if not account.subject:
            return "not_linked"
        return "disabled" if account.disabled else "enabled"

    def _sites(self, grant: str) -> dict[str, Any]:
        user = self._live(grant).user
        rows = [
            {"name": s, "label": s.upper(), "path": f"/{s}", "account": self._state(s, user)}
            for s in SITES
        ]
        return {"sites": rows}

    def _site_token(self, grant: str, site: str) -> dict[str, Any]:
        found, now = self._live(grant), self.clock()
        state = self._state(site, found.user)
        words = {"absent": "account_absent", "disabled": "account_disabled"}
        if state != "enabled":
            raise Refused(403, words.get(state, "identity_ambiguous"))
        admin_left = found.began + 8 * 3600 - now
        admin = self.accounts[(site, found.user)].role == "admin" and admin_left >= 60
        ends = min(now + 3600, found.ends, now + admin_left if admin else now + 3600)
        claims = {
            "iss": ISSUER,
            "aud": site,
            "sub": found.user,
            "iat": int(now),
            "exp": int(ends),
            "jti": secrets.token_hex(8),
            "roles": ["admin" if admin else "user"],
        }
        token = unsigned(claims, alg="EdDSA", typ="umrs-site+jwt", kid=site)
        rest = {"site": site, "username": found.user, "roles": claims["roles"]}
        return {"token": token, "expires_at": claims["exp"], **rest}

    def _logout(self, grant: str) -> dict[str, Any]:
        found = self.grants.get(grant)
        ended = found is not None and found.live
        if ended:
            found.live = False
        return {"ended": ended}

    def end_all(self) -> None:
        for grant in self.grants.values():
            grant.live = False


# ── the real one ─────────────────────────────────────────────────────────────


class _MemoryStore:
    """What ``umrs.issuer.store.IssuerStore`` keeps in Postgres."""

    def __init__(self, accounts: dict[tuple[str, str], Account]) -> None:
        self._rows = accounts
        self.starts: dict[str, float] = {}
        self.grants: dict[str, Any] = {}
        self.used: set[str] = set()
        self.keys: dict[str, Any] = {}

    def _account(self, row: Account) -> Any:
        from umrs.issuer import store

        user = row.username
        mail, projects = f"{user}@example.org", ("p1",)
        return store.Account(row.site, user, mail, row.role, row.disabled, projects, row.subject)

    def accounts_of(self, username: str) -> dict[str, Any]:
        rows = [row for row in self._rows.values() if row.username == username]
        return {row.site: self._account(row) for row in rows}

    def accounts_named(self, identity: str) -> list[Any]:
        rows = [r for r in self._rows.values() if identity in (r.username, r.subject)]
        return [self._account(row) for row in rows]

    def add_start(self, nonce_hash: str, expires_at: float) -> None:
        self.starts[nonce_hash] = expires_at

    def take_start(self, nonce_hash: str, now: float) -> bool:
        return self.starts.pop(nonce_hash, now) > now

    def add_grant(self, key: str, grant: Any, now: float, used: Any = None, by: Any = None) -> bool:
        if used in self.used or not self._use_key(by, now):
            return False
        self.used |= {used} - {None}
        self.grants[key] = grant
        return True

    def grant(self, key: str) -> Any:
        return self.grants.get(key)

    def revoke(self, key: str, _reason: str, _now: float) -> int:
        if key not in self.grants or self.grants[key].revoked:
            return 0
        self.grants[key] = replace(self.grants[key], revoked=True)
        return 1

    # security keys

    def _use_key(self, used: Any, now: float) -> bool:
        if used is None:
            return True
        key = self.keys[used[0]]
        if used[1] <= key.counter:
            return False
        self.keys[used[0]] = replace(key, counter=used[1], last_used_at=now)
        return True

    def key(self, fingerprint: str) -> Any:
        return self.keys.get(fingerprint)

    def keys_of(self, username: str) -> list[Any]:
        return [key for key in self.keys.values() if key.username == username]

    def add_key(self, key: Any, most: int, now: float) -> str:
        if len(self.keys_of(key.username)) >= most:
            return "full"
        if key.fingerprint in self.keys:
            return "known"
        self.keys[key.fingerprint] = replace(key, added_at=now)
        return "added"

    def remove_keys(self, username: str, fingerprint: Any, reason: str, now: float) -> Any:
        if fingerprint not in {key.fingerprint for key in self.keys_of(username)}:
            return [], 0
        del self.keys[fingerprint]
        made = [k for k, grant in self.grants.items() if grant.method == "security_key"]
        return [fingerprint], sum(self.revoke(k, reason, now) for k in made)


class RealIssuer:
    """``umrs.issuer`` itself, with accounts in memory and a provider that
    believes every code."""

    def __init__(
        self,
        accounts: Any,
        clock: Clock,
        callback: str,
        methods: Any,
        admins_prove: bool,
        tmp: Any,
        address: str = ISSUER,
    ) -> None:
        pytest.importorskip("umrs.issuer.app", reason="this umrs has no login issuer")
        from starlette.testclient import TestClient
        from umrs.issuer import keys
        from umrs.issuer.app import create_app
        from umrs.issuer.config import CONFIG_ENV, IssuerConfig
        from umrs.issuer.service import Issuer

        sites = {}
        for name in SITES:
            keys.write_private_key(tmp / f"{name}.key", keys.new_key(name))
            key_file = str(tmp / f"{name}.key")
            sites[name] = {"key_file": key_file, "label": name.upper(), "path": f"/{name}"}
        idp = "https://idp.example.org"
        provider = {
            **{"issuer": idp, "client_id": "test", "authorize_url": f"{idp}/authorize"},
            **{"token_url": f"{idp}/token", "keys_url": f"{idp}/keys"},
            **{"redirect_uri": f"{ISSUER}/callback", "client_callback": callback},
        }
        document: dict[str, Any] = {"issuer": address, "sites": sites, "provider": provider}
        if "security_key" in methods:
            document["security_keys"] = "accept"
        if "old_token" in methods:
            document["old_tokens"] = "accept"
        if admins_prove:
            document["second_factor"] = {"admins": "enforce", "everyone": "off"}
            provider["accepted_acr"] = ["two-factors"]
        path = tmp / "issuer.json"
        path.write_text(json.dumps(document))
        path.chmod(0o600)
        config = IssuerConfig.from_env({CONFIG_ENV: str(path), "JWT_SECRET": OLD_SECRET})
        self.who, self._clock, self._store = "alice", clock, _MemoryStore(accounts)
        self.second_factor = False
        self._issuer = Issuer(config, self._store, self, clock)  # type: ignore[arg-type]
        app = create_app(self._issuer)
        self._http, self._one = TestClient(app, follow_redirects=False), Lock()

    @property
    def address(self) -> str:
        return str(self._issuer.config.provider.login_address)

    @address.setter
    def address(self, address: str) -> None:
        """Configure it for the address that this origin got."""
        config = self._issuer.config
        provider = replace(config.provider, redirect_uri=f"{address}/callback")
        self._issuer.config = replace(config, provider=provider)

    # The provider, as umrs.issuer.provider.Provider
    def authorize_url(self, login: Any) -> str:
        from umrs.issuer.provider import Provider

        settings = self._issuer.config.provider
        return Provider(settings, client=self._http).authorize_url(login)

    def id_token(self, _code: str, _login: Any) -> str:
        return "believed"

    def proven_login(self, _token: str, _login: Any, now: float) -> Any:
        return SimpleNamespace(subject=self.who, second_factor=self.second_factor, proven_at=now)

    def answer(self, method: str, route: str, query: str, body: Any) -> tuple[int, dict, Any]:
        with self._one:
            found = self._http.request(method, f"/{route}?{query}", json=body)
        answer = found.json() if found.content else None
        return found.status_code, dict(found.headers), answer

    def end_all(self) -> None:
        for key in self._store.grants:
            self._store.revoke(key, "administrator", 0.0)


Lock = threading.Lock


# ── the origin ───────────────────────────────────────────────────────────────


@dataclass
class Institution:
    """What the tests hold: the origin, the accounts and everything sent there."""

    url: str
    issuer: Any
    accounts: dict[tuple[str, str], Account]
    clock: Clock
    seen: list[SimpleNamespace] = field(default_factory=list)
    #: The answer of ``/.well-known/umrs-login``; None = 404.
    names: Any = field(default_factory=lambda: {"version": 1, "login_path": "/login"})
    #: Paths that answer something else: the path -> ``(status, headers, body)``.
    instead: dict[str, Any] = field(default_factory=dict)
    #: Called once, while the first request for this path waits for its answer.
    meanwhile: dict[str, Any] = field(default_factory=dict)
    refused: set[str] = field(default_factory=set)
    down: bool = False

    def site(self, name: str) -> str:
        return f"{self.url}/{name}"

    def put(self, account: Account) -> None:
        self.accounts[(account.site, account.username)] = account

    def sent_to(self, part: str) -> list[SimpleNamespace]:
        return [request for request in self.seen if request.path.startswith(part)]

    def tokens_at(self, site: str) -> list[str]:
        """The credentials that came with the tests' own requests, "" = none."""
        return [r.bearer for r in self.sent_to(f"/{site}/gw/projects/p1")]

    def exchanges(self, site: str) -> int:
        asked = self.sent_to("/login/site-token")
        return sum(json.loads(r.body)["site"] == site for r in asked)

    # one answer
    def answer(self, method: str, path: str, bearer: str, body: Any) -> tuple[int, dict, Any]:
        parts = urlsplit(path)
        self.meanwhile.pop(parts.path, lambda: None)()
        if parts.path in self.instead:
            return self.instead[parts.path]
        if parts.path == "/.well-known/umrs-login":
            return (404, {}, {"detail": ""}) if self.names is None else (200, {}, self.names)
        first, _, rest = parts.path.lstrip("/").partition("/")
        if first in ("login", "moved"):
            if self.down:
                return 503, {}, {"detail": "down"}
            return self.issuer.answer(method, rest, parts.query, body)
        if rest in ("ready", "health"):
            return 200, {}, {"ready": True, "status": "ok"}
        return self._site(first, rest, bearer)

    def _site(self, site: str, rest: str, bearer: str) -> tuple[int, dict, Any]:
        good = bearer and bearer not in self.refused and self._good_at(site, bearer)
        if not good:
            return 401, {}, {"detail": "Unauthorized"}
        if rest == "gw/usage/me":
            return 200, {}, {"user_id": claims_of(bearer)["sub"]}
        return 200, {}, {"id": rest.rpartition("/")[2], "site": site}

    def _good_at(self, site: str, bearer: str) -> bool:
        claims = claims_of(bearer)
        if claims_of(bearer, 0).get("typ") != "umrs-site+jwt":
            return bool(claims.get("sub"))
        return claims["aud"] == site and claims["exp"] > self.clock()


def _handler(institution: Institution) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def _serve(self) -> None:
            raw = self.rfile.read(int(self.headers.get("content-length") or 0)).decode()
            bearer = str(self.headers.get("authorization") or "").removeprefix("Bearer ")
            seen = {"method": self.command, "path": self.path, "headers": dict(self.headers)}
            institution.seen.append(SimpleNamespace(**seen, body=raw, bearer=bearer))
            sent = json.loads(raw) if raw else None
            status, headers, body = institution.answer(self.command, self.path, bearer, sent)
            text = body if isinstance(body, str) else json.dumps(body)
            content = b"" if body is None else text.encode()
            self.send_response(status)
            kept = ("location", "retry-after", "x-platform-error-code")
            for name, value in headers.items():
                if name.lower() in kept:
                    self.send_header(name, value)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        do_GET = do_POST = do_PUT = do_DELETE = _serve

        def log_message(self, *_args: Any) -> None:
            pass

    return Handler


#: The newest ports given out, bound but not listening.
_HELD: deque[socket.socket] = deque(maxlen=64)


def free_port() -> int:
    """A port below the range the system hands out (32768 and up), for logins that
    bind it later. On Linux it stays taken in between: r4 can listen on it, because
    both sides set SO_REUSEADDR, and another run that looks for a port is refused.
    Other systems would refuse r4 as well, so there it is only free now."""
    for port in random.sample(range(20000, 32000), 50):
        probe = socket.socket()
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            probe.close()
            continue
        if sys.platform == "linux":
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            _HELD.append(probe)
        else:
            probe.close()
        return port
    raise RuntimeError("no free port between 20000 and 32000")


def person_with_a_browser(institution: Institution) -> Any:
    """``webbrowser.open``: the person logs in and the provider sends them back."""

    def visit(authorize_url: str) -> bool:
        state = parse_qs(urlsplit(authorize_url).query)["state"][0]
        back = f"{institution.url}/login/callback?{urlencode({'code': 'c-1', 'state': state})}"
        threading.Thread(target=httpx.get, args=(back,), kwargs={"follow_redirects": True}).start()
        return True

    return visit


def open_institution(
    tmp: Any,
    *,
    real: bool,
    methods: tuple[str, ...] = ("provider",),
    admins_prove: bool = False,
    port: int,
) -> tuple[Institution, ThreadingHTTPServer]:
    accounts = {(site, "alice"): Account(site, "alice") for site in SITES}
    clock, callback = Clock(), f"http://127.0.0.1:{port}/callback"
    institution = Institution("", None, accounts, clock)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(institution))
    institution.url = f"http://127.0.0.1:{server.server_address[1]}"
    address = f"{institution.url}/login"
    institution.issuer = (
        RealIssuer(accounts, clock, callback, methods, admins_prove, tmp, address)
        if real
        else FakeIssuer(accounts, clock, callback, methods, admins_prove)
    )
    institution.issuer.address = address
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return institution, server
