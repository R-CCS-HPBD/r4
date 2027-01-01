"""Site tokens (ADR-137 D-3): settings, public keys and the verifier.

UMRS applies the same rules in its own module, which the sidecar must not
import; ``site_token_vectors.json`` has the same bytes in both test suites.
"""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from jwt.utils import base64url_decode, base64url_encode

logger = logging.getLogger(__name__)

SITE_TOKEN_TYPE = "umrs-site+jwt"
CLOCK_TOLERANCE_SEC = 60
DEFAULT_MAX_TTL_SEC = 2678400  # 31 days
KEY_RELOAD_SEC = 30.0


class SiteTokenError(Exception):
    """A refused site token. ``reason`` is a fixed code, never token text."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# =============================================================================
# Settings
# =============================================================================


def mode_setting(env: Mapping[str, str], name: str, modes: tuple[str, ...]) -> str:
    """One of ``modes``; unset or blank is the first. A typo stops the start."""
    value = env.get(name, "").strip().lower() or modes[0]
    if value not in modes:
        raise ValueError(f"{name} must be one of: {', '.join(modes)}")
    return value


def list_setting(env: Mapping[str, str], name: str) -> tuple[str, ...]:
    return tuple(item.strip() for item in env.get(name, "").split(",") if item.strip())


def idp_client_settings(env: Mapping[str, str]) -> tuple[tuple[str, ...], str]:
    """``(JWT_IDP_CLIENT_IDS, JWT_IDP_CLIENT_CHECK)``."""
    client_ids = list_setting(env, "JWT_IDP_CLIENT_IDS")
    mode = mode_setting(env, "JWT_IDP_CLIENT_CHECK", ("off", "report", "enforce"))
    if mode != "off" and not client_ids:
        raise ValueError(f"JWT_IDP_CLIENT_CHECK={mode} needs JWT_IDP_CLIENT_IDS")
    return client_ids, mode


def _max_ttl_setting(env: Mapping[str, str]) -> int:
    raw = env.get("JWT_SITE_MAX_TTL_SEC", "").strip()
    if not raw:
        return DEFAULT_MAX_TTL_SEC
    # Plain digits only: int() alone also takes "+5", "1_000" and other scripts.
    if not re.fullmatch(r"[0-9]{1,10}", raw) or int(raw) == 0:
        raise ValueError(
            "JWT_SITE_MAX_TTL_SEC must be a number of seconds above 0, at most ten digits"
        )
    return int(raw)


def _public_key(entry: object) -> tuple[str, Ed25519PublicKey]:
    """The ``kid`` and key of one key-file entry."""
    if not isinstance(entry, dict):
        raise ValueError("a site key is not an object")
    if "d" in entry:
        raise ValueError("the site key file must hold public keys only")
    if entry.get("kty") != "OKP" or entry.get("crv") != "Ed25519":
        raise ValueError("a site key is not an Ed25519 key")
    kid, x = entry.get("kid"), entry.get("x")
    if not isinstance(kid, str) or not kid or not isinstance(x, str):
        raise ValueError("a site key has no usable kid or x")
    return kid, Ed25519PublicKey.from_public_bytes(base64url_decode(x))


def _load_keys(path: Path) -> dict[str, Ed25519PublicKey]:
    try:
        document = json.loads(path.read_bytes())
    except RecursionError as exc:
        raise ValueError("the site key file is nested too deeply") from exc
    entries = document.get("keys") if isinstance(document, dict) else None
    if not isinstance(entries, list) or not entries:
        raise ValueError("the site key file has no keys")
    keys = dict(_public_key(entry) for entry in entries)
    if len(keys) != len(entries):
        raise ValueError("two site keys have the same kid")
    return keys


def _stamp(path: Path) -> tuple[int, int, int]:
    stat = path.stat()
    return stat.st_mtime_ns, stat.st_size, stat.st_ino


class SiteKeys:
    """The public keys of the key file, read again when a ``kid`` is unknown
    and the file has changed, at most once every ``KEY_RELOAD_SEC``."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._read_at = float("-inf")
        self._stamp = _stamp(path)  # before the read: a later change is then seen
        self._keys = _load_keys(path)

    def find(self, kid: str) -> Ed25519PublicKey | None:
        if kid not in self._keys and time.monotonic() - self._read_at >= KEY_RELOAD_SEC:
            self._reload()
        return self._keys.get(kid)

    def _reload(self) -> None:
        try:
            stamp = _stamp(self._path)
            if stamp == self._stamp:
                return
            self._read_at = time.monotonic()
            self._keys = _load_keys(self._path)
            self._stamp = stamp
        except (OSError, ValueError) as exc:
            self._read_at = time.monotonic()
            logger.warning("site key file not usable, keeping the loaded keys: %s", exc)


@dataclass(frozen=True)
class SiteTokenSettings:
    """``keys`` is None when site tokens are not configured."""

    issuer: str = ""
    sites: tuple[str, ...] = ()
    keys: SiteKeys | None = None
    max_ttl_sec: int = DEFAULT_MAX_TTL_SEC

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> SiteTokenSettings:
        """Key file, site name and issuer: all set, or none."""
        max_ttl_sec = _max_ttl_setting(env)
        key_file = env.get("JWT_SITE_KEYS_FILE", "").strip()
        issuer = env.get("JWT_SITE_ISSUER", "").strip()
        sites = list_setting(env, "JWT_SITE_NAME")
        given = [bool(key_file), bool(issuer), bool(env.get("JWT_SITE_NAME", "").strip())]
        if not any(given):
            return cls(max_ttl_sec=max_ttl_sec)
        if not all(given) or not sites:
            raise ValueError(
                "JWT_SITE_KEYS_FILE, JWT_SITE_NAME and JWT_SITE_ISSUER must be set together"
            )
        try:
            keys = SiteKeys(Path(key_file))
        except (OSError, ValueError) as exc:
            raise ValueError(f"JWT_SITE_KEYS_FILE is not usable: {exc}") from exc
        return cls(issuer=issuer, sites=sites, keys=keys, max_ttl_sec=max_ttl_sec)


# =============================================================================
# Verification
# =============================================================================


def _unverified_header(token: str) -> dict[str, Any]:
    """The token's header, ``{}`` when unreadable.

    Not ``jwt.get_unverified_header``: it raises on a header this class must
    refuse itself (a ``kid`` that is not a string), which would send the token
    to another verifier. The decoding is the library's own.
    """
    try:
        header = json.loads(base64url_decode(token.split(".", 1)[0]))
    except (ValueError, RecursionError):
        return {}
    return header if isinstance(header, dict) else {}


def is_site_token(token: str) -> bool:
    """Whether the header names the site-token class; nothing is verified."""
    return _unverified_header(token).get("typ") == SITE_TOKEN_TYPE


def _header_kid(token: str) -> str:
    header = _unverified_header(token)
    kid = header.get("kid")
    if header.get("typ") != SITE_TOKEN_TYPE or header.get("alg") != "EdDSA":
        raise SiteTokenError("bad_header")
    if not header.keys().isdisjoint(("crit", "b64")):  # whatever their value
        raise SiteTokenError("bad_header")
    if token.count(".") != 2 or not isinstance(kid, str) or not kid:
        raise SiteTokenError("bad_header")
    return kid


def _is_canonical_base64url(text: str) -> bool:
    """Whether ``text`` is the one unpadded spelling of the bytes it holds."""
    try:
        return bool(base64url_encode(base64url_decode(text)).decode("ascii") == text)
    except ValueError:
        return False


def _signed_claims(token: str, key: Ed25519PublicKey) -> dict[str, Any]:
    if not all(_is_canonical_base64url(segment) for segment in token.split(".")):
        raise SiteTokenError("bad_signature")
    try:
        payload = jwt.PyJWS().decode(token, key, algorithms=["EdDSA"])
    except jwt.PyJWTError as exc:
        raise SiteTokenError("bad_signature") from exc
    try:
        claims = json.loads(payload)
    except (ValueError, RecursionError) as exc:
        raise SiteTokenError("bad_claims") from exc
    if not isinstance(claims, dict):
        raise SiteTokenError("bad_claims")
    return claims


def _check_shapes(claims: dict[str, Any]) -> None:
    texts = [claims.get(name) for name in ("iss", "aud", "sub", "jti")]
    times = [claims.get(name) for name in ("iat", "exp")]
    # type() and not isinstance(): a boolean is an int.
    if not all(isinstance(text, str) and text for text in texts) or any(
        type(value) is not int for value in times
    ):
        raise SiteTokenError("bad_claims")


def _check_claims(claims: dict[str, Any], settings: SiteTokenSettings, now: float) -> None:
    _check_shapes(claims)
    if claims["iss"] != settings.issuer:
        raise SiteTokenError("wrong_issuer")
    if claims["aud"] not in settings.sites:
        raise SiteTokenError("wrong_site")
    if claims["exp"] <= now - CLOCK_TOLERANCE_SEC:
        raise SiteTokenError("expired")
    if claims["iat"] > now + CLOCK_TOLERANCE_SEC:
        raise SiteTokenError("not_yet_valid")
    if claims["exp"] - claims["iat"] > settings.max_ttl_sec:
        raise SiteTokenError("lifetime_too_long")


def verify_site_token(
    token: str, settings: SiteTokenSettings, *, now: float | None = None
) -> dict[str, Any]:
    """The claims of a valid site token; else ``SiteTokenError`` with the
    first reason in the order header, key, signature, claims."""
    if settings.keys is None:
        raise SiteTokenError("site_tokens_disabled")
    key = settings.keys.find(_header_kid(token))
    if key is None:
        raise SiteTokenError("unknown_key")
    claims = _signed_claims(token, key)
    _check_claims(claims, settings, time.time() if now is None else now)
    return claims
