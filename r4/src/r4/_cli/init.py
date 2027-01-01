"""``r4 init`` command handler (bug.memo D3 Phase 2g, 2026-04-25)."""

from __future__ import annotations

import sys
from argparse import ArgumentParser, Namespace
from typing import Any

from ..source_locality import display_url
from ._helpers import _configure_profile_auth, _print_active_context, _print_readiness_report
from .base import CommandHandler
from .registry import command


def _stored_credentials(profile: str) -> set[str]:
    """The key and the OIDC token ``profile`` stores."""
    from ..config import ProfileConfigStore
    from ..source_context import stored_token

    token = stored_token(profile)
    found = (ProfileConfigStore().load(profile).get("api_key"), token and token.access_token)
    return {str(value) for value in found if value}


def _names_gateway(args: Namespace, stored: dict[str, Any], key: Any) -> bool:
    """Whether the gateway init saved is evidence of where a new login belongs.

    The built-in default is none when nobody named it: the login may be used at
    ``R4_GATEWAY_URL`` or an active source. It still replaces an older record.
    """
    from ..auth import INIT_GATEWAY
    from ..config import _BUILTIN_GATEWAY_URL
    from ..source_context import proven_login_home, same_deployment

    named = getattr(args, "gateway_url", None) or stored.get(INIT_GATEWAY)
    if named or proven_login_home(stored, key):
        return True
    return not same_deployment(stored.get("gateway_url"), _BUILTIN_GATEWAY_URL)


def _record_init_home(args: Namespace, before: set[str]) -> None:
    """Record the gateway of the login init stored, if it stored one: a stored
    credential goes only where it was made for (ADR-137). With none stored, the
    gateway the user named is where the next login goes."""
    from ..auth import INIT_GATEWAY
    from ..config import ProfileConfigStore
    from ..source_context import drop_login_made_elsewhere

    store = ProfileConfigStore()
    stored = store.load(args.profile)
    key, gateway = stored.get("api_key"), stored.get("gateway_url")
    new = _stored_credentials(args.profile) - before
    if not new and getattr(args, "gateway_url", None):
        store.save(args.profile, **{INIT_GATEWAY: gateway})
        print(
            f"  The next new login of this profile goes to {display_url(gateway)}: "
            "`r4 auth login` with --oidc or --api-key-stdin"
        )
    if not (new and gateway and _names_gateway(args, stored, key)):
        return
    if key in new:  # a key, not a token: an older token belongs elsewhere
        drop_login_made_elsewhere(args.profile, gateway)
    store.save(args.profile, login_gateway_url=gateway, **{INIT_GATEWAY: None})
    _move_login_row(args.profile, stored, key if key in new else None)


def _move_login_row(profile: str, stored: dict[str, Any], key: Any) -> None:
    """Move the platform in use along when its row names ``profile``'s OIDC login:
    that login is now the one init stored for another gateway."""
    from ..source import resolve_active_platform_source
    from ..source_context import same_deployment
    from .onboard import _sync_onboard_source

    row, gateway = resolve_active_platform_source(), str(stored["gateway_url"])
    if row is None or row.login_profile != profile or same_deployment(row.url, gateway):
        return
    user = stored.get("umrs_username")
    login = None if key else profile
    _sync_onboard_source(profile, gateway, key or "", username=user, login_profile=login)


def _configure_init_auth(args: Namespace) -> bool:
    """The profile's credentials; a new one is recorded for the profile's gateway."""
    before = set() if args.api_key else _stored_credentials(args.profile)
    configured = _configure_profile_auth(
        args.profile,
        api_key=args.api_key,
        oidc=args.oidc,
        timeout=args.timeout,
        prompt_if_missing=sys.stdin.isatty() and sys.stdout.isatty(),
    )
    _record_init_home(args, before)
    return configured


def _init_errors(args: Namespace, config: Any, auth_configured: bool) -> list[str]:
    """What keeps the profile from being ready: settings, credentials, the gateway."""
    from ..client import Client

    errors: list[str] = config.validate()
    if not auth_configured:
        errors.append(
            f"No credentials configured for profile '{args.profile}'. "
            "Use --api-key, --oidc, or run 'r4 auth login'."
        )
    if args.skip_health_check:
        print("Skipped gateway readiness check")
        return errors
    try:
        readiness = Client(config=config).readiness()
    except Exception as e:
        return [*errors, f"Gateway readiness check failed: {e}"]
    _print_readiness_report(readiness)
    if not readiness.get("ready"):
        errors.append(readiness.get("message") or "Gateway is not ready")
    return errors


@command
class InitCommand(CommandHandler):
    """``r4 init`` — configure a profile and validate gateway readiness."""

    name = "init"
    help = "Set up a working R4 profile"

    def register(self, subparsers) -> ArgumentParser:
        from ..config import gateway_url_arg

        p = subparsers.add_parser(self.name, help=self.help)
        p.add_argument("--profile", default="default", help="Profile name")
        p.add_argument("--gateway-url", type=gateway_url_arg, help="Gateway base URL")
        p.add_argument("--project", help="Default project ID")
        p.add_argument("--model", help="Default model name")
        p.add_argument("--api-key", help="API key for direct authentication")
        p.add_argument("--oidc", action="store_true", help="Use OIDC browser login")
        p.add_argument("--timeout", type=int, default=300, help="OIDC auth timeout (seconds)")
        p.add_argument(
            "--umrs-username",
            help="Default UMRS username for job and data operations",
        )
        verify_group = p.add_mutually_exclusive_group()
        verify_group.add_argument(
            "--verify-ssl",
            dest="verify_ssl",
            action="store_true",
            default=None,
            help="Verify TLS certificates when calling the Gateway",
        )
        verify_group.add_argument(
            "--no-verify-ssl",
            dest="verify_ssl",
            action="store_false",
            help="Disable TLS certificate verification",
        )
        p.add_argument(
            "--skip-health-check",
            action="store_true",
            help="Skip the gateway readiness check",
        )
        return p

    def handle(self, args: Namespace) -> int:
        import warnings

        warnings.warn(
            "`r4 init` is deprecated. Use `r4 auth login --gateway-url <URL>` instead.",
            DeprecationWarning,
            stacklevel=1,
        )
        print(
            "Note: `r4 init` is deprecated. "
            "Use `printf '%s' \"$TOKEN\" | r4 auth login --gateway-url <URL> --api-key-stdin` "
            "instead.",
            file=sys.stderr,
        )

        from ..cli import _print_active_context
        from ..config import Config, ProfileConfigStore, set_config
        from ..project import ProjectConfig, get_project_manager

        store = ProfileConfigStore()
        stored = store.load(args.profile)

        gateway_url = args.gateway_url or str(stored.get("gateway_url") or "http://localhost:8080")
        project_id = args.project or stored.get("project_id")
        model = args.model or str(stored.get("model") or "rivault-gpt-oss-static")
        verify_ssl = (
            args.verify_ssl
            if args.verify_ssl is not None
            else str(stored.get("verify_ssl", True)).lower() in ("true", "1", "yes", "on")
        )
        umrs_username = args.umrs_username or stored.get("umrs_username")

        store.save(
            args.profile,
            gateway_url=gateway_url,
            project_id=project_id,
            model=model,
            verify_ssl=verify_ssl,
            umrs_username=umrs_username,
        )

        if project_id:
            project_manager = get_project_manager()
            existing = project_manager.get(project_id)
            project_manager.create(
                ProjectConfig(
                    project_id=project_id,
                    name=existing.name if existing else None,
                    gateway_url=gateway_url,
                    model=model,
                    metadata=existing.metadata if existing else {},
                )
            )
            project_manager.set_current(project_id)

        print(f"Saved profile '{args.profile}' configuration:")
        print(f"  Gateway URL: {display_url(gateway_url)}")
        print(f"  Project ID: {project_id or '(not set)'}")
        print(f"  Model: {model}")
        print(f"  Verify SSL: {verify_ssl}")
        if umrs_username:
            print(f"  UMRS Username: {umrs_username}")

        auth_configured = _configure_init_auth(args)

        config = Config.from_env(profile=args.profile)
        set_config(config)

        errors = _init_errors(args, config, auth_configured)

        if errors:
            print("Initialization incomplete:", file=sys.stderr)
            for error in errors:
                print(f"  - {error}", file=sys.stderr)
            print(
                f"\nNote: profile '{args.profile}' WAS saved to "
                "~/.config/r4/profiles.json.\n"
                f"      Run `r4 health` once the gateway is reachable, or re-run\n"
                f"      `r4 config init --skip-health-check` to suppress this check.",
                file=sys.stderr,
            )
            return 1

        print(f"✓ Profile '{args.profile}' is ready")
        _print_active_context(config)

        # Auto-install shell tab completion
        from .completion import install_completion

        msg = install_completion("r4")
        print(f"  {msg}")

        return 0


def cmd_init(args):
    """Configure a profile and validate that it can reach the Gateway."""
    from ..config import Config, ProfileConfigStore, set_config
    from ..project import ProjectConfig, get_project_manager

    store = ProfileConfigStore()
    stored = store.load(args.profile)

    gateway_url = args.gateway_url or str(stored.get("gateway_url") or "http://localhost:8080")
    project_id = args.project or stored.get("project_id")
    model = args.model or str(stored.get("model") or "rivault-gpt-oss-static")
    verify_ssl = (
        args.verify_ssl
        if args.verify_ssl is not None
        else str(stored.get("verify_ssl", True)).lower() in ("true", "1", "yes", "on")
    )
    umrs_username = args.umrs_username or stored.get("umrs_username")

    store.save(
        args.profile,
        gateway_url=gateway_url,
        project_id=project_id,
        model=model,
        verify_ssl=verify_ssl,
        umrs_username=umrs_username,
    )

    if project_id:
        project_manager = get_project_manager()
        existing = project_manager.get(project_id)
        project_manager.create(
            ProjectConfig(
                project_id=project_id,
                name=existing.name if existing else None,
                gateway_url=gateway_url,
                model=model,
                metadata=existing.metadata if existing else {},
            )
        )
        project_manager.set_current(project_id)

    print(f"Saved profile '{args.profile}' configuration:")
    print(f"  Gateway URL: {display_url(gateway_url)}")
    print(f"  Project ID: {project_id or '(not set)'}")
    print(f"  Model: {model}")
    print(f"  Verify SSL: {verify_ssl}")
    if umrs_username:
        print(f"  UMRS Username: {umrs_username}")

    auth_configured = _configure_init_auth(args)

    config = Config.from_env(profile=args.profile)
    set_config(config)

    errors = _init_errors(args, config, auth_configured)

    if errors:
        print("Initialization incomplete:", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        # bug.memo H5 (2026-04-25): make the next-step explicit — the
        # profile file IS saved even when the health-check fails, so
        # users don't need to retry `r4 init` from a different directory.
        print(
            f"\nNote: profile '{args.profile}' WAS saved to ~/.config/r4/profiles.json.\n"
            f"      Run `r4 health` once the gateway is reachable, or re-run\n"
            f"      `r4 config init --skip-health-check` to suppress this check.",
            file=sys.stderr,
        )
        sys.exit(1)

    print(f"✓ Profile '{args.profile}' is ready")
    _print_active_context(config)
