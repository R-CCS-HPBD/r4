"""Console login at the login issuer (ADR-137): the gateway's half.

The issuer is a stand-in here that keeps to its documented answers;
``test_console_login_issuer.py`` runs the real one.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from html import unescape
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

# As in the other sidecar tests: whichever file comes first imports ``main``.
os.environ["JWT_SECRET"] = "test-sidecar-secret"
os.environ["JWT_ALGORITHM"] = "HS256"
os.environ["DATABASE_URL"] = ""

_SIDECAR_DIR = str(Path(__file__).resolve().parents[1] / "sidecar")
if _SIDECAR_DIR not in sys.path:
    sys.path.insert(0, _SIDECAR_DIR)

import console_login  # noqa: E402
import main as sidecar  # noqa: E402
import site_tokens  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

CONSOLE = "https://site-a.example.org"
CALLBACK = CONSOLE + console_login.CALLBACK_PATH
ISSUER = "https://login.example.org/umrs"
LOGIN = console_login.ConsoleLogin(ISSUER, CALLBACK, "site-a")
KEY = Ed25519PrivateKey.generate()


def site_token(**changes: Any) -> str:
    now = int(time.time())
    claims = {"iss": ISSUER, "aud": "site-a", "sub": "alice", "iat": now, "exp": now + 3600}
    claims |= {"jti": "j1", "roles": ["user"], "project_id": "p1", **changes}
    headers = {"typ": site_tokens.SITE_TOKEN_TYPE, "kid": "k1"}
    return str(jwt.encode(claims, KEY, "EdDSA", headers=headers))


@dataclass
class StandInIssuer:
    answer: httpx.Response | Exception = field(
        default_factory=lambda: httpx.Response(200, json={"token": site_token()})
    )
    asked: list[httpx.Request] = field(default_factory=list)

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def issuer(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> StandInIssuer:
    """The gateway of site-a, set to log in at the stand-in."""
    stand_in = StandInIssuer()
    raw = base64.urlsafe_b64encode(KEY.public_key().public_bytes_raw()).decode().rstrip("=")
    key = {"kty": "OKP", "crv": "Ed25519", "kid": "k1", "x": raw}
    path = tmp_path / "keys.json"
    path.write_text(json.dumps({"keys": [key]}))
    env = {"JWT_SITE_KEYS_FILE": str(path), "JWT_SITE_NAME": "site-a", "JWT_SITE_ISSUER": ISSUER}
    settings = site_tokens.SiteTokenSettings.from_env(env)
    monkeypatch.setattr(sidecar, "SITE_TOKEN_SETTINGS", settings)
    monkeypatch.setattr(sidecar, "CONSOLE_LOGIN", LOGIN)
    transport = httpx.MockTransport(stand_in.handle)
    monkeypatch.setattr(
        console_login, "http_client", lambda: httpx.AsyncClient(transport=transport)
    )
    return stand_in


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    found: list[Any] = []

    async def record(entry: Any) -> None:
        found.append(entry)

    monkeypatch.setattr(sidecar, "log_audit", record)
    return found


def _browser() -> TestClient:
    return TestClient(sidecar.app, base_url=CONSOLE, follow_redirects=False)


def _begin(browser: TestClient, target: str = "/app/jobs?x=1") -> dict[str, str]:
    """What the browser carries to the issuer."""
    answer = browser.get(console_login.START_PATH, params={"redirect_to": target})
    assert answer.status_code == 303
    place, _, query = answer.headers["location"].partition("?")
    assert place == f"{ISSUER}/console"
    return dict(parse_qsl(query))


def _return(browser: TestClient, state: str, **query: str) -> httpx.Response:
    answer: httpx.Response = browser.get(
        console_login.CALLBACK_PATH, params={"code": "the-code", **query, "state": state}
    )
    return answer


def _cookies(answer: httpx.Response) -> dict[str, str]:
    return {line.partition("=")[0]: line for line in answer.headers.get_list("set-cookie")}


def _refused(answer: httpx.Response) -> tuple[int, str]:
    assert "r4_jwt" not in _cookies(answer)
    assert answer.headers["cache-control"] == "no-store"
    return answer.status_code, answer.headers["x-auth-error"]


# ── from the page to the session ────────────────────────────────────────────


def test_the_page_offers_the_issuer_and_no_form(issuer: StandInIssuer) -> None:
    page = _browser().get("/auth/web-login", params={"redirect_to": "/app/jobs?x=1&y=2"})
    assert page.status_code == 200
    assert "<form" not in page.text
    link = unescape(page.text.partition('class="button" href="')[2].partition('"')[0])
    assert link.startswith(console_login.START_PATH + "?")
    assert dict(parse_qsl(urlsplit(link).query)) == {"redirect_to": "/app/jobs?x=1&y=2"}


def test_the_page_keeps_the_whole_target_of_the_edge(issuer: StandInIssuer) -> None:
    """The edge appends the address unescaped, so its `&` parts belong to it."""
    target = "/app/media/review?bucket=b&key=runs%2Fclip.mp4"
    page = _browser().get(f"/auth/web-login?redirect_to={target}").text
    link = unescape(page.partition('class="button" href="')[2].partition('"')[0])
    assert dict(parse_qsl(urlsplit(link).query)) == {"redirect_to": target}


def test_the_start_keeps_the_secret_in_the_browser(issuer: StandInIssuer) -> None:
    browser = _browser()
    asked = _begin(browser)
    assert asked.keys() == {"site", "state", "code_challenge"}
    assert asked["site"] == "site-a"
    (cookie,) = browser.cookies.jar
    login = console_login.BrowserLogin.from_cookie(str(cookie.value))
    assert login.target == "/app/jobs?x=1"
    for secret in (login.secret, login.verifier):
        assert secret not in asked.values()
    assert _begin(_browser())["state"] != asked["state"]


def test_the_cookie_of_a_login_under_way(issuer: StandInIssuer) -> None:
    line = _browser().get(console_login.START_PATH).headers["set-cookie"].lower()
    parts = {part.strip() for part in line.split(";")[1:]}
    assert parts == {"httponly", "secure", "samesite=lax", "path=/", "max-age=600"}
    assert line.startswith("__host-")


@pytest.mark.parametrize("site", ["cross-site", "same-site", "none"])
def test_only_our_own_page_can_begin_a_login(issuer: StandInIssuer, site: str) -> None:
    """The provider may remember the person; a logout would not last."""
    headers = {"Sec-Fetch-Site": site, "Sec-Fetch-Mode": "navigate"}
    answer = _browser().get(
        console_login.START_PATH, params={"redirect_to": "/gw/x"}, headers=headers
    )
    assert (answer.status_code, _cookies(answer)) == (200, {})
    assert f'href="{console_login.START_PATH}?redirect_to=%2Fgw%2Fx"' in answer.text


def test_a_click_on_our_own_page_begins_a_login(issuer: StandInIssuer) -> None:
    headers = {"Sec-Fetch-Site": "same-origin"}
    assert _browser().get(console_login.START_PATH, headers=headers).status_code == 303


def test_a_code_becomes_a_session(issuer: StandInIssuer, rows: list[Any]) -> None:
    browser = _browser()
    asked = _begin(browser)
    answer = _return(browser, asked["state"])
    assert answer.status_code == 200
    assert 'content="0;url=/app/jobs?x=1"' in answer.text
    assert browser.get("/auth/session").json()["user_id"] == "alice"
    assert [(row.action, row.user_id) for row in rows] == [("web_login_success", "alice")]


def test_how_the_session_cookie_is_set(issuer: StandInIssuer) -> None:
    browser = _browser()
    answer = _return(browser, _begin(browser)["state"])
    assert answer.headers["cache-control"] == "no-store"
    assert answer.headers["referrer-policy"] == "no-referrer"
    cookies = _cookies(answer)
    parts = {part.strip() for part in cookies["r4_jwt"].lower().split(";")}
    assert {"secure", "httponly", "samesite=strict", "path=/"} <= parts
    assert "max-age=0" in cookies[console_login.COOKIE_NAME].lower()


def test_what_the_issuer_is_asked(issuer: StandInIssuer) -> None:
    browser = _browser()
    asked = _begin(browser)
    _return(browser, asked["state"])
    (request,) = issuer.asked
    assert (request.method, str(request.url)) == ("POST", f"{ISSUER}/console-token")
    sent = json.loads(request.content)
    digest = hashlib.sha256(sent.pop("verifier").encode()).digest()
    assert base64.urlsafe_b64encode(digest).decode().rstrip("=") == asked["code_challenge"]
    assert sent == {"site": "site-a", "callback": CALLBACK, "code": "the-code"}


def test_the_session_ends_with_the_token(issuer: StandInIssuer) -> None:
    issuer.answer = httpx.Response(200, json={"token": site_token(exp=int(time.time()) + 90)})
    browser = _browser()
    line = _cookies(_return(browser, _begin(browser)["state"]))["r4_jwt"].lower()
    assert 80 <= int(line.partition("max-age=")[2].partition(";")[0]) <= 90


def test_logout_ends_the_session(issuer: StandInIssuer) -> None:
    browser = _browser()
    _return(browser, _begin(browser)["state"])
    answer = browser.post("/auth/logout", headers={"Sec-Fetch-Site": "same-origin"})
    line = _cookies(answer)["r4_jwt"].lower()
    assert "max-age=0" in line and "; secure" in line
    assert browser.get("/auth/session").status_code == 401


# ── what gives no session ───────────────────────────────────────────────────

NOT_STARTED = (401, "not_started")


def test_a_login_of_another_browser_is_refused(issuer: StandInIssuer, rows: list[Any]) -> None:
    """Login CSRF: a link with somebody else's code opens nothing here."""
    theirs = _begin(_browser())
    victim = _browser()
    assert _refused(_return(victim, theirs["state"])) == NOT_STARTED
    own = _begin(victim)
    assert _refused(_return(victim, theirs["state"])) == NOT_STARTED
    assert _return(victim, own["state"]).status_code == 200  # its own login still counts
    assert [row.action for row in rows] == ["auth.failed"] * 2 + ["web_login_success"]


@pytest.mark.parametrize("answer", [httpx.ConnectError("away"), httpx.Response(200, json={})])
def test_a_code_of_another_login_is_used_up(
    issuer: StandInIssuer, answer: httpx.Response | Exception
) -> None:
    """It stays in the address, and whoever began that login could redeem it."""
    issuer.answer = answer
    browser = _browser()
    _begin(browser)
    (cookie,) = browser.cookies.jar
    own = console_login.BrowserLogin.from_cookie(str(cookie.value))
    assert _refused(_return(browser, "foreign")) == NOT_STARTED
    (request,) = issuer.asked
    sent = json.loads(request.content)
    assert sent["code"] == "the-code"
    assert sent["verifier"] != own.verifier
    assert _refused(_return(browser, "foreign", code="a b")) == NOT_STARTED
    assert len(issuer.asked) == 1


@pytest.mark.parametrize("cookie", ["", ".", ".L2FwcC8", "\u00e9.x", "secret"])
def test_a_damaged_cookie_is_refused(issuer: StandInIssuer, cookie: str) -> None:
    headers = {"cookie": f"{console_login.COOKIE_NAME}={cookie}".encode("latin-1")}
    state = console_login.BrowserLogin("", "").state
    answer = _browser().get(
        console_login.CALLBACK_PATH, params={"code": "c", "state": state}, headers=headers
    )
    assert _refused(answer) == NOT_STARTED


def test_a_session_from_before_is_replaced(issuer: StandInIssuer) -> None:
    """Session fixation: the cookie a browser came with does not survive."""
    browser = _browser()
    browser.cookies.set("r4_jwt", "planted", domain="site-a.example.org", path="/")
    _return(browser, _begin(browser)["state"])
    assert browser.get("/auth/session").json()["user_id"] == "alice"


_HS256 = jwt.encode(
    {"sub": "alice", "project_id": "p1", "exp": int(time.time()) + 3600},
    "test-sidecar-secret",
    "HS256",
)


@pytest.mark.parametrize(
    ("token", "reason"),
    [
        (lambda: site_token(aud="site-b"), "wrong_site"),
        (lambda: site_token(iss="https://other.example"), "wrong_issuer"),
        (lambda: site_token(exp=int(time.time())), "expired"),
        (lambda: _HS256, "bad_header"),
        (lambda: "garbage", "bad_header"),
    ],
)
def test_only_a_live_token_of_this_site_counts(
    issuer: StandInIssuer, rows: list[Any], token: Callable[[], str], reason: str
) -> None:
    """Also where the gateway still takes older tokens from other clients."""
    issuer.answer = httpx.Response(200, json={"token": token()})
    browser = _browser()
    assert _refused(_return(browser, _begin(browser)["state"])) == (401, reason)
    assert [(row.action, row.resource_id) for row in rows] == [("auth.failed", reason)]
    assert token() not in repr(rows)


def test_a_disabled_account_gets_no_session(
    issuer: StandInIssuer, monkeypatch: pytest.MonkeyPatch, rows: list[Any]
) -> None:
    async def standing(_claims: dict[str, Any]) -> Any:
        return sidecar.Standing(["p1"], True)

    monkeypatch.setattr(sidecar, "GATEWAY_PROJECT_MEMBERSHIP", "live")
    monkeypatch.setattr(sidecar, "live_standing", standing)
    browser = _browser()
    assert _refused(_return(browser, _begin(browser)["state"])) == (403, "account_disabled")
    assert rows[-1].user_id == "alice"


@pytest.mark.parametrize(
    ("word", "status"),
    [
        ("second_factor_required", 403),
        ("account_absent", 403),
        ("not_started", 401),
        ("rate_limited", 429),
        ("unavailable", 503),
        ("a_new_word", 401),
    ],
)
def test_a_refusal_of_the_issuer_is_shown(issuer: StandInIssuer, word: str, status: int) -> None:
    """By the browser's way back, and as the answer to the code."""
    browser = _browser()
    assert _refused(_return(browser, _begin(browser)["state"], error=word)) == (status, word)
    assert issuer.asked == []
    issuer.answer = httpx.Response(status, json={"error_id": f"login.{word}", "message": "<b>"})
    answer = _return(browser, _begin(browser, "/app/x")["state"])
    assert _refused(answer) == (status, word)
    assert "<b>" not in answer.text
    assert "redirect_to=%2Fapp%2Fx" in answer.text


@pytest.mark.parametrize("sent", ["<script>", "A", "x" * 65, ""])
def test_an_unknown_word_is_not_repeated(issuer: StandInIssuer, sent: str) -> None:
    browser = _browser()
    answer = _return(browser, _begin(browser)["state"], error=sent)
    assert _refused(answer) == (503, "issuer_answer")
    assert "<script>" not in answer.text


@pytest.mark.parametrize(
    "answer",
    [
        httpx.ConnectError("verifier=secret"),
        httpx.Response(200, text="<html>"),
        httpx.Response(302, headers={"location": "https://elsewhere.example"}),
        httpx.Response(200, json=[]),
        httpx.Response(200, json={"token": 5}),
        httpx.Response(500, json={"token": "x"}),
    ],
)
def test_an_issuer_that_does_not_answer(
    issuer: StandInIssuer, answer: httpx.Response | Exception
) -> None:
    issuer.answer = answer
    browser = _browser()
    status, reason = _refused(_return(browser, _begin(browser)["state"]))
    assert status == 503
    assert reason in ("unavailable", "issuer_answer")


@pytest.mark.parametrize("code", ["", "a b", "c" * 129, "<x>"])
def test_a_code_of_another_shape_is_not_sent_on(issuer: StandInIssuer, code: str) -> None:
    browser = _browser()
    answer = _return(browser, _begin(browser)["state"], code=code)
    assert _refused(answer) == (401, "bad_request")
    assert issuer.asked == []


@pytest.mark.parametrize("target", ["https://evil.example", "//evil.example", "/" + "a" * 2000])
def test_the_way_back_is_a_path_of_this_console(issuer: StandInIssuer, target: str) -> None:
    browser = _browser()
    answer = _return(browser, _begin(browser, target)["state"], redirect_to=target)
    assert 'content="0;url=/app/"' in answer.text
    assert "evil" not in answer.text


def test_a_pasted_token_is_refused_then(issuer: StandInIssuer, rows: list[Any]) -> None:
    answer = _browser().post("/auth/web-login", data={"token": site_token()})
    assert _refused(answer) == (403, "paste_login_off")
    assert [row.resource_id for row in rows] == ["paste_login_off"]


# ── settings ────────────────────────────────────────────────────────────────

_ENV = {"CONSOLE_LOGIN_ISSUER_URL": ISSUER, "CONSOLE_LOGIN_CALLBACK_URL": CALLBACK}


def test_unset_means_the_form_of_today() -> None:
    assert console_login.ConsoleLogin.from_env({}, ()) is None
    assert sidecar.CONSOLE_LOGIN is None
    browser = _browser()
    assert 'name="token"' in browser.get("/auth/web-login").text
    for path in (console_login.START_PATH, console_login.CALLBACK_PATH):
        assert browser.get(path).status_code == 404


def test_the_settings_are_read() -> None:
    env = {**_ENV, "CONSOLE_LOGIN_ISSUER_URL": ISSUER + "/"}
    assert console_login.ConsoleLogin.from_env(env, ("site-a",)) == LOGIN


@pytest.mark.parametrize(
    ("change", "sites"),
    [
        ({"CONSOLE_LOGIN_ISSUER_URL": ""}, ("site-a",)),
        ({"CONSOLE_LOGIN_CALLBACK_URL": ""}, ("site-a",)),
        ({}, ()),
        ({}, ("site-a", "site-b")),
        ({"CONSOLE_LOGIN_ISSUER_URL": "http://login.example.org"}, ("site-a",)),
        ({"CONSOLE_LOGIN_ISSUER_URL": "login.example.org"}, ("site-a",)),
        ({"CONSOLE_LOGIN_ISSUER_URL": "https://me@login.example.org"}, ("site-a",)),
        ({"CONSOLE_LOGIN_ISSUER_URL": "https://login.example.org:port"}, ("site-a",)),
        ({"CONSOLE_LOGIN_CALLBACK_URL": CALLBACK + "?next=1"}, ("site-a",)),
        ({"CONSOLE_LOGIN_CALLBACK_URL": CALLBACK + "/"}, ("site-a",)),
        ({"CONSOLE_LOGIN_CALLBACK_URL": CONSOLE}, ("site-a",)),
        # The pages of the login are at the root of a host of their own.
        (
            {"CONSOLE_LOGIN_CALLBACK_URL": f"{CONSOLE}/site-a{console_login.CALLBACK_PATH}"},
            ("site-a",),
        ),
        ({"CONSOLE_LOGIN_CALLBACK_URL": f"{CONSOLE}/{console_login.CALLBACK_PATH}"}, ("site-a",)),
    ],
)
def test_a_wrong_setting_stops_the_start(change: dict[str, str], sites: tuple[str, ...]) -> None:
    with pytest.raises(ValueError):
        console_login.ConsoleLogin.from_env({**_ENV, **change}, sites)


# ── the code stays out of the logs ──────────────────────────────────────────


_CODE_PATHS = [console_login.CALLBACK_PATH, "/auth/cli-callback"]


@pytest.mark.parametrize("path", _CODE_PATHS)
def test_the_access_log_leaves_the_code_out(caplog: pytest.LogCaptureFixture, path: str) -> None:
    log = logging.getLogger("uvicorn.access")
    line = '%s - "%s %s HTTP/%s" %d'
    with caplog.at_level("INFO", logger=log.name):
        for asked in (f"{path}?code=the-code&state=s", "/health?x=1"):
            log.info(line, "192.0.2.1:1", "GET", asked, "1.1", 200)
    assert "the-code" not in caplog.text
    assert f"GET {path} HTTP" in caplog.text
    assert "GET /health?x=1 HTTP" in caplog.text


# Run apart: tracing is set up once in a process, when ``main`` is loaded.
_TRACED = """
import sys
from fastapi.testclient import TestClient
import main
from opentelemetry import trace
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

spans = InMemorySpanExporter()
trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(spans))
browser = TestClient(main.app)
for path in sys.argv[1:]:
    browser.get(path)
print([(span.name, dict(span.attributes)) for span in spans.get_finished_spans()], flush=True)
import os
os._exit(0)  # without a last export to the collector
"""


def test_a_trace_leaves_the_code_out() -> None:
    pytest.importorskip("opentelemetry.instrumentation.fastapi")
    pytest.importorskip("opentelemetry.exporter.otlp.proto.http")
    env = {
        **os.environ,
        "PYTHONPATH": _SIDECAR_DIR,
        "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:9",
        "OTEL_TRACES_SAMPLER_ARG": "1",
    }
    asked = [f"{path}?code=the-code&state=s" for path in _CODE_PATHS]
    done = subprocess.run(
        [sys.executable, "-c", _TRACED, *asked, "/auth/web-login?redirect_to=/seen"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    assert "the-code" not in done.stdout
    assert "/seen" in done.stdout


def test_what_the_operator_left_out_of_the_traces_stays_out() -> None:
    env = {"OTEL_PYTHON_EXCLUDED_URLS": "/health"}
    console_login.leave_untraced(env)
    name = "OTEL_PYTHON_FASTAPI_EXCLUDED_URLS"
    assert env[name].split(",") == ["/health", *_CODE_PATHS]
    env = {name: "/ready", "OTEL_PYTHON_EXCLUDED_URLS": "/health"}
    console_login.leave_untraced(env)
    assert env[name].split(",") == ["/ready", *_CODE_PATHS]


def test_the_image_has_the_module() -> None:
    dockerfile = Path(_SIDECAR_DIR) / "Dockerfile"
    assert "COPY console_login.py ." in dockerfile.read_text(encoding="utf-8")
