"""The server-lane verbs of ``r4 sources`` (ADR-131 S-6).

    r4 sources add NAME URL           connect a source (its credential is asked for)
    r4 sources ls                     the sources you may use
    r4 sources show SOURCE            one source's metadata
    r4 sources tree SOURCE [PATH]     one folder of it, read by the server
    r4 sources import SOURCE PATH...  the server copies files into your bucket
    r4 sources rm SOURCE              disconnect it (its credential is erased)

``r4 sources pull`` (:mod:`.sources_pull`) is the client lane: this machine
fetches. A site without a transfer worker, or one that does not list the
host, refuses the server lane; the refusal is printed as the server wrote it
and the client-lane command is named.

A credential is read from a prompt that does not echo, from a named file or
from stdin; there is no flag that takes its value. It is sent once and is
neither kept nor printed.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
from argparse import ArgumentParser, Namespace, _SubParsersAction
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..errors import R4Error
from ..external_sources import SOURCE_ID_RE, ExternalSourcesClient
from ..workflow_serving import clean

#: Refusals after which this machine can still fetch the files itself.
CLIENT_LANE_CODES = frozenset(
    {
        "sources.server_lane_unavailable",
        "sources.server_lane_off",
        "sources.kind_not_allowed",
        "sources.host_not_allowed",
        "sources.client_lane_source",
        "sources.sealing_unavailable",
    }
)
_ENDED = frozenset({"completed", "all_complete", "failed", "cancelled"})
_IMPORTED = frozenset({"completed", "all_complete"})
_FOLLOW_TICK_SEC = 15.0
_MAX_READ_FAILURES = 8  # in a row, so about two minutes without an answer
_JOB_PAGE = 1000
_MAX_REASONS = 20


class _Refused(Exception):
    """A command that cannot go on, with what to tell the user."""


# -- arguments -------------------------------------------------------------------


def register_server_verbs(commands: _SubParsersAction[ArgumentParser]) -> None:
    """Add this module's verbs beside ``pull``."""
    _register_add(commands)
    ls = commands.add_parser("ls", help="List the sources you may use")
    _json_flag(ls)
    show = commands.add_parser("show", help="Show one source's metadata")
    show.add_argument("source", help="Source id")
    _json_flag(show)
    tree = commands.add_parser("tree", help="List one folder of a server-lane source")
    tree.add_argument("source", help="Source name or id")
    tree.add_argument("path", nargs="?", default="", help="Folder on the source (default: root)")
    _json_flag(tree)
    _register_import(commands)
    rm = commands.add_parser("rm", help="Disconnect a source; its credential is erased")
    rm.add_argument("source", help="Source name or id")
    rm.add_argument("--yes", "-y", action="store_true", help="Do not ask")


def _json_flag(parser: ArgumentParser) -> None:
    parser.add_argument("--json", "-j", dest="as_json", action="store_true", help="Emit JSON")


def _register_add(commands: _SubParsersAction[ArgumentParser]) -> None:
    add = commands.add_parser(
        "add",
        help="Connect a source for the server to import from",
        description=(
            "Connect a source. With --username (or --auth token) the password or token is "
            "asked for without echo, or read from --credential-file / --credential-stdin. "
            "It is sent once, over the platform's own connection, and is not kept here."
        ),
    )
    add.add_argument("name", help="A short name for it")
    add.add_argument("url", help="Its https address, without a user name or password")
    add.add_argument("--kind", default="webdav", help="Kind of source (default: webdav)")
    add.add_argument("--root", default=None, metavar="PATH", help="Folder that bounds all reads")
    add.add_argument("--scope", choices=["user", "project"], default=None, help="Who may use it")
    add.add_argument(
        "--lane",
        choices=["server", "client"],
        default=None,
        help="Who fetches (default: the server where the site allows it)",
    )
    add.add_argument("--username", default=None, help="User name on the source")
    add.add_argument(
        "--auth",
        choices=["password", "token", "none"],
        default=None,
        help="What the source asks for (default: password with --username, else none)",
    )
    where = add.add_mutually_exclusive_group()
    where.add_argument("--credential-file", metavar="FILE", help="Read the password or token here")
    where.add_argument(
        "--credential-stdin", action="store_true", help="Read the password or token from stdin"
    )
    _json_flag(add)


def _register_import(commands: _SubParsersAction[ArgumentParser]) -> None:
    imp = commands.add_parser(
        "import", help="Ask the server to copy files of a source into your bucket"
    )
    imp.add_argument("source", help="Source name or id")
    imp.add_argument("paths", nargs="+", metavar="PATH", help="File, as tree lists it")
    imp.add_argument("--bucket", default=None, help="A bucket you own (default: R4_SOURCES_BUCKET)")
    imp.add_argument("--prefix", default="", help="Key prefix (default: intake/<kind>/<name>)")
    imp.add_argument("--batch", "--batch-id", dest="batch", metavar="BATCH_ID", help="Input batch")
    imp.add_argument("--follow", "-f", action="store_true", help="Wait and report every file")
    _json_flag(imp)


# -- the credential ----------------------------------------------------------------


def _auth_kind(args: Namespace) -> str:
    """``password``, ``token`` or ``none``; refuses flags that disagree."""
    auth = str(args.auth or ("password" if args.username else "none"))
    if auth == "none":
        if any((args.credential_file, args.credential_stdin, args.username)):
            raise _Refused("a credential needs --username USER, or --auth token")
        return auth
    if auth == "password" and not args.username:
        raise _Refused("a password needs --username USER")
    if args.lane == "client":
        raise _Refused(
            "a client-lane source holds no credential: it stays on this machine, "
            "and `r4 sources pull` reads it from the environment or the OS keyring"
        )
    return auth


def _read_secret(args: Namespace, label: str) -> str:
    """The secret from the named file, stdin or a prompt without echo."""
    try:
        if args.credential_file:
            text = Path(args.credential_file).expanduser().read_text(encoding="utf-8")
        elif args.credential_stdin:
            text = sys.stdin.read()
        else:
            text = _prompt_secret(label)
    except (EOFError, OSError, UnicodeDecodeError) as exc:
        raise _Refused(f"could not read the {label}: {type(exc).__name__}") from None
    secret = text.rstrip("\r\n")
    if not secret:
        raise _Refused(f"no {label} was given; nothing was sent")
    return secret


def _prompt_secret(label: str) -> str:
    import getpass

    if not sys.stdin.isatty():  # getpass would fall back to an echoing read
        raise _Refused(
            f"no terminal to ask for the {label}; use --credential-stdin or --credential-file"
        )
    return getpass.getpass(f"{label.capitalize()} for the source (not shown): ")


def _credential(args: Namespace, gateway_url: str) -> dict[str, str] | None:
    from .source import _is_credentialed_http_unsafe

    auth = _auth_kind(args)
    if auth == "none":
        return None
    if _is_credentialed_http_unsafe(gateway_url):
        raise _Refused("refusing to send a credential to the platform over plain http://")
    credential = {auth: _read_secret(args, auth)}
    if args.username:
        credential["username"] = args.username
    return credential


def _redactor(credential: dict[str, str] | None) -> Callable[[Any], str]:
    """Text without the secret, should a server ever repeat it."""
    from .sources_pull import _safe_error

    held = credential or {}
    secret = held.get("password") or held.get("token")
    return lambda text: _safe_error(text, secret)


# -- the verbs ---------------------------------------------------------------------


def _print_json(data: Any) -> int:
    print(json.dumps(data, indent=2, default=str))
    return 0


def _source_line(row: dict[str, Any]) -> str:
    credential = "credential stored" if row.get("has_credential") else "no credential"
    where = f"{row.get('base_url')} {row.get('root_path')}"
    fields = [row.get(key) for key in ("id", "name", "kind", "scope", "lane")]
    return "\t".join(clean(field) for field in [*fields, where, credential])


def _print_source(source: dict[str, Any]) -> None:
    """Print source metadata and credential presence, never its credential."""
    print(_source_line(source))


def _add(args: Namespace, client: Any) -> int:
    from .sources_pull import _validate_webdav_url

    _validate_webdav_url(args.url)  # never send a URL that carries a password
    credential = _credential(args, client.config.gateway_url or "")
    fields = {
        "name": args.name,
        "kind": args.kind,
        "base_url": args.url,
        "root_path": args.root,
        "scope": args.scope,
        # Only the server lane holds a credential: naming it makes a site that
        # refuses the host say so, not that a client source takes no credential.
        "lane": args.lane or ("server" if credential else None),
    }
    try:
        source = ExternalSourcesClient(client).create(fields, credential)
    except R4Error as exc:
        _report(exc, _pull_command(args.url, args.root), _redactor(credential))
        return 1
    if args.as_json:
        return _print_json(source)
    print(f"Connected: {_source_line(source)}")
    if source.get("lane") == "client":
        print(f"This machine fetches from it: {_pull_of(source)}")
    return 0


def _ls(args: Namespace, client: Any) -> int:
    rows = ExternalSourcesClient(client).list_sources()
    if args.as_json:
        return _print_json(rows)
    for row in rows:
        print(_source_line(row))
    if not rows:
        print("No sources. Connect one with `r4 sources add NAME URL`.")
    return 0


def _show(args: Namespace, client: Any) -> int:
    source = ExternalSourcesClient(client).get(args.source)
    if args.as_json:
        return _print_json(source)
    _print_source(source)
    return 0


def _find(sources: ExternalSourcesClient, wanted: str) -> dict[str, Any]:
    """The source with this id or name."""
    if SOURCE_ID_RE.fullmatch(wanted):
        return sources.get(wanted)
    found = [row for row in sources.list_sources() if row.get("name") == wanted]
    if not found:
        raise _Refused(f"no source is named {wanted!r} (see `r4 sources ls`)")
    if len(found) > 1:
        ids = ", ".join(f"{row.get('id')} ({row.get('scope')})" for row in found)
        raise _Refused(f"{wanted!r} names more than one source; use an id: {ids}")
    return found[0]


def _tree(args: Namespace, client: Any) -> int:
    sources = ExternalSourcesClient(client)
    source = _find(sources, args.source)
    try:
        entries = sources.tree(source["id"], args.path)
    except R4Error as exc:
        _report(exc, _pull_of(source))
        return 1
    if args.as_json:
        return _print_json(entries)
    for entry in entries:
        size = "" if entry.get("size") is None else str(entry["size"])
        print(f"{'dir' if entry.get('is_dir') else 'file'}\t{size}\t{clean(entry.get('path'))}")
    return 0


def _import(args: Namespace, client: Any) -> int:
    bucket = args.bucket or os.environ.get("R4_SOURCES_BUCKET")
    if not bucket:  # the server imports only into a bucket the caller owns
        raise _Refused("name one of your buckets with --bucket (see `r4 bucket list`)")
    sources = ExternalSourcesClient(client)
    source = _find(sources, args.source)
    try:
        answer = sources.import_files(
            source["id"], args.paths, bucket, prefix=args.prefix, batch_id=args.batch
        )
    except R4Error as exc:
        _report(exc, _pull_of(source))
        return 1
    job_id = answer["job_id"]
    if args.as_json:
        _print_json(answer)
    else:
        print(f"Queued {answer.get('files')} file(s) for {bucket}")
        print(f"job: {job_id}")
    if args.follow:
        return follow_import(client, job_id)
    if not args.as_json:
        print(f"Follow it with: r4 job describe {job_id}")
    return 0


def _rm(args: Namespace, client: Any) -> int:
    sources = ExternalSourcesClient(client)
    source = _find(sources, args.source)
    if not args.yes and not _confirmed(source):
        print("Nothing was changed.")
        return 1
    sources.delete(source["id"])
    print(f"Disconnected {clean(source.get('name'))} ({source['id']}); its credential is erased")
    return 0


def _confirmed(source: dict[str, Any]) -> bool:
    if not sys.stdin.isatty():
        raise _Refused("no terminal to ask on; pass --yes to disconnect the source")
    prompt = f"Disconnect {clean(source.get('name'))} ({source['id']})? [y/N] "
    return input(prompt).strip().lower() in ("y", "yes")


# -- following an import -------------------------------------------------------------


def _child_jobs(client: Any, job_id: str) -> tuple[Any, dict[str, Any]]:
    """The parent job, and its children by id (one job is one file)."""
    parent = client.jobs.get(job_id)
    wanted = set(parent.fan_out_child_job_ids)
    found: dict[str, Any] = {}
    offset = 0
    while len(found) < len(wanted):
        page = client.jobs.list(job_type="source_import", limit=_JOB_PAGE, offset=offset)
        found.update({job.job_id: job for job in page if job.job_id in wanted})
        if len(page) < _JOB_PAGE:
            break
        offset += _JOB_PAGE
    return parent, found


def _still_open(parent: Any, children: dict[str, Any]) -> bool:
    """The parent reads ``failed`` at its first failed file, while others
    still run, so the files decide."""
    if len(children) < len(parent.fan_out_child_job_ids) or not children:
        return parent.status not in _ENDED
    return any(job.status not in _ENDED for job in children.values())


def follow_import(client: Any, job_id: str) -> int:
    """Report the import on stderr until every file ended.

    0 when all landed, 130 when interrupted, else 1.
    """
    try:
        return _follow(client, job_id)
    except KeyboardInterrupt:
        print(f"\nStopped following; the import goes on as {job_id}", file=sys.stderr)
        return 130


def _follow(client: Any, job_id: str) -> int:
    from ..companion.job_watch import JobWatch

    watch = JobWatch(client)
    shown = ""
    failures = 0
    while True:
        try:
            parent, children = _child_jobs(client, job_id)
        except R4Error as exc:
            failures += 1
            if failures > _MAX_READ_FAILURES:
                print(
                    f"Error: {clean(exc)}\nStopped following; the import goes on as {job_id} "
                    f"and its result is unknown. See: r4 job describe {job_id}",
                    file=sys.stderr,
                )
                return 1
            line = f"The import's status could not be read: {clean(exc)}"
        else:
            failures = 0
            line = _tally(parent, children)
        if line != shown:
            print(line, file=sys.stderr)
            shown = line
        if not failures and not _still_open(parent, children):
            return _report_files(client, parent, children)
        watch.wait_any({job_id}, _FOLLOW_TICK_SEC)


def _tally(parent: Any, children: dict[str, Any]) -> str:
    counts = Counter(job.status for job in children.values())
    parts = [f"{count} {status}" for status, count in sorted(counts.items())]
    return f"{len(parent.fan_out_child_job_ids)} file(s): {', '.join(parts) or parent.status}"


def _report_files(client: Any, parent: Any, children: dict[str, Any]) -> int:
    missed = [job for job in children.values() if job.status not in _IMPORTED]
    for index, job in enumerate(missed):
        reason = _exit_reason(client, job.job_id) if index < _MAX_REASONS else ""
        path = clean((job.spec or {}).get("path"))
        print(f"{job.status}\t{path}\t{job.job_id}\t{clean(reason)}", file=sys.stderr)
    landed = parent.status in _IMPORTED or _all_listed(parent, children)
    if missed:
        print("Import the files that did not land again to retry them.", file=sys.stderr)
        return 1
    return 0 if landed else 1


def _all_listed(parent: Any, children: dict[str, Any]) -> bool:
    """Whether the job list held every file of the import; names the others."""
    wanted = parent.fan_out_child_job_ids
    for child_id in wanted:
        if child_id not in children:
            print(f"unknown\t\t{child_id}\tnot in the job list", file=sys.stderr)
    return bool(wanted) and len(children) == len(set(wanted))


def _exit_reason(client: Any, job_id: str) -> str:
    try:
        attempts = client.jobs.get(job_id).attempts
    except R4Error:  # the reason is extra; the file's status is already known
        return ""
    return str(attempts[-1].exit_reason or "") if attempts else ""


# -- refusals ------------------------------------------------------------------------


def _pull_command(url: str, root: str | None, source_id: str = "") -> str:
    command = ["r4", "sources", "pull", url, root or "/"]
    return shlex.join([*command, "--source-id", source_id] if source_id else command)


def _pull_of(source: dict[str, Any]) -> str:
    return clean(_pull_command(str(source["base_url"]), source.get("root_path"), str(source["id"])))


def _problems(exc: R4Error) -> list[str]:
    """The fields a refused create names (the server never sends their values)."""
    try:
        details = json.loads(exc.details.get("response_body") or "{}").get("details") or {}
        rows = details.get("problems") or []
        return [f"{'.'.join(row['loc'])}: {row.get('msg') or row['type']}" for row in rows]
    except (AttributeError, KeyError, TypeError, ValueError):
        return []


def _report(exc: R4Error, pull: str = "", safe: Callable[[Any], str] = str) -> None:
    """The server's own message, its code, and the client lane where it helps."""
    code = str(exc.details.get("code") or "")
    lines = [f"Error: {safe(exc)}", *(f"  {safe(line)}" for line in _problems(exc))]
    if code:
        lines.append(f"code : {code}")
    if pull and code in CLIENT_LANE_CODES:
        lines.append(f"This machine can fetch the files itself: {pull}")
    print("\n".join(clean(line) for line in lines), file=sys.stderr)


_VERBS: dict[str, Callable[[Namespace, Any], int]] = {
    "add": _add,
    "ls": _ls,
    "show": _show,
    "tree": _tree,
    "import": _import,
    "rm": _rm,
}


def handle_server_verb(args: Namespace) -> int:
    """Run one verb of this module."""
    from ..client import Client

    try:
        return _VERBS[args.sources_command](args, Client())
    except R4Error as exc:
        _report(exc)
    except (_Refused, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
    return 1
