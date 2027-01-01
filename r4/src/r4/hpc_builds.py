"""A signed native build (ADR-141 D-6, D-7 and the amendment of 2026-12-30; gate v6).

``r4 hpc build <workflow>[@version] --site S --partition P --system cmake|make``
compiles the source tree of a registered workflow version on a compute node,
under the person's own HPC account. The person signs one build message; their
gate verifies the signature and writes the job script from its own template.

The flow is plan → proposal → verify → card → sign → commit:

- UMRS plans the build (it refuses what the site cannot run) and proposes the
  build message for that plan;
- r4 reads the export of the version itself (in memory, as for a signed run)
  and hashes every file; it compares every field of the proposed message with
  what the person typed, with r4's own records of the site and with that
  recomputed file list, and checks the message with the gate's own
  ``validate_build``;
- a difference refuses with a fixed sentence that names the field's key only:
  no served value is quoted;
- the card shows what is signed, then a fixed paragraph; every string on it
  fits one of r4's own patterns before it reaches the terminal;
- r4 signs the exact bytes under ``umrs-build-v1@<domain>`` and keeps the
  build id, so the witness can tell a build this r4 signed from another.

What r4 cannot recompute, and says so on the card: ``source_sha256`` (the
server's digest of the registered tree, which also covers files an export
leaves out) and ``record_digest`` are compared with the plan the server
signed, not derived. Who registered the version, when, and the date of the
site's record are not signed at all: the card labels them.

A person at a terminal only: refused in the assistant's shell and without a
terminal, with no ``--yes``; the client refuses the commit where an agent acts.
"""

from __future__ import annotations

import base64
import binascii
import fnmatch
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator, Optional

from r4_contracts import hpc_gate

from .hpc_intents import (
    EXPORT_MAX_BYTES,
    ISSUED_SKEW_S,
    ExportTree,
    IntentRefused,
    _canon,
    _local_time,
    _size,
    duration,
    read_export,
    record_signed_build,
    shown,
)
from .hpc_signing import (
    HpcSigningError,
    check_domain,
    read_site_record,
    sign,
    unambiguous_site_signer,
)

#: Files of a source tree that a build system runs as its program.
BUILD_PROGRAM_PATTERNS = ("CMakeLists.txt", "*.cmake", "Makefile*", "*.mk", "configure*")
COMPILER_KEYS = ("c", "cxx", "fortran")
FLAG_KEYS = ("c", "cxx", "fortran", "ld")

#: The one sentence of a refusal: the key of the field, never its value.
DIFFERS = "{key}: the proposed build is not what you asked for or what r4 computed itself"
UNFIT = "{key}: the proposed value does not fit r4's own pattern for this field"
UNKNOWN = "unknown"
NOT_SIGNED = "as the site states; not signed"

#: ADR-112 D-10 for a build: the claim, what is pinned, and what is not.
CARD_TEXT = (
    "UMRS stores nothing that can act as you without your signature. Signing "
    "approves this one build as shown: the source tree is pinned by digest, and "
    "the modules, compilers, flags and steps are exactly those listed. The build "
    "files listed above are programs. r4 checked that they are the registered "
    "version, not who wrote them or what they do. They run under your account on "
    "a compute node, inside a namespace where your home directory (your gate and "
    "your keys) is absent, the source is read-only and there is no network. If "
    "the node cannot make that namespace, nothing of the build runs. Staged files "
    "have no executable bits and no links. The log and the built files go to the "
    "project's storage, where project members and UMRS operators can read them. "
    "The same team publishes r4 and the gate."
)

# r4's own patterns for what the card prints (the gate's are checked first by
# ``validate_build``; these are r4's, so a looser gate cannot widen the card).
_HEX64_RE = re.compile(r"[0-9a-f]{64}")
_NAME_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}")
_SITE_RE = re.compile(r"[a-z0-9-]{1,40}")
_WHO_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._@+-]{0,127}")
_RUN_ID_RE = re.compile(r"wf-[0-9a-f]{12}")
_BUCKET_RE = re.compile(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]")
_MEM_RE = re.compile(r"(?:[1-9][0-9]{0,8}[KMGT]?)?")
_PLAIN_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9 ._@+:/-]{0,127}")
_WORD_RE = re.compile(r"[A-Za-z0-9_+=:,.@%~/-]{0,255}")
_PATH_RE = re.compile(r"[A-Za-z0-9._+@%,=~/-]{1,1024}")
_WHEN_RE = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})?"
)
_JOB_ID_RE = re.compile(r"[A-Za-z0-9_.:-]{1,128}")

_TOP_PATTERNS = (
    ("site", _SITE_RE),
    ("principal", _WHO_RE),
    ("login", _NAME_RE),
    ("account", _NAME_RE),
    ("project", _PLAIN_RE),
    ("workflow", _PLAIN_RE),
    ("version", _PLAIN_RE),
    ("run_id", _RUN_ID_RE),
    ("output_bucket", _BUCKET_RE),
)


def fits(value: Any, pattern: re.Pattern[str]) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def rebuilt(value: Any, pattern: re.Pattern[str]) -> str:
    """A served string for the card: itself when it fits *pattern*, else
    ``unknown`` (never the text as served)."""
    return str(value) if fits(value, pattern) else UNKNOWN


# ── the request ─────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class BuildRequest:
    """What the person typed on the command line."""

    workflow: str
    version: Optional[str]
    site: str
    project: str
    partition: str
    system: str
    source_dir: str = "."
    modules: tuple[str, ...] = ()
    compilers: dict[str, str] = field(default_factory=dict)
    flags: dict[str, tuple[str, ...]] = field(default_factory=dict)
    defines: tuple[tuple[str, str], ...] = ()
    targets: tuple[str, ...] = ()
    install: bool = True
    cpus: Optional[int] = None
    mem: Optional[str] = None
    time: Optional[int] = None


def parse_define(text: str) -> tuple[str, str]:
    """``NAME=VALUE`` → ``(NAME, VALUE)``; the gate checks both."""
    name, sep, value = text.partition("=")
    if not sep or not name:
        raise HpcSigningError(f"--define: {shown(text)!r} is not NAME=VALUE")
    return name, value


def request_problems(request: BuildRequest) -> list[str]:
    """What r4 refuses before it asks the site anything."""
    names = [name for name, _value in request.defines]
    problems = [
        f"--define: {shown(n)} is given twice" for n in sorted(set(names)) if names.count(n) > 1
    ]
    if not request.project:
        problems.append("a build needs a project: pass --project")
    return problems


def expected_build(request: BuildRequest) -> dict[str, Any]:
    """The ``build`` object of the message, from what the person typed: every
    key, nothing reordered but the defines (the gate wants them by name)."""
    return {
        "system": request.system,
        "source_dir": request.source_dir,
        "modules": list(request.modules),
        "compilers": {key: request.compilers.get(key, "") for key in COMPILER_KEYS},
        "flags": {key: list(request.flags.get(key, ())) for key in FLAG_KEYS},
        "defines": [{"name": n, "value": v} for n, v in sorted(request.defines)],
        "targets": list(request.targets),
        "install": bool(request.install),
    }


def typed_resources(request: BuildRequest) -> dict[str, Any]:
    """The resources the person named; the site proposes the others."""
    typed = {"cpus": request.cpus, "mem": request.mem, "time": request.time}
    named = {key: value for key, value in typed.items() if value is not None}
    return {"partition": request.partition, **named}


def plan_body(request: BuildRequest) -> dict[str, Any]:
    """``POST /umrs/workflows/{name}/build/plan``."""
    body: dict[str, Any] = {
        "project_id": request.project,
        "build": expected_build(request),
        "resources": typed_resources(request),
    }
    if request.version:
        body["version"] = request.version
    return body


# ── the plan and the proposal ───────────────────────────────────────────────


@dataclass(frozen=True)
class Plan:
    """A build plan: what goes back unchanged, and what r4 compares with."""

    signed: dict[str, Any]
    digest: str
    version: str
    source_sha256: str
    record_digest: str
    measured_at: str


def _hex(value: Any) -> str:
    return str(value) if fits(value, _HEX64_RE) else ""


def parse_plan(answer: Any) -> Plan:
    """The plan answer; refused unless it carries a signed dict and a digest."""
    answer = answer if isinstance(answer, dict) else {}
    signed, digest = answer.get("signed"), _hex(answer.get("digest"))
    if not isinstance(signed, dict) or not digest:
        raise IntentRefused(["the build plan carries no signed plan and digest"])
    return Plan(
        signed=signed,
        digest=digest,
        version=str(signed.get("version") or ""),
        source_sha256=_hex(signed.get("source_sha256")),
        record_digest=_hex(signed.get("record_digest")),
        measured_at=rebuilt(answer.get("record_measured_at"), _WHEN_RE),
    )


@dataclass(frozen=True)
class Proposal:
    """A proposed build message: the exact bytes to sign, parsed and checked
    by the gate's own ``validate_build``."""

    payload: bytes
    body: dict[str, Any]
    build_id: str
    registered_by: str = UNKNOWN
    registered_at: str = UNKNOWN


def _proposal_bytes(answer: dict[str, Any]) -> bytes:
    raw = answer.get("build_b64")
    try:
        payload = base64.b64decode(raw, validate=True) if isinstance(raw, str) else b""
    except (binascii.Error, ValueError):
        payload = b""
    if not payload or len(payload) > hpc_gate.INTENT_MAX_BYTES:
        raise IntentRefused(["build_b64: the proposal carries no build message r4 can read"])
    return payload


def _validated(payload: bytes) -> dict[str, Any]:
    """The message once the gate's own parser and schema accept it. The
    gate's text can quote a value, so only the fact is passed on."""
    try:
        body = hpc_gate.parse_strict(payload)
        hpc_gate.validate_build(body)
    except (ValueError, TypeError, KeyError, hpc_gate.GateError) as exc:
        raise IntentRefused(
            ["build_b64: the proposed build is not a valid build message (validate_build)"]
        ) from exc
    return dict(body)


def parse_proposal(answer: Any) -> Proposal:
    answer = answer if isinstance(answer, dict) else {}
    payload = _proposal_bytes(answer)
    body = _validated(payload)
    build_id = hpc_gate.intent_id(payload)
    if answer.get("build_id") not in (None, build_id):
        raise IntentRefused(["build_id: the proposal's build_id is not the sha256 of its bytes"])
    return Proposal(
        payload=payload,
        body=body,
        build_id=build_id,
        registered_by=rebuilt(answer.get("registered_by"), _WHO_RE),
        registered_at=rebuilt(answer.get("registered_at"), _WHEN_RE),
    )


# ── r4's own patterns over the message (before anything is printed) ─────────


def _strings(value: Any) -> Iterator[Any]:
    """Every leaf of a JSON value that is not a bool or an int."""
    if isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)
    elif not isinstance(value, (bool, int)):
        yield value


def _file_fits(entry: Any) -> bool:
    if not isinstance(entry, dict):
        return False
    size = entry.get("size")
    return (
        fits(entry.get("path"), _PATH_RE)
        and fits(entry.get("sha256"), _HEX64_RE)
        and type(size) is int
        and size >= 0
    )


def _words(value: Any) -> bool:
    return all(fits(item, _WORD_RE) for item in _strings(value))


def _nested_fits(body: dict[str, Any]) -> list[tuple[str, bool]]:
    resources = body["resources"]
    return [
        ("resources.partition", fits(resources["partition"], _NAME_RE)),
        ("resources.mem", fits(resources["mem"], _MEM_RE)),
        ("src_manifest", all(_file_fits(entry) for entry in body["src_manifest"]["files"])),
        *((f"build.{key}", _words(value)) for key, value in body["build"].items()),
    ]


def _unfit_keys(body: dict[str, Any]) -> list[str]:
    keys = [key for key, pattern in _TOP_PATTERNS if not fits(body[key], pattern)]
    return keys + [key for key, ok in _nested_fits(body) if not ok]


def pattern_problems(body: dict[str, Any]) -> list[str]:
    """Every string of the message the card prints, against r4's own
    patterns: hostile text is refused by key, never shown."""
    return [UNFIT.format(key=key) for key in _unfit_keys(body)]


# ── comparison: the message against the request and r4's own values ─────────


@dataclass(frozen=True)
class Expectations:
    """What r4 knows itself, independently of the proposal."""

    venue: str
    principal: str
    login: str
    account: str
    project: str
    profile_sha256: Any
    queue_seconds: Optional[int]
    now: float


def gather_expectations(client: Any, request: BuildRequest, now: float) -> Expectations:
    """The person's own account view, ``site_me`` and what r4 recorded at
    ``r4 hpc add`` / ``verify`` / ``profile`` (the grant's own gathering)."""
    from .hpc_grants import GrantRequest, gather_context
    from .hpc_site_profile import queue_seconds

    # The gathering reads the site and the project only; a build has no budget.
    who = GrantRequest(request.site, request.project, (), max_jobs=0, max_gpu_hours=0, days=0)
    ctx = gather_context(client, who)
    return Expectations(
        venue=ctx.venue,
        principal=ctx.principal,
        login=ctx.login,
        account=ctx.account,
        project=ctx.project,
        profile_sha256=read_site_record(request.site).get("site_profile_sha256"),
        queue_seconds=queue_seconds(request.site),
        now=now,
    )


def _identity_pairs(
    body: dict[str, Any], request: BuildRequest, plan: Plan, exp: Expectations
) -> list[tuple[str, Any, Any]]:
    return [
        ("site", body["site"], exp.venue),
        ("principal", body["principal"], exp.principal),
        ("login", body["login"], exp.login),
        ("account", body["account"], exp.account),
        ("project", body["project"], exp.project),
        ("workflow", body["workflow"], request.workflow),
        ("version", body["version"], request.version or plan.version),
        ("source_sha256", body["source_sha256"], plan.source_sha256),
        ("site_profile_sha256", body["site_profile_sha256"], exp.profile_sha256),
        ("record_digest", body["record_digest"], plan.record_digest),
        ("plan_digest", body["plan_digest"], plan.digest),
    ]


def _typed_pairs(body: dict[str, Any], request: BuildRequest) -> list[tuple[str, Any, Any]]:
    build, resources = expected_build(request), typed_resources(request)
    pairs = [(f"build.{key}", body["build"].get(key), build[key]) for key in build]
    return pairs + [
        (f"resources.{key}", body["resources"].get(key), resources[key]) for key in resources
    ]


def field_problems(
    body: dict[str, Any], request: BuildRequest, plan: Plan, tree: ExportTree, exp: Expectations
) -> list[str]:
    """One fixed sentence per differing field, naming its key only."""
    pairs = _identity_pairs(body, request, plan, exp) + _typed_pairs(body, request)
    pairs.append(("src_manifest", body["src_manifest"], {"files": tree.files}))
    return [DIFFERS.format(key=key) for key, got, want in pairs if _canon(got) != _canon(want)]


def time_problems(body: dict[str, Any], exp: Expectations) -> list[str]:
    """``issued`` against r4's clock, the expiry and the ``max_run_seconds``
    bound (the build's time plus one queue time of the installed profile)."""
    issued, expires = body["issued"], body["expires"]
    keys = []
    if abs(issued - exp.now) > ISSUED_SKEW_S:
        keys.append("issued")
    if expires <= exp.now or not 0 < expires - issued <= hpc_gate.INTENT_MAX_WINDOW:
        keys.append("expires")
    queue = exp.queue_seconds
    if queue is None or body["max_run_seconds"] > max(60, body["resources"]["time"] + queue):
        keys.append("max_run_seconds")
    return [DIFFERS.format(key=key) for key in keys]


def all_problems(
    proposal: Proposal, request: BuildRequest, plan: Plan, tree: ExportTree, exp: Expectations
) -> list[str]:
    body = proposal.body
    return (
        pattern_problems(body)
        + field_problems(body, request, plan, tree, exp)
        + time_problems(body, exp)
    )


# ── the card ────────────────────────────────────────────────────────────────


def is_build_program(path: str) -> bool:
    """Whether the file's name is one a build system runs."""
    name = path.rpartition("/")[2]
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in BUILD_PROGRAM_PATTERNS)


def _program_lines(files: list[dict[str, Any]]) -> list[str]:
    rows = [
        f"    {entry['path']}   {_size(entry['size'])}   sha256 {entry['sha256']}"
        for entry in files
        if is_build_program(entry["path"])
    ]
    head = "  build files in the source (programs the build runs):"
    return [head, *(rows or ["    none by name: the build system may still run other files"])]


def _listed(values: list[str], none: str = "none") -> str:
    return ", ".join(values) if values else none


def _spec_lines(spec: dict[str, Any]) -> list[str]:
    compilers = [f"{key} {spec['compilers'][key] or 'not named'}" for key in COMPILER_KEYS]
    flags = [f"{key}: {_listed(spec['flags'][key])}" for key in FLAG_KEYS]
    defines = [f"{d['name']}={d['value']}" for d in spec["defines"]]
    return [
        f"  system      {spec['system']}   source dir {spec['source_dir']}   "
        f"install {'yes' if spec['install'] else 'no'}",
        f"  modules     {_listed(spec['modules'])} (loaded in this order)",
        f"  compilers   {', '.join(compilers)}",
        f"  flags       {'   '.join(flags)}",
        f"  defines     {_listed(defines)}",
        f"  targets     {_listed(spec['targets'], 'the default target')}",
    ]


def _head_lines(proposal: Proposal) -> list[str]:
    body = proposal.body
    count = len(body["src_manifest"]["files"])
    return [
        "You are asked to sign one build:",
        f"  site        {body['site']}   login {body['login']}   account {body['account']}",
        f"  project     {body['project']}",
        f"  workflow    {body['workflow']}@{body['version']}",
        f"  source      sha256 {body['source_sha256']} (the site's digest of the registered "
        f"version), {count} files r4 read and hashed itself",
        f"  registered  by {proposal.registered_by} at {proposal.registered_at} ({NOT_SIGNED})",
        f"  build       {proposal.build_id}   run {body['run_id']}   "
        f"output bucket {body['output_bucket']}",
    ]


def _tail_lines(body: dict[str, Any], plan: Plan) -> list[str]:
    resources = body["resources"]
    return [
        f"  resources   partition {resources['partition']}, cpus {resources['cpus']}, "
        f"mem {resources['mem'] or 'site default'}, time {duration(resources['time'])}",
        f"  plan        {body['plan_digest']}",
        f"  record      {body['record_digest']} measured {plan.measured_at} "
        f"(the date is {NOT_SIGNED})",
        f"  expires     {_local_time(body['expires'])} (the build must be submitted before then)",
    ]


def card_lines(proposal: Proposal, plan: Plan) -> list[str]:
    """The lines of the card above its fixed paragraph: the first is the
    question, each of the others one signed fact. A sweep's card is made of
    the same lines (:mod:`r4.hpc_sweeps`)."""
    body = proposal.body
    return (
        _head_lines(proposal)
        + _program_lines(body["src_manifest"]["files"])
        + _spec_lines(body["build"])
        + _tail_lines(body, plan)
    )


def render_card(proposal: Proposal, plan: Plan) -> str:
    """Everything signed that a person can judge, then the fixed paragraph.
    Call it only for a proposal :func:`all_problems` found nothing in."""
    lines = card_lines(proposal, plan)
    return "\n".join(shown(line, 1 << 20) for line in lines) + "\n\n" + CARD_TEXT


# ── signing and the commit ──────────────────────────────────────────────────


def sign_build(proposal: Proposal, *, site: str, domain: str) -> str:
    """Sign the exact payload with the key the site's gate trusts, under
    ``umrs-build-v1@<domain>``, and keep the build id (the witness)."""
    try:
        namespace = hpc_gate.namespace("build", check_domain(domain))
    except ValueError as exc:
        raise IntentRefused([f"the signing domain: {exc}"]) from exc
    _, key = unambiguous_site_signer(site)
    signature = sign(proposal.payload, namespace, key)
    record_signed_build(proposal.build_id, site)
    return signature


def commit_body(plan: Plan, proposal: Proposal, signature: str) -> dict[str, Any]:
    """``POST /umrs/workflows/{name}/build/commit``: the plan unchanged and
    the exact bytes that were signed."""
    return {
        "signed": plan.signed,
        "digest": plan.digest,
        "build": base64.b64encode(proposal.payload).decode("ascii"),
        "signature": signature,
    }


def prepare(client: Any, request: BuildRequest, now: float) -> tuple[Plan, Proposal]:
    """Plan, propose, read the export, compare; refuse by key."""
    problems = request_problems(request)
    if problems:
        raise IntentRefused(problems)
    exp = gather_expectations(client, request, now)
    plan = parse_plan(client.workflow_build_plan(request.workflow, plan_body(request)))
    asked = {"signed": plan.signed, "digest": plan.digest}
    proposal = parse_proposal(client.workflow_build_proposal(request.workflow, asked))
    data = client.workflows.export_bytes(
        request.workflow, version=proposal.body["version"], max_bytes=EXPORT_MAX_BYTES
    )
    problems = all_problems(proposal, request, plan, read_export(data), exp)
    if problems:
        raise IntentRefused(problems)
    return plan, proposal


def _recorded_domain(site: str) -> str:
    domain = read_site_record(site).get("domain")
    if not domain:
        raise HpcSigningError(f"r4 has no record of the gate at {site}: run `r4 hpc add {site}`.")
    return str(domain)


def run_build(
    client: Any,
    request: BuildRequest,
    *,
    confirm: Callable[[str], bool],
    out: Callable[[str], None] = print,
    clock: Callable[[], float] = time.time,
) -> dict[str, Any]:
    """The whole flow: refuse unless a person at a terminal (and no recorded
    fork), plan, propose, recompute, compare, show, confirm, sign, commit.
    There is no way to skip the question."""
    from .hpc_grants import _refuse_unless_person

    _refuse_unless_person("build", request.site)
    domain = _recorded_domain(request.site)
    plan, proposal = prepare(client, request, clock())
    out(render_card(proposal, plan))
    if not confirm("Sign this build with your signing key?"):
        raise HpcSigningError("not signed: declined.")
    signature = sign_build(proposal, site=request.site, domain=domain)
    answer = client.workflow_build_commit(request.workflow, commit_body(plan, proposal, signature))
    answer = answer if isinstance(answer, dict) else {}
    return {
        "build_id": proposal.build_id,
        "run_id": proposal.body["run_id"],
        "job_id": rebuilt(answer.get("job_id"), _JOB_ID_RE),
        "existing_build": answer.get("existing_build") is True,
    }


__all__ = [
    "BUILD_PROGRAM_PATTERNS",
    "CARD_TEXT",
    "BuildRequest",
    "Expectations",
    "Plan",
    "Proposal",
    "all_problems",
    "card_lines",
    "commit_body",
    "expected_build",
    "field_problems",
    "is_build_program",
    "parse_define",
    "parse_plan",
    "parse_proposal",
    "pattern_problems",
    "plan_body",
    "prepare",
    "render_card",
    "request_problems",
    "run_build",
    "sign_build",
    "time_problems",
]
