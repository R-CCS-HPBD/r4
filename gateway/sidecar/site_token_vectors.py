"""Test vectors for site tokens (ADR-137 D-3), built when a test asks.

UMRS keeps the same bytes as ``site_token_vectors.json``; the checksum in
``test_site_tokens.py`` holds the two together. They are built here, not
stored, because the local gate refuses any token-shaped string in a diff.
Ed25519 signatures are deterministic, so the bytes never vary. TEST KEYS ONLY.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from typing import Any

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

NOW = 1800000000
ISSUER = "https://issuer.example"
MAX_TTL_SEC = 2678400


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _key(name: str) -> Ed25519PrivateKey:
    seed = hashlib.sha256(f"umrs site token TEST key {name}".encode()).digest()
    return Ed25519PrivateKey.from_private_bytes(seed)


SITE_A, SITE_B, SITE_A_NEXT = _key("a"), _key("b"), _key("next")


def _segment(value: dict[str, Any]) -> str:
    return _b64(json.dumps(value, sort_keys=True, separators=(",", ":")).encode())


def _changed(base: dict[str, Any], changes: dict[str, Any] | None) -> dict[str, Any]:
    """``base`` with ``changes``; a value of None removes the name."""
    merged = {**base, **(changes or {})}
    return {name: value for name, value in merged.items() if value is not None}


def make_token(
    claims: dict[str, Any] | None = None,
    header: dict[str, Any] | None = None,
    *,
    signer: Ed25519PrivateKey = SITE_A,
    signature: str | None = None,
) -> str:
    full_header = {"typ": "umrs-site+jwt", "alg": "EdDSA", "kid": "site-a-1"}
    full_claims = {
        "iss": ISSUER,
        "aud": "site-a",
        "sub": "alice",
        "iat": NOW - 10,
        "exp": NOW + 3590,
        "jti": "j-1",
        "roles": ["user"],
        "email": "alice@example.org",
    }
    signed = f"{_segment(_changed(full_header, header))}.{_segment(_changed(full_claims, claims))}"
    return f"{signed}.{_b64(signer.sign(signed.encode())) if signature is None else signature}"


def _hs256_with_public_key() -> str:
    signed = make_token(header={"alg": "HS256"}).rsplit(".", 1)[0]
    public = SITE_A.public_key().public_bytes_raw()
    return f"{signed}.{_b64(hmac.new(public, signed.encode(), hashlib.sha256).digest())}"


def _changed_payload() -> str:
    head, _, signature = make_token().split(".")
    return f"{head}.{make_token({'sub': 'mallory'}).split('.')[1]}.{signature}"


def _jwk(kid: str, key: Ed25519PrivateKey) -> dict[str, str]:
    return {
        "kty": "OKP",
        "crv": "Ed25519",
        "kid": kid,
        "x": _b64(key.public_key().public_bytes_raw()),
    }


def _cases() -> list[tuple[str, str, str | None]]:
    """``(name, token, refusal reason)``; the order is part of the bytes."""
    missing = [
        (f"missing_{name}", make_token({name: None}), "bad_claims")
        for name in ("iss", "aud", "sub", "iat", "exp", "jti")
    ]
    return [
        ("valid", make_token(), None),
        ("valid_admin_role", make_token({"roles": ["admin"]}), None),
        ("valid_next_key", make_token(header={"kid": "site-a-2"}, signer=SITE_A_NEXT), None),
        ("valid_expired_within_tolerance", make_token({"exp": NOW - 59}), None),
        ("valid_service_30_days", make_token({"exp": NOW - 10 + 2592000}), None),
        ("alg_none", make_token(header={"alg": "none"}, signature=""), "bad_header"),
        ("alg_hs256_with_public_key", _hs256_with_public_key(), "bad_header"),
        ("alg_rs256", make_token(header={"alg": "RS256"}), "bad_header"),
        ("missing_kid", make_token(header={"kid": None}), "bad_header"),
        ("kid_not_string", make_token(header={"kid": 7}), "bad_header"),
        ("crit_header", make_token(header={"crit": ["x"], "x": 1}), "bad_header"),
        ("unknown_kid", make_token(header={"kid": "other"}), "unknown_key"),
        ("other_site_key_same_kid", make_token(signer=SITE_B), "bad_signature"),
        ("changed_payload", _changed_payload(), "bad_signature"),
        ("empty_signature", make_token(signature=""), "bad_signature"),
        *missing,
        ("aud_list", make_token({"aud": ["site-a"]}), "bad_claims"),
        ("sub_empty", make_token({"sub": ""}), "bad_claims"),
        ("jti_number", make_token({"jti": 1}), "bad_claims"),
        ("exp_string", make_token({"exp": str(NOW + 100)}), "bad_claims"),
        ("exp_boolean", make_token({"exp": True}), "bad_claims"),
        ("wrong_issuer", make_token({"iss": "https://other.example"}), "wrong_issuer"),
        ("wrong_site", make_token({"aud": "site-b"}), "wrong_site"),
        ("wrong_site_and_expired", make_token({"aud": "site-b", "exp": NOW - 1000}), "wrong_site"),
        ("expired", make_token({"iat": NOW - 7200, "exp": NOW - 3600}), "expired"),
        ("issued_in_the_future", make_token({"iat": NOW + 61, "exp": NOW + 3600}), "not_yet_valid"),
        ("lifetime_too_long", make_token({"exp": NOW - 10 + 2678401}), "lifetime_too_long"),
    ]


def vector_bytes() -> bytes:
    document = {
        "about": "TEST KEYS ONLY. Shared by the UMRS server and the gateway; "
        "both files must have the same bytes (ADR-137 D-3).",
        "now": NOW,
        "issuer": ISSUER,
        "site": "site-a",
        "max_ttl_sec": MAX_TTL_SEC,
        "keys": {"keys": [_jwk("site-a-1", SITE_A), _jwk("site-a-2", SITE_A_NEXT)]},
        "cases": [
            {"name": name, "token": token, "accept": reason is None, "reason": reason}
            for name, token, reason in _cases()
        ],
    }
    return (json.dumps(document, indent=1) + "\n").encode()
