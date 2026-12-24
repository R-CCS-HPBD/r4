"""Real HS256/RS256 validation after the PyJWT migration."""

import json
import time
from typing import Any

import jwt
import main as sidecar
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from jwt.algorithms import RSAAlgorithm

SECRET = "test-sidecar-hmac-key-not-for-production"


def _configure(monkeypatch: pytest.MonkeyPatch, jwks: dict[str, Any] | None) -> None:
    monkeypatch.setattr(sidecar, "JWT_SECRET", SECRET)
    monkeypatch.setattr(sidecar, "JWT_ALGORITHM", "HS256")
    monkeypatch.setattr(sidecar, "JWT_JWKS_URL", "https://idp.example/jwks")
    monkeypatch.setattr(sidecar, "JWT_ISSUER", "https://idp.example/")
    monkeypatch.setattr(sidecar, "JWT_AUDIENCE", "r4-api")
    monkeypatch.setattr(sidecar, "JWT_REQUIRE_EXP", True)
    monkeypatch.setattr(sidecar, "JWT_REQUIRE_SUB", True)
    monkeypatch.setattr(sidecar, "_jwks_cache", jwks)
    monkeypatch.setattr(sidecar, "_jwks_fetched_at", float("-inf"))
    monkeypatch.setattr(sidecar, "_jwks_fetch_failed", False)


def _rsa_material(kid: str) -> tuple[Any, dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = {
        "kid": kid,
        "alg": "RS256",
        "use": "sig",
        **json.loads(RSAAlgorithm.to_jwk(private_key.public_key())),
    }
    return private_key, jwk


def _rs256_token(private_key: Any, kid: str = "current", **overrides: Any) -> str:
    now = int(time.time())
    payload = {
        "sub": "scientist-1",
        "project_id": "project-1",
        "roles": ["user"],
        "iss": "https://idp.example/",
        "aud": "r4-api",
        "iat": now,
        "exp": now + 300,
        **overrides,
    }
    return str(jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": kid}))


def test_rs256_jwks_round_trip_and_wrong_signature(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_key, jwk = _rsa_material("current")
    _configure(monkeypatch, {"keys": [jwk]})

    claims = sidecar.validate_jwt(_rs256_token(private_key))
    assert claims["user_id"] == "scientist-1"
    assert claims["project_id"] == "project-1"

    other_key, _ = _rsa_material("current")
    with pytest.raises(HTTPException) as error:
        sidecar.validate_jwt(_rs256_token(other_key))
    assert error.value.status_code == 401


def test_jwks_cache_miss_refreshes_once_for_rotation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_key, rotated = _rsa_material("rotated")
    calls = []

    def fetch() -> dict[str, Any]:
        calls.append(1)
        return {"keys": [rotated]}

    _configure(monkeypatch, {"keys": []})
    monkeypatch.setattr(sidecar, "_fetch_jwks", fetch)
    claims = sidecar.validate_jwt(_rs256_token(private_key, kid="rotated"))
    assert claims["user_id"] == "scientist-1"
    assert calls == [1]


def test_hs256_api_token_still_works_beside_jwks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, jwk = _rsa_material("current")
    _configure(monkeypatch, {"keys": [jwk]})
    now = int(time.time())
    token = jwt.encode(
        {"sub": "api-user", "project_id": "project-1", "exp": now + 300},
        SECRET,
        algorithm="HS256",
    )
    assert sidecar.validate_jwt(token)["user_id"] == "api-user"


def test_malformed_jwks_key_is_a_typed_auth_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_key, _ = _rsa_material("broken")
    _configure(monkeypatch, {"keys": [{"kid": "broken", "kty": "RSA"}]})
    with pytest.raises(HTTPException) as error:
        sidecar.validate_jwt(_rs256_token(private_key, kid="broken"))
    assert error.value.status_code == 401
    assert "Invalid RS256 JWKS key" in str(error.value.detail)


def test_hs_token_cannot_use_a_jwks_kid_to_change_algorithms(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, jwk = _rsa_material("current")
    _configure(monkeypatch, {"keys": [jwk]})
    now = int(time.time())
    token = jwt.encode(
        {"sub": "api-user", "project_id": "project-1", "exp": now + 300},
        SECRET,
        algorithm="HS256",
        headers={"kid": "current"},
    )
    with pytest.raises(HTTPException) as error:
        sidecar.validate_jwt(token)
    assert error.value.status_code == 401
    assert "alg value is not allowed" in str(error.value.detail)
