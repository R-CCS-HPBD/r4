"""Auth sidecar for NGINX Gateway validation, audit, and file access control."""

import hashlib
import hmac
import ipaddress
import logging
import os
import posixpath
import re
import time
from datetime import datetime
from html import escape as html_escape
from typing import Any, NamedTuple
from urllib.parse import quote, unquote, urlencode

import asyncpg
import console_login
import httpx
import jwt
import site_tokens
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from jwt import PyJWTError as JWTError
from jwt.types import Options
from pydantic import BaseModel

logger = logging.getLogger(__name__)

DEFAULT_DEV_JWT_SECRET = "dev-secret-change-in-production"
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}

# =============================================================================
# Configuration
# =============================================================================

# JWT settings — must match the Python Gateway's JWT_SECRET
JWT_SECRET = os.environ.get("JWT_SECRET", DEFAULT_DEV_JWT_SECRET)
JWT_ALGORITHM = os.environ.get("JWT_ALGORITHM", "HS256")
JWT_ISSUER = os.environ.get("JWT_ISSUER", "")  # empty = no issuer check
JWT_AUDIENCE = os.environ.get("JWT_AUDIENCE", "")  # empty = no audience check
JWT_REQUIRE_EXP = os.environ.get("JWT_REQUIRE_EXP", "true").lower() == "true"
JWT_REQUIRE_SUB = os.environ.get("JWT_REQUIRE_SUB", "true").lower() == "true"
GATEWAY_ALLOW_INSECURE_DEV_AUTH = os.environ.get(
    "GATEWAY_ALLOW_INSECURE_DEV_AUTH", "false"
).strip().lower() in {"1", "true", "yes", "on"}

# OIDC / JWKS settings for RS256 token validation (e.g. Okta)
JWT_JWKS_URL = os.environ.get(
    "JWT_JWKS_URL", ""
)  # e.g. https://dev-XXX.okta.com/oauth2/default/v1/keys

# Default project_id assigned to IdP tokens that lack a project claim.
# Set this when ALL users share a single project (common for institutional Okta).
JWT_DEFAULT_PROJECT = os.environ.get("JWT_DEFAULT_PROJECT", "")  # e.g. "default"

# ADR-137: site tokens (JWT_SITE_*), and whether the two older classes are
# still taken: accept, report (accept and log the user) or refuse.
SITE_TOKEN_SETTINGS = site_tokens.SiteTokenSettings.from_env(os.environ)
_TOKEN_CLASS_MODES = ("accept", "report", "refuse")
JWT_LEGACY_HS256 = site_tokens.mode_setting(os.environ, "JWT_LEGACY_HS256", _TOKEN_CLASS_MODES)
JWT_IDP_DIRECT = site_tokens.mode_setting(os.environ, "JWT_IDP_DIRECT", _TOKEN_CLASS_MODES)
# The login applications whose provider tokens count here (off/report/enforce).
JWT_IDP_CLIENT_IDS, JWT_IDP_CLIENT_CHECK = site_tokens.idp_client_settings(os.environ)
# The login issuer the web console logs in at (CONSOLE_LOGIN_*); None = the
# form for a pasted token.
CONSOLE_LOGIN = console_login.ConsoleLogin.from_env(os.environ, SITE_TOKEN_SETTINGS.sites)

# S3/MinIO settings
S3_ENDPOINT = os.environ.get("S3_ENDPOINT", "http://minio:9000")
S3_ACCESS_KEY = os.environ.get("S3_ACCESS_KEY", "minioadmin")
S3_SECRET_KEY = os.environ.get("S3_SECRET_KEY", "minioadmin")
S3_BUCKET = os.environ.get("S3_BUCKET", "r4-data")
PRESIGNED_TTL_SECONDS = int(os.environ.get("PRESIGNED_TTL_SECONDS", "3600"))

# Database
DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://r4:r4-dev@postgres:5432/r4")

# UMRS authorization
UMRS_BASE_URL = os.environ.get("UMRS_BASE_URL", "http://umrs:8000").rstrip("/")
# ADR-097: which project a request acts in is decided here, per request,
# against the user's live memberships (UMRS GET /umrs/projects). token =
# the token's project only (pre-ADR-097); live = the client may select any
# live membership; enforce = the token's own project must be live too.
GATEWAY_PROJECT_MEMBERSHIP = os.environ.get("GATEWAY_PROJECT_MEMBERSHIP", "token").strip().lower()
# ADR-135 D-2: whether an admin token counts at this venue. off = the token's
# role alone; report = the same, and each use is logged with the caller's role
# in this venue's UMRS record; enforce = the record must be an admin too. This
# covers the signed identity the gateway sends. UMRS also reads the bearer
# token itself, so the rule holds only with UMRS_VENUE_ADMIN=enforce as well.
GATEWAY_VENUE_ADMIN = os.environ.get("GATEWAY_VENUE_ADMIN", "").strip().lower() or "off"
if GATEWAY_VENUE_ADMIN not in ("off", "report", "enforce"):  # a typo must not mean off
    raise ValueError("GATEWAY_VENUE_ADMIN must be off, report or enforce")
MEMBERSHIP_CACHE_TTL_SEC = float(os.environ.get("GATEWAY_MEMBERSHIP_CACHE_TTL_SEC", "30"))
MEMBERSHIP_LOOKUP_TIMEOUT_SEC = float(os.environ.get("GATEWAY_MEMBERSHIP_TIMEOUT_SEC", "3"))

# ADR-088 W0: an ``auth.failed`` row carries a keyed fingerprint of the
# client address, never the address. A site that wants fingerprints to stay
# stable across restarts sets GATEWAY_AUDIT_IP_KEY; otherwise each process
# draws its own key (bursts are still counted within one process lifetime).
_AUDIT_IP_KEY = os.environ.get("GATEWAY_AUDIT_IP_KEY", "").encode() or os.urandom(32)
# The fingerprint is of the client, not of nginx: when the peer is a trusted
# proxy (nginx on loopback by default), its X-Real-IP names the client. A
# containerised deployment lists its nginx address or network here.
_TRUSTED_PROXIES = tuple(
    ipaddress.ip_network(item.strip(), strict=False)
    for item in os.environ.get("GATEWAY_TRUSTED_PROXIES", "127.0.0.1/32,::1/128").split(",")
    if item.strip()
)

# Environment
GATEWAY_ENVIRONMENT = os.environ.get("GATEWAY_ENVIRONMENT", "development")
SIDECAR_BIND_HOST = os.environ.get("SIDECAR_BIND_HOST", os.environ.get("GATEWAY_HOST", "127.0.0.1"))


def _is_loopback_host(host: str) -> bool:
    """Return True when ``host`` binds only to the local machine."""
    return host.strip().lower() in LOOPBACK_HOSTS


def validate_auth_config(
    *,
    jwt_secret: str = JWT_SECRET,
    jwt_legacy_hs256: str = JWT_LEGACY_HS256,
    gateway_environment: str = GATEWAY_ENVIRONMENT,
    bind_host: str = SIDECAR_BIND_HOST,
    allow_insecure_dev_auth: bool = GATEWAY_ALLOW_INSECURE_DEV_AUTH,
) -> None:
    """Reject unsafe sidecar auth defaults before serving requests."""
    # A provider key set does not replace the shared secret: tokens without a
    # ``kid`` are still checked with it, unless that class is refused.
    if jwt_legacy_hs256 == "refuse":
        return
    if jwt_secret != DEFAULT_DEV_JWT_SECRET:
        return

    error = _default_secret_validation_error(
        gateway_environment,
        bind_host,
        allow_insecure_dev_auth,
    )
    if error is not None:
        raise RuntimeError(error)


# Well-known default credentials that must be overridden in production.
_WEAK_S3_CREDENTIALS = {"minioadmin", "minioadmin123", "admin", "password", ""}


def validate_s3_config(
    *,
    access_key: str = S3_ACCESS_KEY,
    secret_key: str = S3_SECRET_KEY,
    endpoint: str = S3_ENDPOINT,
    environment: str = GATEWAY_ENVIRONMENT,
) -> None:
    """Reject well-known default S3 credentials in staging/production."""
    if environment.lower() in {"development", "dev", "test"}:
        return
    if access_key.lower() in _WEAK_S3_CREDENTIALS or secret_key in _WEAK_S3_CREDENTIALS:
        raise RuntimeError(
            "S3_ACCESS_KEY and S3_SECRET_KEY must be explicitly configured "
            "in staging/production environments"
        )


def _default_secret_validation_error(
    gateway_environment: str,
    bind_host: str,
    allow_insecure_dev_auth: bool,
) -> str | None:
    """Return an error message for unsafe built-in secret usage."""
    environment = gateway_environment.lower()
    is_local_dev = environment in {"development", "dev", "test"}
    is_loopback = _is_loopback_host(bind_host)
    if is_loopback and (is_local_dev or allow_insecure_dev_auth):
        return None

    if allow_insecure_dev_auth and not is_loopback:
        return "GATEWAY_ALLOW_INSECURE_DEV_AUTH requires SIDECAR_BIND_HOST to bind only to loopback"
    if is_local_dev and not is_loopback:
        return (
            "The built-in development JWT secret may only be used with a loopback SIDECAR_BIND_HOST"
        )
    return (
        "JWT_SECRET must be explicitly configured when GATEWAY_ENVIRONMENT is not development "
        "or test; a gateway that takes no JWT_SECRET tokens sets JWT_LEGACY_HS256=refuse"
    )


# =============================================================================
# Application
# =============================================================================

app = FastAPI(
    title="Gateway Auth Sidecar",
    description="Authentication and audit service for R4 Platform Gateway",
    version="1.0.0",
)

logging.getLogger("uvicorn.access").addFilter(console_login.HideCallbackQuery())
console_login.leave_untraced(os.environ)

# WP-12 round 2: optional OTel (no-op unless OTEL_EXPORTER_OTLP_ENDPOINT).
try:
    from otel import setup_otel

    setup_otel(app, service_label="gateway-auth-sidecar")
except Exception:  # noqa: BLE001 — tracing must never gate the sidecar boot
    import logging as _logging

    _logging.getLogger(__name__).warning("OTel sidecar boot skipped", exc_info=True)

# Mount SAML SP routes when enabled
try:
    from saml_sp import (
        SAML_COOKIE_NAME,
        SAML_COOKIE_SECURE,
        SAML_ENABLED,
        extract_saml_session_token,
    )
    from saml_sp import router as saml_router

    if SAML_ENABLED:
        app.include_router(saml_router)
        logger.info("SAML SP endpoints mounted at /saml/*")
except ImportError:
    SAML_ENABLED = False
    logger.debug("saml_sp module not available; SAML disabled")

if SAML_ENABLED and CONSOLE_LOGIN is not None:
    raise ValueError(f"{console_login.ISSUER_ENV} and SAML_ENABLED are two logins; set one")

# Database pool
db_pool: asyncpg.Pool | None = None


# =============================================================================
# Lifecycle
# =============================================================================


@app.on_event("startup")
async def startup():
    global db_pool
    validate_auth_config()
    validate_s3_config()
    if GATEWAY_VENUE_ADMIN != "off":
        logger.warning("venue_admin mode=%s started", GATEWAY_VENUE_ADMIN)
    try:
        db_pool = await asyncpg.create_pool(
            DATABASE_URL,
            min_size=2,
            max_size=10,
            command_timeout=10,
        )
        # Ensure audit table exists
        await ensure_audit_table()
    except Exception as e:
        logger.warning("Database connection failed: %s", e)
        # Continue without database - audit will be skipped


@app.on_event("shutdown")
async def shutdown():
    if db_pool:
        await db_pool.close()


async def ensure_audit_table():
    """Create audit table if it doesn't exist."""
    if not db_pool:
        return

    async with db_pool.acquire() as conn:
        await conn.execute("""
            CREATE TABLE IF NOT EXISTS gateway_audit_log (
                id BIGSERIAL PRIMARY KEY,
                timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                client_ip TEXT NOT NULL,
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                user_id TEXT,
                action TEXT NOT NULL,
                resource_id TEXT,
                bytes_transferred BIGINT,
                response_status INTEGER,
                duration_ms INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_audit_timestamp
                ON gateway_audit_log (timestamp DESC);
            CREATE INDEX IF NOT EXISTS idx_audit_user_id
                ON gateway_audit_log (user_id, timestamp DESC);
        """)


# =============================================================================
# Models
# =============================================================================


class AuditEntry(BaseModel):
    client_ip: str
    method: str
    path: str
    user_id: str | None = None
    action: str
    resource_id: str | None = None
    bytes_transferred: int | None = None
    response_status: int | None = None
    duration_ms: int | None = None


class ValidationResponse(BaseModel):
    valid: bool
    user_id: str | None = None
    scopes: list[str] = []


# =============================================================================
# Audit Logging
# =============================================================================


async def log_audit(entry: AuditEntry):
    """Write audit log entry to database."""
    if not db_pool:
        return

    try:
        async with db_pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO gateway_audit_log
                (client_ip, method, path, user_id, action,
                 resource_id, bytes_transferred, response_status, duration_ms)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                """,
                entry.client_ip,
                entry.method,
                entry.path,
                entry.user_id,
                entry.action,
                entry.resource_id,
                entry.bytes_transferred,
                entry.response_status,
                entry.duration_ms,
            )
    except Exception as e:
        logger.warning("Audit log error: %s", e)


_ROUTE_SEGMENT = re.compile(r"[A-Za-z0-9_-]{1,32}")


def ip_fingerprint(address: str) -> str:
    """A keyed, non-reversible stand-in for a client address (ADR-088 W0)."""
    digest = hmac.new(_AUDIT_IP_KEY, address.encode(), hashlib.sha256).hexdigest()
    return f"ipfp:{digest[:16]}"


def _is_trusted_proxy(peer: str) -> bool:
    try:
        address = ipaddress.ip_address(peer)
    except ValueError:
        return False
    return any(address in network for network in _TRUSTED_PROXIES)


def audit_client_address(request: Request) -> str:
    """The client's address for an audit fingerprint: ``X-Real-IP`` when the
    peer is a trusted proxy, else the peer itself (a direct caller cannot
    choose its own fingerprint)."""
    peer = _client_ip(request)
    forwarded = str(request.headers.get("x-real-ip", "")).strip()
    if forwarded and _is_trusted_proxy(peer):
        return forwarded
    return str(peer)


def route_family(path: str) -> str:
    """The first two path segments: never a file name, an id or a query
    (``/gw/files/download/a.txt?sig=x`` -> ``/gw/files``)."""
    parts = [p for p in (path or "").split("?", 1)[0].split("/") if p][:2]
    return "/" + "/".join(p if _ROUTE_SEGMENT.fullmatch(p) else "*" for p in parts)


def auth_failure_reason(exc: HTTPException) -> str:
    """The reason code of a refusal: the typed ``X-Auth-Error`` when the
    refusal carries one, else a fixed code (never the validator's message,
    which can quote a claim)."""
    code = (exc.headers or {}).get("X-Auth-Error")
    if code:
        return str(code)
    return "invalid_token" if exc.status_code == 401 else "refused"


async def audit_auth_failed(
    request: Request,
    *,
    method: str,
    path: str,
    reason: str,
    status: int,
    user_id: str | None = None,
) -> None:
    """One ``auth.failed`` row in ``gateway_audit_log`` (ADR-088 W0): the
    reason code in ``resource_id``, the route family, the address only as a
    fingerprint, and the user only when the token itself was valid."""
    await log_audit(
        AuditEntry(
            client_ip=ip_fingerprint(audit_client_address(request)),
            method=method,
            path=route_family(path),
            user_id=user_id,
            action="auth.failed",
            resource_id=reason,
            response_status=status,
        )
    )


async def _audited_claims(
    request: Request, method: str, path: str, token: str, requested: str | None
) -> dict[str, Any]:
    """``validate_jwt`` + ADR-097 project resolution; a refusal of either is
    written as ``auth.failed`` before it is raised."""
    user_id = None
    try:
        claims = validate_jwt(token)
        user_id = claims["user_id"]
        return await resolve_request_project(claims, requested)
    except HTTPException as exc:
        await audit_auth_failed(
            request,
            method=method,
            path=path,
            reason=auth_failure_reason(exc),
            status=exc.status_code,
            user_id=user_id,
        )
        raise


# =============================================================================
# Token Validation
# =============================================================================


def _build_jwt_decode_options() -> tuple[Options, dict]:
    """Return (options, kwargs) for PyJWT decoding."""
    options: Options = {
        "verify_exp": JWT_REQUIRE_EXP,
        "verify_iss": bool(JWT_ISSUER),
        "verify_aud": bool(JWT_AUDIENCE),
    }
    kwargs: dict = {}
    if JWT_ISSUER:
        kwargs["issuer"] = JWT_ISSUER
    if JWT_AUDIENCE:
        kwargs["audience"] = JWT_AUDIENCE
    return options, kwargs


_PROJECT_CLAIM_NAMES = ("project_id", "project", "tenant_id", "tenant")

# Claims that carry a list of projects the user belongs to.
_MEMBERSHIP_CLAIM_NAMES = (
    "project_memberships",
    "project_ids",
    "projects",
    "allowed_projects",
)


# Identity claims become HTTP header values (X-User-ID, X-Project-ID, the
# comma-joined memberships list). An issuer-signed token whose identity claim
# has any other shape (a list, an object, a control character, non-ASCII) is
# the token's fault: a typed 401. It was a 500 from header encoding, or a
# dropped connection for a CR/LF (cycle-3 N5, 2026-10-21).
_HEADER_SAFE_ID = re.compile(r"[\x21-\x7e]{1,256}")


def _invalid_claim(name: str) -> HTTPException:
    return HTTPException(status_code=401, detail=f"Token '{name}' claim is not a valid identifier")


def _checked_id(value: object, name: str, *, project: bool = False) -> str:
    """``value`` as a header-safe identifier, else a typed 401."""
    if not isinstance(value, str) or not _HEADER_SAFE_ID.fullmatch(value):
        raise _invalid_claim(name)
    if project and "," in value:
        raise _invalid_claim(name)
    return value


def _membership_id(value: object, name: str) -> str:
    # Numeric membership ids were accepted (str()) before N5; they still are.
    if isinstance(value, int) and not isinstance(value, bool):
        value = str(value)
    return _checked_id(value, name, project=True)


def _resolve_project_memberships(payload: dict) -> list[str]:
    """Return the project membership list from the token, if any."""
    for name in _MEMBERSHIP_CLAIM_NAMES:
        value = payload.get(name)
        if isinstance(value, list) and value:
            return [_membership_id(v, name) for v in value]
    return []


def _resolve_project_id(payload: dict) -> str:
    """Extract project_id from any of the supported claim names.

    Falls back to the first entry in the project membership list when
    no single-project claim is present but the token carries a
    ``project_memberships`` (or equivalent) claim.
    """
    for name in _PROJECT_CLAIM_NAMES:
        value = payload.get(name)
        if value:
            return _checked_id(value, name, project=True)

    memberships = _resolve_project_memberships(payload)
    if memberships:
        return memberships[0]

    if JWT_DEFAULT_PROJECT:
        return JWT_DEFAULT_PROJECT

    raise HTTPException(status_code=401, detail="Token missing project_id claim")


def _resolve_user_id(payload: dict[str, Any]) -> str:
    user_id = payload.get("sub") or payload.get("user_id") or ""
    if not user_id:
        if JWT_REQUIRE_SUB:
            raise HTTPException(status_code=401, detail="Token missing required 'sub' claim")
        return ""
    return _checked_id(user_id, "sub")


def _resolve_roles(payload: dict[str, Any]) -> list[str]:
    """Roles as a list of strings. A bare string is one role: ``"admin" in
    "notadmin"`` was a substring match that made any such token an admin."""
    roles = payload.get("roles", [])
    if isinstance(roles, str):
        return [roles]
    if not isinstance(roles, list):
        raise HTTPException(status_code=401, detail="Token 'roles' claim is not a list")
    return [role for role in roles if isinstance(role, str)]


def _resolve_email(payload: dict[str, Any]) -> str:
    """The email is informational (X-User-Email): an unusable one is dropped."""
    email = payload.get("email", "")
    if isinstance(email, str) and _HEADER_SAFE_ID.fullmatch(email):
        return email
    return ""


def _extract_sidecar_claims(payload: dict) -> dict:
    """Enforce required claims and return a claims dict."""
    if JWT_REQUIRE_EXP and "exp" not in payload:
        raise HTTPException(status_code=401, detail="Token missing required 'exp' claim")

    user_id = _resolve_user_id(payload)
    memberships = _resolve_project_memberships(payload)

    return {
        "user_id": user_id,
        "project_id": _resolve_project_id(payload),
        "email": _resolve_email(payload),
        "roles": _resolve_roles(payload),
        "project_memberships": memberships,
        "exp": payload.get("exp"),
    }


# Cached JWKS key set (populated lazily on first RS256 request)
_jwks_cache: dict | None = None
# One download per interval whatever arrives: the ``kid`` that asks for it is
# not verified yet, and the download blocks the sidecar.
JWKS_REFETCH_SEC = 30.0
_jwks_fetched_at = float("-inf")
_jwks_fetch_failed = False


def _fetch_jwks() -> dict:
    """Fetch the JWKS key set from the configured endpoint."""
    resp = httpx.get(JWT_JWKS_URL, timeout=10)
    resp.raise_for_status()
    return resp.json()


def _load_jwks() -> dict[str, Any]:
    """The fetched key set; ``ValueError`` when it is not one."""
    document = _fetch_jwks()
    keys = document.get("keys") if isinstance(document, dict) else None
    if not isinstance(keys, list) or not keys or not all(isinstance(key, dict) for key in keys):
        raise ValueError("the JWKS endpoint did not return a key set")
    return document


def _refresh_jwks() -> None:
    """Download the key set unless that was tried within JWKS_REFETCH_SEC. A
    failed download keeps the cached keys."""
    global _jwks_cache, _jwks_fetched_at, _jwks_fetch_failed
    now = time.monotonic()
    if now - _jwks_fetched_at < JWKS_REFETCH_SEC:
        return
    _jwks_fetched_at = now
    try:
        _jwks_cache = _load_jwks()
        _jwks_fetch_failed = False
    except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
        _jwks_fetch_failed = True
        logger.warning("JWKS key set could not be read: %s", exc)


def _find_jwks_key(jwks_data: dict, kid: str) -> dict | None:
    """Find a key by kid in the JWKS data."""
    for key_data in jwks_data.get("keys", []):
        if key_data.get("kid") == kid:
            return key_data
    return None


def _rs256_key(key_data: dict) -> Any:
    """Convert a trusted-on-selection JWK without leaking parser details."""
    try:
        return jwt.PyJWK(key_data, algorithm="RS256").key
    except (JWTError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=401, detail="Invalid RS256 JWKS key") from exc


def _get_jwks_key(token: str) -> Any:
    """Resolve the RS256 signing key object from the JWKS endpoint."""
    header = jwt.get_unverified_header(token)
    kid = header.get("kid")
    if not kid:
        raise HTTPException(status_code=401, detail="Token header missing 'kid'")

    key_data = _find_jwks_key(_jwks_cache or {}, kid)
    if key_data is None:  # first use, or key rotation
        _refresh_jwks()
        key_data = _find_jwks_key(_jwks_cache or {}, kid)
    if key_data is not None:
        return _rs256_key(key_data)
    if _jwks_fetch_failed:
        # Undecided, not refused: the client keeps its token and tries again.
        raise _refused(503, "idp_keys_unavailable", "identity provider keys could not be read")
    raise HTTPException(status_code=401, detail=f"No JWKS key found for kid={kid}")


def _refuse_class(mode: str, code: str) -> None:
    if mode == "refuse":
        raise _refused(401, code, "this kind of token is no longer accepted here")


def _resolve_key_and_algorithms(token: str) -> tuple:
    """Return (key, algorithms) for JWT decoding.

    When ``JWT_JWKS_URL`` is configured, tokens that carry a ``kid``
    header are validated against the JWKS endpoint (RS256).  Tokens
    without ``kid`` fall back to the shared HS256 secret so that
    API-key JWTs (``umrs-server admin token generate-jwt``) continue
    to work alongside OIDC tokens.
    """
    if JWT_JWKS_URL:
        try:
            header = jwt.get_unverified_header(token)
            if header.get("kid"):
                _refuse_class(JWT_IDP_DIRECT, "idp_direct_refused")
                return _get_jwks_key(token), ["RS256"]
        except JWTError:
            pass
        # No kid header → fall through to HS256
    _refuse_class(JWT_LEGACY_HS256, "legacy_hs256_refused")
    return JWT_SECRET, [JWT_ALGORITHM]


_token_report_logged: dict[tuple[str, str], float] = {}


def _report_token(setting: str, user: str, note: str = "") -> None:
    """One line per setting and user a minute, never the token. At WARNING:
    plain uvicorn prints nothing lower from this module."""
    now = time.monotonic()
    if now - _token_report_logged.get((setting, user), float("-inf")) < 60.0:
        return
    if len(_token_report_logged) >= _MEMBERSHIP_CACHE_MAX:
        _token_report_logged.clear()
    _token_report_logged[(setting, user)] = now
    logger.warning("token_report setting=%s user=%r%s", setting, user, note)


def _idp_clients(payload: dict[str, Any]) -> list[object]:
    """The application a provider token was issued to: ``cid``, else ``aud``
    (one name or a list)."""
    client = payload["cid"] if "cid" in payload else payload.get("aud")
    return client if isinstance(client, list) else [client]


def _check_idp_client(payload: dict[str, Any], user: str) -> None:
    if JWT_IDP_CLIENT_CHECK == "off":
        return
    clients = _idp_clients(payload)
    # Every one: a token also meant for another application is not ours.
    if clients and all(client in JWT_IDP_CLIENT_IDS for client in clients):
        return
    if JWT_IDP_CLIENT_CHECK == "enforce":
        raise _refused(401, "idp_client_refused", "token was issued to another application")
    _report_token("JWT_IDP_CLIENT_CHECK", user, f" client={str(clients)[:200]}")


def _check_token_class(payload: dict[str, Any], user: str, *, provider: bool) -> None:
    """What the settings say about a valid token of an older class."""
    if provider:
        _check_idp_client(payload, user)
    setting, mode = (
        ("JWT_IDP_DIRECT", JWT_IDP_DIRECT) if provider else ("JWT_LEGACY_HS256", JWT_LEGACY_HS256)
    )
    if mode == "report":
        _report_token(setting, user)


def _site_token_payload(token: str) -> dict[str, Any]:
    try:
        return site_tokens.verify_site_token(token, SITE_TOKEN_SETTINGS)
    except site_tokens.SiteTokenError as exc:
        logger.warning("site token refused: %s", exc.reason)
        raise _refused(401, exc.reason, f"Invalid site token: {exc.reason}") from exc


def validate_jwt(token: str) -> dict:
    """
    Validate JWT token locally and return claims.

    A site token (ADR-137 D-3) is judged by its own rules alone. Every other
    token takes one of two modes:
    - **HS256 (dev/API-key)**: Validates with shared ``JWT_SECRET``.
      Issuer/audience checks are skipped because API-key JWTs are
      not issued by an OIDC provider.
    - **RS256 / JWKS (Okta/OIDC)**: Validates with public keys fetched
      from ``JWT_JWKS_URL``.

    Returns dict with user_id, project_id, email, roles on success.
    Raises HTTPException on failure.
    """
    if site_tokens.is_site_token(token):
        return _extract_sidecar_claims(_site_token_payload(token))
    try:
        key, algorithms = _resolve_key_and_algorithms(token)
        using_jwks = algorithms == ["RS256"] and JWT_JWKS_URL
        options: Options

        if using_jwks:
            options, kwargs = _build_jwt_decode_options()
        else:
            # HS256 API-key tokens: skip issuer/audience (OIDC-specific)
            options = {"verify_exp": JWT_REQUIRE_EXP, "verify_iss": False, "verify_aud": False}
            kwargs = {}

        payload = jwt.decode(
            token,
            key,
            algorithms=algorithms,
            options=options,
            **kwargs,
        )
    except HTTPException:
        raise
    except (JWTError, UnicodeError) as exc:  # UnicodeError: a lone surrogate
        logger.warning("JWT validation failed: %s", exc)
        raise HTTPException(status_code=401, detail=f"Invalid token: {exc}") from exc

    claims = _extract_sidecar_claims(payload)
    _check_token_class(payload, claims["user_id"], provider=bool(using_jwks))
    return claims


def extract_token(authorization: str | None) -> str | None:
    """Extract bearer token from Authorization header."""
    if not authorization:
        return None

    if authorization.startswith("Bearer "):
        return authorization[7:]

    return authorization


# Cookie consumed by browser sessions (set by /auth/web-login or the SPA).
R4_JWT_COOKIE_NAME = os.environ.get("R4_JWT_COOKIE_NAME", "r4_jwt")


def extract_cookie_token(request: Request) -> str | None:
    """Extract a bearer token from the r4_jwt browser cookie."""
    token = request.cookies.get(R4_JWT_COOKIE_NAME, "").strip()
    return token or None


def _request_token(request: Request, authorization: str | None) -> tuple[str | None, bool]:
    """The request's token and whether it came from a browser cookie alone
    (r4_jwt, or the SAML session cookie) rather than the Authorization header."""
    token = extract_token(authorization)
    if token:
        return token, False
    token = extract_cookie_token(request)
    if not token and SAML_ENABLED:
        token = extract_saml_session_token(request)
    return token, token is not None


# ADR-115 D-10 / MB-ORIGIN (decisions-2026-11-24 DEC-A115-ORDER): a request
# authenticated by a cookie alone with an unsafe method must come from the
# console's own origin, or any page the browser visits could POST with the
# cookie (CSRF). Comma-separated exact origins (scheme://host[:port]); when
# set, a request's Origin must be one of them. Unset (the hosted fleet until
# its site files set it), the browser's own Sec-Fetch-Site: same-origin
# verdict decides. A request carrying neither is refused by name.
# Bearer requests are not affected: a cross-site page cannot set the header.
def _parse_origins(raw: str) -> frozenset[str]:
    """``GATEWAY_ALLOWED_ORIGINS`` as a set of normalised origins."""
    return frozenset(o.strip().rstrip("/").lower() for o in raw.split(",") if o.strip())


GATEWAY_ALLOWED_ORIGINS = _parse_origins(os.environ.get("GATEWAY_ALLOWED_ORIGINS", ""))
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def _cross_origin_reason(origin: str | None, fetch_site: str | None) -> str | None:
    """Why a cookie-only unsafe request is not same-origin; None = it is."""
    origin = (origin or "").strip().rstrip("/").lower()
    if origin and origin in GATEWAY_ALLOWED_ORIGINS:
        return None
    if origin and GATEWAY_ALLOWED_ORIGINS:
        return "request origin is not an allowed origin for cookie sessions"
    if (fetch_site or "").strip().lower() == "same-origin":
        return None
    return "cookie session request is not same-origin (no allowed Origin or Sec-Fetch-Site)"


def _cookie_origin_refusal(request: Request, method: str | None) -> HTTPException | None:
    """403 origin_not_allowed for a cookie-only unsafe request from another
    origin; a missing X-Original-Method counts as unsafe (fail closed)."""
    if (method or "").upper() in _SAFE_METHODS:
        return None
    reason = _cross_origin_reason(
        request.headers.get("origin"), request.headers.get("sec-fetch-site")
    )
    return None if reason is None else _refused(403, "origin_not_allowed", reason)


# =============================================================================
# Presigned URL Generation
# =============================================================================


def generate_presigned_url(
    bucket: str,
    key: str,
    ttl_seconds: int = PRESIGNED_TTL_SECONDS,
    method: str = "GET",
) -> str:
    """
    Generate S3 presigned URL using AWS Signature v2.

    This is a simplified implementation. For production, use boto3 or minio SDK.

    WP-16 round 2: TTL<=0 rejects at generation — a born-expired URL is a
    well-formed mistake every minute spent debugging it validates. Request
    surfaces clamp with 400/422 at their own boundaries.
    """
    if ttl_seconds <= 0:
        raise ValueError(f"ttl_seconds must be positive (got {ttl_seconds})")
    expires = int(time.time()) + ttl_seconds

    # String to sign (AWS Signature v2)
    string_to_sign = f"{method}\n\n\n{expires}\n/{bucket}/{key}"

    # Calculate signature
    signature = hmac.new(
        S3_SECRET_KEY.encode("utf-8"),
        string_to_sign.encode("utf-8"),
        hashlib.sha1,
    ).digest()

    import base64

    signature_b64 = base64.b64encode(signature).decode("utf-8")

    # Build URL
    params = urlencode(
        {
            "AWSAccessKeyId": S3_ACCESS_KEY,
            "Expires": expires,
            "Signature": signature_b64,
        }
    )

    return f"{S3_ENDPOINT}/{bucket}/{quote(key)}?{params}"


def _sign_identity_hmac(secret: str, user_id: str, project_id: str, is_admin: bool) -> str:
    """Sign the identity tuple. KEEP IN SYNC with
    umrs_protocol.handshake_hmac.sign_claims (r4_contracts.handshake_hmac is
    its alias since U2.0b) — the canonical tuple format is contract-defined;
    the sidecar image does not package r4-contracts (narrow ansible build
    context), so it carries this stdlib-only twin. Guarded by
    umrs/tests/test_sidecar_sign_parity and the golden vectors in
    tests/test_umrs_protocol_golden.py.
    """
    import hashlib
    import hmac

    canonical = f"v1\n{user_id}\n{project_id}\n{1 if is_admin else 0}".encode()
    return hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()


def _sign_workflow_author_hmac(secret: str, user_id: str, project_id: str, author: bool) -> str:
    """ADR-027 wf-claim signature on its OWN basis — KEEP IN SYNC with
    umrs_protocol.handshake_hmac.sign_workflow_author_claim (same twin
    arrangement as the identity signer; same parity tests)."""
    import hashlib
    import hmac

    canonical = f"v1wf\n{user_id}\n{project_id}\n{1 if author else 0}".encode()
    return hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()


def _sign_memberships_hmac(
    secret: str, user_id: str, project_id: str, is_admin: bool, memberships: list[str]
) -> str:
    """H-1 (2026-10-18) memberships signature on its OWN basis — KEEP IN SYNC
    with umrs_protocol.handshake_hmac.sign_memberships (same twin arrangement;
    parity: umrs/tests/test_h1r_memberships_sign_parity.py and
    tests/test_umrs_protocol_golden.py). The canonical
    list is comma-split, trimmed, deduplicated and sorted."""
    import hashlib
    import hmac

    parts = {part.strip() for item in memberships for part in str(item).split(",")}
    listed = ",".join(sorted(part for part in parts if part))
    admin = 1 if is_admin else 0
    canonical = f"memberships-v1|{user_id}\n{project_id}\n{admin}\n{listed}".encode()
    return hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()


def _signed_headers(
    secret: str, user_id: str, project_id: str, is_admin: bool, claims: dict
) -> dict[str, str]:
    """The HMAC headers for one identity (secret configured)."""
    # ADR-027: uploads require the workflow_author role (admins implied).
    workflow_author = is_admin or "workflow_author" in (claims.get("roles") or [])
    headers = {
        "X-Verified-HMAC": _sign_identity_hmac(secret, user_id, project_id, is_admin),
        "X-Verified-Workflow-Author-HMAC": _sign_workflow_author_hmac(
            secret, user_id, project_id, workflow_author
        ),
    }
    memberships = [str(m) for m in claims.get("project_memberships") or []]
    if memberships:
        # UMRS honours X-Verified-Project-Memberships only with this signature.
        headers["X-Verified-Memberships-HMAC"] = _sign_memberships_hmac(
            secret, user_id, project_id, is_admin, memberships
        )
    return headers


def _verified_project_headers(claims: dict) -> dict[str, str]:
    project_id = claims["project_id"]
    user_id = str(claims.get("user_id") or "")
    is_admin = "admin" in (claims.get("roles") or [])
    # ADR-027: uploads require the workflow_author role (admins implied).
    workflow_author = is_admin or "workflow_author" in (claims.get("roles") or [])
    headers = {
        "X-User-ID": user_id,
        "X-Project-ID": project_id,
        "X-Verified-Project-ID": project_id,
        "X-Verified-Is-Admin": "true" if is_admin else "false",
        "X-Verified-Workflow-Author": "true" if workflow_author else "false",
    }
    if claims.get("project_memberships"):
        headers["X-Verified-Project-Memberships"] = ",".join(
            map(str, claims["project_memberships"])
        )
    secret = os.environ.get("UMRS_HANDSHAKE_HMAC_SECRET", "").strip()
    if secret:
        headers.update(_signed_headers(secret, user_id, project_id, is_admin, claims))
    return headers


# =============================================================================
# Live project membership (ADR-097)
# =============================================================================


class Standing(NamedTuple):
    """The caller's live standing as UMRS reports it: the live memberships,
    (ADR-097 Amendment D-8, 2026-10-23) whether the account is disabled, and
    (ADR-135 D-2) its role in this venue's record: "" = no record, None = not
    known (unreadable, or an older UMRS that does not say)."""

    memberships: list[str]
    disabled: bool
    role: str | None = None


_MEMBERSHIP_CACHE_MAX = 4096
_membership_cache: dict[str, tuple[float, Standing]] = {}


def _membership_ids(data: object) -> list[str] | None:
    """The ``memberships`` list of a UMRS projects listing; None when absent
    or not a list (an older UMRS, or one that could not read it)."""
    value = data.get("memberships") if isinstance(data, dict) else None
    if not isinstance(value, list):
        return None
    return [
        v for v in value if isinstance(v, str) and _HEADER_SAFE_ID.fullmatch(v) and "," not in v
    ]


def _standing(data: object) -> Standing | None:
    """The standing a UMRS projects listing reports; None when it reports
    none. ``disabled: true`` alone is enough evidence (memberships are then
    empty); an older UMRS sends no ``disabled`` and is read as enabled."""
    if not isinstance(data, dict):
        return None
    reported = data.get("role")
    role = reported if isinstance(reported, str) else None
    if data.get("disabled") is True:
        return Standing([], True, role)
    memberships = _membership_ids(data)
    return None if memberships is None else Standing(memberships, False, role)


# The standing alone, no project listing (an admin's listing is every row,
# which can outlast the lookup timeout). An older UMRS ignores the parameter
# and answers the full listing, memberships and `disabled` included.
_STANDING_ONLY = {"standing_only": "true"}


async def _fetch_live_standing(claims: dict[str, Any]) -> Standing | None:
    """Ask the venue's UMRS for the caller's live standing; None on any failure."""
    try:
        async with httpx.AsyncClient(timeout=MEMBERSHIP_LOOKUP_TIMEOUT_SEC) as client:
            response = await client.get(
                f"{UMRS_BASE_URL}/umrs/projects",
                params=_STANDING_ONLY,
                headers=_verified_project_headers(claims),
            )
        if response.status_code != 200:
            logger.warning("live membership lookup: UMRS answered %s", response.status_code)
            return None
        return _standing(response.json())
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("live membership lookup failed: %s", exc)
        return None


async def live_standing(claims: dict[str, Any]) -> Standing | None:
    """The caller's live standing, cached for MEMBERSHIP_CACHE_TTL_SEC per
    user (a change, a disable included, takes effect within that window).
    Failures are not cached."""
    user = claims["user_id"]
    now = time.monotonic()
    hit = _membership_cache.get(user)
    if hit and now - hit[0] < MEMBERSHIP_CACHE_TTL_SEC:
        return hit[1]
    value = await _fetch_live_standing(claims)
    if value is None:
        return None
    if len(_membership_cache) >= _MEMBERSHIP_CACHE_MAX:
        _membership_cache.clear()
    _membership_cache[user] = (now, value)
    return value


def _refused(status: int, code: str, message: str) -> HTTPException:
    # nginx auth_request passes only 401/403 through (anything else is its
    # own 500); X-Auth-Error carries the reason to the client's error page.
    return HTTPException(status_code=status, detail=message, headers={"X-Auth-Error": code})


def _membership_refusal(
    target: str, token_project: str, live: list[str] | None, mode: str
) -> HTTPException | None:
    """Why ``target`` may not be the request's project (ADR-097 D-3/D-4); None = allowed."""
    if live is None:
        if mode == "enforce" or target != token_project:
            return _refused(
                503, "membership_unavailable", "project membership could not be checked"
            )
        return None
    if target in live:
        return None
    if target != token_project:
        return _refused(403, "project_not_member", f"not a member of project '{target}'")
    if mode == "enforce":
        return _refused(
            403, "project_membership_revoked", f"no longer a member of project '{target}'"
        )
    logger.warning("membership drift: token project %s is not a live membership", target)
    return None


def _requested_project(requested: str | None) -> str:
    """The client's ``X-Project-ID`` (as nginx forwards it), checked like a claim."""
    value = (requested or "").strip()
    if value and (not _HEADER_SAFE_ID.fullmatch(value) or "," in value):
        raise _refused(403, "invalid_project_id", "requested project id is not valid")
    return value


async def _caller_standing(claims: dict[str, Any]) -> Standing | None:
    """The caller's standing; None when the lookup failed. No user id
    (JWT_REQUIRE_SUB=false): nothing to look up, so the token's project is
    the only one it may act in."""
    if not claims["user_id"]:
        return Standing([claims["project_id"]], False)
    return await live_standing(claims)


def _standing_refusal(standing: Standing | None, mode: str, *, admin: bool) -> None:
    """Raise when the account may not act at all (ADR-097 Amendment D-8).

    A disabled account is refused whatever its token says, admin included.
    An admin needs no membership, so an unknown standing refuses an admin
    only in ``enforce``, where a failed lookup refuses every request (D-4);
    a non-admin's unknown standing is left to ``_membership_refusal``.
    """
    if standing is not None and standing.disabled:
        raise _refused(403, "account_disabled", "this account is disabled")
    if standing is None and admin and mode == "enforce":
        raise _refused(503, "membership_unavailable", "project membership could not be checked")


_VENUE_ADMIN_LOG_SEC = 60.0
_venue_admin_logged: dict[tuple[str, str], float] = {}


def _log_venue_admin(user: str, project: str, role: str) -> None:
    """One line per user and result a minute. An admin record is logged too:
    a report without any line means no admin call was made. At WARNING: plain
    uvicorn prints nothing lower from this module."""
    now = time.monotonic()
    if now - _venue_admin_logged.get((user, role), float("-inf")) < _VENUE_ADMIN_LOG_SEC:
        return
    if len(_venue_admin_logged) >= _MEMBERSHIP_CACHE_MAX:
        _venue_admin_logged.clear()
    _venue_admin_logged[(user, role)] = now
    logger.warning(
        "venue_admin mode=%s user=%r project=%r record=%s",
        GATEWAY_VENUE_ADMIN,
        user,
        project,
        role,
    )


def _record_role(standing: Standing | None) -> str:
    if standing is None or standing.role is None:
        return "unknown"
    if standing.disabled:
        return "disabled"
    return standing.role or "absent"


def _venue_claims(
    claims: dict[str, Any], standing: Standing | None, project: str
) -> dict[str, Any]:
    """``claims`` with the roles that count at this venue (ADR-135 D-2).

    An unknown role is not an admin in ``enforce``: the caller goes on as an
    ordinary user of its own projects. The record alone never adds the role.
    """
    if GATEWAY_VENUE_ADMIN == "off" or "admin" not in claims["roles"]:
        return claims
    role = _record_role(standing)
    _log_venue_admin(claims["user_id"], project, role)
    if GATEWAY_VENUE_ADMIN != "enforce" or role == "admin":
        return claims
    return {**claims, "roles": [r for r in claims["roles"] if r != "admin"]}


async def _token_project_claims(claims: dict[str, Any]) -> dict[str, Any]:
    """``token`` membership mode: the token's project, no lookup, except for
    an admin token whose role this venue checks."""
    if GATEWAY_VENUE_ADMIN == "off" or "admin" not in claims["roles"]:
        return claims
    return _venue_claims(claims, await _caller_standing(claims), claims["project_id"])


async def resolve_request_project(claims: dict[str, Any], requested: str | None) -> dict[str, Any]:
    """ADR-097: ``claims`` with the project this request acts in.

    ``token`` mode returns the token's project unchanged, with no lookup (a
    disable then takes effect at token expiry). Otherwise a disabled account
    is refused (Amendment D-8), and the requested project (or the token's)
    must be a live membership; admins may act in any project. The signed
    memberships list becomes the live one.
    """
    mode = GATEWAY_PROJECT_MEMBERSHIP
    if mode not in ("live", "enforce"):
        return await _token_project_claims(claims)
    target = _requested_project(requested) or claims["project_id"]
    standing = await _caller_standing(claims)
    claims = _venue_claims(claims, standing, target)
    admin = "admin" in claims["roles"]
    _standing_refusal(standing, mode, admin=admin)
    if admin:
        return {**claims, "project_id": target}
    live = standing.memberships if standing is not None else None
    refusal = _membership_refusal(target, claims["project_id"], live, mode)
    if refusal is not None:
        raise refusal
    memberships = live if live is not None else claims["project_memberships"]
    return {**claims, "project_id": target, "project_memberships": memberships}


# =============================================================================
# Routes
# =============================================================================

UMRS_BASE_URL = os.environ.get("UMRS_BASE_URL", "http://127.0.0.1:8082")


@app.get("/health")
async def health():
    """Health check endpoint."""
    db_status = "connected" if db_pool else "disabled"
    return {
        "status": "healthy",
        "service": "auth-sidecar",
        "database": db_status,
        "timestamp": datetime.utcnow().isoformat(),
    }


def _umrs_readiness_check(resp: httpx.Response) -> str:
    """One ``checks["umrs"]`` value from UMRS ``/readiness``: "ok", or why not."""
    if resp.status_code == 200:
        return "ok"
    try:
        missing = resp.json().get("unavailable_required") or []
    except ValueError:
        missing = []
    if missing:
        return "not ready: " + ", ".join(str(m) for m in missing)
    return f"http {resp.status_code}"


@app.get("/ready-aggregate")
async def ready_aggregate():
    """Aggregate readiness check: auth sidecar + UMRS HTTP sidecar.

    Returns 200 with ``ready: true`` only when UMRS itself reports ready
    (``/readiness``: its required stores, Postgres first, answer). UMRS
    down or not ready degrades to ``ready: false`` with a descriptive
    ``checks`` map so ``r4 health`` can report the real problem.

    2026-10-21: this asked UMRS ``/health``, the liveness probe, which
    stays 200 with Postgres stopped, so ``/ready`` said ready while every
    store-backed route failed.
    """
    checks = {"gateway": "ok", "auth_sidecar": "ok"}

    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(f"{UMRS_BASE_URL}/readiness")
            checks["umrs"] = _umrs_readiness_check(resp)
    except Exception:
        checks["umrs"] = "unreachable"
    ready = checks["umrs"] == "ok"

    return JSONResponse(
        content={"ready": ready, "checks": checks},
        status_code=200 if ready else 503,
    )


def _client_ip(request: Request) -> str:
    """Extract client IP from request, defaulting to 'unknown'."""
    return request.client.host if request.client else "unknown"


def _location_path(original_uri: str | None) -> str:
    """The path nginx matches its locations on.

    X-Original-URI is the raw request line. nginx picks the location after it
    decodes %XX once, merges slashes and resolves dot segments, so a check on
    the raw text can miss a request that still reaches the location.
    """
    raw = re.split(r"[?#]", original_uri or "", maxsplit=1)[0]
    return posixpath.normpath(re.sub(r"/+", "/", unquote(raw)))


def _media_membership_refusal(original_uri: str | None) -> HTTPException | None:
    """Every /gw/media/ path needs a live membership check (ADR-115 D-79/M-4)."""
    under_media = f"{_location_path(original_uri)}/".startswith("/gw/media/")
    if not under_media or GATEWAY_PROJECT_MEMBERSHIP in {"live", "enforce"}:
        return None
    return _refused(
        503,
        "media.membership_mode_required",
        "media.membership_mode_required",
    )


@app.get("/validate")
async def validate_request(
    request: Request,
    x_original_uri: str | None = Header(None),
    x_original_method: str | None = Header(None),
    authorization: str | None = Header(None),
    x_requested_project_id: str | None = Header(None),
):
    """
    Validate authentication for NGINX auth_request.

    On success returns 200 with X-User-ID and X-Project-ID headers
    that NGINX captures via auth_request_set and forwards to upstreams.
    """
    # Bearer header first, then the browser cookie session (r4_jwt set by
    # /auth/web-login or the SPA, or the SAML session cookie).
    token, cookie_only = _request_token(request, authorization)
    client_ip = _client_ip(request)
    method = x_original_method or "UNKNOWN"
    path = x_original_uri or "unknown"

    if not token:
        await audit_auth_failed(
            request, method=method, path=path, reason="missing_token", status=401
        )
        raise HTTPException(status_code=401, detail="Missing authorization header")

    refusal = _cookie_origin_refusal(request, x_original_method) if cookie_only else None
    if refusal is not None:
        await log_audit(
            AuditEntry(client_ip=client_ip, method=method, path=path, action="origin_refused")
        )
        raise refusal

    claims = await _audited_claims(request, method, path, token, x_requested_project_id)
    media_refusal = _media_membership_refusal(x_original_uri)
    if media_refusal is not None:
        raise media_refusal

    await log_audit(
        AuditEntry(
            client_ip=client_ip,
            method=method,
            path=path,
            user_id=claims["user_id"],
            action="auth_success",
        )
    )

    response = Response(status_code=200)
    response.headers.update(_verified_project_headers(claims))
    if claims.get("email"):
        response.headers["X-User-Email"] = claims["email"]
    return response


@app.get("/validate-optional")
async def validate_optional(
    request: Request,
    x_original_uri: str | None = Header(None),
    x_original_method: str | None = Header(None),
    authorization: str | None = Header(None),
    x_requested_project_id: str | None = Header(None),
):
    """
    Validate authentication optionally for NGINX auth_request.

    Always returns 200.  When a valid token is present, the response
    includes ``X-User-ID`` and project headers so NGINX can forward
    them to the upstream.  Without a token (or with an invalid one)
    returns 200 with no identity headers — the upstream sees an
    unauthenticated request.

    Used for endpoints like ``/connect-info`` that work without auth
    but return richer data when the caller is identified.
    """
    token, cookie_only = _request_token(request, authorization)
    if cookie_only and _cookie_origin_refusal(request, x_original_method) is not None:
        token = None  # a cross-origin cookie request is anonymous (MB-ORIGIN)

    response = Response(status_code=200)

    if token:
        try:
            claims = await resolve_request_project(validate_jwt(token), x_requested_project_id)
            response.headers.update(_verified_project_headers(claims))
            if claims.get("email"):
                response.headers["X-User-Email"] = claims["email"]
        except Exception:
            pass  # Invalid token → treat as unauthenticated

    return response


# 2026-11-13 (ADR-115 D-1): GET /validate-download/{path} (presign through
# UMRS, then X-Accel-Redirect to nginx /internal/s3/) is removed. No nginx
# location called it since c0ddc7cb (2026-08-26); downloads stream through
# /gw/files/download/ -> UMRS with Range support, never a presigned URL.


@app.get("/audit")
async def get_audit_log(
    request: Request,
    authorization: str | None = Header(None),
    limit: int = 100,
    user_id: str | None = None,
):
    """
    Retrieve audit log entries.

    Admin-only endpoint.
    """
    token = extract_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing authorization")

    # ensures the caller is authenticated, and (live/enforce) not disabled
    claims = await resolve_request_project(validate_jwt(token), None)

    # Enforce admin role
    if "admin" not in (claims.get("roles") or []):
        raise HTTPException(status_code=403, detail="Admin role required to access audit logs")

    if not db_pool:
        raise HTTPException(status_code=503, detail="Database not available")

    async with db_pool.acquire() as conn:
        if user_id:
            rows = await conn.fetch(
                """
                SELECT * FROM gateway_audit_log
                WHERE user_id = $1
                ORDER BY timestamp DESC
                LIMIT $2
                """,
                user_id,
                limit,
            )
        else:
            rows = await conn.fetch(
                """
                SELECT * FROM gateway_audit_log
                ORDER BY timestamp DESC
                LIMIT $1
                """,
                limit,
            )

    return [dict(row) for row in rows]


# =============================================================================
# OIDC CLI Callback Trampoline
# =============================================================================
# The gateway receives the Okta OIDC callback at /auth/cli-callback
# (HTTPS + FQDN) and serves a small HTML page that JS-redirects the
# authorization code to the r4 CLI's localhost HTTP server.
# This endpoint requires NO authentication — the user is mid-OIDC flow.

# Default localhost port for the CLI callback relay
_CLI_CALLBACK_DEFAULT_PORT = 18338


@app.get("/auth/cli-callback")
async def cli_callback(
    request: Request,
    code: str = "",
    state: str = "",
    error: str = "",
    error_description: str = "",
):
    """Trampoline: relay Okta's authorization code to the CLI's localhost."""
    # Okta preserves extra query params (like cli_port) through the flow.
    cli_port = request.query_params.get("cli_port", str(_CLI_CALLBACK_DEFAULT_PORT))
    try:
        cli_port_int = int(cli_port)
        if not (1024 <= cli_port_int <= 65535):
            raise ValueError
    except ValueError:
        cli_port_int = _CLI_CALLBACK_DEFAULT_PORT

    if error:
        # Relay the error to the CLI's localhost server
        params = urlencode({"error": error, "error_description": error_description, "state": state})
        localhost_url = f"http://localhost:{cli_port_int}/callback?{params}"
    elif code:
        params = urlencode({"code": code, "state": state})
        localhost_url = f"http://localhost:{cli_port_int}/callback?{params}"
    else:
        return Response(
            content="<html><body><h2>Error</h2><p>Missing authorization code.</p></body></html>",
            media_type="text/html",
            status_code=400,
        )

    # Serve a minimal HTML page that JS-redirects to localhost.
    # The meta-refresh is a fallback for browsers with JS disabled.
    html = f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="2;url={localhost_url}">
  <title>R4 Login</title>
</head>
<body>
  <h2>Redirecting to r4 CLI&hellip;</h2>
  <p>If you are not redirected automatically,
     <a href="{localhost_url}">click here</a>.</p>
  <script>window.location.replace({_js_string(localhost_url)});</script>
</body>
</html>"""
    return Response(content=html, media_type="text/html")


def _js_string(s: str) -> str:
    """Escape a string for safe embedding in a JS string literal."""
    return (
        '"'
        + s.replace("\\", "\\\\").replace('"', '\\"').replace("<", "\\x3c").replace(">", "\\x3e")
        + '"'
    )


# =============================================================================
# Browser Web Login — token-cookie session for the r4-web console
# =============================================================================
# Deployments without SAML have no browser-navigable login flow (OIDC here
# is a CLI localhost relay).  /auth/web-login lets a browser establish an
# r4_jwt cookie session from a platform token (`umrs-server admin token
# generate-jwt ...` or `r4 auth token show`).  GET serves the form; POST
# validates the token server-side before setting the cookie.

# Same-origin path + query only: RFC 3986 pchar/query characters, no second
# leading slash or backslash (``//host`` and ``/\host`` are protocol-relative
# redirects in browsers), and none of ``" < > ` { } |`` (the target is echoed
# into the form; 2026-09-25 review: the old ``[\x21-\x7e]`` class let
# ``/"><script>`` through unescaped).
_SAFE_REDIRECT_RE = re.compile(r"/(?![/\\])[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*")

# The login page runs no script and posts only to itself.
_WEB_LOGIN_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; "
        "frame-ancestors 'none'; base-uri 'none'"
    ),
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
}


def _safe_redirect_target(raw: str) -> str:
    """Allow only same-origin absolute paths as post-login redirects."""
    # fullmatch: a `$` anchor would accept a trailing newline ("/app\n").
    if raw and _SAFE_REDIRECT_RE.fullmatch(raw) and not raw.startswith("/auth/web-login"):
        return raw
    return "/app/"


def _login_target(request: Request, redirect_to: str) -> str:
    """The checked target of a login page request.

    The edge sends `?redirect_to=$request_uri` unescaped, so everything after
    the first `=` is the target, its `&` parts included. A link that escapes
    the target begins with `%2F` and is read as an ordinary parameter.
    """
    query = request.scope["query_string"].decode("latin-1")
    if query.startswith("redirect_to=/"):
        redirect_to = query.removeprefix("redirect_to=")
    return _safe_redirect_target(redirect_to)


@app.get("/auth/web-login")
async def web_login_page(request: Request, redirect_to: str = "/app/"):
    """Serve the browser login form (unauthenticated by design)."""
    target = _login_target(request, redirect_to)
    if SAML_ENABLED:
        # SAML deployments have a real IdP flow — defer to it.
        params = urlencode({"redirect_to": target})
        return Response(status_code=302, headers={"Location": f"/saml/login?{params}"})

    if CONSOLE_LOGIN is not None:
        return _login_page(_issuer_card(target))

    return _login_page(f"""<p>Paste a platform token. Get one with
       <code>r4 auth token show</code> or ask an admin for
       <code>umrs-server admin token generate-jwt</code>.</p>
    <form method="post" action="/auth/web-login">
      <input type="hidden" name="redirect_to" value="{html_escape(target, quote=True)}">
      <input type="password" name="token" placeholder="Platform token (JWT)"
             autocomplete="off" required autofocus>
      <div class="err"></div>
      <button type="submit">Sign in</button>
    </form>""")


def _login_page(card: str, *, status: int = 200, head: str = "") -> Response:
    """One card of the login's look. ``card`` and ``head`` are escaped HTML."""
    html = f"""<!DOCTYPE html>
<html>
<head>{head}
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>R4 Console Login</title>
  <style>
    body {{ font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0;
           display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }}
    .card {{ background: #1e293b; border: 1px solid #334155; border-radius: 8px;
            padding: 2rem; max-width: 26rem; width: 100%; }}
    h1 {{ font-size: 1.25rem; margin: 0 0 0.5rem; }}
    p {{ color: #94a3b8; font-size: 0.875rem; }}
    input[type=password] {{ width: 100%; box-sizing: border-box; padding: 0.5rem;
        background: #0f172a; color: #e2e8f0; border: 1px solid #334155; border-radius: 6px; }}
    button {{ margin-top: 1rem; width: 100%; padding: 0.5rem; background: #2563eb;
        color: white; border: 0; border-radius: 6px; cursor: pointer; font-weight: 600; }}
    .err {{ color: #f87171; font-size: 0.875rem; min-height: 1.25rem; }}
    code {{ background: #0f172a; padding: 0.1rem 0.3rem; border-radius: 4px; }}
    a.button {{ display: block; margin-top: 1rem; padding: 0.5rem; background: #2563eb;
        color: white; border-radius: 6px; font-weight: 600; text-align: center;
        text-decoration: none; }}
  </style>
</head>
<body>
  <div class="card">
    <h1>R4 Console Login</h1>
    {card}
  </div>
</body>
</html>"""
    return Response(html, status, _WEB_LOGIN_HEADERS, "text/html")


async def _check_login_standing(claims: dict[str, Any]) -> None:
    """Refuse a caller who may act in no project. An unreachable UMRS (503)
    decides nothing here: each request asks again."""
    try:
        await resolve_request_project(claims, None)
    except HTTPException as exc:
        if exc.status_code == 503:
            return
        if auth_failure_reason(exc) == "project_membership_revoked":
            standing = await _caller_standing(claims)
            if standing is None or standing.memberships:
                return  # a request can select one of the live projects
        raise


WEB_LOGIN_REJECTED = "Sign-in failed: the token was not accepted"


@app.post("/auth/web-login")
async def web_login_submit(request: Request):
    """Validate the submitted token and establish the r4_jwt cookie session."""
    if CONSOLE_LOGIN is not None:
        await audit_auth_failed(
            request, method="POST", path="/auth/web-login", reason="paste_login_off", status=403
        )
        raise _never_stored(
            _refused(403, "paste_login_off", "This console signs in at the login service")
        )
    form = await request.form()
    token = str(form.get("token", "")).strip()
    target = _safe_redirect_target(str(form.get("redirect_to", "")))
    client_ip = _client_ip(request)

    if not token:
        raise HTTPException(status_code=400, detail="Missing token")

    user_id = None
    try:
        claims = validate_jwt(token)
        user_id = claims["user_id"]
        await _check_login_standing(claims)
    except HTTPException as exc:
        await audit_auth_failed(
            request,
            method="POST",
            path="/auth/web-login",
            reason=auth_failure_reason(exc),
            status=exc.status_code,
            user_id=user_id,
        )
        # One body for every rejected token: the reason (malformed, wrong
        # algorithm, bad signature, expired, missing claim) stays in the
        # audit row and the log, and is not a guessing oracle (2026-12-23).
        raise HTTPException(status_code=exc.status_code, detail=WEB_LOGIN_REJECTED) from None

    await log_audit(
        AuditEntry(
            client_ip=client_ip,
            method="POST",
            path="/auth/web-login",
            user_id=claims["user_id"],
            action="web_login_success",
        )
    )

    response = Response(status_code=302, headers={"Location": target})
    max_age = _cookie_max_age_from_claims(claims)
    response.set_cookie(
        R4_JWT_COOKIE_NAME, token, max_age=max_age, **_session_cookie_attributes(request)
    )
    return response


# =============================================================================
# Console login at the issuer (ADR-137, CONSOLE_LOGIN_*)
# =============================================================================


def _start_link(target: str) -> str:
    return html_escape(f"{console_login.START_PATH}?{urlencode({'redirect_to': target})}")


def _issuer_card(target: str) -> str:
    # A link, not a redirect: after a logout or at the end of the session the
    # person decides to sign in again.
    return f"""<p>You sign in at the login service of your institution.</p>
    <a class="button" href="{_start_link(target)}">Sign in</a>"""


async def console_login_start(request: Request, redirect_to: str = "/app/") -> Response:
    """Send the browser to the issuer, with a secret only this browser keeps."""
    if CONSOLE_LOGIN is None:
        raise HTTPException(status_code=404, detail="Not Found", headers=_NO_STORE)
    target = _safe_redirect_target(redirect_to)
    if request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
        # The provider may remember the person, so a login begins with a click on
        # our own page. A browser too old for this header is let through.
        return _login_page(_issuer_card(target))
    login = console_login.BrowserLogin.new(target)
    response = Response(status_code=303, headers=_WEB_LOGIN_HEADERS)
    response.headers["Location"] = CONSOLE_LOGIN.start_url(login)
    response.set_cookie(
        console_login.COOKIE_NAME,
        login.cookie,
        max_age=console_login.LOGIN_SEC,
        **console_login.COOKIE_RULES,
    )
    return response


async def console_login_callback(request: Request) -> Response:
    """The browser is back with the issuer's code, or with its refusal."""
    if CONSOLE_LOGIN is None:
        raise HTTPException(status_code=404, detail="Not Found", headers=_NO_STORE)
    login = console_login.BrowserLogin.from_cookie(
        request.cookies.get(console_login.COOKIE_NAME, "")
    )
    target, user_id = _safe_redirect_target(login.target), None
    try:
        token = await CONSOLE_LOGIN.site_token(login, request.query_params)
        claims = _console_claims(token)
        user_id = claims["user_id"]
        await _check_login_standing(claims)
    except (console_login.ConsoleLoginError, HTTPException) as exc:
        return await _console_refusal(request, exc, target, user_id)
    return await _console_session(request, token, claims, target)


def _console_claims(token: str) -> dict[str, Any]:
    """The claims of a token of this site that still lasts; nothing else counts
    here, whatever the gateway accepts from other clients."""
    if not site_tokens.is_site_token(token):
        raise _refused(401, "bad_header", "not a site token")
    claims = validate_jwt(token)
    if claims["exp"] - time.time() < 1:  # within the clock tolerance
        raise _refused(401, "expired", "the site token has ended")
    return claims


async def _console_refusal(
    request: Request,
    exc: console_login.ConsoleLoginError | HTTPException,
    target: str,
    user_id: str | None,
) -> Response:
    if isinstance(exc, HTTPException):
        reason, status = auth_failure_reason(exc), exc.status_code
        message = "Your account may not use this console. Ask an administrator."
    else:
        reason, status, message = exc.reason, exc.status, exc.message
    await audit_auth_failed(
        request,
        method="GET",
        path=console_login.CALLBACK_PATH,
        reason=reason,
        status=status,
        user_id=user_id,
    )
    response = _login_page(
        f"""<p class="err">{html_escape(message)}</p>
    <a class="button" href="{_start_link(target)}">Sign in again</a>""",
        status=status,
    )
    response.headers["X-Auth-Error"] = reason
    if reason != "not_started":  # else it may be of another login of this browser
        response.delete_cookie(console_login.COOKIE_NAME, **console_login.COOKIE_RULES)
    return response


async def _console_session(
    request: Request, token: str, claims: dict[str, Any], target: str
) -> Response:
    await log_audit(
        AuditEntry(
            client_ip=_client_ip(request),
            method="GET",
            path=console_login.CALLBACK_PATH,
            user_id=claims["user_id"],
            action="web_login_success",
        )
    )
    # A page and not a redirect: the way here began at another site, and the
    # browser sends a SameSite=Strict cookie only after a step of our own.
    link = html_escape(target)
    response = _login_page(
        f"""<p>You are signed in.</p>
    <a class="button" href="{link}">Continue</a>""",
        head=f"""
  <meta http-equiv="refresh" content="0;url={link}">""",
    )
    response.set_cookie(
        R4_JWT_COOKIE_NAME,
        token,
        max_age=_cookie_max_age_from_claims(claims),
        **_session_cookie_attributes(request),
    )
    response.delete_cookie(console_login.COOKIE_NAME, **console_login.COOKIE_RULES)
    return response


app.add_api_route(console_login.START_PATH, console_login_start, methods=["GET"])
app.add_api_route(console_login.CALLBACK_PATH, console_login_callback, methods=["GET"])


def _cookie_max_age_from_claims(claims: dict) -> int:
    """Cookie lifetime bounded by token expiry (default/cap 8 hours)."""
    cap = 8 * 3600
    exp = claims.get("exp")
    if isinstance(exp, (int, float)):
        remaining = int(exp - time.time())
        if remaining > 0:
            return min(remaining, cap)
    return cap


def _arrived_over_https(request: Request) -> bool:
    """Whether the browser's request was https, as the proxy in front reports
    it (nginx sets X-Forwarded-Proto from its own scheme)."""
    forwarded = str(request.headers.get("x-forwarded-proto", "")).split(",")[0].strip().lower()
    return "https" in (forwarded, str(request.url.scheme))


def _session_cookie_attributes(request: Request) -> dict[str, Any]:
    """The attributes of the r4_jwt cookie, one definition for setting and
    for clearing it (a browser only replaces a cookie whose path matches, and
    refuses a non-Secure overwrite of a Secure one). UI-D6: ``Secure`` when
    the request arrived over https, or when R4_JWT_COOKIE_SECURE says so (a
    TLS hop this sidecar cannot see). A console that logs in at the issuer has
    an https address of its own."""
    configured = os.environ.get("R4_JWT_COOKIE_SECURE", "false").lower() == "true"
    return {
        "path": "/",
        "httponly": True,
        "samesite": "strict",
        "secure": configured or CONSOLE_LOGIN is not None or _arrived_over_https(request),
    }


# =============================================================================
# Browser session: who am I, and logout (UI-D6, lane UX-V3)
# =============================================================================
# The web app is cookie-only: it never reads or stores the token (the cookie
# is HttpOnly), so it asks here who the session is. Both routes are reached
# directly by the browser (no auth_request in front): the method and the
# Origin / Sec-Fetch-Site headers are the browser's own.
# Registered with ``add_api_route`` (the same registration as the decorator)
# so that both handlers stay typed for mypy.

_SESSION_PATH = "/auth/session"
_LOGOUT_PATH = "/auth/logout"
# A session answer is per-user and must never be served from a cache.
_NO_STORE = {"Cache-Control": "no-store"}


def _never_stored(refusal: HTTPException) -> HTTPException:
    """``refusal`` with ``Cache-Control: no-store`` added: a refusal on these
    routes depends on the cookie and the selected project, not on the URL."""
    headers = {**(refusal.headers or {}), **_NO_STORE}
    return HTTPException(status_code=refusal.status_code, detail=refusal.detail, headers=headers)


def _membership_mode() -> str:
    """The mode ``resolve_request_project`` acts in (anything else is token)."""
    mode = GATEWAY_PROJECT_MEMBERSHIP
    return mode if mode in ("live", "enforce") else "token"


def _session_expiry(claims: dict[str, Any]) -> int | None:
    """The token's ``exp`` (epoch seconds); None when the token carries none.
    The cookie itself may end sooner (``_cookie_max_age_from_claims`` cap)."""
    exp = claims.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)):
        return None
    return int(exp)


def _session_view(claims: dict[str, Any]) -> dict[str, Any]:
    """What the browser may know about its session. An explicit list of
    fields: never the token, its raw payload or its roles list."""
    return {
        "user_id": claims["user_id"],
        "email": claims.get("email") or "",
        "is_admin": "admin" in (claims.get("roles") or []),
        "project_id": claims["project_id"],
        "project_memberships": [str(p) for p in claims.get("project_memberships") or []],
        "membership_mode": _membership_mode(),
        "expires_at": _session_expiry(claims),
    }


async def web_session(
    request: Request,
    authorization: str | None = Header(None),
    x_project_id: str | None = Header(None),
) -> JSONResponse:
    """Who the session is, as ``/validate`` would authorise this request:
    same token sources, same origin rule, same ADR-097 project resolution
    (``X-Project-ID`` selects the project). 401 without a valid session."""
    token, cookie_only = _request_token(request, authorization)
    if not token:
        await audit_auth_failed(
            request, method="GET", path=_SESSION_PATH, reason="missing_token", status=401
        )
        raise HTTPException(status_code=401, detail="No session", headers=_NO_STORE)
    try:
        claims = await _session_claims(request, token, cookie_only, x_project_id)
    except HTTPException as refusal:
        raise _never_stored(refusal) from None
    return JSONResponse(_session_view(claims), headers=_NO_STORE)


async def _session_claims(
    request: Request, token: str, cookie_only: bool, requested: str | None
) -> dict[str, Any]:
    """The claims ``web_session`` answers with, or the refusal."""
    # Origin refusal first, then the audited claims (DEC-A115-ORDER). GET is a
    # safe method, so this refuses nothing today; it keeps the order if the
    # route ever answers another method.
    refusal = _cookie_origin_refusal(request, request.method) if cookie_only else None
    if refusal is not None:
        raise refusal

    return await _audited_claims(request, "GET", _SESSION_PATH, token, requested)


app.add_api_route(_SESSION_PATH, web_session, methods=["GET"])


def _cookie_session_user(request: Request) -> str | None:
    """The user of the browser's cookie session for the logout audit row;
    None when there is no cookie or it no longer validates (an expired
    session must still be able to log out)."""
    token = extract_cookie_token(request)
    if not token and SAML_ENABLED:
        token = extract_saml_session_token(request)
    if not token:
        return None
    try:
        return str(validate_jwt(token)["user_id"]) or None
    except Exception:  # noqa: BLE001 — logout must never fail on the token
        # Not only a refused token (an OIDC key set that cannot be read, say).
        # Logout must still clear the cookie: nothing here may fail the request.
        return None


def _clear_session_cookies(response: Response, request: Request) -> None:
    """Expire every cookie ``_request_token`` reads, each with the attributes
    it was set with."""
    response.delete_cookie(R4_JWT_COOKIE_NAME, **_session_cookie_attributes(request))
    if SAML_ENABLED:
        response.delete_cookie(
            SAML_COOKIE_NAME, path="/", httponly=True, secure=SAML_COOKIE_SECURE, samesite="lax"
        )


async def web_logout(request: Request) -> Response:
    """End the browser's cookie session. Same-origin checked whatever the
    request carries (MB-ORIGIN: another site must not be able to log a user
    out), and idempotent: with no session left it answers the same 204.

    The token is stateless: this removes it from the browser, it does not
    revoke it (it stays valid until its ``exp`` for anyone who holds a copy).
    """
    refusal = _cookie_origin_refusal(request, request.method)
    if refusal is not None:
        await log_audit(
            AuditEntry(
                client_ip=_client_ip(request),
                method="POST",
                path=_LOGOUT_PATH,
                action="origin_refused",
            )
        )
        raise _never_stored(refusal)

    await log_audit(
        AuditEntry(
            client_ip=_client_ip(request),
            method="POST",
            path=_LOGOUT_PATH,
            user_id=_cookie_session_user(request),
            action="web_logout",
        )
    )
    response = Response(status_code=204, headers=_NO_STORE)
    _clear_session_cookies(response, request)
    return response


app.add_api_route(_LOGOUT_PATH, web_logout, methods=["POST"])


# =============================================================================
# Main
# =============================================================================

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8081,
        log_level="info",
    )
