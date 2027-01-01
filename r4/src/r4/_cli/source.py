"""``r4 source`` command — manage endpoint sources.

Sources are named backends (UMRS platform instances or public providers)
that can be selected at runtime via ``--source`` or ``R4_SOURCE``.

Examples:
    r4 source add mysite --url https://gateway.example.org/mysite --kind platform
    r4 source add claude --url https://api.anthropic.com --kind public
    r4 source list
    r4 source use mysite
    r4 source remove claude
"""

from __future__ import annotations

import json
import sys
from argparse import ArgumentParser, Namespace
from typing import TYPE_CHECKING, Any

from .base import CommandHandler
from .registry import command

if TYPE_CHECKING:  # noqa: E402
    from ..source import Source

_PLAIN_FLAG_WARNING = (
    "--api-key leaves the key in shell history and process lists (G-1); "
    "prefer --api-key-env VAR or --api-key-stdin next time"
)


# 2026-12-14: at the hidden prompt, "empty API key on stdin" did not say that
# nothing had arrived (the prompt echoes nothing, so a failed paste is unseen).
_NO_KEY_TYPED = (
    "no API key was entered. The prompt hides what you type: paste the key, then press Enter"
)


def non_ascii_key_error(key: str | None) -> str | None:
    """Why a key with non-ASCII characters is refused, with the next step; None
    when it is plain ASCII. It is sent in an HTTP header, so such a key can
    never work and only fails later with a codec error (2026-12-28: a pasted
    placeholder was saved, then ``Invalid or missing API key``). The position
    is named; the key text never is."""
    if not key or key.isascii():
        return None
    at = next(i for i, ch in enumerate(key, 1) if not ch.isascii())
    return (
        f"the key has a character that is not plain ASCII (the {at}. one). That is usually "
        "a placeholder or a paste from a document or chat app. Copy the key again from where "
        "it was issued. Nothing was saved. Then run: "
        "printf '%s' \"$KEY\" | r4 login --api-key-stdin"
    )


def _resolve_api_key_material(args) -> tuple[str | None, str | None, str | None]:
    """Resolve the key from env / stdin / flag.

    Returns (key, warning, error). Precedence: --api-key-env, --api-key-stdin,
    --api-key (deprecated path, warns — G-1). No key means (None, None, None).
    """
    env_var = getattr(args, "api_key_env", None)
    if env_var:
        import os

        key = os.environ.get(env_var)
        if not key:
            return None, None, f"environment variable {env_var!r} is empty or unset"
        return key, None, non_ascii_key_error(key)
    if getattr(args, "api_key_stdin", False):
        import getpass
        import sys as _sys

        typed = _sys.stdin.isatty()
        try:
            key = getpass.getpass("API key: ").strip() if typed else _sys.stdin.read().strip()
        except (EOFError, OSError) as exc:
            return None, None, f"failed to read API key: {exc}"
        if not key:
            return None, None, _NO_KEY_TYPED if typed else "empty API key on stdin"
        return key, None, non_ascii_key_error(key)
    key = getattr(args, "api_key", None)
    if key:
        return key, _PLAIN_FLAG_WARNING, non_ascii_key_error(key)
    return None, None, None


def _is_credentialed_http_unsafe(url: str) -> bool:
    """True when the URL is explicit http:// to a non-localhost host (G-4)."""
    from urllib.parse import urlsplit

    text = url if "://" in url else f"https://{url}"
    parts = urlsplit(text)
    if parts.scheme.lower() != "http":
        return False
    host = (parts.hostname or "").lower()
    return host not in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}


def _reserved_name_error(name: str) -> str | None:
    """Decision D-8 (onboarding plan 2026-10-15): r4 keeps ``site`` and ``local``."""
    from ..source import RESERVED_SOURCE_NAMES, is_reserved_source_name

    if not is_reserved_source_name(name):
        return None
    kept = " and ".join(f"'{n}'" for n in sorted(RESERVED_SOURCE_NAMES))
    return (
        f"Error: '{name}' is a reserved source name (r4 keeps {kept} for itself); "
        "choose another name."
    )


def _never_pushed(src) -> str | None:
    """Why a source can never be pushed (and so never needs an unpush), else None.

    A platform source's credential is a deployment login, which is never sent
    to another deployment; a loopback source is reachable only from this
    machine (onboarding plan S1 / Phase 4 boundary).
    """
    from ..source_context import is_loopback_url

    if src.kind == "platform":
        return "it is a platform source: a deployment's login is never sent to another deployment"
    if is_loopback_url(src.url):
        return "its URL is on this machine (loopback): a remote session cannot reach it"
    return None


def _deployment_login_reason(src) -> str | None:
    """Why a public source's key is really a deployment login, else None.

    Its URL is a route of a registered platform source's deployment (for
    example ``https://b.example/gw/llm`` registered as public), or its key
    is a JWT naming a gateway (``gateway_url`` claim). Either way pushing it
    would send one deployment's login to another (onboarding plan D-8).
    """
    from ..source import get_platform_sources
    from ..source_context import _jwt_claim, within_deployment

    owner = next((p for p in get_platform_sources() if within_deployment(src.url, p.url)), None)
    if owner is not None:
        return (
            f"its URL is on platform source '{owner.name}''s deployment: a deployment's "
            "login is never sent to another deployment"
        )
    if _jwt_claim(src.api_key, "gateway_url"):
        return "its key is a deployment login (a token that names a gateway)"
    return None


def _url_error(url: str, provider: str | None = None) -> str | None:
    """Refuse a --url r4 could never call: it must be http(s) with a host.

    ``source add bad --url notaurl`` (or ``ftp://x``) used to be stored with
    exit 0, then every later command failed far from the cause (c2-cli,
    2026-10-21). Bedrock picks its own endpoint, so its --url is not checked.
    """
    from urllib.parse import urlsplit

    if provider == "bedrock":
        return None
    parts = urlsplit(url or "")
    if parts.scheme in ("http", "https") and parts.hostname:
        return None
    return (
        f"Error: --url must be an http:// or https:// URL with a host (got {url!r}), "
        "e.g. https://api.openai.com/v1"
    )


def _add_key_material(args) -> tuple[str | None, str | None]:
    """(api_key, error) for ``source add``: G-1 key material plus the G-4 http check."""
    api_key, warning, error = _resolve_api_key_material(args)
    if error:
        return None, f"Error: {error}"
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    if (
        api_key
        and _is_credentialed_http_unsafe(args.url)
        and not getattr(args, "allow_insecure_http", False)
    ):
        return None, (
            "Error: refusing to store a credential for a non-localhost http:// URL "
            "(G-4). Use https, or pass --allow-insecure-http with intent."
        )
    return api_key, None


def _source_from_args(args, api_key: str | None) -> Source:
    from ..source import Source

    optional = {
        field: getattr(args, attr, None) or None
        for field, attr in (
            ("provider", "provider"),
            ("aws_region", "aws_region"),
            ("aws_profile", "aws_profile"),
            ("description", "description"),
            ("zmq_host", "zmq_host"),
            ("zmq_control_port", "zmq_port"),
            ("zmq_tunnel_mode", "zmq_tunnel"),
            ("default_model", "default_model"),
            ("project", "project"),
        )
    }
    return Source(
        name=args.name, kind=args.kind, url=args.url.rstrip("/"), api_key=api_key, **optional
    )


def _moves_deployment(existing, source) -> bool:
    """Whether updating ``existing`` to ``source`` points the name at another deployment."""
    from ..source_context import same_deployment

    return existing is not None and not same_deployment(existing.url, source.url)


#: Fields `source add` never fills from the row it updates: the row's identity.
_ADD_IDENTITY_FIELDS = frozenset({"name", "kind", "url"})


def _keep_unnamed_fields(existing: Source | None, source: Source) -> list[str]:
    """Fill each field ``source`` leaves unset from ``existing`` (same kind,
    same deployment); return the names of the fields kept. A row of another
    kind keeps nothing: a platform login never becomes a public key."""
    from dataclasses import fields

    if existing is None or existing.kind != source.kind:
        return []
    kept: list[str] = []
    for field in fields(source):
        old = getattr(existing, field.name)
        if (
            field.name in _ADD_IDENTITY_FIELDS
            or old is None
            or getattr(source, field.name) is not None
        ):
            continue
        setattr(source, field.name, old)
        kept.append("key" if field.name == "api_key" else field.name.replace("_", " "))
    return kept


def _merge_or_forget(existing: Source | None, source: Source, replacing: bool) -> list[str]:
    """Before ``source`` overwrites ``existing``: a replace or a re-point to
    another deployment drops the old row's stored credentials; any other
    update keeps the fields ``source`` leaves unset. Returns the kept fields."""
    if existing is not None and (replacing or _moves_deployment(existing, source)):
        from ..source import forget_replaced_source

        forget_replaced_source(source.name, existing.url, source.url)
        return []
    return _keep_unnamed_fields(existing, source)


def _wants_key(args) -> bool:
    return bool(
        getattr(args, "api_key", None)
        or getattr(args, "api_key_env", None)
        or getattr(args, "api_key_stdin", False)
    )


def _set_changes(args, src) -> tuple[dict, str | None]:
    """The fields ``r4 source set`` changes on ``src``, or an error message."""
    changes = {
        field: getattr(args, field)
        for field in ("default_model", "project")
        if getattr(args, field, None)
    }
    if _wants_key(args):
        args.url = src.url  # the G-4 http check is against the row's own URL
        key, error = _add_key_material(args)
        if error:
            return {}, error
        changes["api_key"] = key
    return changes, None


_SET_LABELS = {"api_key": "credential", "default_model": "default model", "project": "project"}


def _add_key_flags(parser) -> None:
    """``--api-key-stdin`` / ``--api-key-env`` / ``--api-key`` and the G-4 opt-in."""
    parser.add_argument(
        "--api-key",
        help="API key. WARNING: visible in shell history and process lists — prefer "
        "--api-key-env or --api-key-stdin",
    )
    parser.add_argument(
        "--api-key-env",
        metavar="VAR",
        help="Read the API key from environment variable VAR (preferred)",
    )
    parser.add_argument(
        "--api-key-stdin",
        action="store_true",
        help="Read the API key from stdin/prompt (preferred for interactive use)",
    )
    parser.add_argument(
        "--allow-insecure-http",
        action="store_true",
        help="Permit a credentialed http:// URL (off by default; https required)",
    )


def _source_is_authenticated(src) -> bool:
    """Return True if the source carries an API key or a matching r4 profile is authenticated."""
    if src.api_key:
        return True
    try:
        from ..auth import get_auth_manager
        from ..source_context import row_credential

        if row_credential(src)[0]:
            return True

        return get_auth_manager(src.name).is_authenticated()
    except Exception:
        return False


def _unpush_after_remove(name: str, *, quiet: bool = False) -> None:
    """If the removed source was pushed, unpush it server-side (G-2: no stale copies)."""
    try:
        from ..client import Client
        from ..user_sources import UserSourcesClient

        result = UserSourcesClient(Client()).unpush(name)
        if not quiet:
            print(f"  Unpushed remotely (leases revoked: {result.get('leases_revoked', 0)})")
    except Exception as exc:  # noqa: BLE001 — not pushed or remote down; honest note
        print(f"  note: no sealed remote row removed ({exc})", file=sys.stderr)


REMOTE_NOT_REQUESTED = object()


def _source_json_row(src: Any, active: str | None, platform: str | None = None) -> dict[str, Any]:
    """Return the safe source projection shared by list and lifecycle JSON."""
    return {
        "name": src.name,
        "kind": src.kind,
        "url": src.url,
        "active": src.name == active,
        "active_platform": src.name == platform,
        "provider": src.provider,
        "description": src.description,
        "has_api_key": bool(src.api_key or src.login_profile),
        "default_model": src.default_model,
        "project": src.project,
    }


def _emit_source_json(
    src: Any,
    active: str | None,
    platform: str | None = None,
    *,
    action: str,
    **fields: Any,
) -> None:
    """Print one lifecycle result without ever projecting credential material."""
    row: dict[str, object] = _source_json_row(src, active, platform)
    row.update({"ok": True, "action": action}, **fields)
    print(json.dumps(row, indent=2, default=str))


def _print_add_result(
    source: Any,
    existing: Any,
    replacing: bool,
    kept: list[str],
) -> None:
    """Print the add and retained-field lines before profile synchronization."""
    verb = "Replaced" if replacing else "Updated" if existing else "Added"
    print(f"{verb} source '{source.name}' ({source.kind}: {source.url})")
    if kept:
        print(f"  Kept from the existing row: {', '.join(kept)} (use --replace to drop them).")


def _print_add_profile_result(profile_path: Any, as_json: bool) -> None:
    """Print the profile-sync line in its original human-output position."""
    if profile_path and not as_json:
        print(f"  Synced umrs profile: {profile_path}")


def _print_add_activation_result(activated: bool, as_json: bool) -> None:
    """Print first-source activation after the store has been updated."""
    if activated and not as_json:
        print("  Set as active source (first registered).")


def _finish_remove(
    src: Any, name: str, store: Any, artifacts: dict[str, bool], as_json: bool
) -> None:
    """Finish removal, retaining human output and suppressing it for JSON."""
    touched = [key for key, deleted in artifacts.items() if deleted]
    if touched and not as_json:
        print(f"  Removed credential artifacts: {', '.join(touched)}")
    # A platform or loopback source was never pushed: no gateway is contacted.
    if _never_pushed(src) is None:
        if as_json:
            _unpush_after_remove(name, quiet=True)
        else:
            _unpush_after_remove(name)
    if as_json:
        _emit_source_json(src, store.get_active(), store.get_active_platform(), action="remove")


def _print_remove_start(name: str, as_json: bool) -> None:
    """Print removal before credential cleanup, as the human CLI always did."""
    if not as_json:
        print(f"Removed source '{name}'.")


def _print_use_result(source: Any, platform: str | None) -> None:
    """Print the active-source lines before the optional profile sync."""
    print(f"Active source: {source.name} ({source.kind}: {source.url})")
    if platform and platform != source.name:
        print(f"  Platform (projects, jobs, files) stays: {platform}")


def _print_use_profile_result(source: Any, synced: bool) -> None:
    """Print the platform profile-sync result after the active-source lines."""
    if source.kind == "platform":
        if synced:
            print(f"  Synced umrs active profile: {source.name}")
        else:
            print(
                f"  Note: no umrs profile '{source.name}' found. "
                f"Create one with: r4 source add {source.name} --url {source.url}"
            )


def _emit_cleared_source_json() -> None:
    """Print the result of clearing the active source."""
    print(
        json.dumps(
            {"ok": True, "action": "use", "name": None, "active": None, "has_api_key": False},
            indent=2,
        )
    )


def _finish_use(
    source: Any, store: Any, platform: str | None, set_active_profile: Any, as_json: bool
) -> None:
    """Sync a platform profile and render the selected source."""
    if not as_json:
        _print_use_result(source, platform)
    synced = set_active_profile(source.name) if source.kind == "platform" else False
    if as_json:
        _emit_source_json(source, store.get_active(), platform, action="use")
    else:
        _print_use_profile_result(source, synced)


def _emit_sources_json(sources, active, remote=REMOTE_NOT_REQUESTED, platform=None) -> None:
    """Print the source list as JSON."""
    data = []
    for src in sources:
        row = _source_json_row(src, active, platform)
        if remote is not REMOTE_NOT_REQUESTED:
            row["remote"] = _remote_badge(src, remote)
        data.append(row)
    print(json.dumps(data, indent=2, default=str))


def _key_fingerprint(value: str) -> str:
    """Same short fingerprint the server computes at push (dup, 6 lines)."""
    import hashlib as _hashlib

    return "sha256:" + _hashlib.sha256(value.encode()).hexdigest()[:8]


def _fetch_remote_map() -> dict[str, dict] | None:
    """list-mine rows keyed by name; None when remote unreachable."""
    try:
        from ..client import Client
        from ..user_sources import UserSourcesClient

        rows = UserSourcesClient(Client()).list_mine(with_leases=True)
        return {str(row.get("name")): row for row in rows if isinstance(row, dict)}
    except Exception as exc:  # noqa: BLE001 — remote unreachable
        print(f"note: sealed remote unreachable ({exc})", file=sys.stderr)
        return None


def _lease_countdown(row: dict, *, _now=None) -> str | None:
    """'47m' until the nearest live lease expires (server-derived, R2-4)."""
    from datetime import datetime, timezone

    raw = row.get("next_lease_expiry")
    if not raw:
        return None
    now = _now or datetime.now(timezone.utc)
    try:
        expiry = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None
    seconds = max(0, int((expiry - now).total_seconds()))
    if seconds >= 3600:
        return f"{seconds // 3600}h"
    return f"{seconds // 60}m"


def _badge_base(src, row: dict) -> str:
    """Base state for one remote row: pushed (fp match) | stale | tombstoned."""
    if row.get("tombstoned_at"):
        return "tombstoned"
    remote_fp = str(row.get("key_fingerprint") or "")
    if src.api_key and remote_fp and _key_fingerprint(src.api_key) != remote_fp:
        return "stale"
    return "pushed"


def _remote_badge(src, remote: dict[str, dict] | None) -> str:
    """Sealed/server-side row state for one local source (design §3.7).

    Honest states: ``pushed`` (fingerprints match), ``stale``, ``tombstoned``,
    ``-`` (never pushed), ``?`` (remote unreachable — labeled, never silent).
    countdown on active leases appended when present (R2-4).
    """
    if remote is None:
        return "?"
    row = remote.get(src.name)
    if row is None:
        return "-"
    badge = _badge_base(src, row)
    countdown = _lease_countdown(row)
    if countdown and row.get("active_leases"):
        return f"{badge} ({countdown})"
    return badge


def _print_sources_table(sources, active, remote=REMOTE_NOT_REQUESTED, platform=None) -> None:
    """Print the source table (active first, then authenticated; optional REMOTE column)."""
    sources = sorted(
        sources,
        key=lambda src: (src.name != active, not _source_is_authenticated(src), src.name),
    )
    head = f"{'':2}{'NAME':<16}{'KIND':<10}{'URL':<45}{'AUTH':5} {'DESCRIPTION'}"
    sep = f"{'':2}{'-' * 14}  {'-' * 8}  {'-' * 43}  {'-' * 3}  {'-' * 20}"
    if remote is not REMOTE_NOT_REQUESTED:
        head = f"{'':2}{'NAME':<16}{'KIND':<10}{'REMOTE':<14}{'URL':<39}{'AUTH':5} {'DESCRIPTION'}"
        sep = f"{'':2}{'-' * 14}  {'-' * 8}  {'-' * 12}  {'-' * 37}  {'-' * 3}  {'-' * 20}"
    print(head)
    print(sep)
    for src in sources:
        marker = "* " if src.name == active else "  "
        desc = src.description or ""
        provider_hint = f" ({src.provider})" if src.provider else ""
        auth_mark = "✓" if _source_is_authenticated(src) else ""
        if remote is not REMOTE_NOT_REQUESTED:
            print(
                f"{marker}{src.name:<16}{src.kind:<10}{_remote_badge(src, remote):<14}"
                f"{src.url:<39}{auth_mark:5}{desc}{provider_hint}"
            )
        else:
            print(
                f"{marker}{src.name:<16}{src.kind:<10}{src.url:<45}{auth_mark:5}{desc}{provider_hint}"
            )
    _print_active_sources(active, platform)


def _print_active_sources(active: str | None, platform: str | None) -> None:
    """The table's last lines: the model source and, when another, the platform."""
    if not active:
        print("\n  No active source. Use `r4 source use <name>` to set one.")
        return
    print(f"\n  Active: {active}")
    if platform and platform != active:
        print(f"  Platform (projects, jobs, files): {platform}")


@command
class SourceCommand(CommandHandler):
    """``r4 source`` — manage endpoint sources."""

    name = "source"
    help = "Manage endpoint sources (platform backends and public providers)"

    def register(self, subparsers) -> ArgumentParser:
        from argparse import RawDescriptionHelpFormatter

        p = subparsers.add_parser(
            self.name,
            help=self.help,
            description=(
                "Manage named endpoint sources. Each source is a backend "
                "that can serve LLM requests — either a platform UMRS "
                "instance or a public provider (OpenAI, Bedrock, Claude, etc.)."
            ),
            epilog=(
                "Examples:\n"
                "  r4 source add mysite --url https://gateway.example.org/mysite --kind platform\n"
                "  r4 source add claude --url https://api.anthropic.com --kind public\n"
                "  r4 source add-ollama --use\n"
                "  r4 source list\n"
                "  r4 source use mysite\n"
                "  r4 endpoint up --source mysite --model Qwen/Qwen2.5-7B\n"
            ),
            formatter_class=RawDescriptionHelpFormatter,
        )
        sub = p.add_subparsers(dest="source_command", metavar="<source-command>")
        sub.required = True

        # source list
        sl = sub.add_parser("list", help="List configured sources")
        sl.add_argument("--json", "-j", action="store_true", dest="as_json", help="Output as JSON")
        sl.add_argument(
            "--remote",
            action="store_true",
            help="Also show sealed (server-pushed) state per source (R1-6)",
        )

        audit_p = sub.add_parser(
            "audit", help="Show the audit trail for one pushed source (owner-scoped)"
        )
        audit_p.add_argument("name", help="Source name (must be pushed)")
        audit_p.add_argument("--limit", "-n", type=int, default=20)
        audit_p.add_argument("--json", "-j", action="store_true", dest="as_json")

        # source push / unpush (R1-6, design §3.7)
        push_p = sub.add_parser(
            "push",
            help="Seal this source's credential to the server (owner-scoped, for remote sessions)",
        )
        push_p.add_argument("name", help="Source name (must exist locally with an api_key)")
        push_p.add_argument(
            "--allow-paths",
            default="",
            help="Comma-opt-ins: files,batches,images,audio,fine_tuning (off by default)",
        )
        push_p.add_argument("--yes", "-y", action="store_true", help="Skip confirmation prompt")
        push_p.add_argument("--json", "-j", action="store_true", dest="as_json")

        unpush_p = sub.add_parser(
            "unpush", help="Tombstone a pushed source and revoke referencing leases"
        )
        unpush_p.add_argument("name", help="Source name to unpush")
        unpush_p.add_argument("--json", "-j", action="store_true", dest="as_json")

        # source add
        add_p = sub.add_parser("add", help="Add or update a source")
        add_p.add_argument("name", help="Source name (e.g. 'mysite', 'claude')")
        add_p.add_argument("--url", required=True, help="Base URL of the source")
        add_p.add_argument(
            "--kind",
            choices=["platform", "public"],
            default="platform",
            help="Source kind (default: platform)",
        )
        add_p.add_argument(
            "--api-key",
            help="API key (for public sources). WARNING: visible in shell history "
            "and process lists — prefer --api-key-env or --api-key-stdin",
        )
        add_p.add_argument(
            "--api-key-env",
            metavar="VAR",
            help="Read the API key from environment variable VAR (preferred)",
        )
        add_p.add_argument(
            "--api-key-stdin",
            action="store_true",
            help="Read the API key from stdin/prompt (preferred for interactive use)",
        )
        add_p.add_argument(
            "--allow-insecure-http",
            action="store_true",
            help="Permit a credentialed http:// URL (off by default; https required)",
        )
        add_p.add_argument(
            "--provider",
            help="Provider type: bedrock, anthropic, or omit for OpenAI-compatible",
        )
        add_p.add_argument("--aws-region", help="AWS region (for Bedrock)")
        add_p.add_argument("--aws-profile", help="AWS profile (for Bedrock)")
        add_p.add_argument("--description", help="Optional description")
        # ZMQ connection details for platform sources (synced to umrs)
        add_p.add_argument(
            "--zmq-host",
            help="ZMQ server host for umrs (default: extracted from --url)",
        )
        add_p.add_argument(
            "--zmq-port",
            type=int,
            help="ZMQ control port for umrs (default: 5555)",
        )
        add_p.add_argument(
            "--zmq-tunnel",
            action="store_true",
            default=False,
            help="Use SSH tunnel mode for umrs ZMQ connection",
        )
        add_p.add_argument(
            "--default-model",
            metavar="NAME",
            help="Model r4 uses for this source when a command names none "
            "(--model, model@source and R4_MODEL win)",
        )
        add_p.add_argument(
            "--project",
            metavar="ID",
            help="Project sent to this source as X-Project-ID (R4_PROJECT_ID wins)",
        )
        add_p.add_argument(
            "--replace",
            action="store_true",
            help="Replace an existing source of this name: the old row and the "
            "credentials stored for it are dropped, the new row is written in one step",
        )
        add_p.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        # source add-ollama (shortcut for a local Ollama endpoint)
        ao_p = sub.add_parser(
            "add-ollama",
            help="Add a local Ollama source (public, OpenAI-compatible)",
        )
        ao_p.add_argument(
            "name",
            nargs="?",
            default="ollama",
            help="Source name (default: ollama)",
        )
        ao_p.add_argument(
            "--url",
            default="http://localhost:11434",
            help="Ollama base URL (default: http://localhost:11434)",
        )
        ao_p.add_argument("--description", help="Optional description")
        ao_p.add_argument(
            "--use",
            action="store_true",
            help="Set as the active source after adding",
        )

        # source set (2026-10-15): change named fields; every other field is kept
        set_p = sub.add_parser(
            "set",
            help="Change fields of an existing source (its key, default model, project); "
            "every field you do not name is kept",
        )
        set_p.add_argument("name", help="Source name")
        _add_key_flags(set_p)
        set_p.add_argument("--default-model", metavar="NAME", help="Model r4 uses for this source")
        set_p.add_argument("--project", metavar="ID", help="Project sent to this source")

        # source remove
        rm_p = sub.add_parser("remove", help="Remove a source")
        rm_p.add_argument("name", help="Source name to remove")
        rm_p.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        # source use
        use_p = sub.add_parser("use", help="Set the active source")
        use_p.add_argument("name", nargs="?", help="Source name (omit to clear active source)")
        use_p.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        self._register_model_source_aliases(
            subparsers,
            {"add": add_p, "list": sl, "use": use_p, "remove": rm_p},
        )
        return p

    def _register_model_source_aliases(
        self, subparsers: Any, parents: dict[str, ArgumentParser]
    ) -> None:
        """Expose the source commands under the already-registered model group."""
        model_parser = subparsers.choices.get("model")
        if model_parser is None:
            return
        model_subparsers = next(
            (action for action in model_parser._actions if action.dest == "model_command"),
            None,
        )
        if model_subparsers is None or "source" in model_subparsers.choices:
            return

        from argparse import RawDescriptionHelpFormatter

        model_source = model_subparsers.add_parser(
            "source",
            aliases=["sources"],
            help="Manage model sources (alias of r4 source)",
            description=(
                "Manage model sources using the same SourceStore and handlers as "
                "`r4 source`. The compatibility surface remains available as "
                "`r4 source add|list|use|remove`."
            ),
            epilog=(
                "Examples:\n"
                "  r4 model source add rivault --url … --api-key-stdin\n"
                "  r4 model source list\n"
                "  r4 model source use rivault\n"
                "  r4 model source remove rivault"
            ),
            formatter_class=RawDescriptionHelpFormatter,
        )
        model_source.set_defaults(command="source", model_source_alias=True)
        aliases = model_source.add_subparsers(dest="source_command", metavar="<source-command>")
        aliases.required = True
        labels = {"add": "Add", "list": "List", "use": "Select", "remove": "Remove"}
        for name, parent in parents.items():
            alias = aliases.add_parser(
                name,
                parents=[parent],
                add_help=False,
                help=f"{labels[name]} a model source",
                description=f"{labels[name]} a model source (same handler as `r4 source {name}`).",
            )
            alias.set_defaults(source_command=name)

    _HANDLERS = {
        "list": "_handle_list",
        "add": "_handle_add",
        "add-ollama": "_handle_add_ollama",
        "set": "_handle_set",
        "remove": "_handle_remove",
        "use": "_handle_use",
        "push": "_handle_push",
        "unpush": "_handle_unpush",
        "audit": "_handle_audit",
    }

    def handle(self, args: Namespace) -> int:
        cmd = args.source_command
        method = self._HANDLERS.get(cmd)
        if method is None:
            print(f"Unknown source command: {cmd}", file=sys.stderr)
            return 1
        return getattr(self, method)(args)

    def _handle_list(self, args: Namespace = None) -> int:
        from ..source import get_source_store

        store = get_source_store()
        sources = store.list()
        active = store.get_active()
        platform = store.get_active_platform()

        remote = REMOTE_NOT_REQUESTED
        if args and getattr(args, "remote", False):
            remote = _fetch_remote_map()

        if args and getattr(args, "as_json", False):
            _emit_sources_json(sources, active, remote, platform)
            return 0

        if not sources:
            print("No sources configured.")
            print("  Add one with: r4 source add <name> --url <url> --kind platform|public")
            return 0

        _print_sources_table(sources, active, remote, platform)
        return 0

    def _handle_add(self, args: Namespace) -> int:
        if getattr(args, "model_source_alias", False) and args.kind == "platform":
            print(
                "Error: platform sources cannot be added with `r4 model source add`; "
                "use `r4 source add` instead.",
                file=sys.stderr,
            )
            return 1
        # The name is checked before any key is read (stdin stays unread).
        error = _reserved_name_error(args.name) or _url_error(
            args.url, getattr(args, "provider", None)
        )
        api_key = None
        if error is None:
            api_key, error = _add_key_material(args)
        if error:
            print(error, file=sys.stderr)
            return 1
        return self._commit_add(args, _source_from_args(args, api_key))

    def _commit_add(self, args: Namespace, source: Source) -> int:
        """Persist the source, sync the UMRS profile, auto-activate on first add.

        A source of the same name is updated in place, as before 2026-10-15:
        since 2026-10-21 every field this add does not name (its stored key,
        provider, description, …) is KEPT, as ``r4 source set`` does — a
        re-add that left the optional key blank silently wiped a working
        credential (connect#4).
        With ``--replace``, or when the update moves the row to another
        deployment, the old row's stored credentials (UMRS profile and token,
        the r4 login kept under its name, its CURVE session files) are
        dropped first, so none of them can reach the new URL; the registry is
        written in one atomic step either way.
        """
        from ..source import get_source_store, sync_umrs_connection_profile

        store = get_source_store()
        existing = store.get(args.name)
        replacing = existing is not None and bool(getattr(args, "replace", False))
        kept = _merge_or_forget(existing, source, replacing)
        store.add(source)
        as_json = getattr(args, "as_json", False)
        if not as_json:
            _print_add_result(source, existing, replacing, kept)

        # Sync UMRS connection profile for platform sources
        profile_path = sync_umrs_connection_profile(source)
        _print_add_profile_result(profile_path, as_json)

        # If this is the first source, auto-activate it. Platform adds keep
        # their existing human output; the JSON projection reports both selections.
        activated = not store.get_active()
        if activated:
            store.set_active(source.name)
        _print_add_activation_result(activated and source.kind == "public", as_json)
        if as_json:
            _emit_source_json(source, store.get_active(), store.get_active_platform(), action="add")
        return 0

    def _handle_add_ollama(self, args: Namespace) -> int:
        from ..source import Source, get_source_store

        name = getattr(args, "name", None) or "ollama"
        url = (getattr(args, "url", None) or "http://localhost:11434").rstrip("/")
        refusal = _reserved_name_error(name) or _url_error(url)
        if refusal:
            print(refusal, file=sys.stderr)
            return 1
        source = Source(
            name=name,
            kind="public",
            url=url,
            provider="ollama",
            description=getattr(args, "description", None) or "Local Ollama",
        )

        store = get_source_store()
        existing = store.get(name)
        store.add(source)

        verb = "Updated" if existing else "Added"
        print(f"{verb} source '{source.name}' (public: {source.url})")

        # Activate when requested, or automatically for the first source.
        if getattr(args, "use", False) or not store.get_active():
            store.set_active(name)
            print(f"  Set as active source: {name}")
        else:
            print(f"  hint: run `r4 source use {name}` to make it active.")
        print(f"  hint: `r4 model list --source {name}` to see available models.")
        return 0

    def _handle_set(self, args: Namespace) -> int:
        """``r4 source set NAME``: change the named fields, keep every other one.

        The non-destructive way to give a source its own credential (the
        login hints name it): ZMQ, tunnel, description, provider and the
        UMRS connection profile stay as they are. A new key drops the CURVE
        session kept under the old one. The key is never printed.
        """
        from dataclasses import replace

        from ..source import _forget_bound_sessions, get_source_store, sync_umrs_token

        store = get_source_store()
        src = store.get(args.name)
        if src is None:
            print(f"Error: source '{args.name}' not found.", file=sys.stderr)
            return 1
        changes, error = _set_changes(args, src)
        if error or not changes:
            print(
                error
                or "Error: nothing to set — pass --api-key-stdin (or --api-key-env VAR), "
                "--default-model or --project.",
                file=sys.stderr,
            )
            return 1
        updated = replace(src, **changes)
        store.add(updated)
        if "api_key" in changes:
            sync_umrs_token(updated)
            _forget_bound_sessions((updated.url,))
        labels = ", ".join(_SET_LABELS[field] for field in changes)
        print(f"Updated source '{args.name}': {labels} (every other field kept).")
        return 0

    def _handle_remove(self, args: Namespace) -> int:
        from ..source import get_source_store, remove_source_credential_artifacts

        store = get_source_store()
        src = store.get(args.name)
        if src is None:
            print(f"Source '{args.name}' not found.", file=sys.stderr)
            return 1
        if getattr(args, "model_source_alias", False) and src.kind == "platform":
            print(
                "Error: platform sources cannot be removed with `r4 model source remove`; "
                "use `r4 source remove` instead.",
                file=sys.stderr,
            )
            return 1
        if not store.remove(args.name):
            print(f"Source '{args.name}' not found.", file=sys.stderr)
            return 1
        as_json = getattr(args, "as_json", False)
        _print_remove_start(args.name, as_json)
        artifacts = remove_source_credential_artifacts(args.name, src.url)
        _finish_remove(src, args.name, store, artifacts, as_json)
        return 0

    @staticmethod
    def _push_precondition_error(src, name: str) -> str | None:
        """Local refusal reasons, checked before any network call; None = ok to push.

        Not found, a platform or loopback source (never pushed: onboarding
        plan S1 / D-8), a public source whose URL or key is a deployment's
        login, no key, credentialed plain http (G-4).
        """
        if src is None:
            return f"Error: source '{name}' not found locally."
        never = _never_pushed(src) or _deployment_login_reason(src)
        if never:
            return f"Error: refusing to push source '{name}': {never}."
        if not src.api_key:
            return f"Error: source '{name}' has no api_key — nothing to push."
        if _is_credentialed_http_unsafe(src.url):
            return "Error: refusing to push a credentialed non-localhost http:// source (G-4)."
        return None

    def _confirm_push(self, src) -> bool:
        fp = _key_fingerprint(src.api_key)
        confirm = (
            input(f"Push '{src.name}' ({src.url}, {fp}) to this platform? [y/N] ").strip().lower()
        )
        return confirm == "y"

    def _do_push(self, src, allow_paths: list[str], *, as_json: bool = False) -> int:
        """Server push + result render (network isolated here for CCN)."""
        provider_kind = src.provider or ("openai_compat" if src.kind == "public" else src.kind)
        from ..client import Client
        from ..user_sources import UserSourcesClient

        try:
            result = UserSourcesClient(Client()).push(
                name=src.name,
                provider_kind=provider_kind,
                base_url=src.url,
                api_key=src.api_key,
                allow_paths=allow_paths,
            )
        except Exception as exc:  # noqa: BLE001
            print(f"Error: push failed: {exc}", file=sys.stderr)
            return 1
        if as_json:
            print(
                json.dumps(
                    {
                        "ok": True,
                        "name": src.name,
                        "allow_host": result.get("allow_host"),
                        "key_fingerprint": result.get("key_fingerprint"),
                        "seal_key_id": result.get("seal_key_id"),
                        "replaced": bool(result.get("replaced")),
                    }
                )
            )
            return 0
        replaced = " (replaced)" if result.get("replaced") else ""
        print(f"Pushed '{src.name}'{replaced}.")
        print(f"  allow_host: {result.get('allow_host')}")
        print(f"  fingerprint: {result.get('key_fingerprint')}  seal: {result.get('seal_key_id')}")
        return 0

    def _handle_push(self, args: Namespace) -> int:
        from ..source import get_source_store

        src = get_source_store().get(args.name)
        error = self._push_precondition_error(src, args.name)
        if error:
            print(error, file=sys.stderr)
            return 1
        if not getattr(args, "yes", False) and not self._confirm_push(src):
            print("Aborted.")
            return 1
        allow_paths = [p for p in (args.allow_paths or "").split(",") if p]
        return self._do_push(src, allow_paths, as_json=bool(getattr(args, "as_json", False)))

    def _handle_unpush(self, args: Namespace) -> int:
        from ..client import Client
        from ..user_sources import UserSourcesClient

        try:
            result = UserSourcesClient(Client()).unpush(args.name)
        except Exception as exc:  # noqa: BLE001
            print(f"Error: unpush failed: {exc}", file=sys.stderr)
            return 1
        revoked = int(result.get("leases_revoked", 0) or 0)
        if getattr(args, "as_json", False):
            print(json.dumps({"ok": True, "name": args.name, "leases_revoked": revoked}))
            return 0
        print(f"Unpushed '{args.name}' (leases revoked: {revoked}).")
        return 0

    @staticmethod
    def _audit_payload(client, name: str, limit: int) -> tuple[str | None, list[dict]]:
        """Rows + audit entries; (None, ...) when the source is not pushed."""
        rows = client.list_mine(with_leases=True)
        row = next((r for r in rows if r.get("name") == name), None)
        if row is None:
            return None, []
        entries = client.audit(source_id=str(row.get("id")), limit=limit)
        return row, entries

    @staticmethod
    def _print_audit_rows(name: str, row: dict, entries: list[dict]) -> None:
        import json as _json

        print(f"audit: {name} ({row.get('allow_host')})  fingerprint {row.get('key_fingerprint')}")
        print("-" * 72)
        for entry in entries:
            when = str(entry.get("created_at", ""))[:19].replace("T", " ")
            detail = _json.dumps(entry.get("detail") or {}, separators=(",", ":"), default=str)
            print(f"{when}  {entry.get('action'):<8} {entry.get('actor_type'):<8} {detail[:70]}")

    def _handle_audit(self, args: Namespace) -> int:
        import json as _json

        from ..client import Client
        from ..user_sources import UserSourcesClient

        client = UserSourcesClient(Client())
        try:
            row, entries = self._audit_payload(client, args.name, getattr(args, "limit", 20))
        except Exception as exc:  # noqa: BLE001
            print(f"Error: sealed remote request failed: {exc}", file=sys.stderr)
            return 1
        if row is None:
            print(f"Error: source '{args.name}' is not pushed (nothing to audit).", file=sys.stderr)
            return 1
        if getattr(args, "as_json", False):
            print(_json.dumps(entries, indent=2, default=str))
            return 0
        if not entries:
            print(f"(no audit rows for '{args.name}')")
            return 0
        self._print_audit_rows(args.name, row, entries)
        return 0

    def _handle_use(self, args: Namespace) -> int:
        from ..source import get_source_store, set_umrs_active_profile

        store = get_source_store()
        name = getattr(args, "name", None)
        as_json = getattr(args, "as_json", False)

        if not name:
            store.set_active(None)
            if as_json:
                _emit_cleared_source_json()
            else:
                print("Cleared active source.")
            return 0

        source = store.get(name)
        if not source:
            print(
                f"Source '{name}' not found. Use `r4 source list` to see available sources.",
                file=sys.stderr,
            )
            return 1
        if getattr(args, "model_source_alias", False) and source.kind == "platform":
            print(
                "Error: platform sources cannot be selected with `r4 model source use`; "
                "use `r4 source use` instead.",
                file=sys.stderr,
            )
            return 1

        store.set_active(name)
        platform = store.get_active_platform()
        _finish_use(source, store, platform, set_umrs_active_profile, as_json)
        return 0
