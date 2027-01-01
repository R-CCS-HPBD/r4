"""``r4 login`` command handler (bug.memo D3 Phase 2g, 2026-04-25).

Ported from ``r4.cli.cmd_login``. Behaviour is byte-identical; the
helper functions still live in ``r4.cli`` and are imported lazily
inside :meth:`handle` to avoid bootstrap-time circular imports.
"""

from __future__ import annotations

import logging
import re
import sys
from argparse import ArgumentParser, Namespace
from typing import TYPE_CHECKING, Any

from .base import CommandHandler
from .registry import command

if TYPE_CHECKING:
    from ..auth import TokenInfo

logger = logging.getLogger(__name__)


@command
class LoginCommand(CommandHandler):
    """``r4 login`` — configure credentials for a profile."""

    name = "login"
    help = "Authenticate with API"

    def register(self, subparsers) -> ArgumentParser:
        from ..config import gateway_url_arg

        p = subparsers.add_parser(self.name, help=self.help)
        add_api_key_arguments(p)
        p.add_argument("--oidc", action="store_true", help="Use OIDC browser login")
        p.add_argument("--oidc-issuer", help="OIDC issuer URL (saves to profile)")
        p.add_argument("--oidc-client-id", help="OIDC client ID (saves to profile)")
        p.add_argument(
            "--provider",
            help="OIDC provider preset (gakunin|orcid|github) — fills issuer/scope",
        )
        p.add_argument("--timeout", type=int, default=300, help="OIDC auth timeout (seconds)")
        p.add_argument("--profile", default=None, help="Profile name")
        p.add_argument(
            "--gateway-url",
            type=gateway_url_arg,
            help="Gateway base URL (saves to profile)",
        )
        p.add_argument("--project", help="Default project ID")
        p.add_argument("--model", help="Default model name")
        p.add_argument(
            "--umrs-username",
            help="Default UMRS username for job and data operations",
        )
        p.add_argument(
            "--full",
            action="store_true",
            help="Extended setup: model prompt, R4.md scaffolding, health checks",
        )
        return p

    def handle(self, args: Namespace) -> int:
        from .login_key import accept_login_key

        # The key from --api-key-stdin / --api-key-env / --api-key (2026-10-15)
        if not accept_login_key(args) or not _resolve_login_api_key(args):
            return 1

        # Extract settings embedded in JWT before prompting/saving
        _populate_args_from_jwt(args)

        # Sanitize profile name — it becomes a filesystem path component
        # (<profile>.json / <profile>.token). Tokens forwarded through chat
        # apps (Slack etc.) can silently embed invisible unicode separators
        # (e.g. U+2028) inside the profile claim; treat such tokens as valid
        # but never as filename characters.
        raw_profile = getattr(args, "profile", None)
        args.profile = _sanitize_profile_name(raw_profile)
        if raw_profile and args.profile != raw_profile:
            print(f"  ⚠ sanitized profile name to '{args.profile}' (invisible unicode removed)")

        # D4: expand a named OIDC provider preset into issuer/scope/client_id
        _apply_provider_preset(args)

        # Prompt for missing inputs when running interactively
        _prompt_missing_login_inputs(args)

        oidc = _save_login(args)
        if oidc is None:  # a login that a key stored meanwhile made unneeded is no failure
            return 0 if getattr(args, "login_kept_key", False) else 1
        _record_login_home(args)

        # --- Display JWT claims for UX ---
        _display_jwt_info(args.profile, _login_key(args), oidc=oidc)

        # --- Auto-populate umrs_username from JWT if not explicitly set ---
        _auto_populate_umrs_username(args)

        # --- Verify identity via Gateway whoami (a 401 fails the command) ---
        verdict = _verify_and_name_login(args)
        if not _report_login_outcome(args.profile, verdict, _login_variable(args)):
            _note_init_home(args)
            return 1
        if verdict == VERIFIED:
            _select_login_platform(args.profile)
        _use_login_profile(args)
        _finish_login(args)
        _note_init_home(args)
        _note_login_not_sent(args)
        return 0


def _save_login(args: Namespace) -> bool | None:
    """Store the login: the one login of a login service when the server names
    one (ADR-137), else this profile's own. Whether it was a browser login;
    None = nothing was stored."""
    from ._helpers import _configure_profile_auth
    from .site_login import log_in_once

    once = log_in_once(args)
    if once is False:
        return None

    # --- Save profile settings if provided (merged init behavior) ---
    _save_login_profile_settings(args)
    if once:
        return True

    # --oidc-issuer or --oidc-client-id implies --oidc
    oidc = (
        args.oidc
        or bool(getattr(args, "oidc_issuer", None))
        or bool(getattr(args, "oidc_client_id", None))
    )
    if _configure_profile_auth(
        args.profile,
        api_key=args.api_key,
        oidc=oidc,
        timeout=args.timeout,
        prompt_if_missing=True,
        gateway_url=_login_home(args),
    ):
        return oidc
    print(f"✗ No credentials configured for profile: {args.profile}", file=sys.stderr)
    return None


def _finish_login(args: Namespace) -> None:
    """After a login the gateway did not reject: context, umrs sync, sessions."""
    from ..config import get_config
    from ._helpers import _print_active_context

    active_config = get_config()
    if active_config.profile == args.profile:
        _print_active_context(active_config)
    else:
        _print_other_profile_note(active_config.profile, args.profile)

    _sync_umrs_client_profile(args)
    _ensure_umrs_user_config(args)
    _try_zmq_session_bootstrap_with_profile(args.profile, *_key_over_stored(args))
    _sync_projects_from_server(args.profile, _login_key(args))
    if getattr(args, "full", False):
        _run_full_setup(args.profile, _login_key(args))


def add_api_key_arguments(parser: ArgumentParser) -> None:
    """The key flags shared by ``r4 login`` and ``r4 auth login``.

    Same semantics as ``r4 source add``: ``--api-key-stdin`` reads the key
    from a pipe (or a hidden prompt on a terminal) and never echoes it,
    ``--api-key-env VAR`` reads it from the environment, and ``--api-key``
    still works with the G-1 warning (it leaves the key in shell history and
    process lists).
    """
    parser.add_argument(
        "--api-key",
        "-k",
        help="API key or onboarding token. WARNING: visible in shell history and "
        "process lists — prefer --api-key-stdin or --api-key-env",
    )
    parser.add_argument(
        "--api-key-stdin",
        action="store_true",
        help="Read the API key or token from stdin (a pipe), or a hidden prompt",
    )
    parser.add_argument(
        "--api-key-env",
        metavar="VAR",
        help="Read the API key or token from environment variable VAR",
    )
    from .login_key import add_login_key_argument

    add_login_key_argument(parser)


#: Words a user types when asking for usage, never a credential (2026-10-21:
#: the console's ``/login help`` stored "help" as the key and said login ok).
_HELP_WORDS = frozenset({"help", "-h", "--help", "?", "usage"})


def _non_credential_reason(key: str | None) -> str | None:
    """Why ``key`` cannot be an API key or token, or None when it may be one.

    Only obvious non-credentials: a help word, a flag, or text with spaces.
    Any other string is stored as before — opaque gateway API keys have no
    fixed shape, and the gateway (``r4 auth status``) is the judge.
    """
    if key is None:
        return None
    if key.strip().lower() in _HELP_WORDS:
        return "that is a help request, not a token"
    if key.startswith("-"):
        return "it looks like a command-line flag, not a token"
    if any(ch.isspace() for ch in key.strip()):
        return "a token has no spaces"
    from .source import non_ascii_key_error

    return non_ascii_key_error(key)


def _refuse_non_credential(key: str | None) -> bool:
    """Print the refusal (never the key) and return True when ``key`` is refused."""
    reason = _non_credential_reason(key)
    if reason is None:
        return False
    print(
        f"Error: refusing to store that as a credential — {reason}. Nothing was saved.\n"
        "  usage: printf '%s' \"$TOKEN\" | r4 auth login --api-key-stdin",
        file=sys.stderr,
    )
    return True


def _resolve_login_api_key(args: Namespace) -> bool:
    """Put the key from the chosen key flag into ``args.api_key``.

    False (after printing the error) when ``--api-key-stdin`` or
    ``--api-key-env`` yield no key, or the key is an obvious non-credential
    (a help word, a flag, text with spaces). The key itself is never printed.
    """
    from .source import _resolve_api_key_material

    if not (getattr(args, "api_key_stdin", False) or getattr(args, "api_key_env", None)):
        if getattr(args, "api_key", None):
            from .source import _PLAIN_FLAG_WARNING

            print(f"Warning: {_PLAIN_FLAG_WARNING}", file=sys.stderr)
        return not _refuse_non_credential(getattr(args, "api_key", None))
    key, _warning, error = _resolve_api_key_material(args)
    if error:
        print(f"Error: {error}", file=sys.stderr)
        return False
    if _refuse_non_credential(key):
        return False
    args.api_key = key
    return True


def _apply_provider_preset(args: Namespace) -> None:
    """Expand --provider=<name> into --oidc-issuer/--oidc-client-id/--oidc-scope.

    The preset never overwrites an explicit ``--oidc-client-id`` given on the
    command line. After fill, ``--provider`` doubles as implying ``--oidc``.
    """
    name = getattr(args, "provider", None)
    if not name:
        return

    from ..oidc_providers import get_provider
    from ._helpers import _die

    try:
        provider = get_provider(name)
    except KeyError:
        _die(
            f"Unknown OIDC provider: {name}. Presets: gakunin, orcid, github.",
            action="auth login",
            error_id="auth.provider_unknown",
        )

    if not getattr(args, "oidc_issuer", None):
        args.oidc_issuer = provider.issuer
    if not getattr(args, "oidc_scope", None):
        args.oidc_scope = provider.scope
    if not getattr(args, "oidc_client_id", None):
        _die(
            f"--oidc-client-id is required when using --provider {provider.name}".replace(
                "  ", " "
            ),
            action="auth login",
            error_id="auth.provider_missing_client_id",
            hint=provider.registration_hint,
        )
    args.oidc = True


_PROFILE_NAME_SAFE_CHARS = re.compile(r"[^A-Za-z0-9._-]+")


def _sanitize_profile_name(name: str | None) -> str | None:
    """Return *name* stripped to filesystem-safe profile characters.

    Profile names become path components (``<profile>.json`` / ``.token`` /
    UMRS connection files). Claim strings pasted through rich-text channels
    (Slack, Docs, chat apps) can silently embed invisible separators such as
    U+2028 LINE SEPARATOR — never allow those into filenames.
    """
    if not name:
        return name
    return _PROFILE_NAME_SAFE_CHARS.sub("", name.strip()) or "default"


def _site_default_venue(site: object) -> str | None:
    """Return the bridge venue for a raw server site identity."""
    if not isinstance(site, str) or not site.strip():
        return None
    from ..companion.session_store import validate_venue

    try:
        return validate_venue(f"cluster:{site.strip()}")
    except ValueError:
        return None


def _login_profile_explicit(args: Namespace) -> bool:
    """Whether the user or the JWT named this login's profile."""
    import os

    from ..auth import decode_jwt_claims

    if os.environ.get("R4_PROFILE") or getattr(args, "profile_explicit", False):
        return True
    claims = decode_jwt_claims(getattr(args, "api_key", None) or "")
    return bool(claims and (claims.get("site") or claims.get("profile")))


def _server_site_profile(args: Namespace) -> str | None:
    """Read the authenticated server's site name, without inventing one."""
    args.login_site_lookup = True
    try:
        from dataclasses import replace

        from ..client import Client
        from ..config import Config

        config, stored = Config._profile_config(args.profile)
        gateway = _login_gateway(stored) or getattr(args, "gateway_url", None)
        if not gateway:
            return None
        own = {"profile": args.profile, "api_key": _login_key(args) or None}
        config = replace(config, gateway_url=str(gateway), **own)
        response = Client(config=config).site_me()
    except Exception as exc:  # noqa: BLE001 — site naming is best-effort
        logger.debug("server site identity unavailable: %s", exc)
        return None
    if not isinstance(response, dict) or not isinstance(response.get("site"), str):
        return None
    # Keep the server identity intact: profile sanitization is only for paths.
    args.login_site = response["site"]
    profile = _sanitize_profile_name(response["site"])
    if profile and profile != "default":
        print(f"  ← Profile '{profile}' (from server site)")
        return profile
    return None


def _move_login_profile(args: Namespace, new: str) -> None:
    """Move the just-saved login to its server-derived profile name.

    What the old profile held for ANOTHER deployment before this login goes
    back there (OL-8: never overwritten) and does not follow the new login.
    """
    from ..auth import TokenStore
    from ..config import ProfileConfigStore

    old = args.profile
    before = getattr(args, "profiles_before", {}).get(old, {})
    token_before = getattr(args, "token_before", None)
    store = ProfileConfigStore()
    stored = store.load(old)
    if stored:
        _clear_site_login(old, stored, new)
        store.save(new, **stored)
        store.save(old, **{key: None for key in stored})
    tokens = TokenStore()
    tokens.rename(old, new)
    if not _same_login_home(before, store.load(new)):
        store.save(old, **before)
        store.save(new, **_foreign_settings(args, before, store.load(new)))
        if token_before is not None:
            tokens.save(token_before, old)


def _clear_site_login(old: str, moved: dict[str, object], new: str) -> None:
    """End the login profile ``new`` held before the one of ``old`` takes its name.

    An older key there would be sent instead of the new token. A login made for
    another gateway goes too: the moved record would name its home, and it would
    be sent there. Otherwise a token stays for the r4 sessions that run on it.
    """
    from ..auth import LOGIN_BINDING
    from ..config import ProfileConfigStore
    from ..source_context import (
        drop_login_made_elsewhere,
        login_may_go,
        stored_key_homes,
        stored_token,
    )

    store, home = ProfileConfigStore(), _login_gateway(moved)
    drop_login_made_elsewhere(new, home)
    token, held = stored_token(old), store.load(new)
    replaced = moved.get("api_key") or (token is not None and not token.is_expired)
    homes = stored_key_homes(held, held.get("api_key"))
    if replaced or not login_may_go(homes, home, named=False):
        store.save(new, **{"api_key": None, LOGIN_BINDING: None})


def _foreign_settings(
    args: Namespace, before: dict[str, object], now: dict[str, object]
) -> dict[str, None]:
    """What the new login only inherited from the other deployment's, as removals.
    Not a key it still holds: that is the credential this login reused."""
    given = {getattr(args, "model", None), getattr(args, "project", None), now.get("api_key")}
    return {key: None for key, old in before.items() if now.get(key) == old and old not in given}


def _same_login_home(before: dict[str, object], after: dict[str, object]) -> bool:
    """Whether a profile's earlier login was for the deployment of the new one
    (an earlier login that recorded no home counts as the same)."""
    from ..source_context import same_deployment

    home = before.get("login_gateway_url")
    return not home or same_deployment(home, after.get("login_gateway_url"))


def _profiles_before_login() -> dict[str, dict[str, object]]:
    from ..config import ProfileConfigStore

    return ProfileConfigStore().list_profiles()


def _token_before_login(profile: str) -> TokenInfo | None:
    from ..auth import TokenStore

    try:
        return TokenStore().load(profile)
    except Exception:  # noqa: BLE001 — an unreadable token is replaced by the login
        return None


def _use_login_profile(args: Namespace) -> None:
    """Make r4 run under the profile this login was saved to, unless the user named it."""
    import os

    from ..config import reload_config
    from ..runtime_profile import carry_settings, select_login_profile

    named = bool(getattr(args, "profile_explicit", False) or os.environ.get("R4_PROFILE"))
    if not named:
        carry_settings(getattr(args, "profiles_before", {}), args.profile)
    select_login_profile(args.profile, named_by_user=named)
    reload_config()


def _name_site_less_login(args: Namespace) -> None:
    """Name an otherwise unnamed verified login after its server site."""
    if _login_profile_explicit(args) or args.profile != "default":
        return
    profile = _server_site_profile(args)
    if not profile or profile == args.profile:
        return
    _move_login_profile(args, profile)
    args.profile = profile


def _verify_and_name_login(args: Namespace) -> str:
    """Verify the login, then derive its profile name when appropriate."""
    verdict = _verify_identity_via_whoami(args.profile, *_key_over_stored(args))
    if verdict == VERIFIED:
        _name_site_less_login(args)
        _save_login_default_venue(args)
    return verdict


def _save_login_default_venue(args: Namespace) -> None:
    """Persist the verified site for later session and bridge defaults."""
    site = getattr(args, "login_site", None)
    if site is None and not getattr(args, "login_site_lookup", False):
        # Explicit profiles are not renamed, but still need their whoami site.
        profile = _server_site_profile(args)
        site = getattr(args, "login_site", None) or profile
    venue = _site_default_venue(site)
    if venue is None:
        return
    from ..config import ProfileConfigStore

    ProfileConfigStore().save(
        args.profile, session_default_venue=venue, session_default_venue_by="login"
    )


def _populate_args_from_jwt(args: Namespace) -> None:
    """Extract gateway_url, project, and site/profile from JWT claims.

    When ``--api-key`` is provided, decode the JWT and backfill any
    args fields that the user did not set explicitly via flags.
    This lets an admin embed connection hints in the token so end users
    can login with just ``printf '%s' "$JWT" | r4 auth login --api-key-stdin``.
    OIDC tokens lack these claims — the client falls through to flags.
    """
    # ``None`` is the parser's omitted-profile marker. Keep an explicit
    # ``--profile default`` distinct from an omitted profile, and restore the
    # usual default for non-JWT and claimless logins.
    profile_explicit = getattr(args, "profile", None) is not None
    args.profile_explicit = profile_explicit
    args.login_site = None
    args.login_site_lookup = False
    if not profile_explicit:
        args.profile = "default"
    args.profiles_before = _profiles_before_login()
    args.token_before = _token_before_login(args.profile)

    api_key = getattr(args, "api_key", None)
    if not api_key:
        return

    from ..auth import decode_jwt_claims

    claims = decode_jwt_claims(api_key)
    if claims is None:
        return

    args.login_site = claims.get("site")
    # Backfill profile first — it affects where everything else is stored.
    # ``site`` is the server identity; ``profile`` remains the legacy fallback.
    if not profile_explicit:
        jwt_profile = claims.get("site") or claims.get("profile")
        if jwt_profile:
            args.profile = jwt_profile
            print(f"  ← profile '{jwt_profile}' (from JWT)")
    if not getattr(args, "gateway_url", None):
        _backfill_jwt_claim(args, "gateway_url", "gateway_url", claims, "gateway-url")
    if not getattr(args, "project", None):
        _backfill_jwt_claim(args, "project", "project_id", claims, "project")


def _backfill_jwt_claim(
    args: Namespace,
    attr: str,
    claim_key: str,
    claims: dict,
    label: str,
) -> None:
    """Set *attr* on *args* from *claims[claim_key]* if present, and print."""
    val = claims.get(claim_key)
    if val:
        setattr(args, attr, val)
        print(f"  \u2190 {label} '{val}' (from JWT)")


def _prompt_missing_login_inputs(args: Namespace) -> None:
    """If stdin is a TTY and key fields are absent, prompt for them interactively."""
    import sys

    # Pre-fill args from stored profile when not explicitly set by flags.
    from ..config import ProfileConfigStore

    stored = ProfileConfigStore().load(args.profile)
    # The gateway this login names itself (flag or JWT claim) — where it
    # belongs; the prefill below is only the profile's last value.
    args.login_gateway = getattr(args, "gateway_url", None)
    # Where the login this one replaces was recorded (a token refresh keeps it).
    args.recorded_home = _previous_login_home(args.profile, stored)
    args.init_gateway = _init_gateway(args, stored)
    # What it stored: a credential this login merely reuses is not bound.
    args.prior_credentials = _prior_credentials(args.profile)
    if not getattr(args, "gateway_url", None) and stored.get("gateway_url"):
        args.gateway_url = stored["gateway_url"]
    if not getattr(args, "project", None) and stored.get("project"):
        args.project = stored["project"]

    from .site_login import offer_login

    if not sys.stdin.isatty():
        offer_login(args)
        return

    _prompt_gateway_and_project(args)
    offer_login(args)
    _prompt_auth_method(args)


def _init_gateway(args: Namespace, stored: dict[str, object]) -> str | None:
    """The gateway ``r4 init --gateway-url`` named for this login, else None.

    A login that only reuses a stored OIDC login of a known gateway stays
    there: its token goes nowhere else (ADR-137).
    """
    from ..auth import INIT_GATEWAY
    from ..source_locality import display_url

    gateway = stored.get(INIT_GATEWAY)
    if not gateway or args.login_gateway:
        return None
    if args.recorded_home and _reuses_token(args):
        return None
    print(f"  ← gateway-url '{display_url(gateway)}' (from r4 init)")
    return str(gateway)


def _reuses_token(args: Namespace) -> bool:
    """Whether this login keeps the profile's valid OIDC token and obtains nothing."""
    import os

    from ..source_context import stored_token

    given = ("api_key", "login_key", "oidc", "oidc_issuer", "oidc_client_id")
    if any(getattr(args, name, None) for name in given) or os.environ.get("R4_OIDC_ISSUER"):
        return False
    token = stored_token(args.profile)
    return token is not None and not token.is_expired


def _prompt_gateway_and_project(args: Namespace) -> None:
    """Prompt for gateway URL and project ID if not set."""
    if not getattr(args, "gateway_url", None):
        # The default is where a login naming no gateway is recorded
        # (_unnamed_login_home: the gateway `r4 init` named, the profile's
        # source, the home the replaced login recorded, R4_GATEWAY_URL or the
        # active source), not a fixed localhost (2026-10-15). Enter names
        # nothing, as a piped login; a typed URL is where this login belongs.
        default = _unnamed_login_home(args) or "http://localhost:8080"
        val = input(f"Gateway URL [{default}]: ").strip()
        args.gateway_url = val or default
        if val:
            args.login_gateway = val
    if not getattr(args, "project", None):
        val = input("Default project ID (press Enter to skip): ").strip()
        if val:
            args.project = val


def _prompt_auth_method(args: Namespace) -> None:
    """Prompt for auth method if neither api_key nor oidc is set."""
    if getattr(args, "api_key", None) or getattr(args, "oidc", False):
        return
    if getattr(args, "login_service", None) or getattr(args, "login_key", None):
        return
    from ..auth import get_auth_manager

    auth = get_auth_manager(args.profile)
    if not auth.is_authenticated():
        ans = input("Auth method — (1) API key / JWT  (2) OIDC browser [1]: ").strip() or "1"
        if ans == "2":
            args.oidc = True


def _previous_login_home(profile: str, stored: dict) -> str | None:
    """Where the login a new login replaces records it belongs, else None.

    ``login_gateway_url``, else the ``gateway_url`` claim of its key — only
    while a login is stored: after ``r4 auth logout`` the next login is a
    new one, not a refresh.
    """
    from ..config import _jwt_gateway_claim

    key = stored.get("api_key")
    if not key and not _has_stored_token(profile):
        return None
    home = stored.get("login_gateway_url") or _jwt_gateway_claim(key)
    return str(home) if home else None


def _prior_credentials(profile: str) -> tuple[str, ...] | None:
    """The credentials ``profile`` stores before this login (None = unreadable)."""
    from ..auth import AuthManager

    try:
        return AuthManager(profile=profile).stored_credentials()
    except Exception:  # noqa: BLE001 — fail closed: this login binds nothing
        return None


def _login_credential(args: Namespace) -> str:
    """The credential this login stored, else "" (none, or one it reused).

    The key it was given (``--api-key``/``-stdin``/``-env``), else the token
    or prompted key it newly stored (:func:`_prior_credentials`). A site token
    that was only renewed is the login it reused.
    """
    from ..auth import AuthManager
    from ..source_context import stored_token

    if getattr(args, "api_key", None):
        return str(args.api_key)
    prior = getattr(args, "prior_credentials", None)
    current = AuthManager(profile=args.profile).stored_login_credential()
    if prior is None or current in prior:
        return ""
    token = stored_token(args.profile)
    renewed = token is not None and token.site and not getattr(args, "oidc", False)
    return "" if renewed else current


def _login_key(args: Namespace) -> str:
    """The key this login is checked and finished with; "" = the profile's OIDC token.

    Found once, before a later step moves the profile or its platform row, so
    that every step uses one credential: the one this login was given or
    obtained, else the one r4 sends for the profile.
    """
    return _checked_login(args)[0]


def _login_variable(args: Namespace) -> str:
    """The environment variable that gave :func:`_login_key`, else ""."""
    return _checked_login(args)[1]


def _checked_login(args: Namespace) -> tuple[str, str]:
    """``(key, variable)``, kept in ``args`` under a name that no option can have."""
    if not hasattr(args, "_checked_login"):
        key = _find_login_key(args)
        args._checked_login = key, _environment_variable(args.profile, key)
    checked: tuple[str, str] = args._checked_login
    return checked


def _find_login_key(args: Namespace) -> str:
    from ..source_context import stored_token

    if getattr(args, "api_key", None):
        return str(args.api_key)
    credential = _login_credential(args) or _key_sent_for(args) or _first_stored(args.profile)
    token = stored_token(args.profile)
    return "" if token is not None and credential == token.access_token else credential


def _first_stored(profile: str) -> str:
    """The credential a step that is given no key uses for ``profile``."""
    from ..auth import AuthManager

    header = AuthManager(profile=profile).get_auth_header() or {}
    return header.get("Authorization", "").partition(" ")[2]


def _key_over_stored(args: Namespace) -> tuple[str, ...]:
    """``(key,)`` when this login's key (:func:`_login_key`) is not what a step
    finds for the profile itself: a token that stays for the r4 sessions that run
    on it, or another key of the environment. Else ()."""
    key = _login_key(args)
    return (key,) if key and key != _first_stored(args.profile) else ()


def _key_sent_for(args: Namespace) -> str:
    """The key of the environment or of the profile's own that r4 sends to the
    gateway of this login now, else "" (it sends the OIDC token, another
    source's credential, or goes to another gateway)."""
    from ..auth import AuthManager, _env_keys

    sent = _credential_sent(args.profile, _resolve_gateway_url(args))
    own = (*_env_keys(args.profile), AuthManager(profile=args.profile).stored_api_key())
    return sent if sent in own else ""


def _credential_sent(profile: str, gateway: str) -> str:
    """What r4 sends for ``profile`` to ``gateway`` now, else "" (nothing, or it
    goes to another gateway)."""
    from ..config import Config
    from ..source_context import same_deployment, sent_credential

    try:
        config = Config.from_env(profile)
        here = same_deployment(config.gateway_url, gateway)
        return (sent_credential(config) or "") if here else ""
    except Exception:  # noqa: BLE001 — unreadable settings send nothing
        return ""


def _note_login_not_sent(args: Namespace) -> None:
    _note_environment_key(args.profile, _resolve_gateway_url(args), _login_key(args))


def _note_environment_key(profile: str, gateway: str, key: str = "") -> None:
    """Say so when r4 goes on sending a key of the environment to ``gateway`` in
    place of this login: ``key``, else the token ``profile`` stores."""
    from ..source_context import stored_token

    token = stored_token(profile)
    login = key or (token.access_token if token is not None else "")
    sent = _credential_sent(profile, gateway)
    variable = _environment_variable(profile, sent)
    if login and variable and sent != login:
        print(
            f"Note: r4 still sends the key in {variable} to this gateway, not this login. "
            f"To use this login: unset {variable}",
            file=sys.stderr,
        )


def _environment_variable(profile: str, key: str) -> str:
    """The environment variable that gives ``key``; "" = none, or ``profile`` stores it."""
    import os

    from ..auth import AuthManager

    if not key or key == AuthManager(profile=profile).stored_api_key():
        return ""
    names = ("R4_API_KEY", f"R4_API_KEY_{profile.upper()}")
    return next((name for name in names if os.environ.get(name) == key), "")


def _login_binding(args: Namespace, named: object) -> str | None:
    """The :data:`r4.auth.LOGIN_BINDING` this login records, else None.

    Only a login that NAMES its gateway (flag, JWT claim, prompt) binds the
    credential it stored to it: ``r4 logout --revoke-server-session`` sends a
    claimless credential only to the gateway bound to that very credential
    (stab cycle 3, round 5). An inferred home binds nothing.
    """
    from ..auth import credential_digest

    credential = _login_credential(args) if named else ""
    return credential_digest(credential) if credential else None


def _has_stored_token(profile: str) -> bool:
    """Whether an OIDC token is stored for ``profile`` (an unreadable store
    counts as one, so its login's record is kept)."""
    from ..auth import TokenStore

    try:
        return TokenStore().load(profile) is not None
    except Exception:  # noqa: BLE001 — fail closed: keep the recorded home
        return True


def _profile_source_url(profile: str) -> str | None:
    """The URL of the platform source a login's profile is named after
    (``r4 login --profile <source>``: a login made for that source), unless
    it is the profile r4 runs under."""
    import os

    from ..config import DEFAULT_PROFILE
    from ..source import get_source_store

    try:
        if profile == (os.environ.get("R4_PROFILE") or DEFAULT_PROFILE):
            return None
        src = get_source_store().get(profile)
    except Exception:  # noqa: BLE001 — an unknown home is recorded as none
        return None
    return src.url if src is not None and src.kind == "platform" else None


def _effective_login_gateway(profile: str) -> str | None:
    """The gateway a login for ``profile`` is used against when it names none.

    The platform source the profile is named after
    (:func:`_profile_source_url`); else the gateway r4 resolves for the
    profile right now (``R4_GATEWAY_URL``, the active source, the profile's
    own) — but not the built-in ``http://localhost:8080`` unless
    ``R4_GATEWAY_URL`` or the active source names it (:func:`_names_gateway`).
    """
    from ..config import Config

    source_url = _profile_source_url(profile)
    if source_url:
        return source_url
    try:
        gateway = Config.from_env(profile=profile).gateway_url
        return gateway if _names_gateway(gateway) else None
    except Exception:  # noqa: BLE001 — an unknown home is recorded as none
        return None


def _unnamed_login_home(args: Namespace) -> str | None:
    """Where a login that names no gateway belongs, else None (unknown).

    The gateway ``r4 init --gateway-url`` named since the last login; else the
    platform source the profile is named after; else the home the login it
    replaces recorded (a token refresh keeps it even while another deployment
    is active — NEW-A-2); else :func:`_effective_login_gateway`.
    """
    return (
        getattr(args, "init_gateway", None)
        or _profile_source_url(args.profile)
        or getattr(args, "recorded_home", None)
        or _effective_login_gateway(args.profile)
    )


def _names_gateway(gateway: str | None) -> bool:
    """Whether ``gateway`` is evidence of where a login belongs (NEW-A-1).

    Any address but the built-in ``http://localhost:8080`` is. That one is
    only when ``R4_GATEWAY_URL`` or an active platform source names it: a
    profile or repo TOML often kept it as the old prompt default, and a
    Config has it when nothing is configured at all.
    """
    import os

    from ..config import _BUILTIN_GATEWAY_URL
    from ..source import resolve_active_platform_source
    from ..source_context import same_deployment

    if not gateway:
        return False
    if not same_deployment(gateway, _BUILTIN_GATEWAY_URL) or os.environ.get("R4_GATEWAY_URL"):
        return True
    return resolve_active_platform_source() is not None


def _login_home(args: Namespace) -> str | None:
    """The gateway this login is for, None = unknown: the one it names
    (``--gateway-url``, the JWT claim, a URL typed at the prompt), else
    :func:`_unnamed_login_home`. Resolved once, before the credential is
    obtained: every step of the command uses this one gateway (ADR-137)."""
    from ..config import _normalize_gateway_url

    if not hasattr(args, "_home"):
        gateway = getattr(args, "login_gateway", None) or _unnamed_login_home(args)
        args._home = _normalize_gateway_url(str(gateway)) if gateway else None
    home: str | None = args._home
    return home


def _record_login_home(args: Namespace) -> None:
    """Record where this login belongs: ``login_gateway_url`` in the profile.

    :func:`_login_home`. With none, nothing is recorded and the home is
    unknown (NEW-A-1: the built-in default is no evidence).
    ``Config.from_env`` then never sends this login, its project or its user
    to another deployment — also for a piped ``--api-key-stdin`` login, which
    prompts for nothing (onboarding plan S1, 2026-10-15). A login naming its
    gateway also binds the credential it stored to it
    (:func:`_login_binding`); any other drops the binding.
    """
    from ..auth import INIT_GATEWAY, LOGIN_BINDING
    from ..config import ProfileConfigStore
    from ..source_context import drop_login_made_elsewhere

    named = getattr(args, "login_gateway", None)
    home = _login_home(args)
    binding = _login_binding(args, named and home)
    if getattr(args, "api_key", None):
        drop_login_made_elsewhere(args.profile, home)
    store = ProfileConfigStore()
    chosen = named or getattr(args, "init_gateway", None)
    waiting = None if chosen else store.load(args.profile).get(INIT_GATEWAY)
    records = {LOGIN_BINDING: binding, INIT_GATEWAY: waiting}
    store.save(args.profile, login_gateway_url=home, **records)
    if home and not chosen:
        _note_kept_home(args.profile, home, waiting)


def _select_login_platform(profile: str) -> None:
    """Select the registered platform whose gateway is this login's home."""
    from ..config import ProfileConfigStore
    from ..source import get_source_store
    from ..source_context import same_deployment

    home = ProfileConfigStore().load(profile).get("login_gateway_url")
    if not home:
        return
    store = get_source_store()
    for source in store.list():
        if source.kind == "platform" and same_deployment(home, source.url):
            store.set_active_platform(source.name)
            return


def _note_kept_home(profile: str, home: str, waiting: object = None) -> None:
    """Say so when a login naming no gateway stayed with the home its profile
    recorded while r4 targets another deployment (``waiting``: the one ``r4 init``
    named for the next new login), and how to move it."""
    from ..source_context import same_deployment

    target = waiting or _effective_login_gateway(profile)
    if not target or same_deployment(target, home):
        return
    flag = "" if profile == "default" else f" --profile {profile}"
    login = f"r4 auth login{flag} --gateway-url {target}"
    how = f"To use it for {target} instead: printf '%s' \"$TOKEN\" | {login} --api-key-stdin"
    if waiting:  # an OIDC token, which goes to no other gateway
        how = f"To log in at {target}: {login} --oidc"
    print(
        f"Note: this login is kept for {home}, where the profile's login was made. {how}",
        file=sys.stderr,
    )


def _note_init_home(args: Namespace) -> None:
    """Say so when a login went to the gateway ``r4 init`` named while r4 uses
    another one (``R4_GATEWAY_URL``, ``R4_SOURCE``), which got no login."""
    from ..runtime_profile import _target_url
    from ..source_context import same_deployment
    from ..source_locality import display_url

    home, target = getattr(args, "init_gateway", None), _target_url()
    if not home or not target or same_deployment(home, target):
        return
    print(
        f"Note: this login went to {display_url(home)}, which `r4 init` named, but r4 now "
        f"uses {display_url(target)}. A stored login goes to no other gateway. To log in "
        f"there: r4 auth login --gateway-url {display_url(target)}, with --oidc or "
        "--api-key-stdin",
        file=sys.stderr,
    )


def _sync_projects_from_server(profile: str, key: str = "") -> None:
    """Adopt server-visible projects into the local registry after login
    (maintainer ask 2026-10-20: project and circle state syncs from the
    server at login). Best-effort — a server/network failure never breaks
    the login; existing entries and the current selection stay untouched."""
    try:
        from ..client import Client
        from ..project import ProjectConfig, get_project_manager
        from ..project_sync import sync_server_projects

        result = sync_server_projects(
            Client(config=_login_config(profile, key)),
            get_project_manager(),
            project_config_cls=ProjectConfig,
        )
    except Exception as exc:  # noqa: BLE001 — best-effort post-login step
        print(f"  ⚠ project sync skipped: {str(exc)[:140]}", file=sys.stderr)
        return
    adopted = result["adopted"]
    if adopted:
        print(f"  ✓ Synced {len(adopted)} project(s) from server: {', '.join(adopted)}")
    elif result["known"]:
        print(f"  ✓ Projects in sync from server ({len(result['known'])} already known)")


def _auto_populate_umrs_username(args: Namespace) -> None:
    """Extract user identity from JWT claims and save as umrs_username.

    Skipped when the user explicitly set ``--umrs-username`` or the
    ``UMRS_USERNAME`` env var.  Uses ``sub`` (preferred) or ``email``
    (fallback), matching the same precedence as Gateway's
    ``resolve_user_id()`` and UMRS ZMQ session ``_extract_jwt_identity()``.
    """
    import os

    # Don't override explicit user setting
    if getattr(args, "umrs_username", None) or os.environ.get("UMRS_USERNAME"):
        return

    from ..auth import get_auth_manager
    from ..config import ProfileConfigStore

    store = ProfileConfigStore()
    stored = store.load(args.profile)

    auth = get_auth_manager(args.profile)
    claims = _resolve_jwt_claims(auth, args.profile, _login_key(args))

    if claims is None:
        return

    username = claims.get("sub") or claims.get("user_id") or claims.get("email")
    if not username:
        return

    # Always update — the user may be re-logging with a different identity
    # on the same profile (e.g. switching from mnagaso to test_user_1).
    prev = stored.get("umrs_username")
    if prev == username:
        return  # No change

    store.save(args.profile, **{**stored, "umrs_username": username})
    print(f"  ✓ UMRS username: {username} (from JWT)")


def _resolve_jwt_claims(auth: object, profile: str, key: str = "") -> dict | None:
    """Decode JWT claims from ``key``, else the profile's stored token or API key."""
    from ..auth import decode_jwt_claims

    if key:
        return decode_jwt_claims(key)
    token = auth.token_store.load(profile)
    if token is not None:
        return decode_jwt_claims(token.access_token)
    api_key = auth.api_key_manager.get_api_key(profile)
    return decode_jwt_claims(api_key) if api_key else None


REJECTED = "rejected"
VERIFIED = "verified"
UNVERIFIED = "unverified"


def _login_gateway(stored: dict[str, object]) -> str:
    """Where a profile's login may be sent: the gateway it was recorded for, else
    the profile's (``r4 init`` may have moved that one since; ADR-137)."""
    return str(stored.get("login_gateway_url") or stored.get("gateway_url") or "")


def _login_config(profile: str, key: str = "") -> Any:
    """The Config of the requests made at the end of a login: ``profile``'s own,
    at the gateway its login is kept for, whichever source is active. It sends
    ``key`` (:func:`_login_key`), else the login the profile stores."""
    from dataclasses import replace

    from ..config import Config

    config, stored = Config._profile_config(profile)
    gateway = _login_gateway(stored)
    if not gateway:
        return Config.from_env(profile)
    return replace(config, profile=profile, gateway_url=gateway, api_key=key or None)


def _verify_identity_via_whoami(profile: str, key: str = "") -> str:
    """Server-verify the logged-in identity via the live usage identity echo.

    ``key``: the credential to check in place of the one the profile sends
    (:func:`_key_over_stored`).
    Returns ``"verified"``, ``"rejected"`` (the gateway answered 401: the
    key is not valid there) or ``"unverified: <why>"`` (no gateway,
    unreachable, any other answer; :func:`_unverified`). If the
    server-resolved ``user_id`` differs from the
    locally stored ``umrs_username`` (e.g. OIDC subject → local username
    mapping), the profile is updated. Never raises: a login is saved even
    when it cannot be checked.
    """
    from ..config import ProfileConfigStore

    store = ProfileConfigStore()
    stored = store.load(profile)
    gateway_url = _login_gateway(stored)
    if not gateway_url:
        return _unverified("this profile names no gateway URL")

    from ..auth import get_auth_manager

    own = {"Authorization": f"Bearer {key}"} if key else None
    auth_header = own or get_auth_manager(profile).get_auth_header()
    if not auth_header:
        return _unverified("no credential to send")
    data = _whoami(str(gateway_url), auth_header)
    if not isinstance(data, dict):
        return data
    server_user_id = data.get("user_id", "")
    if not server_user_id:
        return _unverified("the gateway's answer names no user")
    if server_user_id != stored.get("umrs_username", ""):
        store.save(profile, **{**stored, "umrs_username": server_user_id})
    print(f"  ✓ Identity verified: {server_user_id}")
    return VERIFIED


def _print_other_profile_note(active: str, saved: str) -> None:
    """A login under a profile that is not the active one: say that the
    active profile did not move, and how to use the one just saved.

    Before 2026-12-14 this read "Active profile: default" straight after
    "Saved API key for profile: <another>", which read as a failed login.
    """
    print(f"  Active profile: {active} (unchanged; this login is saved under '{saved}')")
    print(f"  To use '{saved}':")
    print(f"    export R4_PROFILE={saved}")
    print("  Or per-command:")
    print(f"    R4_PROFILE={saved} r4 health")


def _unverified(reason: str = "") -> str:
    """The "unverified" verdict, carrying why the gateway gave no identity."""
    return f"{UNVERIFIED}: {reason}" if reason else UNVERIFIED


def _http_detail(exc: Any) -> str:
    """The short reason in an HTTP error's JSON body ("" when it has none)."""
    import json as _json

    try:
        body = _json.loads(exc.read(2000).decode())
    except Exception:
        return ""
    if not isinstance(body, dict):
        return ""
    for key in ("detail", "error", "message"):
        if isinstance(body.get(key), str) and body[key].strip():
            return " ".join(body[key].split())[:120]
    return ""


def _http_unverified(exc: Any, gateway_url: str) -> str:
    """The verdict for an HTTP answer that is neither success nor 401."""
    from .._no_redirect import https_address

    address = https_address(gateway_url, exc)
    if address:
        return _unverified(
            f"the gateway moved from http to https (HTTP {exc.code}); use its https "
            f"address: `r4 auth login --gateway-url {address}`"
        )
    detail = _http_detail(exc)
    return _unverified(f"the gateway answered HTTP {exc.code}" + (f" ({detail})" if detail else ""))


def _whoami(gateway_url: str, auth_header: dict[str, str]) -> dict[str, object] | str:
    """The gateway's identity echo; ``"rejected"`` on HTTP 401; else an
    :func:`_unverified` verdict that says why (2026-12-14: a gateway that
    answered 503 was reported as "offline or no gateway URL")."""
    import json as _json
    import urllib.error
    import urllib.request

    try:
        from .._http import probe_api_prefix
        from .._no_redirect import open_without_redirect
        from ..config import _normalize_gateway_url

        url = _normalize_gateway_url(gateway_url).rstrip("/")
        # ``/gw/auth/whoami`` never had a server route (plan H-10.2); the
        # usage identity echo answers the same verified ``user_id``.
        req = urllib.request.Request(f"{url}{probe_api_prefix(url)}/usage/me", method="GET")
        for k, v in auth_header.items():
            req.add_header(k, v)
        with open_without_redirect(req, timeout=5) as resp:
            data = _json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        return REJECTED if exc.code == 401 else _http_unverified(exc, gateway_url)
    except OSError as exc:  # URLError, timeouts, refused connections
        why = getattr(exc, "reason", None) or exc
        return _unverified(f"the gateway could not be reached ({why})")
    except Exception:
        return _unverified("the gateway's answer could not be read")
    return data if isinstance(data, dict) else _unverified("the gateway's answer names no user")


def _report_login_outcome(profile: str, verdict: object, variable: str = "") -> bool:
    """Say what the login achieved; False when the gateway rejected its credential
    (the key in the environment ``variable``, else the stored login).

    Before 2026-10-21 a key the gateway answered 401 to printed
    "✓ Credentials configured" and exited 0. It is still saved (offline
    login is by design), but the command now says so and fails.
    """
    if verdict == REJECTED:
        _unbind_rejected_login(profile)
        if variable:
            print(
                f"✗ The gateway rejected the key in {variable} (HTTP 401), which r4 uses for "
                f"profile: {profile} — correct {variable}, or unset it to use a stored login",
                file=sys.stderr,
            )
            return False
        print(
            f"✗ Credentials saved for profile: {profile}, but the gateway rejected them "
            "(HTTP 401) — check the key, then run `r4 auth login` again",
            file=sys.stderr,
        )
        return False
    print(f"✓ Credentials configured for profile: {profile}")
    if verdict != VERIFIED:
        reason = str(verdict).partition(": ")[2] or "the gateway could not be asked"
        print(f"  ⚠ not verified: {reason}. The key is saved; `r4 health` checks it later")
    return True


def _unbind_rejected_login(profile: str) -> None:
    """Drop the :data:`r4.auth.LOGIN_BINDING` of a login its gateway answered 401.

    A 401 from that very deployment is no proof the credential belongs there:
    ``r4 logout --revoke-server-session`` must not send it there on the
    strength of this login (stab cycle 3, round 6, F1). The key itself stays
    saved (offline login is by design).
    """
    from ..auth import LOGIN_BINDING
    from ..config import ProfileConfigStore

    ProfileConfigStore().save(profile, **{LOGIN_BINDING: None})


def _try_zmq_session_bootstrap_with_profile(profile: str, key: str = "") -> None:
    """Bootstrap ZMQ CURVE session using the profile's gateway_url, with ``key``
    (:func:`_key_over_stored`) in place of the login the profile sends.

    Unlike ``_try_zmq_session_bootstrap`` in ``_helpers.py`` (which uses
    only ``UMRS_BASE_URL`` env var), this reads the gateway_url from the
    profile so the CURVE session is registered through the Gateway.
    """
    import os

    deploy_mode = os.environ.get("R4_DEPLOY_MODE", "").lower()
    transport_mode = os.environ.get("R4_TRANSPORT_MODE", "").lower()
    if deploy_mode == "cloud" or transport_mode == "gateway":
        return

    try:
        from ..auth import get_auth_manager
        from ..config import ProfileConfigStore
        from ..curve_session import CurveSessionManager

        # The login's valid token, else its key
        keys = get_auth_manager(profile).api_key_manager
        jwt_token = _resolve_jwt_token(profile, key) or keys.get_api_key(profile)
        if not jwt_token:
            return

        gateway_url = _login_gateway(ProfileConfigStore().load(profile))
        mgr = CurveSessionManager(umrs_base_url=gateway_url or None)
        session = mgr.ensure_session(jwt_token)
        if session:
            print("  ✓ ZMQ session established")
    except Exception as exc:
        from ._helpers import zmq_skip_note

        print(f"  ⚠ {zmq_skip_note(exc)}")


def _sync_umrs_client_profile(args: Namespace) -> None:
    """Sync the r4 profile to a umrs connection profile.

    This replaces the need for a separate ``umrs login`` when using the
    r4 CLI.  The umrs profile is written to
    ``~/.config/umrs/connections/<profile>.json`` so that companion tools,
    Jupyter helpers, and the ``umrs`` CLI all share the same credentials.
    """
    try:
        from ..source import get_umrs_active_profile_name
        from .onboard import _sync_onboard_source

        gateway_url = _resolve_gateway_url(args)
        if not gateway_url:
            return

        resolved_key, login_profile = _resolve_profile_login(args)
        _sync_onboard_source(
            args.profile,
            gateway_url,
            resolved_key,
            username=_load_resolved_username(args.profile),
            login_profile=login_profile,
        )

        # Verify the active pointer was actually written; some environments
        # silently write to a different config root (e.g. mixed installs).
        active = get_umrs_active_profile_name()
        if active != args.profile:
            print(
                f"  ⚠ UMRS active profile is '{active}', expected '{args.profile}'. "
                "Run `umrs profile use <name>` to switch manually.",
                file=sys.stderr,
            )

        # Auto-discover ZMQ ports from gateway's /health endpoint
        _autodiscover_zmq_ports(args.profile, gateway_url, _login_key(args))
    except Exception as exc:
        # Never fail login because of umrs sync, but surface the issue
        # so users can diagnose mixed-install or permission problems.
        print(
            f"  ⚠ UMRS profile sync skipped: {exc}",
            file=sys.stderr,
        )


def _resolve_gateway_url(args: Namespace) -> str:
    """The gateway the login is kept for (:func:`_login_gateway`), else the one in args."""
    from ..config import ProfileConfigStore

    stored = ProfileConfigStore().load(args.profile)
    return _login_gateway(stored) or getattr(args, "gateway_url", None) or ""


def _resolve_profile_login(args: Namespace) -> tuple[str, str | None]:
    """``(API key, None)`` or, for an OIDC login, ``("", profile)``: its token
    stays in ``tokens.json`` and the source row only names the profile."""
    from ..source_context import stored_token

    key = _login_key(args)
    token = stored_token(args.profile)
    if token is not None and not key:
        return "", args.profile
    if token is None or token.is_expired or not _login_variable(args):
        return key, None
    return _row_login_kept(args)


def _row_login_kept(args: Namespace) -> tuple[str, str | None]:
    """What the platform row holds now. A key of the environment beside a valid
    OIDC login is written to no file, and the row does not start to name that
    login: r4 would then send its token, which nothing checked."""
    from ..source import get_source_store
    from .onboard import _platform_source_at

    store = get_source_store()
    row = store.get(args.profile) or _platform_source_at(store, _resolve_gateway_url(args))
    return (row.api_key or "", row.login_profile) if row is not None else ("", None)


def _ensure_umrs_user_config(args: Namespace) -> None:
    """Create a default umrs user config and remove this user's legacy s3cfg.

    After ``r4 auth login`` syncs the connection profile, the
    umrs still needs a user config JSON (``~/.config/umrs/users/<user>.json``)
    to be fully operational.  This mirrors the logic of ``umrs login``
    but runs non-interactively (skip if the file already exists).
    """
    try:
        username = _load_resolved_username(args.profile)
        if not username:
            return

        import json as _json_mod
        from pathlib import Path

        from .logout import _clear_s3cfg

        _clear_s3cfg(args.profile)
        cfg_dir = _resolve_umrs_cfg_dir()
        users_dir = Path(cfg_dir) / "users"
        cfg_path = users_dir / f"{username}.json"

        if cfg_path.exists():
            _write_user_config_pointer(cfg_dir, cfg_path)
            return

        # Build minimal user config template.
        cfg = _build_default_user_config(username)

        from .._atomic import atomic_write_text

        # 0600 from the first byte (it was -rw-r--r-- until a later chmod).
        text = _json_mod.dumps(cfg, indent=2, ensure_ascii=False) + "\n"
        atomic_write_text(cfg_path, text, mode=0o600)

        _write_user_config_pointer(cfg_dir, cfg_path)
        print(f"  ✓ User config created → {cfg_path}")
    except Exception:
        pass  # Never fail login because of user config creation


def _load_resolved_username(profile: str) -> str | None:
    """Load the umrs_username from the profile store (set by auto-populate or whoami)."""
    from ..config import ProfileConfigStore

    return ProfileConfigStore().load(profile).get("umrs_username") or None


def _resolve_umrs_cfg_dir() -> str:
    """Resolve the UMRS config directory (mirrors umrs.shared.config logic)."""
    import os

    override = os.environ.get("UMRS_CONFIG")
    if override:
        return os.path.realpath(os.path.expanduser(override))
    xdg = os.environ.get("XDG_CONFIG_HOME")
    if xdg:
        return os.path.realpath(os.path.join(os.path.expanduser(xdg), "umrs"))
    return os.path.expanduser("~/.config/umrs")


def _write_user_config_pointer(cfg_dir: str, cfg_path) -> None:
    """Write pointer file so umrs knows the active user config."""
    from pathlib import Path

    try:
        pointer = Path(cfg_dir) / "current_user_config"
        pointer.write_text(str(cfg_path), encoding="utf-8")
    except Exception:
        pass


def _build_default_user_config(username: str) -> dict:
    """Build a minimal umrs user config template."""
    return {
        "username": username,
        "fullname": "",
        "experiences": [
            {
                "xp_name": "default",
                "sql_username": username,
                "modalities": [
                    {
                        "modality_name": "text",
                        "s3": {
                            "bucket_alias": f"{username}-text",
                            "data": {
                                "type": "inline",
                                "mime_type": "text/plain",
                            },
                        },
                        "model": {
                            "model_name": "intfloat/e5-base-v2",
                            "vector_size": "768",
                            "model_type": "TransformerEncoder",
                            "return_type": None,
                        },
                        "sql": {
                            "store_embeddings": "yes",
                            "table_name": "text",
                            "meta_data": [
                                {"name": "keywords", "type": "TEXT"},
                            ],
                        },
                    }
                ],
            }
        ],
    }


def _autodiscover_zmq_ports(profile: str, gateway_url: str, api_key: str) -> None:
    """Query the gateway connect-info endpoint for ZMQ params and update source/profile."""
    try:
        from ..config import _normalize_gateway_url
        from ..source import get_source_store, sync_umrs_connection_profile

        url = _normalize_gateway_url(gateway_url).rstrip("/")
        jwt_token = _resolve_jwt_token(profile, api_key) if _login_may_go(profile, url) else None

        zmq_info = _fetch_connect_info(url, jwt_token=jwt_token)
        if zmq_info is None:
            zmq_info = _fetch_zmq_from_health(url)
        if zmq_info is None:
            return

        store = get_source_store()
        source = store.get(profile)
        if source is None or source.kind != "platform":
            return

        changed = _apply_zmq_fields(source, zmq_info)

        if changed:
            store.add(source)
            sync_umrs_connection_profile(source)
            services = zmq_info.get("_services", {})
            _apply_discovered_services(source.name, services)
            _print_zmq_summary(zmq_info, services)
        elif zmq_info.get("_services"):
            _apply_discovered_services(source.name, zmq_info["_services"])
    except Exception:
        pass  # Auto-discovery is best-effort


def _login_may_go(profile: str, url: str) -> bool:
    """Whether ``profile``'s login may be sent to ``url``."""
    from ..config import ProfileConfigStore
    from ..source_context import login_may_go, proven_login_home

    home = proven_login_home(ProfileConfigStore().load(profile))
    return login_may_go(home, url, named=False)


def _resolve_jwt_token(profile: str, api_key: str) -> str | None:
    """Resolve a JWT token from api_key or the profile's auth manager."""
    if api_key:
        return api_key
    try:
        from ..auth import get_auth_manager

        mgr = get_auth_manager(profile)
        token_info = mgr.token_store.load(profile)
        if token_info and token_info.access_token and not token_info.is_expired:
            return token_info.access_token
    except Exception:
        pass
    return None


def _try_set_zmq_field(source, attr: str, value: object, stale_values: tuple = (None, "")) -> bool:
    """Set a ZMQ field on source if current value is stale."""
    if value is None:
        return False
    cur = getattr(source, attr, None)
    if cur in stale_values:
        setattr(source, attr, value)
        return True
    return False


def _apply_zmq_fields(source, zmq_info: dict) -> bool:
    """Apply ZMQ fields from connect-info to the source object. Returns True if changed."""
    changed = False

    control_port = zmq_info.get("control_port")
    if isinstance(control_port, int) and control_port:
        changed |= _try_set_zmq_field(source, "zmq_control_port", control_port, (None, 0, 5555))

    auth_type = zmq_info.get("auth_type")
    if isinstance(auth_type, str) and auth_type not in ("", "none"):
        changed |= _try_set_zmq_field(source, "zmq_auth_type", auth_type, (None, "", "none"))

    tunnel_mode = zmq_info.get("tunnel_mode")
    if isinstance(tunnel_mode, bool):
        changed |= _try_set_zmq_field(source, "zmq_tunnel_mode", tunnel_mode, (None,))

    zmq_host = zmq_info.get("host")
    if isinstance(zmq_host, str) and zmq_host and zmq_host != "0.0.0.0":
        changed |= _try_set_zmq_field(source, "zmq_host", zmq_host)

    changed |= _apply_institutional_hosts(source, zmq_info)
    changed |= _apply_public_via_proxy(source, zmq_info)
    changed |= _apply_default_models(source, zmq_info)

    return changed


def _clean_names(values: list[Any]) -> list[str]:
    """Non-empty stripped strings, in order; anything else dropped."""
    return [v.strip() for v in values if isinstance(v, str) and v.strip()]


def _clean_default_models(raw: dict[str, Any]) -> dict[str, Any]:
    """Keep string role aliases and a list-of-strings ``fallback`` only."""
    clean: dict[str, Any] = {
        str(role): alias.strip()
        for role, alias in raw.items()
        if role != "fallback" and isinstance(alias, str) and alias.strip()
    }
    fallback = raw.get("fallback")
    names = _clean_names(fallback) if isinstance(fallback, list) else []
    if names:
        clean["fallback"] = names
    return clean


def _apply_default_models(source: Any, zmq_info: dict[str, Any]) -> bool:
    """Store the site's service-tier defaults; fill an unset default model.

    ADR-106 D-9: connect-info advertises role aliases (``svc-chat``, …).
    The user's own choice wins: ``default_model`` is only filled while it
    is unset. A reply without the field changes nothing (an older UMRS).
    """
    raw = zmq_info.get("_default_models")
    if not isinstance(raw, dict):
        return False
    clean = _clean_default_models(raw)
    changed = bool(source.default_models != clean)
    source.default_models = clean
    chat = clean.get("chat")
    if chat and not source.default_model:
        source.default_model = chat
        changed = True
    return changed


def _apply_institutional_hosts(source, zmq_info: dict) -> bool:
    """Store the site's institutional-provider allowlist on the source.

    ADR-062 amendment (2026-10-15): connect-info advertises it, the venue
    and lease gates enforce it — the source locality classification must
    match them exactly. ``[]`` is a real advertisement (no institutional
    providers) — None and [] differ, so compare against the stored value
    as-is. Returns True when the source changed.

    A reply WITHOUT the field (an older UMRS, a proxy that strips it) is
    not an advertisement: the stored list stays. Fail closed — resetting
    to None would bring the packaged default back, a widening the site
    never asked for when it had advertised ``[]`` (2026-10-16). Entries
    that are not strings are dropped, never stringified (``None`` must not
    become a host named ``"none"``).
    """
    hosts = zmq_info.get("_institutional_hosts")
    if not isinstance(hosts, list):
        return False
    normalized = [h.strip().lower() for h in hosts if isinstance(h, str) and h.strip()]
    if source.institutional_hosts == normalized:
        return False
    source.institutional_hosts = normalized
    return True


def _apply_public_via_proxy(source: Any, zmq_info: dict[str, Any]) -> bool:
    """Store the relay advertisement, retaining absent as distinct from false."""
    if "_public_via_proxy" not in zmq_info:
        return False
    advertised = zmq_info["_public_via_proxy"]
    if not isinstance(advertised, bool):
        return False
    if getattr(source, "public_via_proxy", None) is advertised:
        return False
    source.public_via_proxy = advertised
    return True


def _service_s3_url(services: dict | None) -> str | None:
    """Object-store URL from connect-info services.

    ``s3_url`` is the canonical key (ADR-055); ``minio_url`` is what servers
    predating the rename emit and is read as the fallback.
    """
    services = services or {}
    return services.get("s3_url") or services.get("minio_url")


def _print_zmq_summary(zmq_info: dict, services: dict) -> None:
    """Print summary of ZMQ auto-configuration."""
    parts = []
    if zmq_info.get("control_port"):
        parts.append(f"port={zmq_info['control_port']}")
    auth_type = zmq_info.get("auth_type")
    if auth_type and auth_type != "none":
        parts.append(f"auth={auth_type}")
    if zmq_info.get("tunnel_mode"):
        parts.append("tunnel")
    s3_url = _service_s3_url(services)
    if s3_url:
        parts.append(f"s3={s3_url}")
    print(f"  ✓ ZMQ auto-configured: {', '.join(parts)}")


def _apply_discovered_services(profile_name: str, services: dict) -> None:
    """Update minio_url/rag_url in the umrs connection profile JSON."""

    if not services:
        return
    try:
        import json as _json

        from ..source import _resolve_umrs_cfg_dir

        connections_dir = _resolve_umrs_cfg_dir() / "connections"
        profile_path = connections_dir / f"{profile_name}.json"
        if not profile_path.is_file():
            return
        data = _json.loads(profile_path.read_text(encoding="utf-8"))
        changed = False
        for key in ("s3_url", "minio_url", "rag_url"):
            if services.get(key):
                if data.get("services", {}).get(key) != services[key]:
                    data.setdefault("services", {})[key] = services[key]
                    changed = True
        if changed:
            profile_path.write_text(_json.dumps(data, indent=2) + "\n")
            profile_path.chmod(0o600)
    except Exception:
        pass


_S3CFG_DROPPED = (
    "connect-info carried s3cfg_content; discarded (D-16/DEC-016): r4 never "
    "holds storage credentials, bucket data goes through UMRS (r4 files)"
)


def _fetch_connect_info(gateway_base_url: str, jwt_token: str | None = None) -> dict | None:
    """Fetch ZMQ params and service URLs from /gw/ops/connect-info.

    Returns a dict with ``zmq`` info (host, control_port, etc.) and
    optionally ``services`` (minio_url, rag_url).  When *jwt_token* is
    provided the request is authenticated. An ``s3cfg_content`` field (servers
    before DEC-016, 2026-11-24) is discarded, never kept or written.
    Returns None on failure.
    """
    import json as _json
    import urllib.request

    try:
        from .._http import probe_api_prefix
        from .._no_redirect import open_without_redirect

        req = urllib.request.Request(
            f"{gateway_base_url}{probe_api_prefix(gateway_base_url)}/ops/connect-info",
            method="GET",
        )
        if jwt_token:
            req.add_header("Authorization", f"Bearer {jwt_token}")
        with open_without_redirect(req, timeout=5) as resp:
            data = _json.loads(resp.read().decode())
        zmq = data.get("zmq")
        if zmq is None:
            return None
        # Attach services alongside zmq info for the caller
        services = data.get("services")
        if services and isinstance(services, dict):
            zmq["_services"] = services
        # DEC-016 (2026-11-24): r4 never writes or keeps storage
        # credentials; an older server's ``s3cfg_content`` is dropped here.
        if data.get("s3cfg_content"):
            logger.info(_S3CFG_DROPPED)
        # ADR-062 amendment (2026-10-15): the site's institutional-provider
        # allowlist — stored on the platform source so source locality is
        # classified against the site's list (never user input). Absent
        # stays absent ([] is a real advertisement; see
        # _apply_institutional_hosts for why absence keeps the stored list).
        hosts = data.get("institutional_provider_hosts")
        if isinstance(hosts, list):
            zmq["_institutional_hosts"] = hosts
        _copy_public_via_proxy(data, zmq)
        # ADR-106 D-9: the service-tier role aliases this site serves.
        default_models = data.get("default_models")
        if isinstance(default_models, dict):
            zmq["_default_models"] = default_models
        return zmq
    except Exception:
        return None


def _copy_public_via_proxy(data: dict[str, Any], zmq: dict[str, Any]) -> None:
    """Carry the optional relay flag without turning absence into false."""
    advertised = data.get("public_via_proxy")
    if isinstance(advertised, bool):
        zmq["_public_via_proxy"] = advertised


def _fetch_zmq_from_health(gateway_base_url: str) -> dict | None:
    """Fall back to /health site_capabilities for control port only."""
    import json as _json
    import urllib.request

    try:
        req = urllib.request.Request(
            f"{gateway_base_url}/health",
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = _json.loads(resp.read().decode())
        caps = data.get("site_capabilities", {})
        zmq_port = caps.get("zmq_control_port")
        if zmq_port and isinstance(zmq_port, int):
            return {"control_port": zmq_port}
    except Exception:
        pass
    return None


def _run_full_setup(profile: str, key: str = "") -> None:
    """Extended setup: model prompt, R4.md scaffolding, health checks."""
    import sys

    if not sys.stdin.isatty():
        return
    from ..config import ProfileConfigStore
    from .onboard import (
        _maybe_scaffold_briefing,
        _prompt,
        _yes_no,
    )

    # Prompt for model if not already set
    store = ProfileConfigStore()
    stored = store.load(profile)
    if not stored.get("model"):
        model = _prompt("Default model", "rivault-gpt-oss-static")
        if model:
            store.save(profile, **{**stored, "model": model})
            print(f"  Model: {model}")

    # R4.md scaffolding
    _maybe_scaffold_briefing()

    # Health checks
    if _yes_no("\nRun a quick health check?"):
        from ..client import Client
        from .onboard import (
            _check_gateway_readiness,
            _check_mcp_readiness,
            _check_rag_readiness,
        )

        client = Client(config=_login_config(profile, key))
        _check_gateway_readiness(client)
        _check_rag_readiness(client, stored.get("project_id", ""))
        _check_mcp_readiness(client)


def _save_login_profile_settings(args: Namespace) -> None:
    """Persist gateway-url, project, model, umrs-username, OIDC settings to profile store."""
    gateway_url = getattr(args, "gateway_url", None)
    project = getattr(args, "project", None)
    model = getattr(args, "model", None)
    umrs_username = getattr(args, "umrs_username", None)
    oidc_issuer = getattr(args, "oidc_issuer", None)
    oidc_client_id = getattr(args, "oidc_client_id", None)
    oidc_requested = bool(getattr(args, "oidc", False) or oidc_issuer or oidc_client_id)

    has_settings = any(
        [
            gateway_url,
            project,
            model,
            umrs_username,
            oidc_issuer,
            oidc_client_id,
            oidc_requested,
        ]
    )
    if not has_settings:
        return

    from ..config import ProfileConfigStore

    store = ProfileConfigStore()
    stored = store.load(args.profile)

    # Build updates dict from non-None args
    field_map = {
        "gateway_url": gateway_url,
        "project_id": project,
        "model": model,
        "umrs_username": umrs_username,
        "oidc_issuer": oidc_issuer,
        "oidc_client_id": oidc_client_id,
        "oidc_scope": getattr(args, "oidc_scope", None),
    }
    updates = {k: v for k, v in field_map.items() if v}
    if oidc_requested:
        updates["api_key"] = None

    merged = {**stored, **updates}
    store.save(args.profile, **merged)

    # Print saved settings
    display_map = {
        "Gateway URL": gateway_url,
        "Project ID": project,
        "Model": model,
        "UMRS Username": umrs_username,
        "OIDC Issuer": oidc_issuer,
        "OIDC Client ID": oidc_client_id,
    }
    for label, value in display_map.items():
        if value:
            print(f"  {label}: {value}")


def _display_jwt_info(profile: str, key: str = "", *, oidc: bool = False) -> None:
    """Decode and display the JWT claims of ``key``, else of the stored login, for UX
    (never authoritative)."""
    from ..auth import decode_jwt_claims, get_auth_manager

    auth = get_auth_manager(profile)
    token = None if key else auth.token_store.load(profile)
    if token is not None and token.site:
        return  # the login said who, where and until when; the token is one hour's
    if token is None:
        api_key = key or auth.api_key_manager.get_api_key(profile)
        if not api_key:
            return
        claims = decode_jwt_claims(api_key)
        auth_source = "API key (JWT)"
    else:
        claims = decode_jwt_claims(token.access_token)
        auth_source = "OIDC token" if oidc else "API key (JWT)"

    if claims is None:
        return

    print(f"  Logged in via: {auth_source}")
    _print_jwt_claims(claims)


def _print_jwt_claims(claims: dict) -> None:
    """Print relevant JWT claims for user feedback."""
    import time

    claim_labels = [
        ("sub", "Account"),
        ("email", "Email  "),
        ("project_id", "Project"),
        ("gateway_url", "Gateway"),
        ("profile", "Profile"),
        ("iss", "Issuer "),
    ]
    for key, label in claim_labels:
        if key in claims:
            print(f"    {label}: {claims[key]}")

    if "exp" in claims:
        remaining = claims["exp"] - time.time()
        if remaining > 0:
            hours = int(remaining // 3600)
            mins = int((remaining % 3600) // 60)
            print(f"    Expires: {hours}h {mins}m")
        else:
            print("    Token EXPIRED")


def cmd_login(args):
    """Handle login command."""
    from ..config import get_config
    from ._helpers import _print_active_context

    _populate_args_from_jwt(args)
    _prompt_missing_login_inputs(args)
    oidc = _save_login(args)
    if oidc is None:
        sys.exit(1)
    _record_login_home(args)

    _display_jwt_info(args.profile, _login_key(args), oidc=oidc)

    _auto_populate_umrs_username(args)
    verdict = _verify_and_name_login(args)
    if not _report_login_outcome(args.profile, verdict, _login_variable(args)):
        sys.exit(1)
    if verdict == VERIFIED:
        _select_login_platform(args.profile)
    _use_login_profile(args)
    active_config = get_config()
    if active_config.profile == args.profile:
        _print_active_context(active_config)
    else:
        _print_other_profile_note(active_config.profile, args.profile)

    _sync_umrs_client_profile(args)
    _ensure_umrs_user_config(args)
    _try_zmq_session_bootstrap_with_profile(args.profile, *_key_over_stored(args))
    _sync_projects_from_server(args.profile, _login_key(args))
    if getattr(args, "full", False):
        _run_full_setup(args.profile, _login_key(args))
    _note_login_not_sent(args)
