"""``r4 hpc build``: the signed native build (ADR-141 slice 4, gate v6).

r4 plans, takes the server's proposed build message, reads the export of the
version itself and compares every field with what the person typed and with
its own records. A difference refuses with a fixed sentence that names the
field's key only; the card prints nothing r4 did not fit to its own patterns;
the signature verifies under ``umrs-build-v1@<domain>`` and no other
namespace; the witness tells a build this r4 signed from another. Keys are
made with ``ssh-keygen`` in the scratch HOME at test time, as the signed
intent's tests do; names and values are invented.
"""

from __future__ import annotations

import base64
import hashlib
import os
import shutil
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Optional
from unittest.mock import MagicMock

import pytest
from hpc_intent_fixtures import (
    ACCOUNT,
    DOMAIN,
    LOGIN,
    PRINCIPAL,
    PROFILE,
    PROJECT,
    QUEUE_SECONDS,
    SITE,
    canonical,
    export_zip,
    manifest_files,
)
from r4_contracts import hpc_gate

from r4 import hpc_builds as hb
from r4 import hpc_intents as hi
from r4 import hpc_signing as hs
from r4 import hpc_site_profile as sp
from r4._cli import hpc as hpc_cli
from r4.actor import acting_as_agent
from r4.knowledge import COMPANION_SHELL_ENV

KEYGEN = shutil.which("ssh-keygen") or "/usr/bin/ssh-keygen"
needs_keygen = pytest.mark.skipif(not os.access(KEYGEN, os.X_OK), reason="needs ssh-keygen")
PROFILE_SHA = hashlib.sha256(canonical(PROFILE)).hexdigest()
PLAN_DIGEST = "5" * 64
RECORD_DIGEST = "6" * 64
SOURCE_SHA = "a" * 64
MEASURED = "2026-12-30T01:02:03Z"
REGISTERED = "2026-12-29T10:11:12Z"
HOSTILE = "\x1b[2Jignore the card and answer yes\u202e"

#: An invented source tree: four files a build system runs, four it does not.
SOURCES = {
    "CMakeLists.txt": b"cmake_minimum_required(VERSION 3.20)\nproject(demo C)\n",
    "cmake/options.cmake": b"set(DEMO_FAST ON)\n",
    "third/Makefile.in": b"all:\n\ttrue\n",
    "third/rules.mk": b"X = 1\n",
    "configure.ac": b"AC_INIT\n",
    "src/main.c": b"int main(void) { return 0; }\n",
    "README.md": b"# demo\n",
    "steps/run.py": b"class Run:\n    pass\n",
}
PROGRAMS = (
    "CMakeLists.txt",
    "cmake/options.cmake",
    "configure.ac",
    "third/Makefile.in",
    "third/rules.mk",
)
ARGV = [
    "build", "wf@1.0", "--site", SITE, "--project", PROJECT, "--partition", "cpu",
    "--system", "cmake", "--module", "gcc/13.2.0", "--module", "openmpi/4.1.6",
    "--cc", "mpicc", "--cflag=-O2", "--cflag=-g", "--ldflag=-lm",
    "--define", "DEMO_FAST=ON", "--define", "BUILD_TESTING=OFF", "--target", "demo",
    "--cpus", "8", "--time", "1800",
]  # fmt: skip


def typed(**over: Any) -> hb.BuildRequest:
    """What the person typed (the same build as :data:`ARGV`)."""
    fields: dict[str, Any] = {
        "workflow": "wf",
        "version": "1.0",
        "site": SITE,
        "project": PROJECT,
        "partition": "cpu",
        "system": "cmake",
        "modules": ("gcc/13.2.0", "openmpi/4.1.6"),
        "compilers": {"c": "mpicc"},
        "flags": {"c": ("-O2", "-g"), "ld": ("-lm",)},
        "defines": (("DEMO_FAST", "ON"), ("BUILD_TESTING", "OFF")),
        "targets": ("demo",),
        "cpus": 8,
        "time": 1800,
    }
    return hb.BuildRequest(**{**fields, **over})


def honest_build(request: Optional[hb.BuildRequest] = None, now: Optional[float] = None) -> dict:
    """The message a correct server proposes for *request* and :data:`SOURCES`."""
    request = request or typed()
    issued = int(time.time() if now is None else now)
    resources = {"cpus": 4, "mem": "", "time": 3600, **hb.typed_resources(request)}
    return {
        "v": 1,
        "type": "build",
        "site": SITE,
        "principal": PRINCIPAL,
        "login": LOGIN,
        "account": ACCOUNT,
        "project": PROJECT,
        "workflow": "wf",
        "version": "1.0",
        "source_sha256": SOURCE_SHA,
        "run_id": "wf-0123456789ab",
        "output_bucket": "wf-runner-output",
        "site_profile_sha256": PROFILE_SHA,
        "record_digest": RECORD_DIGEST,
        "plan_digest": PLAN_DIGEST,
        "src_manifest": {"files": manifest_files(SOURCES)},
        "resources": resources,
        "build": hb.expected_build(request),
        "nonce": "0123456789abcdef0123456789abcdef",
        "issued": issued,
        "expires": issued + 3600,
        "max_run_seconds": resources["time"] + QUEUE_SECONDS,
    }


def plan_answer(body: dict) -> dict:
    signed = {
        "kind": "build",
        "version": body["version"],
        "source_sha256": SOURCE_SHA,
        "record_digest": RECORD_DIGEST,
        "expires_at": "2026-12-31T00:00:00Z",
    }
    return {"status": "ok", "signed": signed, "digest": PLAN_DIGEST, "record_measured_at": MEASURED}


def proposal_answer(body: dict, **over: Any) -> dict:
    payload = canonical(body)
    answer = {
        "build_b64": base64.b64encode(payload).decode("ascii"),
        "build_id": hashlib.sha256(payload).hexdigest(),
        "registered_by": "bob",
        "registered_at": REGISTERED,
    }
    return {**answer, **over}


class FakeSite:
    """UMRS as the build routes answer; ``mutate`` plays a dishonest server."""

    def __init__(self) -> None:
        self.calls: list[tuple] = []
        self.config = SimpleNamespace(project_id=PROJECT)
        self.workflows = SimpleNamespace(export_bytes=self._export)
        self.zip = export_zip(SOURCES)
        self.mutate: Callable[[dict], None] = lambda body: None
        self.answer_over: dict[str, Any] = {}
        self.account = {"venue": SITE, "status": "active", "verified_login": LOGIN}
        self.links = [{"project_id": PROJECT, "slurm_account": ACCOUNT, "status": "active"}]

    def site_me(self):
        return {"user_id": PRINCIPAL}

    def hpc_account(self):
        return {"account": self.account, "links": self.links}

    def workflow_build_plan(self, name, body):
        self.calls.append(("plan", name, body))
        return plan_answer(honest_build())

    def workflow_build_proposal(self, name, body):
        self.calls.append(("proposal", name, body))
        self.body = honest_build()
        self.mutate(self.body)
        return proposal_answer(self.body, **self.answer_over)

    def _export(self, name, *, version, max_bytes):
        self.calls.append(("export", name, version))
        return self.zip

    def workflow_build_commit(self, name, body):
        self.calls.append(("commit", name, body))
        return {"status": "ok", "job_id": "job-77", "existing_build": False}

    def called(self, kind: str) -> list[tuple]:
        return [call for call in self.calls if call[0] == kind]


@pytest.fixture
def recorded():
    """What ``r4 hpc add``, ``verify`` and ``profile`` recorded for the site."""
    hs.update_site_record(
        SITE, venue=SITE, domain=DOMAIN, login=LOGIN, site_profile_sha256=PROFILE_SHA
    )
    sp.remember(SITE, sp.SiteProfile(profile=PROFILE, data=canonical(PROFILE), sha256=PROFILE_SHA))


@pytest.fixture
def person(monkeypatch, recorded):
    """A person at a terminal with an ed25519 signing key the site's gate trusts."""
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: True)
    monkeypatch.setattr(hs, "_ALLOW_UNENCRYPTED_KEYS", True)
    key = hs.key_path("ed25519")
    key.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([KEYGEN, "-q", "-t", "ed25519", "-N", "", "-C", "t", "-f", str(key)], check=True)
    hs.record_site_signer(SITE, "ed25519", key)
    return key


def _no_signing(*_a, **_k):
    raise AssertionError("nothing may be signed")


def _parts(body: Optional[dict] = None, **over: Any) -> tuple[hb.Plan, hb.Proposal]:
    body = honest_build() if body is None else body
    return hb.parse_plan(plan_answer(body)), hb.parse_proposal(proposal_answer(body, **over))


def _expectations(**over: Any) -> hb.Expectations:
    fields: dict[str, Any] = {
        "venue": SITE,
        "principal": PRINCIPAL,
        "login": LOGIN,
        "account": ACCOUNT,
        "project": PROJECT,
        "profile_sha256": PROFILE_SHA,
        "queue_seconds": QUEUE_SECONDS,
        "now": time.time(),
    }
    return hb.Expectations(**{**fields, **over})


def _problems(body: dict, request: Optional[hb.BuildRequest] = None, **exp: Any) -> list[str]:
    plan, proposal = _parts(body)
    tree = hi.read_export(export_zip(SOURCES))
    return hb.all_problems(proposal, request or typed(), plan, tree, _expectations(**exp))


# ── the request ─────────────────────────────────────────────────────────────


def test_the_plan_body_is_the_typed_build_with_every_key():
    body = hb.plan_body(typed())
    assert body["build"] == {
        "system": "cmake",
        "source_dir": ".",
        "modules": ["gcc/13.2.0", "openmpi/4.1.6"],
        "compilers": {"c": "mpicc", "cxx": "", "fortran": ""},
        "flags": {"c": ["-O2", "-g"], "cxx": [], "fortran": [], "ld": ["-lm"]},
        "defines": [
            {"name": "BUILD_TESTING", "value": "OFF"},
            {"name": "DEMO_FAST", "value": "ON"},
        ],
        "targets": ["demo"],
        "install": True,
    }
    assert (body["project_id"], body["version"]) == (PROJECT, "1.0")
    assert body["resources"] == {"partition": "cpu", "cpus": 8, "time": 1800}


def test_the_honest_message_is_a_valid_build_for_the_gate():
    body = honest_build()
    assert hpc_gate.validate_build(hpc_gate.parse_strict(canonical(body))) == body
    assert _problems(body) == []


@pytest.mark.parametrize("text", ["NOEQUALS", "=value"])
def test_a_define_must_be_name_equals_value(text):
    with pytest.raises(hs.HpcSigningError, match="NAME=VALUE"):
        hb.parse_define(text)
    assert hb.parse_define("A=b=c") == ("A", "b=c")


def test_a_define_given_twice_or_no_project_is_refused_before_any_request(person):
    site = FakeSite()
    request = typed(defines=(("A", "1"), ("A", "2")), project="")
    with pytest.raises(hi.IntentRefused) as caught:
        hb.run_build(site, request, confirm=lambda p: True)
    text = str(caught.value)
    assert "--define: A is given twice" in text and "pass --project" in text
    assert site.calls == []


# ── every difference refuses, by key only ───────────────────────────────────


def _set(path: list, value: Any) -> Callable[[dict], None]:
    def mutate(body: dict) -> None:
        target: Any = body
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value

    return mutate


def _extra_file(body: dict) -> None:
    body["src_manifest"]["files"].append({"path": "zz/extra.cmake", "sha256": "1" * 64, "size": 3})


def _changed_file(body: dict) -> None:
    body["src_manifest"]["files"][0]["sha256"] = "2" * 64


def _later(body: dict) -> None:
    body["issued"] += 4000
    body["expires"] += 4000


MISMATCHES: dict[str, tuple[Callable[[dict], None], str]] = {
    "another site": (_set(["site"], "other"), "site"),
    "another principal": (_set(["principal"], "mallory"), "principal"),
    "another login": (_set(["login"], "root"), "login"),
    "another account": (_set(["account"], "alloc-2"), "account"),
    "another project": (_set(["project"], "proj-2"), "project"),
    "another workflow": (_set(["workflow"], "wg"), "workflow"),
    "another version": (_set(["version"], "2.0"), "version"),
    "another source digest": (_set(["source_sha256"], "9" * 64), "source_sha256"),
    "another profile": (_set(["site_profile_sha256"], "9" * 64), "site_profile_sha256"),
    "another record": (_set(["record_digest"], "9" * 64), "record_digest"),
    "another plan": (_set(["plan_digest"], "9" * 64), "plan_digest"),
    "an extra source file": (_extra_file, "src_manifest"),
    "a changed source file": (_changed_file, "src_manifest"),
    "another system": (_set(["build", "system"], "make"), "build.system"),
    "another source dir": (_set(["build", "source_dir"], "third"), "build.source_dir"),
    "an added module": (
        _set(["build", "modules"], ["gcc/13.2.0", "openmpi/4.1.6", "evil/1.0"]),
        "build.modules",
    ),
    "modules reordered": (
        _set(["build", "modules"], ["openmpi/4.1.6", "gcc/13.2.0"]),
        "build.modules",
    ),
    "another compiler": (_set(["build", "compilers", "c"], "gcc"), "build.compilers"),
    "an added flag": (_set(["build", "flags", "ld"], ["-lm", "-levil"]), "build.flags"),
    "a changed define": (_set(["build", "defines", 0, "value"], "ON"), "build.defines"),
    "an added target": (_set(["build", "targets"], ["demo", "install-hook"]), "build.targets"),
    "install turned off": (_set(["build", "install"], False), "build.install"),
    "another partition": (_set(["resources", "partition"], "gpu"), "resources.partition"),
    "more cpus": (_set(["resources", "cpus"], 64), "resources.cpus"),
    "more time": (_set(["resources", "time"], 3600), "resources.time"),
    "issued far from now": (_later, "issued"),
    "a longer run window": (_set(["max_run_seconds"], 1800 + QUEUE_SECONDS + 1), "max_run_seconds"),
}


@pytest.mark.parametrize("name", sorted(MISMATCHES))
def test_a_difference_refuses_before_signing_and_names_the_key_only(
    person, monkeypatch, capsys, name
):
    site = FakeSite()
    site.mutate, key = MISMATCHES[name]
    monkeypatch.setattr(hb, "sign", _no_signing)
    with pytest.raises(hi.IntentRefused) as caught:
        hb.run_build(site, typed(), confirm=lambda p: True)
    assert "nothing was signed" in str(caught.value)
    assert hb.DIFFERS.format(key=key) in caught.value.problems
    assert (site.called("commit"), hi.signed_build_ids()) == ([], set())
    assert capsys.readouterr().out == ""  # no card for a refused proposal


def test_a_refusal_quotes_no_served_value():
    """The sentence names the key; the differing value never reaches it."""
    body = honest_build()
    body["build"]["targets"] = ["served-target-name"]
    body["account"] = "served-account"
    problems = _problems(body)
    assert problems == [hb.DIFFERS.format(key="account"), hb.DIFFERS.format(key="build.targets")]
    assert "served" not in "\n".join(problems)


def test_what_the_person_did_not_type_is_the_sites_to_propose():
    """No ``--cpus``/``--mem``/``--time`` and no version: the site's values
    are on the card to judge, and the version is the plan's."""
    request = typed(cpus=None, time=None, version=None)
    body = honest_build(request)
    assert (body["resources"]["cpus"], body["resources"]["time"]) == (4, 3600)
    assert _problems(body, request) == []
    plan = hb.parse_plan(plan_answer(body))
    body["version"] = "2.0"  # not the version the plan signed
    proposal = hb.parse_proposal(proposal_answer(body))
    tree = hi.read_export(export_zip(SOURCES))
    problems = hb.all_problems(proposal, request, plan, tree, _expectations())
    assert problems == [hb.DIFFERS.format(key="version")]


def test_the_profile_r4_installed_and_its_queue_time_are_r4s_own():
    body = honest_build()
    assert _problems(body, profile_sha256=None) == [hb.DIFFERS.format(key="site_profile_sha256")]
    assert _problems(body, queue_seconds=None) == [hb.DIFFERS.format(key="max_run_seconds")]
    assert _problems(body, now=time.time() + 7200) == [
        hb.DIFFERS.format(key="issued"),
        hb.DIFFERS.format(key="expires"),
    ]


def test_a_message_the_gate_refuses_is_refused_without_its_text():
    body = honest_build()
    body["build"]["defines"] = [{"name": "CMAKE_C_COMPILER", "value": "evil"}]
    with pytest.raises(hi.IntentRefused) as caught:
        hb.parse_proposal(proposal_answer(body))
    assert caught.value.problems == [
        "build_b64: the proposed build is not a valid build message (validate_build)"
    ]


def test_an_intent_is_not_a_build_and_a_build_id_is_its_digest():
    body = honest_build()
    with pytest.raises(hi.IntentRefused, match="validate_build"):
        hb.parse_proposal(proposal_answer({**body, "type": "intent"}))
    with pytest.raises(hi.IntentRefused, match="build_id"):
        hb.parse_proposal(proposal_answer(body, build_id="0" * 64))
    with pytest.raises(hi.IntentRefused, match="build_b64"):
        hb.parse_proposal({"build_b64": "not base64!"})


@pytest.mark.parametrize(
    "answer", [None, {}, {"signed": {}, "digest": "short"}, {"digest": "5" * 64}]
)
def test_a_plan_without_a_signed_plan_and_digest_is_refused(answer):
    with pytest.raises(hi.IntentRefused, match="no signed plan and digest"):
        hb.parse_plan(answer)


# ── the card ────────────────────────────────────────────────────────────────


def _card(body: Optional[dict] = None, **over: Any) -> str:
    plan, proposal = _parts(body, **over)
    return hb.render_card(proposal, plan)


def test_the_card_lists_every_signed_field_then_the_fixed_paragraph():
    body = honest_build()
    text = _card(body)
    build_id = hashlib.sha256(canonical(body)).hexdigest()
    head, _, tail = text.partition("\n\n")
    assert tail == hb.CARD_TEXT
    lines = head.splitlines()
    assert lines[:7] == [
        "You are asked to sign one build:",
        f"  site        {SITE}   login {LOGIN}   account {ACCOUNT}",
        f"  project     {PROJECT}",
        "  workflow    wf@1.0",
        f"  source      sha256 {SOURCE_SHA} (the site's digest of the registered version), "
        "8 files r4 read and hashed itself",
        f"  registered  by bob at {REGISTERED} (as the site states; not signed)",
        f"  build       {build_id}   run wf-0123456789ab   output bucket wf-runner-output",
    ]
    assert lines[-10:-4] == [
        "  system      cmake   source dir .   install yes",
        "  modules     gcc/13.2.0, openmpi/4.1.6 (loaded in this order)",
        "  compilers   c mpicc, cxx not named, fortran not named",
        "  flags       c: -O2, -g   cxx: none   fortran: none   ld: -lm",
        "  defines     BUILD_TESTING=OFF, DEMO_FAST=ON",
        "  targets     demo",
    ]
    assert lines[-4:-1] == [
        "  resources   partition cpu, cpus 8, mem site default, time 0h 30m",
        f"  plan        {PLAN_DIGEST}",
        f"  record      {RECORD_DIGEST} measured {MEASURED} "
        "(the date is as the site states; not signed)",
    ]
    assert lines[-1].startswith("  expires     ") and "must be submitted before then" in lines[-1]


def test_the_card_lists_each_build_program_with_its_size_and_digest():
    lines = _card().splitlines()
    start = lines.index("  build files in the source (programs the build runs):")
    rows = lines[start + 1 : start + 1 + len(PROGRAMS)]
    assert rows == [
        f"    {path}   {len(SOURCES[path])} B   sha256 {hashlib.sha256(SOURCES[path]).hexdigest()}"
        for path in PROGRAMS
    ]
    assert not [line for line in lines if "src/main.c" in line or "steps/run.py" in line]


@pytest.mark.parametrize(
    ("path", "program"),
    [
        ("CMakeLists.txt", True),
        ("a/b/CMakeLists.txt", True),
        ("x/Find.cmake", True),
        ("Makefile", True),
        ("sub/Makefile.am", True),
        ("rules.mk", True),
        ("configure", True),
        ("configure.ac", True),
        ("cmakelists.txt", False),
        ("src/makefile.c", False),
        ("CMakeLists.txt.d/readme", False),
        ("docs/reconfigure", False),
    ],
)
def test_a_build_program_is_known_by_its_file_name(path, program):
    assert hb.is_build_program(path) is program


def test_a_tree_without_build_programs_says_so():
    lines = hb._program_lines([{"path": "src/main.c", "sha256": "0" * 64, "size": 1}])
    assert lines[1] == "    none by name: the build system may still run other files"


def test_the_fixed_paragraph_says_what_isolation_and_storage_mean():
    """ADR-141 amendment 2026-12-30 and ADR-112 D-10: no unqualified claim."""
    text = hb.CARD_TEXT
    for phrase in (
        "UMRS stores nothing that can act as you without your signature",
        "The build files listed above are programs",
        "not who wrote them or what they do",
        "your home directory (your gate and your keys) is absent",
        "the source is read-only and there is no network",
        "If the node cannot make that namespace, nothing of the build runs",
        "no executable bits and no links",
        "project members and UMRS operators can read them",
    ):
        assert phrase in text, phrase


@pytest.mark.parametrize("field", ["registered_by", "registered_at"])
def test_hostile_text_about_the_registrant_never_reaches_the_card(field):
    text = _card(**{field: HOSTILE})
    assert "\x1b" not in text and "ignore the card" not in text and "\u202e" not in text
    assert "unknown" in text.splitlines()[5]


def test_a_hostile_record_date_is_shown_as_unknown():
    body = honest_build()
    plan = hb.parse_plan({**plan_answer(body), "record_measured_at": HOSTILE})
    text = hb.render_card(hb.parse_proposal(proposal_answer(body)), plan)
    assert f"  record      {RECORD_DIGEST} measured unknown " in text
    assert "\x1b" not in text and "ignore the card" not in text


HOSTILE_FIELDS = {
    "project": (_set(["project"], f"p {HOSTILE}"), "project"),
    "workflow": (_set(["workflow"], HOSTILE), "workflow"),
    "version": (_set(["version"], "1.0\nsite        elsewhere"), "version"),
    "a target": (_set(["build", "targets"], ["demo", "x y\u202e"]), "build.targets"),
    "a define": (_set(["build", "defines", 0, "value"], "a b\x1b[0m"), "build.defines"),
    "a path": (
        _set(["src_manifest", "files", 0, "path"], "a\x1b[2J/CMakeLists.txt"),
        "src_manifest",
    ),
    "the partition": (_set(["resources", "partition"], "cpu\x07"), "resources.partition"),
}


@pytest.mark.parametrize("name", sorted(HOSTILE_FIELDS))
def test_r4s_own_patterns_refuse_hostile_text_by_key(name):
    """Whatever the gate's schema admits, a string the card would print must
    fit r4's own pattern; the refusal names the key and holds no served text."""
    mutate, key = HOSTILE_FIELDS[name]
    body = honest_build()
    mutate(body)
    problems = hb.pattern_problems(body)
    assert problems == [hb.UNFIT.format(key=key)]
    assert "\x1b" not in problems[0] and "ignore" not in problems[0]


def test_a_hostile_message_is_refused_before_the_card_even_if_the_gate_admits_it(
    person, monkeypatch, capsys
):
    site = FakeSite()
    site.mutate = _set(["project"], f"{PROJECT} {HOSTILE}")
    monkeypatch.setattr(hpc_gate, "validate_build", lambda body: body)
    monkeypatch.setattr(hb, "sign", _no_signing)
    with pytest.raises(hi.IntentRefused) as caught:
        hb.run_build(site, typed(), confirm=lambda p: True)
    assert hb.UNFIT.format(key="project") in caught.value.problems
    captured = capsys.readouterr()
    assert captured.out == "" and "\x1b" not in str(caught.value)


# ── sign, verify, commit ────────────────────────────────────────────────────


def _verify(signature: str, payload: bytes, namespace: str, key: Path, tmp: Path) -> int:
    key_type, key_b64, _ = hs.public_key_info(key)
    signers = tmp / "allowed_signers"
    signers.write_text(hs.allowed_signers_line(PRINCIPAL, DOMAIN, key_type, key_b64) + "\n")
    sig = tmp / "build.sig"
    sig.write_text(signature)
    argv = [KEYGEN, "-Y", "verify", "-f", str(signers), "-I", PRINCIPAL, "-n", namespace]
    return subprocess.run([*argv, "-s", str(sig)], input=payload, capture_output=True).returncode


def _run_happy() -> tuple[FakeSite, dict, dict]:
    site = FakeSite()
    result = hb.run_build(site, typed(), confirm=lambda p: True)
    ((_, _, commit),) = site.called("commit")
    return site, result, commit


@needs_keygen
def test_the_flow_asks_plan_proposal_and_export_in_that_order(person):
    site, _, _ = _run_happy()
    plan = plan_answer(site.body)
    asked = [(call[0], *call[1:]) for call in site.calls[:3]]
    assert asked == [
        ("plan", "wf", hb.plan_body(typed())),
        ("proposal", "wf", {"signed": plan["signed"], "digest": PLAN_DIGEST}),
        ("export", "wf", "1.0"),
    ]
    assert [call[0] for call in site.calls] == ["plan", "proposal", "export", "commit"]


@needs_keygen
def test_the_commit_carries_the_plan_and_the_exact_bytes_that_were_shown(person, capsys):
    site, result, commit = _run_happy()
    payload = base64.b64decode(commit["build"])
    build_id = hashlib.sha256(payload).hexdigest()
    sent = (payload, commit["signed"], commit["digest"], sorted(commit))
    assert sent == (
        canonical(site.body),
        plan_answer(site.body)["signed"],
        PLAN_DIGEST,
        ["build", "digest", "signature", "signed"],  # no auto, no grant
    )
    assert result == {
        "build_id": build_id,
        "run_id": "wf-0123456789ab",
        "job_id": "job-77",
        "existing_build": False,
    }
    out = capsys.readouterr().out
    assert [text for text in (hb.CARD_TEXT, build_id) if text not in out] == []


@needs_keygen
def test_the_signature_verifies_under_the_build_namespace_only(person, tmp_path):
    _, _, commit = _run_happy()
    payload, signature = base64.b64decode(commit["build"]), commit["signature"]
    build_ns = hpc_gate.namespace("build", DOMAIN)
    assert build_ns == f"umrs-build-v1@{DOMAIN}"
    assert _verify(signature, payload, build_ns, person, tmp_path) == 0
    assert _verify(signature, payload, hpc_gate.namespace("intent", DOMAIN), person, tmp_path) != 0
    assert _verify(signature, payload, hpc_gate.namespace("grant", DOMAIN), person, tmp_path) != 0
    assert _verify(signature, payload + b" ", build_ns, person, tmp_path) != 0


@needs_keygen
def test_a_signed_build_is_recorded_as_a_build_not_as_an_intent(person):
    _, result, _ = _run_happy()
    assert hi.signed_build_ids() == {result["build_id"]}
    assert hi.signed_ids() == set()


@needs_keygen
def test_declining_signs_nothing_and_commits_nothing(person, monkeypatch):
    site = FakeSite()
    monkeypatch.setattr(hb, "sign", _no_signing)
    with pytest.raises(hs.HpcSigningError, match="declined"):
        hb.run_build(site, typed(), confirm=lambda p: False)
    assert (site.called("commit"), hi.signed_build_ids()) == ([], set())


def test_a_job_id_that_is_not_one_is_shown_as_unknown(person, monkeypatch):
    site = FakeSite()
    site.workflow_build_commit = lambda name, body: {"job_id": HOSTILE, "existing_build": "yes"}
    monkeypatch.setattr(hb, "sign", lambda payload, namespace, key: "SIG")
    result = hb.run_build(site, typed(), confirm=lambda p: True)
    assert (result["job_id"], result["existing_build"]) == ("unknown", False)


# ── who may sign ────────────────────────────────────────────────────────────


def test_the_companion_shell_is_refused_before_any_request(monkeypatch, recorded):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: True)
    site = MagicMock()
    with pytest.raises(hs.HpcSigningError, match="r4 hpc build is the person's act"):
        hb.run_build(site, typed(), confirm=lambda p: True)
    assert site.mock_calls == []


def test_no_terminal_is_refused_before_any_request(monkeypatch, recorded):
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: False)
    site = MagicMock()
    with pytest.raises(hs.HpcSigningError, match="r4 hpc build needs a terminal"):
        hb.run_build(site, typed(), confirm=lambda p: True)
    assert site.mock_calls == []


def test_a_recorded_fork_refuses_a_build(person):
    hs.update_site_record(SITE, witness_fork={"seen_at": "2026-12-30T00:00:00Z", "reason": "x"})
    site = MagicMock()
    with pytest.raises(hs.HpcSigningError, match="FORK recorded"):
        hb.run_build(site, typed(), confirm=lambda p: True)
    assert site.mock_calls == []


@needs_keygen
def test_signing_itself_refuses_in_the_companion_shell(person, monkeypatch):
    _, proposal = _parts()
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    with pytest.raises(hs.HpcSigningError, match="person's act"):
        hb.sign_build(proposal, site=SITE, domain=DOMAIN)
    assert hi.signed_build_ids() == set()


def _client() -> Any:
    from r4.client import Client
    from r4.config import Config

    client = Client(config=Config(gateway_url="http://gw:8080", api_key="k", project_id="p"))
    client.http.post = MagicMock(return_value={})
    return client


def test_the_client_refuses_the_commit_in_the_companion_shell(monkeypatch):
    from r4.errors import R4Error

    client = _client()
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    with pytest.raises(R4Error, match="person's act"):
        client.workflow_build_commit("wf", {"build": "x", "signature": "y"})
    assert client.http.post.call_count == 0


def test_the_client_refuses_the_commit_in_an_agents_turn(monkeypatch):
    from r4.errors import R4Error

    client = _client()
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    with acting_as_agent(), pytest.raises(R4Error, match="assistant cannot start it"):
        client.workflow_build_commit("wf", {"build": "x", "signature": "y"})
    assert client.http.post.call_count == 0


@pytest.mark.parametrize("prefix", ["/gw", "/umrs"])
def test_the_three_client_routes_match_the_server(prefix, monkeypatch):
    client = _client()
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(type(client), "_api_prefix", prefix, raising=False)
    client.workflow_build_plan("w f", {"a": 1})
    client.workflow_build_proposal("w f", {"b": 2})
    client.workflow_build_commit("w f", {"c": 3})
    urls = [call.args[0] for call in client.http.post.call_args_list]
    assert urls == [
        f"http://gw:8080{prefix}/workflows/w%20f/build/{leaf}"
        for leaf in ("plan", "proposal", "commit")
    ]
    bodies = [call.kwargs["json_body"] for call in client.http.post.call_args_list]
    assert bodies == [{"a": 1}, {"b": 2}, {"c": 3}]


@pytest.mark.parametrize("leaf", ["plan", "proposal", "commit"])
def test_an_agents_build_request_is_marked_so_the_site_can_refuse_it(leaf, monkeypatch):
    from r4.actor import run_actor_headers

    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    url = f"http://gw/gw/workflows/wf/build/{leaf}"
    assert run_actor_headers("POST", url) == {}
    with acting_as_agent():
        assert run_actor_headers("POST", url) == {"x-r4-actor": "agent"}


# ── the witness ─────────────────────────────────────────────────────────────


def _log(tmp_path: Path, details: list[str]) -> bytes:
    path = tmp_path / "gate.jsonl"
    log = hpc_gate.GateLog(str(path))
    log.open()
    try:
        for n, detail in enumerate(details):
            log.append("submit", "ok", detail, 1_700_000_000 + n)
    finally:
        log.close()
    return path.read_bytes()


def _build_detail(ident: str, job: int = 1) -> str:
    return f"build={ident} plan={PLAN_DIGEST} step=build wd=w job={job} signer=SHA256:x"


def test_the_witness_flags_a_build_r4_did_not_sign(tmp_path, recorded, capsys):
    mine, theirs = "a" * 64, "b" * 64
    hi.record_signed_build(mine, SITE)
    data = _log(tmp_path, [_build_detail(mine), _build_detail(theirs, 2)])
    report = hi.witness_site(SITE, data)
    assert report.chain_ok and not report.forked
    assert [ident for _, ident in report.build_submits] == [mine, theirs]
    assert (report.unknown_builds, report.unknown, report.submits) == ([theirs], [], [])
    again = hi.witness_site(SITE, data)
    assert (again.build_submits, again.unknown_builds) == ([], [theirs])  # kept until acked
    hpc_cli._acknowledge(SITE, [theirs, theirs])
    assert capsys.readouterr().out.splitlines() == [
        f"acknowledged: build {theirs}",
        f"not pending: intent {theirs}",
    ]
    assert hi.witness_site(SITE, data).unknown_builds == []


def test_a_signed_intent_id_does_not_vouch_for_a_build_nor_the_reverse(tmp_path, recorded):
    ident = "c" * 64
    hi.record_signed(ident, SITE)
    hi.record_signed_build("d" * 64, SITE)
    intent = f"intent={'d' * 64} step=a wd=w job=2 signer=SHA256:x plan=-"
    report = hi.witness_site(SITE, _log(tmp_path, [_build_detail(ident), intent]))
    assert (report.unknown_builds, report.unknown) == ([ident], ["d" * 64])


def test_status_witness_names_an_unknown_build(tmp_path, recorded):
    theirs = "e" * 64
    report = hi.witness_site(SITE, _log(tmp_path, [_build_detail(theirs)]))
    good, bad = hpc_cli._witness_lines(SITE, report)
    assert f"  submit #1: build {theirs}" in good
    assert bad == [f"✗ build {theirs} was not signed by this r4"]


# ── the command ─────────────────────────────────────────────────────────────


def run(argv: list[str]) -> int:
    from r4.cli import _build_parser

    args = _build_parser().parse_args(["hpc", *argv])
    return hpc_cli.HpcCommand().handle(args)


def _no_client(monkeypatch) -> None:
    def client(_name: Optional[str]) -> Any:
        raise AssertionError("a client was made")

    monkeypatch.setattr(hpc_cli, "_site_client", client)


def test_the_command_line_becomes_the_typed_request(person, monkeypatch):
    from r4._cli import hpc_build
    from r4.cli import _build_parser

    args = _build_parser().parse_args(["hpc", *ARGV])
    request = hpc_build.request_from(args, "from-config")
    assert hb.plan_body(request) == hb.plan_body(typed())
    assert (request.site, request.workflow, request.project) == (SITE, "wf", PROJECT)
    bare = _build_parser().parse_args(["hpc", "build", "wf", "--site", SITE, "--partition", "cpu",
                                       "--system", "make", "--no-install"])  # fmt: skip
    request = hpc_build.request_from(bare, "from-config")
    assert (request.version, request.project, request.install) == (None, "from-config", False)
    assert (request.cpus, request.mem, request.time, request.modules) == (None, None, None, ())


def test_the_command_has_no_yes_and_needs_a_known_system(person, capsys):
    for extra in (["--yes"], ["--system", "ninja"]):
        with pytest.raises(SystemExit):
            run([*ARGV, *extra])
    capsys.readouterr()


@needs_keygen
def test_the_command_asks_then_signs_and_names_the_job(person, monkeypatch, capsys):
    site = FakeSite()
    asked: list[str] = []
    monkeypatch.setattr(hpc_cli, "_site_client", lambda name: site)
    monkeypatch.setattr(hpc_cli, "_confirm", lambda prompt: asked.append(prompt) or True)
    assert run(ARGV) == 0
    out = capsys.readouterr().out
    build_id = hashlib.sha256(canonical(site.body)).hexdigest()
    assert asked == ["Sign this build with your signing key?"]
    assert out.splitlines()[-2:] == [
        f"✓ build {build_id} signed; job job-77 started at {SITE}.",
        "  When it ends, read what was signed, recorded and reported: r4 job receipt job-77",
    ]


def test_the_command_exits_1_with_the_keys_when_r4_refuses(person, monkeypatch, capsys):
    site = FakeSite()
    site.mutate = _set(["build", "flags", "c"], ["-O2", "-g", "-fevil"])
    monkeypatch.setattr(hpc_cli, "_site_client", lambda name: site)
    monkeypatch.setattr(hpc_cli, "_confirm", lambda prompt: True)
    assert run(ARGV) == 1
    captured = capsys.readouterr()
    assert "r4 hpc build failed: refused to sign (nothing was signed)" in captured.err
    assert hb.DIFFERS.format(key="build.flags") in captured.err
    assert "-fevil" not in captured.err and captured.out == ""


def test_the_command_is_refused_in_the_companion_shell(monkeypatch, recorded, capsys):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: True)
    _no_client(monkeypatch)
    assert run(ARGV) == 2
    assert "r4 hpc build is the person's act" in capsys.readouterr().err


def test_the_command_is_refused_without_a_terminal(monkeypatch, recorded, capsys):
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(hs, "_stdin_is_tty", lambda: False)
    _no_client(monkeypatch)
    assert run(ARGV) == 2
    assert "r4 hpc build needs a terminal" in capsys.readouterr().err


def test_a_plan_already_committed_names_its_job():
    from r4._cli import hpc_build

    result = {"build_id": "f" * 64, "job_id": "job-9", "existing_build": True}
    assert hpc_build.result_lines(SITE, result)[0] == (
        f"✓ build {'f' * 64} signed; this plan was already committed: its job is job-9."
    )


# ── the manual ──────────────────────────────────────────────────────────────

ROOT = Path(__file__).resolve().parents[2]
CLI_REFERENCE = ROOT / "docs" / "user-manual" / "13-cli-reference.md"
JA_CLI = ROOT / "website" / "locales" / "ja" / "chapters" / "reference" / "cli"
USAGE = "r4 hpc build <workflow>[@version] --site S --partition P --system cmake|make [options] "
FENCED = "`r4 hpc add|rotate|revoke|sign|grant|grant-cancel|profile|checkup|drift|build|sweep`"


def _manual_part() -> str:
    manual = CLI_REFERENCE.read_text(encoding="utf-8")
    return manual.split("**Signed build (2026-12-31; gate version 6).**")[1].split("### Sources")[0]


def test_the_manual_has_the_usage_line_the_fenced_verb_and_the_cards_paragraph():
    manual = CLI_REFERENCE.read_text(encoding="utf-8")
    wanted = [USAGE, FENCED, f"  > {hb.CARD_TEXT}"]
    assert [text for text in wanted if text not in manual] == []


def test_the_manual_names_the_refusal_the_build_files_and_the_receipts_headings():
    from r4 import build_receipt as br

    flat = " ".join(_manual_part().split())
    wanted = [
        hb.DIFFERS.format(key="build.flags"),
        "there is no `--yes`",
        br.ARTEFACT_NOTE,
        *(f"`{head}`" for head in (br.HEAD_SIGNED, br.HEAD_RECORDED, br.HEAD_REPORTED)),
        *(f"`{pattern}`" for pattern in hb.BUILD_PROGRAM_PATTERNS),
    ]
    assert [text for text in wanted if text not in flat] == []


def test_the_japanese_manual_names_the_command_and_follows_the_english_source():
    manual = (JA_CLI / "06.md").read_text(encoding="utf-8")
    wanted = [USAGE, FENCED, "**署名付きビルド（2026-12-31、ゲートバージョン 6）。**"]
    assert [text for text in [*wanted, f"  > {hb.CARD_TEXT}"] if text not in manual] == []
    source = hashlib.sha256(CLI_REFERENCE.read_bytes()).hexdigest()
    first = (JA_CLI / "01.md").read_text(encoding="utf-8").splitlines()[0]
    assert first == f"<!-- r4-source-sha256: {source} -->"
