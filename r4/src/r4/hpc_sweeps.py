"""A toolchain sweep: several signed builds asked once (ADR-141 D-6, slice 5).

``r4 hpc sweep <workflow>[@version] --site S --partition P --system cmake|make
[the options of r4 hpc build] --variant LABEL:key=value;key=value ...`` builds
one registered workflow version 2 to 16 times, each time with another
toolchain. The gate knows nothing of a sweep: every member is an ordinary
build message that the person signs (:mod:`r4.hpc_builds`).

The flow is one plan → a proposal for each member → r4's own comparison of
every member → ONE card → ONE question → a signature for each member → one
commit:

- a variant is the base build with some toolchain keys replaced. r4 makes
  each member's :class:`~r4.hpc_builds.BuildRequest` itself and compares the
  proposed message with it by the build's own rules
  (:func:`r4.hpc_builds.all_problems`); a sweep adds no rule about a build;
- what a sweep adds, and r4 computes itself: the members are exactly the
  variants typed, in that order; everything but the toolchain is the same in
  every member; the sweep id is the hash of the member plan digests; the
  bound is builds × cpus × seconds;
- nothing is signed unless every member passed. A refusal names a variant by
  its position (counted from 0, as the site counts them) and its label, which
  is the person's own text, and never a served value;
- the card is made of the single build's card lines: a line every member
  shares is printed once, a line that differs is printed under its variant;
- if a signature fails, nothing is sent; r4 says how many were signed;
- the site may queue some members and not others: r4 names the labels that
  were not queued, and the command fails.

A person at a terminal only, as ``r4 hpc build``: there is no ``--yes``, and
the client refuses the commit where an agent acts.
"""

from __future__ import annotations

import dataclasses
import hashlib
import re
import time
from dataclasses import dataclass, field
from functools import partial
from typing import Any, Callable, Optional

from . import hpc_builds as hb
from .hpc_intents import EXPORT_MAX_BYTES, IntentRefused, _canon, read_export, shown
from .hpc_signing import HpcSigningError

MIN_VARIANTS = 2
MAX_VARIANTS = 16
#: ``(key of a variant, key of the message)`` for the compilers and the flags.
COMPILER_WORDS = (("cc", "c"), ("cxx", "cxx"), ("fc", "fortran"))
FLAG_WORDS = (("cflags", "c"), ("cxxflags", "cxx"), ("fflags", "fortran"), ("ldflags", "ld"))
VARIANT_KEYS = (
    "modules",
    *(word for word, _key in COMPILER_WORDS),
    *(word for word, _key in FLAG_WORDS),
    "define",
)
#: The keys of the build a variant replaces; the site takes each whole.
TOOLCHAIN_KEYS = ("modules", "compilers", "flags", "defines")
#: What every member of a sweep must share (beside the toolchain and what
#: belongs to one build: its ids, its nonce and its times).
SHARED_KEYS = (
    "site",
    "principal",
    "login",
    "account",
    "project",
    "workflow",
    "version",
    "source_sha256",
    "output_bucket",
    "site_profile_sha256",
    "record_digest",
    "src_manifest",
    "resources",
)
SHARED_BUILD_KEYS = ("system", "source_dir", "targets", "install")

_LABEL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,31}")
_SWEEP_ID_RE = re.compile(r"bsw-[0-9a-f]{24}")

#: The fixed sentences of a variant r4 refuses before any request. Each
#: names the variant's position only (counted from 0), never its text.
VARIANT_PROBLEMS = {
    "shape": "--variant {index}: not LABEL or LABEL:key=value;key=value",
    "label": (
        "--variant {index}: the label must be 1 to 32 letters, digits, '.', '_', '+' "
        "or '-', starting with a letter or a digit"
    ),
    "key": "--variant {index}: an unknown key; the keys are " + ", ".join(VARIANT_KEYS),
    "twice": "--variant {index}: a key other than define is given twice",
    "define": "--variant {index}: a define is not NAME=VALUE, or its name is given twice",
    "same_label": "--variant {index}: its label is the label of an earlier variant",
    "same_build": "--variant {index}: the same build as an earlier variant",
}
COUNT_PROBLEM = "a sweep takes 2 to 16 --variant options"
NO_SWEEP = "the sweep plan carries no signed sweep and digest"
MEMBERS_DIFFER = "members: the planned members are not the variants you typed, in your order"
SWEEP_DIFFERS = "{key}: the planned sweep is not what r4 computed itself"
NOT_SHARED = "{key}: this build differs from the first where every build of a sweep is the same"
STOPPED = (
    "signing stopped at variant {index} ({label}): {signed} of {total} builds were "
    "signed and none was sent, so nothing was started."
)
BOUND_TEXT = (
    "Bound: {builds} builds × {cpus} cpus × {seconds_each} seconds each = "
    "{cpu_seconds_total} CPU-seconds in total. Each build is charged to your allocation."
)
SIGNS_TEXT = "Confirming signs {count} build messages, one for each variant above."


# ── the variants, as typed ──────────────────────────────────────────────────


@dataclass(frozen=True)
class Variant:
    """One ``--variant``: a label and the toolchain keys it replaces. A key
    it does not name is the base build's."""

    label: str
    modules: Optional[tuple[str, ...]] = None
    compilers: dict[str, str] = field(default_factory=dict)
    flags: dict[str, tuple[str, ...]] = field(default_factory=dict)
    defines: Optional[tuple[tuple[str, str], ...]] = None


@dataclass(frozen=True)
class SweepRequest:
    """What the person typed: the base build and its variants."""

    base: hb.BuildRequest
    variants: tuple[Variant, ...]


class _Bad(Exception):
    """A variant r4 cannot read; the argument is a key of VARIANT_PROBLEMS."""


def _pairs(text: str) -> list[tuple[str, str]]:
    """``key=value;key=value`` → the pairs. A value ends at ``;`` only, so
    it may hold ``=`` and ``,``."""
    pairs = []
    for part in text.split(";") if text.strip() else []:
        key, sep, value = part.strip().partition("=")
        if not sep:
            raise _Bad("shape")
        if key.strip() not in VARIANT_KEYS:
            raise _Bad("key")
        pairs.append((key.strip(), value.strip()))
    return pairs


def _defines(pairs: list[tuple[str, str]]) -> Optional[tuple[tuple[str, str], ...]]:
    """Every ``define=NAME=VALUE`` of a variant; None when it names none."""
    texts = [value for key, value in pairs if key == "define"]
    try:
        defines = tuple(hb.parse_define(text) for text in texts)
    except HpcSigningError:
        raise _Bad("define") from None
    names = [name for name, _value in defines]
    if len(set(names)) != len(names):
        raise _Bad("define")
    return defines or None


def _modules(named: dict[str, str]) -> Optional[tuple[str, ...]]:
    if "modules" not in named:
        return None
    return tuple(name.strip() for name in named["modules"].split(",") if name.strip())


def _named_once(pairs: list[tuple[str, str]]) -> dict[str, str]:
    """``key → value``; only ``define`` may be written more than once."""
    once = [key for key, _value in pairs if key != "define"]
    if len(set(once)) != len(once):
        raise _Bad("twice")
    return dict(pairs)


def _variant(text: str) -> Variant:
    label, _colon, rest = text.partition(":")
    if not _LABEL_RE.fullmatch(label):
        # ``cflags=-O3`` with no label before it is a shape error, not a label.
        raise _Bad("shape" if "=" in label else "label")
    pairs = _pairs(rest)
    named = _named_once(pairs)
    return Variant(
        label=label,
        modules=_modules(named),
        compilers={key: named[word] for word, key in COMPILER_WORDS if word in named},
        flags={key: tuple(named[word].split()) for word, key in FLAG_WORDS if word in named},
        defines=_defines(pairs),
    )


def parse_variant(text: str, index: int) -> Variant:
    """One ``--variant`` text; refused with a fixed sentence that names its
    position (*index*, from 0) and never repeats the text."""
    try:
        return _variant(text)
    except _Bad as exc:
        raise IntentRefused([VARIANT_PROBLEMS[str(exc)].format(index=index)]) from None


def member_request(base: hb.BuildRequest, variant: Variant) -> hb.BuildRequest:
    """The build of one variant: the base with the named keys replaced (a
    module list, one compiler, one flag list, the defines), each whole."""
    changes: dict[str, Any] = {
        "compilers": {**base.compilers, **variant.compilers},
        "flags": {**base.flags, **variant.flags},
    }
    if variant.modules is not None:
        changes["modules"] = variant.modules
    if variant.defines is not None:
        changes["defines"] = variant.defines
    return dataclasses.replace(base, **changes)


def member_requests(request: SweepRequest) -> list[hb.BuildRequest]:
    return [member_request(request.base, variant) for variant in request.variants]


def _repeated(values: list[Any]) -> list[int]:
    """The positions of the values that an earlier one equals."""
    return [index for index, value in enumerate(values) if value in values[:index]]


def request_problems(request: SweepRequest) -> list[str]:
    """What r4 refuses before it asks the site anything."""
    if not MIN_VARIANTS <= len(request.variants) <= MAX_VARIANTS:
        return [COUNT_PROBLEM]
    labels = [variant.label for variant in request.variants]
    builds = [hb.expected_build(member) for member in member_requests(request)]
    return (
        hb.request_problems(request.base)
        + [VARIANT_PROBLEMS["same_label"].format(index=i) for i in _repeated(labels)]
        + [VARIANT_PROBLEMS["same_build"].format(index=i) for i in _repeated(builds)]
    )


def plan_body(request: SweepRequest) -> dict[str, Any]:
    """``POST /umrs/workflows/{name}/build/sweep/plan``: the base build's
    plan request, and for each variant its label and its four toolchain
    keys, every one whole."""
    variants = []
    for variant, member in zip(request.variants, member_requests(request), strict=True):
        build = hb.expected_build(member)
        variants.append({"label": variant.label, **{key: build[key] for key in TOOLCHAIN_KEYS}})
    return {**hb.plan_body(request.base), "variants": variants}


# ── the planned sweep ───────────────────────────────────────────────────────


@dataclass(frozen=True)
class SweepPlan:
    """A planned sweep: what goes back unchanged, r4's own id for it, each
    member's build plan, and the served bound (compared later, never shown)."""

    signed: dict[str, Any]
    digest: str
    sweep_id: str
    plans: tuple[hb.Plan, ...]
    served_bound: Any = None


def _where(index: int, label: str) -> str:
    return f" (variant {index}, {label})"


def _at(index: int, label: str, call: Callable[[], Any]) -> Any:
    """*call*'s answer; its refusal with the variant's position added."""
    try:
        return call()
    except IntentRefused as exc:
        where = _where(index, label)
        raise IntentRefused([problem + where for problem in exc.problems]) from exc


def sweep_id_for(digests: list[str]) -> str:
    """The id of a sweep, as r4 computes it: a hash of its member plan
    digests, sorted (the site's own rule; r4 does not take the id as served)."""
    joined = "\n".join(sorted(digests)).encode("ascii")
    return "bsw-" + hashlib.sha256(joined).hexdigest()[:24]


def _planned_members(answer: dict[str, Any], labels: list[str]) -> list[dict[str, Any]]:
    """The members of the answer when they are the typed variants in order."""
    members = answer.get("members")
    rows = members if isinstance(members, list) else []
    held = [row if isinstance(row, dict) else {} for row in rows]
    if [row.get("label") for row in held] != labels:
        raise IntentRefused([MEMBERS_DIFFER])
    return held


def _sweep_keys_differ(answer: dict[str, Any], labels: list[str], digests: list[str]) -> list[str]:
    """The keys of the planned sweep that are not what r4 computed."""
    signed, own = answer["sweep_signed"], sweep_id_for(digests)
    members = [{"label": a, "digest": b} for a, b in zip(labels, digests, strict=True)]
    pairs = [
        ("sweep_id", answer.get("sweep_id"), own),
        ("sweep_signed.sweep_id", signed.get("sweep_id"), own),
        ("sweep_signed.members", signed.get("members"), members),
    ]
    keys = [key for key, got, want in pairs if _canon(got) != _canon(want)]
    return keys + (["members"] if len(set(digests)) != len(digests) else [])


def parse_sweep_plan(answer: Any, labels: list[str]) -> SweepPlan:
    """The sweep plan answer; refused unless its members are the variants
    typed and its id and member list are what r4 computes from them."""
    answer = answer if isinstance(answer, dict) else {}
    signed, digest = answer.get("sweep_signed"), hb._hex(answer.get("sweep_digest"))
    if not isinstance(signed, dict) or not digest:
        raise IntentRefused([NO_SWEEP])
    members = _planned_members(answer, labels)
    plans = [
        _at(index, label, partial(hb.parse_plan, member))
        for index, (label, member) in enumerate(zip(labels, members, strict=True))
    ]
    digests = [plan.digest for plan in plans]
    keys = _sweep_keys_differ(answer, labels, digests)
    if keys:
        raise IntentRefused([SWEEP_DIFFERS.format(key=key) for key in keys])
    return SweepPlan(signed, digest, sweep_id_for(digests), tuple(plans), answer.get("bound"))


# ── r4's own comparison of the whole set ────────────────────────────────────


def _shared_view(body: dict[str, Any]) -> dict[str, Any]:
    build = {f"build.{key}": body["build"].get(key) for key in SHARED_BUILD_KEYS}
    return {**{key: body[key] for key in SHARED_KEYS}, **build}


def shared_problems(bodies: list[dict[str, Any]], labels: list[str]) -> list[str]:
    """One fixed sentence for each key in which a member differs from the
    first, though every build of a sweep must share it."""
    first = _shared_view(bodies[0])
    return [
        NOT_SHARED.format(key=key) + _where(index, labels[index])
        for index, body in enumerate(bodies)
        for key, value in _shared_view(body).items()
        if _canon(value) != _canon(first[key])
    ]


def own_bound(bodies: list[dict[str, Any]]) -> dict[str, int]:
    """The bound of the set from the build messages themselves: every member
    asks for the same resources (:func:`shared_problems`)."""
    cpus, seconds = int(bodies[0]["resources"]["cpus"]), int(bodies[0]["resources"]["time"])
    return {
        "builds": len(bodies),
        "cpus": cpus,
        "seconds_each": seconds,
        "cpu_seconds_total": len(bodies) * cpus * seconds,
    }


def bound_problems(plan: SweepPlan, bodies: list[dict[str, Any]]) -> list[str]:
    own = _canon(own_bound(bodies))
    pairs = [("bound", plan.served_bound), ("sweep_signed.bound", plan.signed.get("bound"))]
    return [SWEEP_DIFFERS.format(key=key) for key, got in pairs if _canon(got) != own]


def member_problems(
    proposals: list[hb.Proposal],
    request: SweepRequest,
    plan: SweepPlan,
    tree: Any,
    exp: hb.Expectations,
) -> list[str]:
    """The single build's whole comparison, for every member."""
    problems: list[str] = []
    members = zip(proposals, member_requests(request), plan.plans, strict=True)
    for index, (proposal, member, member_plan) in enumerate(members):
        where = _where(index, request.variants[index].label)
        found = hb.all_problems(proposal, member, member_plan, tree, exp)
        problems += [problem + where for problem in found]
    return problems


def all_problems(
    proposals: list[hb.Proposal],
    request: SweepRequest,
    plan: SweepPlan,
    tree: Any,
    exp: hb.Expectations,
) -> list[str]:
    bodies = [proposal.body for proposal in proposals]
    labels = [variant.label for variant in request.variants]
    return (
        member_problems(proposals, request, plan, tree, exp)
        + shared_problems(bodies, labels)
        + bound_problems(plan, bodies)
    )


# ── the card ────────────────────────────────────────────────────────────────


def _fact_lines(request: SweepRequest, plan: SweepPlan, proposals: list[hb.Proposal]) -> list[str]:
    """Each member's card lines (without the question), compared place by
    place: the shared ones once, then each variant's own."""
    pairs = zip(proposals, plan.plans, strict=True)
    cards = [hb.card_lines(proposal, member)[1:] for proposal, member in pairs]
    same = [len(set(row)) == 1 for row in zip(*cards, strict=True)]
    lines = ["The same in every build:"]
    lines += [line for line, shared in zip(cards[0], same, strict=True) if shared]
    for variant, card in zip(request.variants, cards, strict=True):
        lines.append(f"Variant {variant.label} (only what differs):")
        lines += [line for line, shared in zip(card, same, strict=True) if not shared]
    return lines


def render_card(request: SweepRequest, plan: SweepPlan, proposals: list[hb.Proposal]) -> str:
    """One card for the set, made of the single build's card lines: a line
    every member shares is printed once, a line that differs under its
    variant; then the bound, the build's fixed paragraph and what confirming
    signs. Call it only for a sweep :func:`all_problems` found nothing in."""
    count = len(proposals)
    lines = [f"You are asked to sign {count} builds, the variants of sweep {plan.sweep_id}."]
    lines += _fact_lines(request, plan, proposals)
    bound = BOUND_TEXT.format(**own_bound([proposal.body for proposal in proposals]))
    text = "\n".join(shown(line, 1 << 20) for line in [*lines, bound])
    return f"{text}\n\n{hb.CARD_TEXT}\n\n{SIGNS_TEXT.format(count=count)}"


# ── signing and the commit ──────────────────────────────────────────────────


def sign_all(
    proposals: list[hb.Proposal], labels: list[str], *, site: str, domain: str
) -> list[str]:
    """One signature for each member, by the build's own signing (each build
    id is kept for the witness as a single build's is). A failure stops: the
    caller sends nothing."""
    signatures: list[str] = []
    for index, proposal in enumerate(proposals):
        try:
            signatures.append(hb.sign_build(proposal, site=site, domain=domain))
        except HpcSigningError as exc:
            stopped = STOPPED.format(
                index=index, label=labels[index], signed=len(signatures), total=len(proposals)
            )
            raise HpcSigningError(f"{stopped} {exc}") from exc
    return signatures


def commit_body(
    plan: SweepPlan, proposals: list[hb.Proposal], signatures: list[str]
) -> dict[str, Any]:
    """``POST /umrs/workflows/{name}/build/sweep/commit``: the sweep
    unchanged and, for each member, what a build commit carries."""
    members = zip(plan.plans, proposals, signatures, strict=True)
    return {
        "sweep_signed": plan.signed,
        "sweep_digest": plan.digest,
        "members": [hb.commit_body(*member) for member in members],
    }


def _served_jobs(answer: dict[str, Any]) -> dict[str, Any]:
    """``label → job_id`` of the commit answer, for string labels only."""
    members = answer.get("members")
    rows = [row for row in (members if isinstance(members, list) else []) if isinstance(row, dict)]
    return {row["label"]: row.get("job_id") for row in rows if isinstance(row.get("label"), str)}


def commit_result(
    answer: Any, plan: SweepPlan, labels: list[str], proposals: list[hb.Proposal]
) -> dict[str, Any]:
    """What happened, in r4's own values: its own sweep id, labels and build
    ids; a job id fits r4's pattern or is ``unknown``; a member the site
    names as not queued, or gives no job for, has ``job_id`` None."""
    answer = answer if isinstance(answer, dict) else {}
    jobs, missing = _served_jobs(answer), answer.get("not_enqueued")
    missing = missing if isinstance(missing, list) else []
    members = []
    for label, proposal in zip(labels, proposals, strict=True):
        queued = jobs.get(label) is not None and label not in missing
        job = hb.rebuilt(jobs.get(label), hb._JOB_ID_RE) if queued else None
        members.append({"label": label, "build_id": proposal.build_id, "job_id": job})
    not_queued = [member["label"] for member in members if member["job_id"] is None]
    return {
        "sweep_id": plan.sweep_id,
        "existing_sweep": answer.get("existing_sweep") is True,
        "members": members,
        "not_queued": not_queued,
        "complete": answer.get("status") == "ok" and not not_queued,
    }


# ── the whole flow ──────────────────────────────────────────────────────────


def _proposals(client: Any, request: SweepRequest, plan: SweepPlan) -> list[hb.Proposal]:
    """The build message of every member, by the build's own proposal route
    and parser."""
    workflow = request.base.workflow
    proposals = []
    for index, member in enumerate(plan.plans):
        asked = {"signed": member.signed, "digest": member.digest}
        answer = client.workflow_build_proposal(workflow, asked)
        label = request.variants[index].label
        proposals.append(_at(index, label, partial(hb.parse_proposal, answer)))
    return proposals


def prepare(client: Any, request: SweepRequest, now: float) -> tuple[SweepPlan, list[hb.Proposal]]:
    """Plan, propose each member, read the export once, compare; refuse by
    key and variant."""
    problems = request_problems(request)
    if problems:
        raise IntentRefused(problems)
    base = request.base
    exp = hb.gather_expectations(client, base, now)
    labels = [variant.label for variant in request.variants]
    answer = client.workflow_build_sweep_plan(base.workflow, plan_body(request))
    plan = parse_sweep_plan(answer, labels)
    proposals = _proposals(client, request, plan)
    data = client.workflows.export_bytes(
        base.workflow, version=proposals[0].body["version"], max_bytes=EXPORT_MAX_BYTES
    )
    problems = all_problems(proposals, request, plan, read_export(data), exp)
    if problems:
        raise IntentRefused(problems)
    return plan, proposals


def run_sweep(
    client: Any,
    request: SweepRequest,
    *,
    confirm: Callable[[str], bool],
    out: Callable[[str], None] = print,
    clock: Callable[[], float] = time.time,
) -> dict[str, Any]:
    """The whole flow: refuse unless a person at a terminal (and no recorded
    fork), plan, propose, compare every member, show one card, ask once,
    sign each member, commit. There is no way to skip the question."""
    from .hpc_grants import _refuse_unless_person

    site = request.base.site
    _refuse_unless_person("sweep", site)
    domain = hb._recorded_domain(site)
    plan, proposals = prepare(client, request, clock())
    labels = [variant.label for variant in request.variants]
    out(render_card(request, plan, proposals))
    if not confirm(f"Sign these {len(proposals)} builds with your signing key?"):
        raise HpcSigningError("not signed: declined.")
    signatures = sign_all(proposals, labels, site=site, domain=domain)
    body = commit_body(plan, proposals, signatures)
    answer = client.workflow_build_sweep_commit(request.base.workflow, body)
    return commit_result(answer, plan, labels, proposals)


__all__ = [
    "BOUND_TEXT",
    "MAX_VARIANTS",
    "MIN_VARIANTS",
    "SIGNS_TEXT",
    "VARIANT_KEYS",
    "VARIANT_PROBLEMS",
    "SweepPlan",
    "SweepRequest",
    "Variant",
    "all_problems",
    "commit_body",
    "commit_result",
    "member_request",
    "parse_sweep_plan",
    "parse_variant",
    "plan_body",
    "prepare",
    "render_card",
    "request_problems",
    "run_sweep",
    "sign_all",
    "sweep_id_for",
]
