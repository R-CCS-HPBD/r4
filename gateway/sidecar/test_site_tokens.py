"""Site tokens and the settings for the older token classes (ADR-137)."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import jwt
import main as sidecar
import pytest
import site_token_vectors as vectors
import site_tokens
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey
from fastapi import HTTPException
from fastapi.testclient import TestClient
from test_jwt_pyjwt import SECRET, _configure, _rs256_token, _rsa_material
from test_sidecar import _LiveUmrs, live_umrs  # noqa: F401 (fixture)

# The same value is pinned beside the UMRS copy of the vectors.
VECTORS_SHA256 = "e0d7f0d24f82f6ea1930333030744b56e817efc0b80ba6c37737744b746abd15"
VECTORS: dict[str, Any] = json.loads(vectors.vector_bytes())
SITE_ENV = {"JWT_SITE_NAME": "site-a", "JWT_SITE_ISSUER": vectors.ISSUER}


@pytest.fixture
def key_file(tmp_path: Path) -> Path:
    path = tmp_path / "site-keys.json"
    path.write_text(json.dumps(VECTORS["keys"]), encoding="utf-8")
    return path


@pytest.fixture
def settings(key_file: Path) -> site_tokens.SiteTokenSettings:
    return site_tokens.SiteTokenSettings.from_env({**SITE_ENV, "JWT_SITE_KEYS_FILE": str(key_file)})


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The monotonic clock of both modules; tests move ``clock[0]``."""
    now = [1000.0]
    monkeypatch.setattr(time, "monotonic", lambda: now[0])
    return now


def _reason(token: str, settings: site_tokens.SiteTokenSettings) -> str | None:
    try:
        site_tokens.verify_site_token(token, settings, now=vectors.NOW)
    except site_tokens.SiteTokenError as exc:
        return exc.reason
    return None


def _live_token(**claims: Any) -> str:
    now = int(time.time())
    return vectors.make_token({"iat": now, "exp": now + 600, "project_id": "p-1", **claims})


def _hs256_token(**claims: Any) -> str:
    payload = {"sub": "alice", "project_id": "default", "exp": int(time.time()) + 300, **claims}
    return str(jwt.encode(payload, SECRET, algorithm="HS256"))


def _refusal(token: str) -> tuple[int, str]:
    with pytest.raises(HTTPException) as error:
        sidecar.validate_jwt(token)
    return error.value.status_code, sidecar.auth_failure_reason(error.value)


def _reports(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if "token_report" in r.getMessage()]


# --- the shared vectors ------------------------------------------------------


def test_the_vectors_are_the_shared_bytes() -> None:
    assert hashlib.sha256(vectors.vector_bytes()).hexdigest() == VECTORS_SHA256


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda case: case["name"])
def test_shared_vector(case: dict[str, Any], settings: site_tokens.SiteTokenSettings) -> None:
    assert _reason(case["token"], settings) == case["reason"]


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda case: case["name"])
def test_a_site_token_reaches_no_other_verifier(
    case: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whatever is wrong with it, and with no site keys configured."""

    def other(token: str) -> tuple[Any, list[str]]:
        raise AssertionError("a site token reached the HS256 / provider path")

    monkeypatch.setattr(sidecar, "SITE_TOKEN_SETTINGS", site_tokens.SiteTokenSettings())
    monkeypatch.setattr(sidecar, "_resolve_key_and_algorithms", other)
    assert _refusal(case["token"]) == (401, "site_tokens_disabled")


@pytest.mark.parametrize("kid", ["site-a-1", "other"])
@pytest.mark.parametrize("rest", ["", ".x", ".x.y.z"])
def test_a_site_token_has_three_parts(
    rest: str, kid: str, settings: site_tokens.SiteTokenSettings
) -> None:
    header = vectors.make_token(header={"kid": kid}).split(".")[0]
    assert _reason(f"{header}{rest}", settings) == "bad_header"


@pytest.mark.parametrize("value", [False, True, "false"])
def test_a_b64_header_is_refused(value: object, settings: site_tokens.SiteTokenSettings) -> None:
    assert _reason(vectors.make_token(header={"b64": value}), settings) == "bad_header"


def _next_letter(text: str) -> str:
    """``text`` with other unused low bits in its last letter: the same bytes."""
    return text[:-1] + chr(ord(text[-1]) + 1)


@pytest.mark.parametrize(
    "respell",
    [
        _next_letter,
        lambda text: f"{text}==",
        lambda text: f"{text}!",
        lambda text: f"{text[:9]}\n{text[9:]}",
        lambda text: f"{text}\u00e9",
    ],
    ids=["unused-bits", "padding", "extra-character", "line-break", "not-ascii"],
)
def test_a_signature_has_one_spelling(
    respell: Callable[[str], str], settings: site_tokens.SiteTokenSettings
) -> None:
    signed, signature = vectors.make_token().rsplit(".", 1)
    assert _reason(f"{signed}.{signature}", settings) is None
    assert _reason(f"{signed}.{respell(signature)}", settings) == "bad_signature"


def test_a_signature_in_the_standard_alphabet_is_refused(
    settings: site_tokens.SiteTokenSettings,
) -> None:
    tokens = (vectors.make_token({"jti": f"j-{number}"}) for number in range(100))
    signed, signature = next(
        parts for parts in (token.rsplit(".", 1) for token in tokens) if set("-_") & set(parts[1])
    )
    respelt = signature.replace("-", "+").replace("_", "/")
    assert _reason(f"{signed}.{respelt}", settings) == "bad_signature"


def _resigned(token: str, index: int, respell: Callable[[str], str]) -> str:
    """``token`` with one part respelt, signed over that spelling."""
    parts = token.split(".")[:2]
    parts[index] = respell(parts[index])
    signed = ".".join(parts)
    return f"{signed}.{vectors._b64(vectors.SITE_A.sign(signed.encode()))}"


@pytest.mark.parametrize("index", [0, 1], ids=["header", "claims"])
@pytest.mark.parametrize(
    "respell",
    [
        _next_letter,
        lambda text: f"{text}=",
        lambda text: f"{text}\n\n\n\n",
        lambda text: f"{text}!!!!",
    ],
    ids=["unused-bits", "padding", "line-breaks", "extra-characters"],
)
def test_a_signed_part_has_one_spelling(
    index: int, respell: Callable[[str], str], settings: site_tokens.SiteTokenSettings
) -> None:
    """The signature is right for the odd spelling, and still refused."""
    # Both parts are one byte short of a full group: two unused bits, one "=".
    token = vectors.make_token({"jti": "j-1234"}, {"cty": "xy"})
    assert [len(part) % 4 for part in token.split(".")[:2]] == [3, 3]
    assert _reason(_resigned(token, index, str), settings) is None
    assert _reason(_resigned(token, index, respell), settings) == "bad_signature"


def test_the_spelling_is_judged_after_the_key_and_before_the_claims(
    settings: site_tokens.SiteTokenSettings,
) -> None:
    unknown = vectors.make_token(header={"kid": "other"})
    assert _reason(_resigned(unknown, 1, lambda text: f"{text}!"), settings) == "unknown_key"
    foreign = vectors.make_token({"iss": "https://other.example"})
    assert _reason(foreign, settings) == "wrong_issuer"
    assert _reason(_resigned(foreign, 1, lambda text: f"{text}!"), settings) == "bad_signature"


@pytest.mark.parametrize("index", [1, 2], ids=["claims", "signature"])
@pytest.mark.parametrize("text", ["\ud800", "\udc80", "\u00e9", "\0"])
def test_text_that_is_not_base64url_is_an_ordinary_refusal(
    index: int, text: str, settings: site_tokens.SiteTokenSettings
) -> None:
    parts = vectors.make_token().split(".")
    parts[index] += text
    assert _reason(".".join(parts), settings) == "bad_signature"


@pytest.mark.parametrize("index", [0, 1, 2], ids=["header", "claims", "signature"])
@pytest.mark.parametrize("site", [True, False], ids=["site", "hs256"])
def test_a_lone_surrogate_is_a_401_from_the_sidecar(
    site: bool,
    index: int,
    settings: site_tokens.SiteTokenSettings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sidecar, "SITE_TOKEN_SETTINGS", settings)
    monkeypatch.setattr(sidecar, "JWT_SECRET", SECRET)
    parts = (_live_token() if site else _hs256_token()).split(".")
    parts[index] += "\ud800"
    assert _refusal(".".join(parts))[0] == 401


# --- settings and key file ---------------------------------------------------


def test_one_server_may_have_several_site_names(key_file: Path) -> None:
    env = {**SITE_ENV, "JWT_SITE_NAME": "site-a, site-b", "JWT_SITE_KEYS_FILE": str(key_file)}
    settings = site_tokens.SiteTokenSettings.from_env(env)
    assert _reason(vectors.make_token({"aud": "site-b"}), settings) is None
    assert _reason(vectors.make_token({"aud": "site-a, site-b"}), settings) == "wrong_site"


@pytest.mark.parametrize("missing", ["JWT_SITE_NAME", "JWT_SITE_ISSUER", "JWT_SITE_KEYS_FILE"])
def test_a_part_of_the_site_settings_stops_the_start(missing: str, key_file: Path) -> None:
    env = {**SITE_ENV, "JWT_SITE_KEYS_FILE": str(key_file)}
    del env[missing]
    with pytest.raises(ValueError, match="set together"):
        site_tokens.SiteTokenSettings.from_env(env)


def test_site_names_without_a_name_stop_the_start(key_file: Path) -> None:
    for env in (
        {"JWT_SITE_NAME": ","},
        {**SITE_ENV, "JWT_SITE_NAME": ",", "JWT_SITE_KEYS_FILE": str(key_file)},
    ):
        with pytest.raises(ValueError, match="set together"):
            site_tokens.SiteTokenSettings.from_env(env)


GOOD_KEY = VECTORS["keys"]["keys"][0]


@pytest.mark.parametrize(
    "document",
    [
        [],
        {"keys": []},
        {"keys": ["text"]},
        {"keys": [{**GOOD_KEY, "d": "private"}]},
        {"keys": [{**GOOD_KEY, "kty": "EC"}]},
        {"keys": [{**GOOD_KEY, "crv": "X25519"}]},
        {"keys": [{**GOOD_KEY, "kid": ""}]},
        {"keys": [{**GOOD_KEY, "x": "c2hvcnQ"}]},
        {"keys": [GOOD_KEY, GOOD_KEY]},
    ],
    ids=["list", "empty", "text", "private", "kty", "crv", "kid", "short", "twice"],
)
def test_an_unusable_key_file_stops_the_start(document: object, key_file: Path) -> None:
    key_file.write_text(json.dumps(document), encoding="utf-8")
    with pytest.raises(ValueError, match="JWT_SITE_KEYS_FILE"):
        site_tokens.SiteTokenSettings.from_env({**SITE_ENV, "JWT_SITE_KEYS_FILE": str(key_file)})


def test_a_missing_key_file_stops_the_start(tmp_path: Path) -> None:
    env = {**SITE_ENV, "JWT_SITE_KEYS_FILE": str(tmp_path / "none.json")}
    with pytest.raises(ValueError, match="JWT_SITE_KEYS_FILE"):
        site_tokens.SiteTokenSettings.from_env(env)


@pytest.mark.parametrize(
    "value", ["0", "-1", "31d", "+5", "1_000", "\uff15", "0" * 10, "1" * 11, "00000000060"]
)
def test_an_unusable_lifetime_stops_the_start(value: str) -> None:
    with pytest.raises(ValueError, match="JWT_SITE_MAX_TTL_SEC"):
        site_tokens.SiteTokenSettings.from_env({"JWT_SITE_MAX_TTL_SEC": value})


@pytest.mark.parametrize(("value", "seconds"), [(" 0000000060 ", 60), ("9" * 10, 9999999999)])
def test_a_lifetime_has_at_most_ten_digits(value: str, seconds: int) -> None:
    found = site_tokens.SiteTokenSettings.from_env({"JWT_SITE_MAX_TTL_SEC": value})
    assert found.max_ttl_sec == seconds


def test_a_deeply_nested_key_file_is_refused_and_keeps_the_loaded_keys(
    settings: site_tokens.SiteTokenSettings, key_file: Path
) -> None:
    key_file.write_text("[" * 100_000, encoding="utf-8")
    assert _reason(vectors.make_token(header={"kid": "other"}), settings) == "unknown_key"
    assert _reason(vectors.make_token(), settings) is None
    with pytest.raises(ValueError, match="JWT_SITE_KEYS_FILE"):
        site_tokens.SiteTokenSettings.from_env({**SITE_ENV, "JWT_SITE_KEYS_FILE": str(key_file)})


def _write_keys(path: Path, *kids: str) -> None:
    keys = [{**GOOD_KEY, "kid": kid} for kid in kids]
    path.write_text(json.dumps({"keys": keys}), encoding="utf-8")


def test_a_changed_key_file_is_read_again_at_most_every_30_seconds(
    settings: site_tokens.SiteTokenSettings, key_file: Path, clock: list[float]
) -> None:
    third = vectors.make_token(header={"kid": "site-a-3"})
    fourth = vectors.make_token(header={"kid": "site-a-4x"})
    assert _reason(third, settings) == "unknown_key"
    _write_keys(key_file, "site-a-3")
    assert _reason(third, settings) is None
    assert _reason(vectors.make_token(), settings) == "unknown_key"

    _write_keys(key_file, "site-a-3", "site-a-4x")
    clock[0] += 29
    assert _reason(fourth, settings) == "unknown_key"
    clock[0] += 1
    assert _reason(fourth, settings) is None


def test_a_damaged_key_file_keeps_the_loaded_keys(
    settings: site_tokens.SiteTokenSettings, key_file: Path, clock: list[float]
) -> None:
    other = vectors.make_token(header={"kid": "site-a-3"})
    key_file.write_text("{", encoding="utf-8")
    assert _reason(other, settings) == "unknown_key"
    assert _reason(vectors.make_token(), settings) is None
    key_file.unlink()
    clock[0] += 30
    assert _reason(other, settings) == "unknown_key"
    assert _reason(vectors.make_token(), settings) is None


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("JWT_LEGACY_HS256", "refused"),
        ("JWT_IDP_DIRECT", "off"),
        ("JWT_IDP_CLIENT_CHECK", "enforced"),
        ("JWT_IDP_CLIENT_CHECK", "enforce"),
        ("JWT_IDP_CLIENT_CHECK", "report"),
        ("JWT_SITE_NAME", "site-a"),
    ],
)
def test_a_wrong_setting_stops_the_start(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    monkeypatch.setenv(name, value)
    spec = importlib.util.spec_from_file_location("sidecar_typo", sidecar.__file__)
    assert spec is not None and spec.loader is not None
    with pytest.raises(ValueError, match=name):
        spec.loader.exec_module(importlib.util.module_from_spec(spec))


def test_the_defaults_change_nothing() -> None:
    assert (sidecar.JWT_LEGACY_HS256, sidecar.JWT_IDP_DIRECT) == ("accept", "accept")
    assert (sidecar.JWT_IDP_CLIENT_CHECK, sidecar.JWT_IDP_CLIENT_IDS) == ("off", ())
    assert sidecar.SITE_TOKEN_SETTINGS.keys is None


# --- the sidecar -------------------------------------------------------------


def test_validate_takes_a_site_token(
    settings: site_tokens.SiteTokenSettings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sidecar, "SITE_TOKEN_SETTINGS", settings)
    client = TestClient(sidecar.app)
    good = client.get("/validate", headers={"Authorization": f"Bearer {_live_token()}"})
    assert good.status_code == 200
    assert (good.headers["x-user-id"], good.headers["x-project-id"]) == ("alice", "p-1")

    elsewhere = _live_token(aud="site-b")
    refused = client.get("/validate", headers={"Authorization": f"Bearer {elsewhere}"})
    assert refused.status_code == 401
    assert refused.headers["x-auth-error"] == "wrong_site"


def test_a_refusal_logs_the_reason_and_not_the_token(
    settings: site_tokens.SiteTokenSettings,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(sidecar, "SITE_TOKEN_SETTINGS", settings)
    token = _live_token(aud="site-b")
    with caplog.at_level(logging.DEBUG):
        assert _refusal(token) == (401, "wrong_site")
    assert "wrong_site" in caplog.text
    assert not any(part in caplog.text for part in token.split("."))


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> RSAPrivateKey:
    private_key, jwk = _rsa_material("current")
    _configure(monkeypatch, {"keys": [jwk]})
    monkeypatch.setattr(sidecar, "_token_report_logged", {})
    assert isinstance(private_key, RSAPrivateKey)
    return private_key


@pytest.mark.parametrize("setting", ["JWT_LEGACY_HS256", "JWT_IDP_DIRECT"])
def test_an_older_class_is_reported_then_refused(
    provider: RSAPrivateKey,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    clock: list[float],
    setting: str,
) -> None:
    tokens = {"JWT_LEGACY_HS256": _hs256_token(), "JWT_IDP_DIRECT": _rs256_token(provider)}
    token = tokens.pop(setting)
    (other,) = tokens.values()

    monkeypatch.setattr(sidecar, setting, "report")
    with caplog.at_level(logging.WARNING):
        for _ in range(3):
            user = sidecar.validate_jwt(token)["user_id"]
        sidecar.validate_jwt(other)
        assert _reports(caplog) == [f"token_report setting={setting} user={user!r}"]
        clock[0] += 60
        sidecar.validate_jwt(token)
    assert len(_reports(caplog)) == 2

    monkeypatch.setattr(sidecar, setting, "refuse")
    status, reason = _refusal(token)
    assert (status, reason) == (401, f"{setting.removeprefix('JWT_').lower()}_refused")
    assert sidecar.validate_jwt(other)["user_id"]


def test_a_refused_provider_token_asks_for_no_key(
    provider: RSAPrivateKey, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sidecar, "JWT_IDP_DIRECT", "refuse")
    monkeypatch.setattr(sidecar, "_fetch_jwks", lambda: pytest.fail("key set was fetched"))
    assert _refusal(_rs256_token(provider, kid="other")) == (401, "idp_direct_refused")


@pytest.mark.parametrize(
    ("claims", "accepted"),
    [
        ({"cid": "app-1"}, True),
        ({"cid": "app-2"}, False),
        ({"cid": ""}, False),
        ({"cid": None}, False),
        ({"cid": ["app-1"]}, True),
        ({"cid": ["app-1", "app-2"]}, False),
        ({"cid": "app-2", "aud": "app-1"}, False),
        ({"aud": "app-1"}, True),
        ({"aud": ["app-1"]}, True),
        ({"aud": ["r4-api", "app-1"]}, False),
        ({"aud": ["app-1", 7]}, False),
        ({"aud": []}, False),
        ({}, False),
        ({"aud": "r4-api"}, False),
    ],
)
def test_the_provider_client_check(
    provider: RSAPrivateKey,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    claims: dict[str, Any],
    accepted: bool,
) -> None:
    monkeypatch.setattr(sidecar, "JWT_AUDIENCE", "")
    monkeypatch.setattr(sidecar, "JWT_IDP_CLIENT_IDS", ("app-1",))
    token = _rs256_token(provider, **claims)

    monkeypatch.setattr(sidecar, "JWT_IDP_CLIENT_CHECK", "report")
    with caplog.at_level(logging.WARNING):
        assert sidecar.validate_jwt(token)["user_id"] == "scientist-1"
        sidecar.validate_jwt(token)
    assert len(_reports(caplog)) == (0 if accepted else 1)

    monkeypatch.setattr(sidecar, "JWT_IDP_CLIENT_CHECK", "enforce")
    if accepted:
        assert sidecar.validate_jwt(token)["user_id"] == "scientist-1"
    else:
        assert _refusal(token) == (401, "idp_client_refused")
    assert sidecar.validate_jwt(_hs256_token())["user_id"] == "alice"


# --- the provider's key set --------------------------------------------------


def test_unknown_kids_fetch_the_key_set_once_in_30_seconds(
    provider: RSAPrivateKey, monkeypatch: pytest.MonkeyPatch, clock: list[float]
) -> None:
    calls: list[int] = []
    other_key = _rsa_material("other")[1]

    def fetch() -> dict[str, Any]:
        calls.append(1)
        return {"keys": [other_key]}

    monkeypatch.setattr(sidecar, "_fetch_jwks", fetch)
    for number in range(3):
        assert _refusal(_rs256_token(provider, kid=f"made-up-{number}"))[0] == 401
    assert len(calls) == 1
    clock[0] += 30
    assert _refusal(_rs256_token(provider, kid="made-up"))[0] == 401
    assert len(calls) == 2


@pytest.mark.parametrize(
    "answer",
    [
        httpx.ConnectError("down"),
        ValueError("not json"),
        ["text"],
        {"keys": ["text"]},
        {"keys": []},
        {},
    ],
    ids=["transport", "not-json", "list", "text-key", "empty", "no-keys"],
)
def test_an_unreadable_key_set_is_a_typed_503(
    provider: RSAPrivateKey, monkeypatch: pytest.MonkeyPatch, answer: object
) -> None:
    def fetch() -> object:
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(sidecar, "_fetch_jwks", fetch)
    unknown = {"Authorization": f"Bearer {_rs256_token(provider, kid='next')}"}
    client = TestClient(sidecar.app)
    for _ in range(2):  # the second one is answered without a new download
        response = client.get("/validate", headers=unknown)
        assert response.status_code == 503
        assert response.headers["x-auth-error"] == "idp_keys_unavailable"
    known = {"Authorization": f"Bearer {_rs256_token(provider)}"}
    assert client.get("/validate", headers=known).status_code == 200


# --- the start check for the development secret ------------------------------


def _start_check(**changes: Any) -> None:
    values = {
        "jwt_secret": sidecar.DEFAULT_DEV_JWT_SECRET,
        "gateway_environment": "production",
        "bind_host": "0.0.0.0",
        "allow_insecure_dev_auth": False,
        **changes,
    }
    sidecar.validate_auth_config(**values)


def test_the_development_secret_stops_the_start_with_a_key_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sidecar, "JWT_JWKS_URL", "https://idp.example/jwks")
    for mode in ("accept", "report"):
        with pytest.raises(RuntimeError, match="JWT_SECRET.*JWT_LEGACY_HS256=refuse"):
            _start_check(jwt_legacy_hs256=mode)
    _start_check(jwt_legacy_hs256="refuse")
    _start_check(jwt_secret="a-real-secret")


# --- web login ---------------------------------------------------------------


def _web_login() -> httpx.Response:
    with TestClient(sidecar.app) as client:
        response: httpx.Response = client.post(
            "/auth/web-login", data={"token": _hs256_token()}, follow_redirects=False
        )
    return response


@pytest.fixture
def login_umrs(live_umrs: _LiveUmrs, monkeypatch: pytest.MonkeyPatch) -> _LiveUmrs:  # noqa: F811
    monkeypatch.setattr(sidecar, "JWT_SECRET", SECRET)
    return live_umrs


def test_a_disabled_account_gets_no_cookie(
    login_umrs: _LiveUmrs, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows: list[sidecar.AuditEntry] = []

    async def record(entry: sidecar.AuditEntry) -> None:
        rows.append(entry)

    monkeypatch.setattr(sidecar, "log_audit", record)
    login_umrs.disabled = True
    response = _web_login()
    assert response.status_code == 403
    assert "x-auth-error" not in response.headers  # the audit row has the reason
    assert "set-cookie" not in response.headers
    (row,) = rows
    assert (row.action, row.resource_id, row.user_id) == (
        "auth.failed",
        "account_disabled",
        "alice",
    )


@pytest.mark.parametrize("mode", ["live", "enforce"])
@pytest.mark.parametrize("fail", [False, True])
def test_a_member_logs_in_also_when_umrs_is_down(
    login_umrs: _LiveUmrs, monkeypatch: pytest.MonkeyPatch, mode: str, fail: bool
) -> None:
    monkeypatch.setattr(sidecar, "GATEWAY_PROJECT_MEMBERSHIP", mode)
    login_umrs.fail = fail
    response = _web_login()
    assert response.status_code == 302
    assert "r4_jwt=" in response.headers["set-cookie"]
    assert login_umrs.calls == 1


@pytest.mark.parametrize(
    ("memberships", "status"), [(["p-9"], 302), ([], 403)], ids=["other-project", "none"]
)
def test_a_revoked_token_project_blocks_login_only_without_another(
    login_umrs: _LiveUmrs, monkeypatch: pytest.MonkeyPatch, memberships: list[str], status: int
) -> None:
    """``/validate`` serves this token when the request selects a live project."""
    monkeypatch.setattr(sidecar, "GATEWAY_PROJECT_MEMBERSHIP", "enforce")
    login_umrs.memberships = memberships
    response = _web_login()
    assert response.status_code == status
    assert ("set-cookie" in response.headers) == (status == 302)


def test_a_disabled_account_with_another_project_gets_no_cookie(
    login_umrs: _LiveUmrs, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sidecar, "GATEWAY_PROJECT_MEMBERSHIP", "enforce")
    login_umrs.memberships = ["p-9"]
    login_umrs.disabled = True
    response = _web_login()
    assert response.status_code == 403
    assert "set-cookie" not in response.headers


def test_the_image_and_both_workflows_name_the_new_files() -> None:
    root = Path(__file__).resolve().parents[2]
    dockerfile = (Path(__file__).parent / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY site_tokens.py ." in dockerfile
    for name in ("ci.yaml", "gateway-ci.yaml"):
        workflow = root / ".github/workflows" / name
        if workflow.is_file():  # not in the public export or an image build context
            assert "sidecar/test_site_tokens.py" in workflow.read_text(encoding="utf-8")
