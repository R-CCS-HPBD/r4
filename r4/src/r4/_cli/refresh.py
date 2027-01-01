"""``r4 refresh`` — new site tokens for a login at a login service (ADR-137).

It also reads the sites and the state of the caller's accounts again. Every
other login cannot be renewed: the command shows how long it lasts.
"""

from __future__ import annotations

import sys
from argparse import ArgumentParser, Namespace

from .base import CommandHandler
from .registry import command

#: The token comes from a pipe, never an argument (G-1; 2026-10-15).
_RELOGIN_HINT = "Re-run `printf '%s' \"$NEW_TOKEN\" | r4 auth login --api-key-stdin` to {verb}."


@command
class RefreshCommand(CommandHandler):
    """``r4 refresh`` — refresh access token."""

    name = "refresh"
    help = "Refresh access token"

    def register(self, subparsers) -> ArgumentParser:
        p = subparsers.add_parser(self.name, help=self.help)
        p.add_argument("--profile", default="default", help="Profile name")
        return p

    def handle(self, args: Namespace) -> int:
        from .site_login import refresh_sites

        profile = _login_in_use(args.profile)
        if profile is None:
            print(
                f"✗ No credentials for profile '{args.profile}'. Run `r4 auth login` first.",
                file=sys.stderr,
            )
            return 1
        done = refresh_sites(profile)
        return _show_expiry(profile) if done is None else done


def _login_in_use(profile: str) -> str | None:
    """``profile`` when it holds a login; else, as ``auth status`` does, the login
    that serves the active source (e.g. the legacy "default" slug vs the
    source-matched rccs-cloud profile). None = neither does."""
    from ..source import resolve_login_source

    try:
        active = resolve_login_source()
    except Exception:  # noqa: BLE001 — an unreadable registry names no source
        active = None
    names = [profile]
    if active is not None:
        names += [active.login_profile or active.name]
    return next((name for name in names if _holds_login(name)), None)


def _holds_login(profile: str) -> bool:
    """A login without a token at this site counts, and so does an ended one: the
    command then says how to log in again."""
    from ..auth import get_auth_manager
    from ..site_tokens import grant_behind, why_no_token

    if grant_behind(profile) is not None or why_no_token(profile) is not None:
        return True
    return get_auth_manager(profile).is_authenticated()


def _show_expiry(profile: str) -> int:
    """No login service renews this login: show how long it lasts."""
    import time

    from ..auth import decode_jwt_claims, get_auth_manager

    auth = get_auth_manager(profile)
    token = auth.token_store.load(profile)
    raw = token.access_token if token else auth.api_key_manager.get_api_key(profile)
    claims = (decode_jwt_claims(raw) if raw else None) or {}
    remaining = claims["exp"] - time.time() if "exp" in claims else None
    if remaining is not None and remaining <= 0:
        print("Token is EXPIRED.")
        print(_RELOGIN_HINT.format(verb="re-authenticate"))
        return 1
    if remaining is not None:
        hours, mins = int(remaining // 3600), int((remaining % 3600) // 60)
        print(f"Current token expires in {hours}h {mins}m")
    print("Token refresh via UMRS is not yet implemented (Phase 2).")
    print(_RELOGIN_HINT.format(verb="update credentials"))
    return 0
