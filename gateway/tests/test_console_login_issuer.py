"""Console login with the real login issuer and the real gateway (ADR-137).

Both apps run in this process; only the identity provider and the issuer's
database are stand-ins, those of the issuer's own tests. Skipped where the
``umrs`` checkout or its packages are not there.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import pytest

_ROOT = Path(__file__).resolve().parents[2]
for _path in (_ROOT / "umrs/tests/issuer", _ROOT / "umrs/protocol/src", _ROOT / "umrs/src"):
    if _path.is_dir() and str(_path) not in sys.path:
        sys.path.append(str(_path))

pytest.importorskip("umrs.issuer.console", reason="needs umrs with the issuer's console login")
fakes = pytest.importorskip("issuer_fakes")

from umrs.issuer import cli  # noqa: E402
from umrs.issuer.app import create_app  # noqa: E402
from umrs.issuer.provider import Provider  # noqa: E402
from umrs.issuer.service import Issuer  # noqa: E402
from umrs.shared import auth as umrs_auth  # noqa: E402

# As in the other sidecar tests: whichever file comes first imports ``main``.
os.environ["JWT_SECRET"] = "test-sidecar-secret"
os.environ["JWT_ALGORITHM"] = "HS256"
os.environ["DATABASE_URL"] = ""
sys.path.insert(0, str(_ROOT / "gateway/sidecar"))

import console_login  # noqa: E402
import main as sidecar  # noqa: E402
import site_tokens  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

LOGIN_PATH = "https://login.example.org/umrs"
TWO_FACTORS = {"acr": "urn:example:2fa"}


def _console(site: str) -> str:
    return f"https://{site}.example.org"


class _LoginPath:
    """What the front end's web server does: it cuts the login path off."""

    def __init__(self, app: Any) -> None:
        self._app = app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http":
            path = scope["path"].removeprefix("/umrs")
            scope = {**scope, "path": path, "raw_path": path.encode()}
        await self._app(scope, receive, send)


class World:
    """One issuer, a provider, and a gateway that serves one site at a time."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, **changes: Any) -> None:
        document = fakes.settings(tmp_path, **changes)
        for name, site in document["sites"].items():
            site["console_callback"] = _console(name) + console_login.CALLBACK_PATH
        config = fakes.read_config(tmp_path, document)
        self._tmp_path, self._patch = tmp_path, monkeypatch
        self.provider, self.store = fakes.FakeProvider(fakes.Clock()), fakes.MemoryStore()
        for site in fakes.SITES:
            self.store.put(fakes.account(site, "alice", subject="subject-alice"))
        monkeypatch.setattr(umrs_auth, "_jwks_cache", None)
        monkeypatch.setattr(umrs_auth, "_jwks_fetched_at", float("-inf"))
        monkeypatch.setattr(umrs_auth, "_fetch_jwks", lambda _url: {"keys": self.provider.keys})
        assert config.provider is not None
        provider = Provider(config.provider, self.provider.client())
        self.issuer = _LoginPath(create_app(Issuer(config, self.store, provider)))
        transport = httpx.ASGITransport(app=self.issuer)
        monkeypatch.setattr(
            console_login, "http_client", lambda: httpx.AsyncClient(transport=transport)
        )
        monkeypatch.setenv(fakes.CONFIG_ENV, str(tmp_path / "issuer.json"))
        self.serve("site-a")

    def serve(self, site: str) -> None:
        """The gateway is that of ``site`` from now on, with its public key only."""
        keys = self._tmp_path / f"{site}.json"
        assert cli.main(["public-keys", "--site", site, "--out", str(keys)]) == 0
        env = {
            "JWT_SITE_KEYS_FILE": str(keys),
            "JWT_SITE_NAME": site,
            "JWT_SITE_ISSUER": LOGIN_PATH,
            console_login.ISSUER_ENV: LOGIN_PATH,
            console_login.CALLBACK_ENV: _console(site) + console_login.CALLBACK_PATH,
        }
        settings = site_tokens.SiteTokenSettings.from_env(env)
        self._patch.setattr(sidecar, "SITE_TOKEN_SETTINGS", settings)
        login = console_login.ConsoleLogin.from_env(env, settings.sites)
        self._patch.setattr(sidecar, "CONSOLE_LOGIN", login)


class Browser:
    """Follows the addresses it is sent to, with one cookie jar per host."""

    def __init__(self, world: World) -> None:
        self._world = world
        self._at: dict[str, TestClient] = {}

    def get(self, url: str) -> httpx.Response:
        host = str(urlsplit(url).hostname)
        app = self._world.issuer if host == "login.example.org" else sidecar.app
        client = self._at.setdefault(
            host, TestClient(app, base_url=f"https://{host}", follow_redirects=False)
        )
        answer: httpx.Response = client.get(url)
        return answer

    def _next(self, url: str) -> str:
        answer = self.get(url)
        assert answer.status_code == 303, answer.text
        return str(answer.headers["location"])

    def way_back(self, site: str = "site-a", **claims: Any) -> str:
        """Everything up to the site's callback; its address, not yet opened."""
        start = f"{_console(site)}{console_login.START_PATH}?redirect_to=/app/jobs"
        at_provider = self._next(self._next(start))
        code = self._world.provider.log_in(at_provider, **claims)
        state = dict(httpx.URL(at_provider).params)["state"]
        return self._next(f"{LOGIN_PATH}/callback?code={code}&state={state}")

    def user(self, site: str = "site-a") -> str | None:
        answer = self.get(f"{_console(site)}/auth/session")
        return answer.json()["user_id"] if answer.status_code == 200 else None

    def cookies(self, host: str) -> set[str]:
        return {cookie.name for cookie in self._at[host].cookies.jar}


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> World:
    return World(tmp_path, monkeypatch)


def _refused(answer: httpx.Response) -> tuple[int, str]:
    assert "r4_jwt=" not in str(answer.headers.get_list("set-cookie"))
    return answer.status_code, answer.headers["x-auth-error"]


NOT_STARTED = (401, "not_started")


def test_from_the_console_to_the_provider_and_back(world: World) -> None:
    browser = Browser(world)
    back = browser.way_back()
    assert dict(httpx.URL(back).params).keys() == {"code", "state"}
    assert not [secret for secret in ("umrs-grant-", "eyJ") if secret in back]
    answer = browser.get(back)
    assert answer.status_code == 200
    assert "url=/app/jobs" in answer.text
    assert browser.user() == "alice"


def test_no_login_cookie_stays_behind(world: World) -> None:
    browser = Browser(world)
    browser.get(browser.way_back())
    assert browser.cookies("login.example.org") == set()
    assert browser.cookies("site-a.example.org") == {sidecar.R4_JWT_COOKIE_NAME}


def test_a_code_opens_one_session(world: World) -> None:
    browser = Browser(world)
    back = browser.way_back()
    login = console_login.BrowserLogin.from_cookie(
        browser._at["site-a.example.org"].cookies[console_login.COOKIE_NAME].strip('"')
    )
    assert browser.get(back).status_code == 200
    # The same browser with its cookie put back, as somebody could who saw both.
    again = TestClient(sidecar.app, base_url=_console("site-a"), follow_redirects=False)
    cookie = f"{console_login.COOKIE_NAME}={login.cookie}"
    assert _refused(again.get(back, headers={"cookie": cookie})) == NOT_STARTED


def test_another_browser_cannot_use_the_way_back(world: World) -> None:
    back = Browser(world).way_back()
    victim = Browser(world)
    assert _refused(victim.get(back)) == NOT_STARTED
    victim.way_back()
    assert _refused(victim.get(back)) == NOT_STARTED
    assert victim.user() is None


def test_a_code_somebody_else_asked_for_is_used_up(world: World) -> None:
    """A person is sent to the issuer with a foreign challenge and logs in."""
    login = console_login.BrowserLogin.new("")
    asked = {"site": "site-a", "state": login.state, "code_challenge": login.challenge}
    victim = Browser(world)
    at_provider = victim._next(str(httpx.URL(f"{LOGIN_PATH}/console", params=asked)))
    code = world.provider.log_in(at_provider)
    state = dict(httpx.URL(at_provider).params)["state"]
    back = victim._next(f"{LOGIN_PATH}/callback?code={code}&state={state}")
    assert _refused(victim.get(back)) == NOT_STARTED
    fields = {
        "site": "site-a",
        "callback": _console("site-a") + console_login.CALLBACK_PATH,
        "code": dict(httpx.URL(back).params)["code"],
        "verifier": login.verifier,
    }
    foreign = TestClient(world.issuer, base_url="https://login.example.org")
    assert foreign.post("/umrs/console-token", json=fields).status_code == 401


def test_a_code_of_one_site_opens_nothing_at_another(world: World) -> None:
    browser = Browser(world)
    back = browser.way_back("site-a")
    cookie = browser._at["site-a.example.org"].cookies[console_login.COOKIE_NAME]
    world.serve("site-b")
    # Even with the browser's secret carried over.
    moved = back.replace("site-a.example.org", "site-b.example.org")
    client = TestClient(sidecar.app, base_url=_console("site-b"), follow_redirects=False)
    headers = {"cookie": f"{console_login.COOKIE_NAME}={cookie}"}
    assert _refused(client.get(moved, headers=headers)) == NOT_STARTED


def test_the_session_of_one_site_is_none_at_another(world: World) -> None:
    browser = Browser(world)
    browser.get(browser.way_back("site-a"))
    token = browser._at["site-a.example.org"].cookies[sidecar.R4_JWT_COOKIE_NAME]
    world.serve("site-b")
    with pytest.raises(sidecar.HTTPException) as refused:
        sidecar.validate_jwt(token)
    assert sidecar.auth_failure_reason(refused.value) in ("wrong_site", "unknown_key")


def test_the_second_factor_of_the_issuer_applies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    browser = Browser(World(tmp_path, monkeypatch, second_factor={"everyone": "enforce"}))
    answer = browser.get(browser.way_back())
    assert _refused(answer) == (403, "second_factor_required")
    assert "second factor" in answer.text
    assert browser.get(browser.way_back(**TWO_FACTORS)).status_code == 200
    assert browser.user() == "alice"


def test_an_account_that_was_disabled_on_the_way(world: World) -> None:
    browser = Browser(world)
    back = browser.way_back()
    changes = {"subject": "subject-alice", "disabled": True}
    world.store.put(fakes.account("site-a", "alice", **changes))
    assert _refused(browser.get(back)) == (403, "account_disabled")


def test_a_person_without_an_account_is_told_so(world: World) -> None:
    browser = Browser(world)
    assert _refused(browser.get(browser.way_back(sub="nobody"))) == (403, "identity_unknown")
