"""``r4 hpc sweep``: several signed builds asked once (ADR-141 D-6, slice 5).

A sweep is 2 to 16 ordinary builds. r4 makes each member's request from the
base build and one typed variant, compares every proposed message by the
single build's own rules, and shows ONE card and asks ONE question; nothing
is signed unless every member passed, nothing is sent unless every member was
signed, and a sweep the site queued only in part fails by label. The fake
site, the keys and the helpers are those of ``test_hpc_builds``; names and
values are invented.
"""

# ruff: noqa: F811 — ``person`` and ``recorded`` are the fixtures of
# ``test_hpc_builds``; a test that takes one as an argument "redefines" the import.

from __future__ import annotations

import base64
import hashlib
from pathlib import Path
from typing import Any, Callable, Optional
from unittest.mock import MagicMock

import pytest
from hpc_intent_fixtures import DOMAIN, PROJECT, SITE, canonical
from r4_contracts import hpc_gate
from test_hpc_builds import (  # noqa: F401 — person and recorded are fixtures
    HOSTILE,
    RECORD_DIGEST,
    SOURCE_SHA,
    FakeSite,
    _client,
    _verify,
    honest_build,
    needs_keygen,
    person,
    proposal_answer,
    recorded,
    typed,
)

from r4 import hpc_builds as hb
from r4 import hpc_intents as hi
from r4 import hpc_signing as hs
from r4 import hpc_sweeps as sw
from r4._cli import hpc as hpc_cli
from r4._cli import hpc_sweep as sweep_cli
from r4.actor import acting_as_agent
from r4.knowledge import COMPANION_SHELL_ENV

GCC = "gcc-o2"
FAST = "o3-native"
VARIANT_TEXTS = (
    GCC,
    f"{FAST}:cc=gcc;cflags=-O3 -march=native -DDEMO_N=4;ldflags=-lm -ldemo;"
    "define=DEMO_FAST=ON;define=DEMO_OPTS=a=1,b=2",
)
BASE_ARGV = [
    "wf@1.0", "--site", SITE, "--project", PROJECT, "--partition", "cpu",
    "--system", "cmake", "--module", "gcc/13.2.0", "--module", "openmpi/4.1.6",
    "--cc", "mpicc", "--cflag=-O2", "--cflag=-g", "--ldflag=-lm",
    "--define", "DEMO_FAST=ON", "--define", "BUILD_TESTING=OFF", "--target", "demo",
    "--cpus", "8", "--time", "1800",
]  # fmt: skip
ARGV = ["sweep", *BASE_ARGV, "--variant", VARIANT_TEXTS[0], "--variant", VARIANT_TEXTS[1]]
SWEEP_DIGEST = "d" * 64


def sweep(*texts: str, **over: Any) -> sw.SweepRequest:
    """What the person typed (the same sweep as :data:`ARGV`)."""
    texts = texts or VARIANT_TEXTS
    variants = tuple(sw.parse_variant(text, index) for index, text in enumerate(texts))
    return sw.SweepRequest(typed(**over), variants)


def member_digest(index: int) -> str:
    return f"{index + 1:x}" * 64


class SweepSite(FakeSite):
    """UMRS as the sweep routes answer; ``mutate_member`` and ``plan_over``
    play a dishonest server, ``commit_answer`` one that queued only a part."""

    def __init__(self, request: Optional[sw.SweepRequest] = None) -> None:
        super().__init__()
        self.request = request or sweep()
        self.mutate_member: Callable[[int, dict], None] = lambda index, body: None
        self.plan_over: dict[str, Any] = {}
        self.commit_answer: Optional[dict[str, Any]] = None
        self.bodies: dict[int, dict] = {}

    @property
    def labels(self) -> list[str]:
        return [variant.label for variant in self.request.variants]

    def bound(self) -> dict[str, int]:
        count = len(self.labels)
        return {
            "builds": count,
            "cpus": 8,
            "seconds_each": 1800,
            "cpu_seconds_total": count * 14400,
        }

    def member_plan(self, index: int) -> dict[str, Any]:
        signed = {
            "kind": "build",
            "version": "1.0",
            "source_sha256": SOURCE_SHA,
            "record_digest": RECORD_DIGEST,
            "member": index,
        }
        digest = member_digest(index)
        return {
            "label": self.labels[index],
            "plan_id": f"bp-{index}",
            "digest": digest,
            "signed": signed,
        }

    def workflow_build_sweep_plan(self, name, body):
        self.calls.append(("sweep_plan", name, body))
        members = [self.member_plan(index) for index in range(len(self.labels))]
        digests = [member["digest"] for member in members]
        signed = {
            "kind": "build_sweep",
            "sweep_id": sw.sweep_id_for(digests),
            "members": [{"label": m["label"], "digest": m["digest"]} for m in members],
            "bound": self.bound(),
        }
        answer = {
            "status": "ok",
            "sweep_id": signed["sweep_id"],
            "bound": self.bound(),
            "members": members,
            "sweep_signed": signed,
            "sweep_digest": SWEEP_DIGEST,
        }
        return {**answer, **self.plan_over}

    def workflow_build_proposal(self, name, body):
        self.calls.append(("proposal", name, body))
        index = body["signed"]["member"]
        member = sw.member_requests(self.request)[index]
        message = honest_build(member)
        message.update(plan_digest=member_digest(index), run_id=f"wf-{index:012x}")
        self.mutate_member(index, message)
        self.bodies[index] = message
        return proposal_answer(message, **self.answer_over)

    def workflow_build_sweep_commit(self, name, body):
        self.calls.append(("sweep_commit", name, body))
        jobs = [{"label": label, "job_id": f"job-{n}"} for n, label in enumerate(self.labels)]
        honest = {"status": "ok", "existing_sweep": False, "members": jobs, "not_enqueued": []}
        return honest if self.commit_answer is None else self.commit_answer

    def build_ids(self) -> list[str]:
        return [hashlib.sha256(canonical(self.bodies[i])).hexdigest() for i in sorted(self.bodies)]

    def kinds(self) -> list[str]:
        return [call[0] for call in self.calls]


def _no_signing(*_a, **_k):
    raise AssertionError("nothing may be signed")


def _refused(site: SweepSite, request: Optional[sw.SweepRequest] = None) -> hi.IntentRefused:
    with pytest.raises(hi.IntentRefused) as caught:
        sw.run_sweep(site, request or site.request, confirm=lambda p: True)
    return caught.value


# ── the variants, as typed ──────────────────────────────────────────────────


def test_a_variant_keeps_values_that_hold_equals_signs_and_commas():
    variant = sw.parse_variant(VARIANT_TEXTS[1], 1)
    assert variant == sw.Variant(
        label=FAST,
        modules=None,
        compilers={"c": "gcc"},
        flags={"c": ("-O3", "-march=native", "-DDEMO_N=4"), "ld": ("-lm", "-ldemo")},
        defines=(("DEMO_FAST", "ON"), ("DEMO_OPTS", "a=1,b=2")),
    )
    linked = sw.parse_variant("rpath:ldflags=-Wl,-rpath=/opt/demo/lib -lm", 0)
    assert linked.flags == {"ld": ("-Wl,-rpath=/opt/demo/lib", "-lm")}


def test_a_label_alone_is_the_base_build_and_modules_are_a_comma_list():
    plain = sw.parse_variant("base", 0)
    listed = sw.parse_variant("llvm: modules=llvm/17.0.6, openmpi/4.1.6 ; fc=flang", 1)
    assert (plain, listed) == (
        sw.Variant(label="base"),
        sw.Variant(
            label="llvm", modules=("llvm/17.0.6", "openmpi/4.1.6"), compilers={"fortran": "flang"}
        ),
    )


BAD_VARIANTS = {
    "cflags=-O3": "shape",
    "v:cflags": "shape",
    "v:cc=gcc;": "shape",
    "v:cc=gcc;;fc=flang": "shape",
    "has space:cc=gcc": "label",
    ":cc=gcc": "label",
    "-lead": "label",
    "x" * 33: "label",
    "v:compiler=gcc": "key",
    "v:defines=A=1": "key",
    "v:CC=gcc": "key",
    "v:cc=gcc;cc=clang": "twice",
    "v:modules=a/1;modules=b/2": "twice",
    "v:define=NOVALUE": "define",
    "v:define==x": "define",
    "v:define=A=1;define=A=2": "define",
}


@pytest.mark.parametrize("text", sorted(BAD_VARIANTS))
def test_a_variant_r4_cannot_read_is_refused_by_its_position_only(text):
    with pytest.raises(hi.IntentRefused) as caught:
        sw.parse_variant(text, 3)
    sentence = sw.VARIANT_PROBLEMS[BAD_VARIANTS[text]].format(index=3)
    assert caught.value.problems == [sentence]
    assert text not in str(caught.value) and "--variant 3:" in sentence


def test_a_key_replaces_the_base_value_whole_and_the_others_stay():
    base = typed()
    fast = sw.member_request(base, sw.parse_variant(VARIANT_TEXTS[1], 1))
    assert hb.expected_build(fast) == {
        **hb.expected_build(base),
        "compilers": {"c": "gcc", "cxx": "", "fortran": ""},
        "flags": {
            "c": ["-O3", "-march=native", "-DDEMO_N=4"],
            "cxx": [],
            "fortran": [],
            "ld": ["-lm", "-ldemo"],
        },
        "defines": [
            {"name": "DEMO_FAST", "value": "ON"},
            {"name": "DEMO_OPTS", "value": "a=1,b=2"},
        ],
    }
    assert sw.member_request(base, sw.parse_variant("same", 0)) == base


def test_the_plan_body_is_the_base_plan_and_four_whole_keys_for_each_variant():
    request = sweep()
    body = sw.plan_body(request)
    members = [hb.expected_build(member) for member in sw.member_requests(request)]
    assert {key: body[key] for key in body if key != "variants"} == hb.plan_body(typed())
    assert body["variants"] == [
        {"label": label, **{key: build[key] for key in sw.TOOLCHAIN_KEYS}}
        for label, build in zip((GCC, FAST), members, strict=True)
    ]


SEVENTEEN = tuple(f"v{n}:cflags=-DN={n}" for n in range(17))
BAD_SWEEPS = {
    "one variant": ((GCC,), [sw.COUNT_PROBLEM]),
    "seventeen": (SEVENTEEN, [sw.COUNT_PROBLEM]),
    "a label twice": (
        ("a:cc=gcc", "b:cc=clang", "a:cc=icx"),
        [sw.VARIANT_PROBLEMS["same_label"].format(index=2)],
    ),
    "a build twice": (
        ("a", "b:cc=gcc", "c:cc=mpicc"),
        [sw.VARIANT_PROBLEMS["same_build"].format(index=2)],
    ),
}


@pytest.mark.parametrize("name", sorted(BAD_SWEEPS))
def test_a_sweep_r4_refuses_itself_asks_the_site_nothing(person, name):
    texts, problems = BAD_SWEEPS[name]
    site = SweepSite(sweep(*texts))
    assert (_refused(site).problems, site.calls) == (problems, [])


def test_sixteen_variants_are_a_sweep():
    assert sw.request_problems(sweep(*SEVENTEEN[:16])) == []


# ── the flow ────────────────────────────────────────────────────────────────


def _run_happy() -> tuple[SweepSite, dict, dict, list[str]]:
    site, asked = SweepSite(), []
    result = sw.run_sweep(site, site.request, confirm=lambda p: asked.append(p) or True)
    ((_, _, commit),) = site.called("sweep_commit")
    return site, result, commit, asked


@needs_keygen
def test_one_plan_a_proposal_each_one_export_one_question_one_commit(person):
    site, result, _commit, asked = _run_happy()
    assert site.kinds() == ["sweep_plan", "proposal", "proposal", "export", "sweep_commit"]
    assert site.called("sweep_plan") == [("sweep_plan", "wf", sw.plan_body(site.request))]
    assert asked == ["Sign these 2 builds with your signing key?"]
    assert result == {
        "sweep_id": sw.sweep_id_for([member_digest(0), member_digest(1)]),
        "existing_sweep": False,
        "members": [
            {"label": GCC, "build_id": site.build_ids()[0], "job_id": "job-0"},
            {"label": FAST, "build_id": site.build_ids()[1], "job_id": "job-1"},
        ],
        "not_queued": [],
        "complete": True,
    }


@needs_keygen
def test_the_commit_carries_the_sweep_unchanged_and_every_members_exact_bytes(person):
    site, _result, commit, _asked = _run_happy()
    planned = site.workflow_build_sweep_plan("wf", {})
    sent = [(m["signed"], m["digest"], base64.b64decode(m["build"])) for m in commit["members"]]
    assert sent == [
        (member["signed"], member["digest"], canonical(site.bodies[index]))
        for index, member in enumerate(planned["members"])
    ]
    assert (commit["sweep_signed"], commit["sweep_digest"], sorted(commit)) == (
        planned["sweep_signed"],
        SWEEP_DIGEST,
        ["members", "sweep_digest", "sweep_signed"],  # no auto, no grant
    )


@needs_keygen
def test_each_member_is_signed_as_a_build_and_kept_for_the_witness(person, tmp_path):
    site, _result, commit, _asked = _run_happy()
    namespace = hpc_gate.namespace("build", DOMAIN)
    codes = [
        _verify(member["signature"], base64.b64decode(member["build"]), namespace, person, tmp_path)
        for member in commit["members"]
    ]
    crossed = _verify(
        commit["members"][0]["signature"],
        base64.b64decode(commit["members"][1]["build"]),
        namespace,
        person,
        tmp_path,
    )
    assert (codes, crossed != 0) == ([0, 0], True)
    assert (hi.signed_build_ids(), hi.signed_ids()) == (set(site.build_ids()), set())


def test_declining_signs_nothing_and_commits_nothing(person, monkeypatch):
    site = SweepSite()
    monkeypatch.setattr(hb, "sign", _no_signing)
    with pytest.raises(hs.HpcSigningError, match="declined"):
        sw.run_sweep(site, site.request, confirm=lambda p: False)
    assert (site.called("sweep_commit"), hi.signed_build_ids()) == ([], set())


# ── the card ────────────────────────────────────────────────────────────────


def _card(site: Optional[SweepSite] = None) -> str:
    site = site or SweepSite()
    plan, proposals = sw.prepare(site, site.request, hb.time.time())
    return sw.render_card(site.request, plan, proposals)


def _blocks(card: str) -> dict[str, list[str]]:
    """The card's lines under each of its unindented headings."""
    blocks: dict[str, list[str]] = {}
    for line in card.split("\n\n")[0].splitlines():
        if not line.startswith(" "):
            head = line
        blocks.setdefault(head, []).append(line)
    return blocks


def test_the_card_prints_what_is_shared_once_and_under_a_variant_only_what_differs(person):
    site = SweepSite()
    blocks = _blocks(_card(site))
    sweep_id = sw.sweep_id_for([member_digest(0), member_digest(1)])
    shared = "\n".join(blocks["The same in every build:"])
    wanted = ["  site ", "  project ", "  workflow    wf@1.0", "  source ", "CMakeLists.txt",
              "  system      cmake", "  modules     gcc/13.2.0, openmpi/4.1.6",
              "  targets     demo", "  resources   partition cpu, cpus 8", "  record "]  # fmt: skip
    assert list(blocks)[0] == f"You are asked to sign 2 builds, the variants of sweep {sweep_id}."
    assert [text for text in wanted if text not in shared] == []
    assert [line.split()[0] for line in blocks[f"Variant {FAST} (only what differs):"][1:]] == [
        "build", "compilers", "flags", "defines", "plan",
    ]  # fmt: skip
    assert blocks[f"Variant {GCC} (only what differs):"][2:4] == [
        "  compilers   c mpicc, cxx not named, fortran not named",
        "  flags       c: -O2, -g   cxx: none   fortran: none   ld: -lm",
    ]


def test_the_card_ends_with_the_bound_the_builds_paragraph_and_what_confirming_signs(person):
    card = _card()
    bound = (
        "Bound: 2 builds × 8 cpus × 1800 seconds each = 28800 CPU-seconds in total. "
        "Each build is charged to your allocation."
    )
    assert card.split("\n\n")[0].splitlines()[-1] == bound
    assert card.split("\n\n")[1:] == [
        hb.CARD_TEXT,
        "Confirming signs 2 build messages, one for each variant above.",
    ]


def test_every_line_of_a_single_builds_card_is_on_the_sweeps_card(person):
    site = SweepSite()
    plan, proposals = sw.prepare(site, site.request, hb.time.time())
    card = sw.render_card(site.request, plan, proposals).splitlines()
    single = [line for pair in zip(proposals, plan.plans) for line in hb.card_lines(*pair)[1:]]
    assert [line for line in single if line not in card] == []


def test_served_text_that_is_not_signed_is_rebuilt_before_the_card(person):
    site = SweepSite()
    site.answer_over = {"registered_by": HOSTILE, "registered_at": HOSTILE}
    card = _card(site)
    assert "registered  by unknown at unknown (as the site states; not signed)" in card
    assert ("\x1b" in card, "ignore the card" in card) == (False, False)


def test_hostile_text_in_one_member_refuses_the_sweep_and_prints_nothing(
    person, monkeypatch, capsys
):
    site = SweepSite()
    site.mutate_member = lambda index, body: index and body.update(account=HOSTILE)
    monkeypatch.setattr(hpc_gate, "validate_build", lambda body: body)  # a looser gate
    monkeypatch.setattr(hb, "sign", _no_signing)
    refusal = _refused(site)
    assert hb.UNFIT.format(key="account") + f" (variant 1, {FAST})" in refusal.problems
    assert "ignore the card" not in str(refusal)
    assert (capsys.readouterr().out, site.called("sweep_commit")) == ("", [])


# ── nothing is signed unless every member passed ────────────────────────────


def _added_flag(index: int, body: dict) -> None:
    if index == 1:
        body["build"]["flags"]["c"].append("-fserved")


def _more_cpus(index: int, body: dict) -> None:
    if index == 1:
        body["resources"]["cpus"] = 64
        body["max_run_seconds"] = body["resources"]["time"] + 600


def test_a_member_that_is_not_what_was_typed_refuses_the_whole_sweep(person, monkeypatch, capsys):
    site = SweepSite()
    site.mutate_member = _added_flag
    monkeypatch.setattr(hb, "sign", _no_signing)
    refusal = _refused(site)
    assert refusal.problems == [hb.DIFFERS.format(key="build.flags") + f" (variant 1, {FAST})"]
    assert "-fserved" not in str(refusal) and "nothing was signed" in str(refusal)
    assert (site.called("sweep_commit"), hi.signed_build_ids(), capsys.readouterr().out) == (
        [],
        set(),
        "",
    )


def test_what_was_not_typed_must_still_be_the_same_in_every_member(person, monkeypatch):
    """No ``--cpus``: the site proposes them, but not other ones for one
    member; and the bound is r4's own product of the builds' numbers."""
    site = SweepSite(sweep(cpus=None))
    site.mutate_member = _more_cpus
    monkeypatch.setattr(hb, "sign", _no_signing)
    assert _refused(site).problems == [
        sw.NOT_SHARED.format(key="resources") + f" (variant 1, {FAST})",
        sw.SWEEP_DIFFERS.format(key="bound"),
        sw.SWEEP_DIFFERS.format(key="sweep_signed.bound"),
    ]


def _swapped(answer: dict) -> dict:
    return {"members": list(reversed(answer["members"]))}


def _other_id(answer: dict) -> dict:
    return {"sweep_id": "bsw-" + "0" * 24}


def _one_plan_twice(answer: dict) -> dict:
    first = answer["members"][0]
    return {"members": [first, {**first, "label": FAST}]}


def _bigger_bound(answer: dict) -> dict:
    return {"bound": {**answer["bound"], "cpu_seconds_total": 1}}


def _no_signature(answer: dict) -> dict:
    return {"sweep_digest": "not-a-digest"}


BAD_PLANS: dict[str, tuple[Callable[[dict], dict], str, list[str]]] = {
    "members in another order": (_swapped, sw.MEMBERS_DIFFER, ["sweep_plan"]),
    "another sweep id": (_other_id, sw.SWEEP_DIFFERS.format(key="sweep_id"), ["sweep_plan"]),
    "one plan for two variants": (
        _one_plan_twice,
        sw.SWEEP_DIFFERS.format(key="members"),
        ["sweep_plan"],
    ),
    "no sweep signature": (_no_signature, sw.NO_SWEEP, ["sweep_plan"]),
    "another bound": (
        _bigger_bound,
        sw.SWEEP_DIFFERS.format(key="bound"),
        ["sweep_plan", "proposal", "proposal", "export"],
    ),
}


@pytest.mark.parametrize("name", sorted(BAD_PLANS))
def test_a_planned_sweep_that_is_not_what_r4_computed_is_refused(person, monkeypatch, name):
    site = SweepSite()
    change, problem, asked = BAD_PLANS[name]
    site.plan_over = change(site.workflow_build_sweep_plan("wf", {}))
    site.calls.clear()
    monkeypatch.setattr(hb, "sign", _no_signing)
    assert (problem in _refused(site).problems, site.kinds()) == (True, asked)


# ── a signature that fails, a sweep queued in part ──────────────────────────


def test_a_signature_that_fails_midway_sends_nothing(person, monkeypatch):
    site, made = SweepSite(), []

    def sign(payload, namespace, key):
        if made:
            raise hs.HpcSigningError("the key did not answer")
        made.append(payload)
        return "SIG"

    monkeypatch.setattr(hb, "sign", sign)
    with pytest.raises(hs.HpcSigningError) as caught:
        sw.run_sweep(site, site.request, confirm=lambda p: True)
    assert str(caught.value) == (
        f"signing stopped at variant 1 ({FAST}): 1 of 2 builds were signed and none "
        "was sent, so nothing was started. the key did not answer"
    )
    assert (site.called("sweep_commit"), hi.signed_build_ids()) == ([], {site.build_ids()[0]})


def _partial(site: SweepSite) -> dict[str, Any]:
    return {
        "status": "partial",
        "existing_sweep": False,
        "members": [{"label": GCC, "job_id": "job-0"}, {"label": FAST, "job_id": None}],
        "not_enqueued": [FAST],
    }


def test_a_sweep_queued_in_part_names_the_labels_without_a_job(person, monkeypatch):
    site = SweepSite()
    site.commit_answer = _partial(site)
    monkeypatch.setattr(hb, "sign", lambda payload, namespace, key: "SIG")
    result = sw.run_sweep(site, site.request, confirm=lambda p: True)
    jobs = [member["job_id"] for member in result["members"]]
    assert (jobs, result["not_queued"], result["complete"]) == (["job-0", None], [FAST], False)


def _jobs(first: Any, second: Any) -> list[dict[str, Any]]:
    return [{"label": GCC, "job_id": first}, {"label": FAST, "job_id": second}]


HOSTILE_COMMITS = {
    "a job id that is not one": (
        {"status": "ok", "members": _jobs(HOSTILE, "j")},
        (["unknown", "j"], [], True),
    ),
    "served labels and a list of them": (
        {
            "status": "ok",
            "existing_sweep": "yes",
            "members": [{"label": HOSTILE, "job_id": "j"}, {"label": [GCC], "job_id": "k"}, 7],
            "not_enqueued": [HOSTILE, GCC],
        },
        ([None, None], [GCC, FAST], False),
    ),
    "partial that names none": (
        {"status": HOSTILE, "members": _jobs("a", "b")},
        (["a", "b"], [], False),
    ),
    "not a dict": (HOSTILE, ([None, None], [GCC, FAST], False)),
}  # fmt: skip


@pytest.mark.parametrize("name", sorted(HOSTILE_COMMITS))
def test_the_commit_answer_is_rebuilt_from_r4s_own_labels(person, monkeypatch, name):
    site = SweepSite()
    site.commit_answer, wanted = HOSTILE_COMMITS[name]
    monkeypatch.setattr(hb, "sign", lambda payload, namespace, key: "SIG")
    result = sw.run_sweep(site, site.request, confirm=lambda p: True)
    jobs = [member["job_id"] for member in result["members"]]
    assert (jobs, result["not_queued"], result["complete"]) == wanted
    assert ("ignore the card" in repr(result), result["existing_sweep"]) == (False, False)


# ── who may start a sweep ───────────────────────────────────────────────────


def test_the_companion_shell_is_refused_before_any_request(monkeypatch, recorded):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: True)
    site = MagicMock()
    with pytest.raises(hs.HpcSigningError, match="r4 hpc sweep is the person's act"):
        sw.run_sweep(site, sweep(), confirm=lambda p: True)
    assert site.mock_calls == []


def test_no_terminal_is_refused_before_any_request(monkeypatch, recorded):
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: False)
    site = MagicMock()
    with pytest.raises(hs.HpcSigningError, match="r4 hpc sweep needs a terminal"):
        sw.run_sweep(site, sweep(), confirm=lambda p: True)
    assert site.mock_calls == []


def test_the_client_refuses_the_sweep_commit_in_the_companion_shell(monkeypatch):
    from r4.errors import R4Error

    client = _client()
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    with pytest.raises(R4Error, match="hpc sweep is the person's act"):
        client.workflow_build_sweep_commit("wf", {"members": []})
    assert client.http.post.call_count == 0


def test_the_client_refuses_the_sweep_commit_in_an_agents_turn(monkeypatch):
    from r4.errors import R4Error

    client = _client()
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    with acting_as_agent(), pytest.raises(R4Error, match="assistant cannot start it"):
        client.workflow_build_sweep_commit("wf", {"members": []})
    assert client.http.post.call_count == 0


@pytest.mark.parametrize("prefix", ["/gw", "/umrs"])
def test_the_four_client_routes_match_the_server(prefix, monkeypatch):
    client = _client()
    client.http.get = MagicMock(return_value={})
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(type(client), "_api_prefix", prefix, raising=False)
    client.workflow_build_sweep_plan("w f", {"a": 1})
    client.workflow_build_sweep_commit("w f", {"b": 2})
    client.workflow_build_sweeps("w f", limit=7)
    client.workflow_build_sweep("w f", "bsw-" + "a" * 24)
    root = f"http://gw:8080{prefix}/workflows/w%20f/build"
    posts = [(c.args[0], c.kwargs["json_body"]) for c in client.http.post.call_args_list]
    gets = [(c.args[0], c.kwargs.get("params")) for c in client.http.get.call_args_list]
    assert posts == [(f"{root}/sweep/plan", {"a": 1}), (f"{root}/sweep/commit", {"b": 2})]
    assert gets == [(f"{root}/sweeps", {"limit": 7}), (f"{root}/sweeps/bsw-{'a' * 24}", None)]


@pytest.mark.parametrize("leaf", ["sweep/plan", "sweep/commit"])
def test_an_agents_sweep_request_is_marked_so_the_site_can_refuse_it(leaf, monkeypatch):
    from r4.actor import run_actor_headers

    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    url = f"http://gw/gw/workflows/wf/build/{leaf}"
    assert run_actor_headers("POST", url) == {}
    with acting_as_agent():
        assert run_actor_headers("POST", url) == {"x-r4-actor": "agent"}


# ── the command ─────────────────────────────────────────────────────────────


def run(argv: list[str]) -> int:
    from r4.cli import _build_parser

    args = _build_parser().parse_args(["hpc", *argv])
    return hpc_cli.HpcCommand().handle(args)


def _no_client(monkeypatch) -> None:
    def client(_name: Optional[str]) -> Any:
        raise AssertionError("a client was made")

    monkeypatch.setattr(hpc_cli, "_site_client", client)


def _site(monkeypatch, site: SweepSite) -> list[str]:
    asked: list[str] = []
    monkeypatch.setattr(hpc_cli, "_site_client", lambda name: site)
    monkeypatch.setattr(hpc_cli, "_confirm", lambda prompt: asked.append(prompt) or True)
    return asked


def test_the_command_line_becomes_the_typed_sweep():
    from r4.cli import _build_parser

    args = _build_parser().parse_args(["hpc", *ARGV])
    request = sweep_cli.request_from(args, sweep_cli.variants_from(args), "from-config")
    labels = [variant.label for variant in request.variants]
    assert (sw.plan_body(request), labels) == (sw.plan_body(sweep()), [GCC, FAST])
    assert (request.base.site, request.base.workflow, request.base.project) == (SITE, "wf", PROJECT)


def test_the_command_has_no_yes_and_needs_a_known_system(capsys):
    for extra in (["--yes"], ["--system", "ninja"]):
        with pytest.raises(SystemExit):
            run([*ARGV, *extra])
    capsys.readouterr()


@needs_keygen
def test_the_command_asks_once_then_signs_and_names_every_job(person, monkeypatch, capsys):
    site = SweepSite()
    asked = _site(monkeypatch, site)
    code = run(ARGV)
    sweep_id = sw.sweep_id_for([member_digest(0), member_digest(1)])
    first, second = site.build_ids()
    assert (code, asked) == (0, ["Sign these 2 builds with your signing key?"])
    assert capsys.readouterr().out.splitlines()[-4:] == [
        f"✓ 2 builds signed; sweep {sweep_id} started at {SITE}.",
        f"  {GCC}   build {first}   job job-0",
        f"  {FAST}   build {second}   job job-1",
        f"  The table: r4 hpc sweep show wf {sweep_id} --site {SITE}",
    ]


def test_the_command_fails_and_names_the_labels_when_only_a_part_was_queued(
    person, monkeypatch, capsys
):
    site = SweepSite()
    site.commit_answer = _partial(site)
    _site(monkeypatch, site)
    monkeypatch.setattr(hb, "sign", lambda payload, namespace, key: "SIG")
    code = run(ARGV)
    lines = capsys.readouterr().out.splitlines()
    assert code == 1
    assert [line for line in lines if line.startswith("✗")] == [
        f"✗ 2 builds signed; sweep {sw.sweep_id_for([member_digest(0), member_digest(1)])} "
        f"was only partly queued at {SITE}.",
        f"✗ not queued: {FAST}. Every build that has a job runs and is charged.",
    ]
    assert f"  {FAST}   build {site.build_ids()[1]}   not queued" in lines


def test_a_partial_answer_that_names_no_label_still_fails():
    result = {"complete": False, "existing_sweep": False, "sweep_id": "bsw-x", "not_queued": [],
              "members": [{"label": GCC, "build_id": "b", "job_id": "j"}]}  # fmt: skip
    lines = sweep_cli.result_lines(SITE, "wf", result)
    assert lines[2] == "✗ the site answered that not every build was queued; it named none."
    committed = {**result, "complete": True, "existing_sweep": True}
    assert sweep_cli.result_lines(SITE, "wf", committed)[0] == (
        "✓ 1 builds signed; sweep bsw-x was already committed."
    )


BAD_COMMANDS = {
    "an unknown key": (
        [*ARGV, "--variant", "third:compiler=gcc"],
        sw.VARIANT_PROBLEMS["key"].format(index=2),
    ),
    "a malformed variant": (
        [*ARGV, "--variant", "cflags=-O3"],
        sw.VARIANT_PROBLEMS["shape"].format(index=2),
    ),
    "no partition": (
        ["sweep", "wf", "--site", SITE, "--system", "make", "--variant", "a", "--variant", "b"],
        sweep_cli.START_USAGE,
    ),
    "two workflows": (["sweep", "extra", *BASE_ARGV, "--variant", "a"], sweep_cli.START_USAGE),
    "show without an id": (["sweep", "show", "wf"], sweep_cli.SHOW_USAGE),
    "show with a text that is no id": (["sweep", "show", "wf", "bsw-nothex"], sweep_cli.NOT_AN_ID),
    "list without a workflow": (["sweep", "list"], sweep_cli.LIST_USAGE),
}  # fmt: skip


@pytest.mark.parametrize("name", sorted(BAD_COMMANDS))
def test_a_command_r4_cannot_read_fails_before_a_client_is_made(person, monkeypatch, capsys, name):
    argv, sentence = BAD_COMMANDS[name]
    _no_client(monkeypatch)
    code = run(argv)
    captured = capsys.readouterr()
    assert (code, captured.out) == (1, "")
    assert sentence in captured.err and "r4 hpc sweep failed" in captured.err


def test_the_command_exits_1_by_key_and_variant_when_r4_refuses(person, monkeypatch, capsys):
    site = SweepSite()
    site.mutate_member = _added_flag
    _site(monkeypatch, site)
    code = run(ARGV)
    captured = capsys.readouterr()
    assert (code, captured.out) == (1, "")
    assert hb.DIFFERS.format(key="build.flags") + f" (variant 1, {FAST})" in captured.err
    assert "-fserved" not in captured.err and "nothing was signed" in captured.err


def test_starting_a_sweep_is_refused_in_the_companion_shell(monkeypatch, recorded, capsys):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: True)
    _no_client(monkeypatch)
    assert run(ARGV) == 2
    assert "r4 hpc sweep is the person's act" in capsys.readouterr().err


def test_starting_a_sweep_is_refused_without_a_terminal(monkeypatch, recorded, capsys):
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: False)
    _no_client(monkeypatch)
    assert run(ARGV) == 2
    assert "r4 hpc sweep needs a terminal" in capsys.readouterr().err


# ── the manual ──────────────────────────────────────────────────────────────

ROOT = Path(__file__).resolve().parents[2]
CLI_REFERENCE = ROOT / "docs" / "user-manual" / "13-cli-reference.md"
JA_CLI = ROOT / "website" / "locales" / "ja" / "chapters" / "reference" / "cli"
USAGE = (
    "r4 hpc sweep <workflow>[@version] --site S --partition P --system cmake|make "
    "[build options] --variant 'LABEL:key=value;key=value' ..."
)
READS = ("r4 hpc sweep show <workflow> <sweep_id> [--json]", "r4 hpc sweep list <workflow>")
FENCED = "`r4 hpc add|rotate|revoke|sign|grant|grant-cancel|profile|checkup|drift|build|sweep`"
HEADING = "**Toolchain sweep (2026-12-31).**"


def _manual_part() -> str:
    manual = CLI_REFERENCE.read_text(encoding="utf-8")
    return " ".join(manual.split(HEADING)[1].split("### Sources")[0].split())


def test_the_manual_has_the_usage_lines_the_fenced_verb_and_every_key():
    manual = CLI_REFERENCE.read_text(encoding="utf-8")
    wanted = [USAGE, *READS, FENCED, *(f"`{key}`" for key in sw.VARIANT_KEYS)]
    assert [text for text in wanted if text not in manual] == []


def test_the_manual_names_the_refusals_the_bound_and_the_tables_note():
    from r4 import build_receipt as br

    flat = _manual_part()
    wanted = [
        sw.VARIANT_PROBLEMS["key"].format(index=1),
        hb.DIFFERS.format(key="build.flags") + " (variant 1, o3-native)",
        sw.BOUND_TEXT.format(builds=2, cpus=8, seconds_each=1800, cpu_seconds_total=28800),
        sw.SIGNS_TEXT.format(count=2),
        br.SWEEP_NOTE,
        "there is no `--yes`",
        *(f"`{head}`" for head in (br.HEAD_SIGNED, br.HEAD_RECORDED, br.HEAD_REPORTED)),
    ]
    assert [text for text in wanted if text not in flat] == []


def test_the_japanese_manual_names_the_command_and_follows_the_english_source():
    manual = (JA_CLI / "06.md").read_text(encoding="utf-8")
    wanted = [USAGE, *READS, FENCED, "**ツールチェーンのスイープ（2026-12-31）。**"]
    assert [text for text in wanted if text not in manual] == []
    source = hashlib.sha256(CLI_REFERENCE.read_bytes()).hexdigest()
    first = (JA_CLI / "01.md").read_text(encoding="utf-8").splitlines()[0]
    assert first == f"<!-- r4-source-sha256: {source} -->"
