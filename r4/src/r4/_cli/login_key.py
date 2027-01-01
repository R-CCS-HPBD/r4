"""``r4 auth login --key`` and ``r4 auth key``: a FIDO2 security key as login.

ADR-137 D-11. Adding, removing and using the key is the person's act: refused in
the assistant's shell and without a terminal, before anything is asked, signed
or sent. The key file is checked before the network is used, too.
"""

from __future__ import annotations

import re
import shlex
import sys
import time
from argparse import ArgumentParser, Namespace
from typing import TYPE_CHECKING, Any, Optional

from ..errors import R4Error
from ..login_service import LoginRefused, next_step

if TYPE_CHECKING:
    from ..auth import LoginGrant
    from ..security_key import SecurityKey

_FINGERPRINT = re.compile(r"SHA256:[A-Za-z0-9+/]{43}")
#: The other ways to log in, by their names in ``args``.
_OTHER_WAYS = (
    *("api_key", "api_key_stdin", "api_key_env"),
    *("oidc", "oidc_issuer", "oidc_client_id", "provider"),
)


# ── r4 auth login --key ──────────────────────────────────────────────────────


def add_login_key_argument(parser: ArgumentParser) -> None:
    parser.add_argument(
        "--key",
        dest="login_key",
        nargs="?",
        const="",
        metavar="PATH",
        help="Log in with a FIDO2 security key and its PIN (default: ~/.ssh/id_umrs_login)",
    )


def accept_login_key(args: Namespace) -> bool:
    """Put the checked key of ``--key`` into ``args.login_key``. False = refused."""
    path = getattr(args, "login_key", None)
    if path is None:
        return True
    try:
        args.login_key = _persons_key("login --key", path)
    except R4Error as exc:
        print(f"✗ {exc}", file=sys.stderr)
        return False
    if any(getattr(args, name, None) for name in _OTHER_WAYS):
        print("✗ --key is a way to log in of its own: give no other one", file=sys.stderr)
        return False
    return True


def _persons_key(action: str, path: str) -> SecurityKey:
    from ..security_key import find

    _refuse_unless_person(action)
    return find(path)


def _refuse_unless_person(action: str) -> None:
    from ..hpc_signing import person_refusal

    reason = person_refusal(action, command="r4 auth")
    if reason:
        raise R4Error(reason)


def key_flag(args: Namespace) -> str:
    """The flag as it was given, for the command to run again."""
    key = getattr(args, "login_key", None)
    return f" --key {shlex.quote(str(key.path))}" if key is not None else ""


def path_argument(key: Optional[SecurityKey]) -> str:
    """The key file as an argument of a command to run next, "" = the usual one."""
    from ..security_key import usual_path

    if key is None or key.path == usual_path():
        return ""
    return f" {shlex.quote(str(key.path))}"


def no_service_for_key(args: Namespace) -> Optional[bool]:
    """The answer to a login where the server names no login service: None, it
    goes on as before, but a security key is good at such a service only."""
    if getattr(args, "login_key", None) is None:
        return None
    print(
        "✗ This gateway names no login service, or it could not be asked. Only a login "
        "service takes a security key. Try again, or log in without --key",
        file=sys.stderr,
    )
    return False


# ── r4 auth key ──────────────────────────────────────────────────────────────


def add_key_commands(sub: Any) -> None:
    group = sub.add_parser("key", help="The security keys you can log in with")
    commands = group.add_subparsers(dest="key_command", metavar="<key-command>", required=True)
    add = commands.add_parser("add", help="Add a FIDO2 security key to your account")
    add.add_argument("path", nargs="?", default="", help="Key file (~/.ssh/id_umrs_login)")
    listed = commands.add_parser("list", help="List the security keys of your account")
    remove = commands.add_parser("remove", help="Remove a security key from your account")
    remove.add_argument("fingerprint", help="SHA256:..., as `r4 auth key list` shows it")
    for parser in (add, listed, remove):
        parser.add_argument("--profile", default="default", help="Profile name")


def handle_key_command(args: Namespace) -> int:
    from ..site_tokens import login_command

    try:
        {"add": _add, "list": _list, "remove": _remove}[args.key_command](args)
    except LoginRefused as exc:
        print(f"✗ {_step(exc, login_command(args.profile))}", file=sys.stderr)
        return 1
    except R4Error as exc:
        print(f"✗ {exc}", file=sys.stderr)
        return 1
    return 0


def _step(refused: LoginRefused, command: str) -> str:
    if refused.code in ("login.second_factor_required", "login.login_too_old"):
        return f"{refused}. The command: {command}"
    if refused.code.startswith("login.key_") or refused.code == "login.other_issuer":
        return str(refused)
    if refused.ended:
        return next_step(refused, command)
    if refused.code == "login.outcome_unknown":
        return f"{refused}. It is not known whether this was done. Look with: r4 auth key list"
    return f"{refused}. Nothing was changed"


def _login_of(args: Namespace) -> LoginGrant:
    """The stored login that ``args.profile`` stands for, as in ``auth refresh``."""
    from ..site_tokens import grant_behind, login_command, why_no_token
    from .refresh import _login_in_use

    args.profile = _login_in_use(args.profile) or args.profile
    grant = grant_behind(args.profile)
    if grant is None:
        raise R4Error(
            why_no_token(args.profile)
            or "You have no login at a login service, which keeps the security keys. "
            f"Log in first: {login_command(args.profile)}"
        )
    return grant


def _add(args: Namespace) -> None:
    from ..login_service import add_key

    key = _persons_key("key add", args.path)
    grant = _login_of(args)
    add_key(grant, key.sign)
    command = f"r4 auth login --key{path_argument(key)}"
    print(f"✓ {grant.username} can log in with {key.fingerprint}: {command}")


def _list(args: Namespace) -> None:
    from ..login_service import keys
    from ..sites import safe_text

    grant = _login_of(args)
    found = keys(grant)
    if not found:
        print(f"{grant.username} has no security key. To add one: r4 auth key add")
    for key in found:
        added, used = _day(key.get("added_at")), _day(key.get("last_used_at"))
        by = safe_text(key.get("added_by"))
        print(f"{safe_text(key.get('fingerprint'))}  added {added} by {by}, last used {used}")


def _day(at: Any) -> str:
    known = isinstance(at, (int, float)) and at > 0
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(at)) if known else "never"


def _remove(args: Namespace) -> None:
    from ..login_service import remove_key
    from ..site_tokens import login_command

    _refuse_unless_person("key remove")
    if not _FINGERPRINT.fullmatch(args.fingerprint):
        raise R4Error("That is no fingerprint of a key: take it from `r4 auth key list`")
    grant = _login_of(args)
    ended = remove_key(grant, args.fingerprint)
    print(f"✓ {grant.username} can no longer log in with {args.fingerprint}")
    if ended:
        print(
            f"  It also ended {ended} login(s) made with a security key. If yours was one, "
            f"log in again: {login_command(args.profile)}"
        )
