"""``r4 web`` launch token and request guard (lane UX-W3, task w3-01).

Behaviour of ``r4.web_local.auth``: the token is random and compared in
constant time; the first visit exchanges it for a cookie; Host and Origin
checks refuse DNS-rebinding requests.
"""

from __future__ import annotations

import hmac

import pytest

from r4.web_local import auth
from r4.web_local.seam import HttpRequest, ServerConfig

PORT = 48123
TOKEN = "tok-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
HOST = f"127.0.0.1:{PORT}"


def _config(**extra: object) -> ServerConfig:
    return ServerConfig(port=PORT, token=TOKEN, **extra)  # type: ignore[arg-type]


def _req(
    method: str = "GET",
    path: str = "/app/",
    query: dict[str, str] | None = None,
    **headers: str,
) -> HttpRequest:
    base = {"host": HOST}
    base.update({key.replace("_", "-"): value for key, value in headers.items()})
    return HttpRequest(method, path, query or {}, base)


# -- new_token ------------------------------------------------------------------


def test_new_token_is_long_urlsafe_and_unique() -> None:
    tokens = {auth.new_token() for _ in range(50)}
    assert len(tokens) == 50
    for token in tokens:
        assert len(token) >= 43
        assert set(token) <= set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")


def test_new_token_length_follows_nbytes() -> None:
    assert len(auth.new_token(16)) >= 22
    assert len(auth.new_token(64)) > len(auth.new_token(32))


def test_new_token_refuses_short_tokens() -> None:
    with pytest.raises(ValueError):
        auth.new_token(8)


# -- tokens_equal ---------------------------------------------------------------


def test_tokens_equal_true_only_for_same_text() -> None:
    assert auth.tokens_equal(TOKEN, TOKEN)
    assert not auth.tokens_equal(TOKEN, TOKEN + "x")
    assert not auth.tokens_equal(TOKEN.upper(), TOKEN)


def test_tokens_equal_refuses_empty_and_non_strings() -> None:
    assert not auth.tokens_equal("", "")
    assert not auth.tokens_equal("", TOKEN)
    assert not auth.tokens_equal(TOKEN, "")
    assert not auth.tokens_equal(None, TOKEN)  # type: ignore[arg-type]
    assert not auth.tokens_equal(TOKEN, 5)  # type: ignore[arg-type]


def test_tokens_equal_uses_constant_time_compare(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[object, object]] = []
    real = hmac.compare_digest

    def spy(a: bytes, b: bytes) -> bool:
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(hmac, "compare_digest", spy)
    assert auth.tokens_equal("é-token", "é-token")
    assert calls and calls[0] == ("é-token".encode(), "é-token".encode())


# -- cookie_value / session_cookie ------------------------------------------------


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("r4_web=abc", "abc"),
        ("a=1; r4_web=abc; b=2", "abc"),
        ("a=1;r4_web=abc;b=2", "abc"),
        ("r4_web= abc ", "abc"),
        ("r4_web=first; r4_web=second", "first"),
        ("xr4_web=abc", ""),
        ("r4_webx=abc", ""),
        ("r4_web", ""),
        ("", ""),
        (";;;", ""),
        ("r4_web=a=b", "a=b"),
    ],
)
def test_cookie_value(header: str, expected: str) -> None:
    assert auth.cookie_value(header) == expected


def test_cookie_value_other_name() -> None:
    assert auth.cookie_value("x=1; other=2", "other") == "2"


def test_session_cookie_exact() -> None:
    assert auth.session_cookie("T") == "r4_web=T; Path=/; HttpOnly; SameSite=Strict"
    assert (
        auth.session_cookie("T", secure=True)
        == "r4_web=T; Path=/; HttpOnly; SameSite=Strict; Secure"
    )


# -- Host and Origin ------------------------------------------------------------


def test_allowed_hosts() -> None:
    assert auth.allowed_hosts(PORT) == frozenset({f"127.0.0.1:{PORT}", f"localhost:{PORT}"})


@pytest.mark.parametrize(
    ("host", "ok"),
    [
        (f"127.0.0.1:{PORT}", True),
        (f"localhost:{PORT}", True),
        (f"LOCALHOST:{PORT}", True),
        (f" 127.0.0.1:{PORT} ", True),
        ("127.0.0.1", False),
        ("localhost", False),
        (f"127.0.0.1:{PORT + 1}", False),
        (f"evil.example:{PORT}", False),
        (f"0.0.0.0:{PORT}", False),
        (f"[::1]:{PORT}", False),
        (f"127.0.0.1.evil.example:{PORT}", False),
        ("", False),
    ],
)
def test_host_ok(host: str, ok: bool) -> None:
    assert auth.host_ok(host, PORT) is ok


@pytest.mark.parametrize(
    ("origin", "ok"),
    [
        (None, True),
        ("", True),
        (f"http://127.0.0.1:{PORT}", True),
        (f"http://localhost:{PORT}", True),
        (f"HTTP://LOCALHOST:{PORT}", True),
        (f"http://127.0.0.1:{PORT}/", False),
        (f"https://127.0.0.1:{PORT}", False),
        (f"http://127.0.0.1:{PORT + 1}", False),
        (f"http://evil.example:{PORT}", False),
        ("null", False),
        ("http://127.0.0.1", False),
    ],
)
def test_origin_ok(origin: str | None, ok: bool) -> None:
    assert auth.origin_ok(origin, PORT) is ok


# -- strip_token / bearer_token -------------------------------------------------


def test_strip_token_keeps_other_params_in_order() -> None:
    query = {"b": "2", "token": "x", "a": "1 2"}
    assert auth.strip_token("/app/s/1", query) == "/app/s/1?b=2&a=1+2"


def test_strip_token_without_rest_has_no_question_mark() -> None:
    assert auth.strip_token("/", {"token": "x"}) == "/"
    assert auth.strip_token("", {"token": "x"}) == "/"


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        (f"Bearer {TOKEN}", TOKEN),
        (f"bearer {TOKEN}", TOKEN),
        (f"BEARER   {TOKEN}", TOKEN),
        (f"Basic {TOKEN}", ""),
        ("Bearer", ""),
        ("Bearer ", ""),
        ("", ""),
    ],
)
def test_bearer_token(header: str, expected: str) -> None:
    assert auth.bearer_token(header) == expected


# -- check ----------------------------------------------------------------------


def test_check_refuses_foreign_host_first() -> None:
    request = HttpRequest("GET", "/", {"token": TOKEN}, {"host": f"evil.example:{PORT}"})
    verdict = auth.check(request, _config())
    assert (verdict.kind, verdict.status, verdict.code) == ("deny", 421, "bad_host")


def test_check_refuses_missing_host() -> None:
    verdict = auth.check(HttpRequest("GET", "/", {}, {}), _config())
    assert (verdict.kind, verdict.status, verdict.code) == ("deny", 421, "bad_host")


def test_check_refuses_foreign_origin_even_with_cookie() -> None:
    request = _req(
        "POST", "/gw/companion/sessions", cookie=f"r4_web={TOKEN}", origin="http://evil.example"
    )
    verdict = auth.check(request, _config())
    assert (verdict.kind, verdict.status, verdict.code) == ("deny", 403, "bad_origin")


def test_check_exchanges_a_valid_launch_token() -> None:
    request = _req("GET", "/", {"token": TOKEN})
    verdict = auth.check(request, _config())
    assert verdict.kind == "exchange"
    assert verdict.status == 303
    assert verdict.location == "/"
    assert verdict.set_cookie == f"r4_web={TOKEN}; Path=/; HttpOnly; SameSite=Strict"


def test_check_exchange_keeps_the_deep_link() -> None:
    request = _req("GET", "/app/s/abc", {"token": TOKEN, "t": "x1"})
    verdict = auth.check(request, _config())
    assert verdict.kind == "exchange"
    assert verdict.location == "/app/s/abc?t=x1"


def test_check_exchange_cookie_is_secure_when_configured() -> None:
    verdict = auth.check(_req("GET", "/", {"token": TOKEN}), _config(secure=True))
    assert verdict.set_cookie.endswith("; Secure")


def test_check_refuses_a_wrong_launch_token_even_with_cookie() -> None:
    request = _req("GET", "/", {"token": "nope"}, cookie=f"r4_web={TOKEN}")
    verdict = auth.check(request, _config())
    assert (verdict.kind, verdict.status, verdict.code) == ("deny", 403, "bad_token")


def test_check_ignores_query_token_on_post() -> None:
    request = _req("POST", "/gw/companion/sessions", {"token": TOKEN})
    verdict = auth.check(request, _config())
    assert (verdict.kind, verdict.status, verdict.code) == ("deny", 401, "no_token")


def test_check_allows_the_cookie() -> None:
    request = _req("GET", "/app/", cookie=f"a=1; r4_web={TOKEN}", origin=f"http://localhost:{PORT}")
    verdict = auth.check(request, _config())
    assert verdict.kind == "allow"
    assert verdict.status == 200
    assert (verdict.code, verdict.set_cookie, verdict.location) == ("", "", "")


def test_check_allows_a_bearer_token() -> None:
    request = _req("POST", "/gw/companion/sessions", authorization=f"Bearer {TOKEN}")
    assert auth.check(request, _config()).kind == "allow"


def test_check_refuses_a_wrong_cookie_and_no_credentials() -> None:
    wrong = auth.check(_req("GET", "/app/", cookie="r4_web=nope"), _config())
    none = auth.check(_req("GET", "/app/"), _config())
    for verdict in (wrong, none):
        assert (verdict.kind, verdict.status, verdict.code) == ("deny", 401, "no_token")


def test_check_refuses_everything_when_the_server_token_is_empty() -> None:
    config = ServerConfig(port=PORT, token="")
    request = _req("GET", "/app/", cookie="r4_web=")
    assert auth.check(request, config).kind == "deny"
