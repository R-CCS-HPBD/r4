"""Every remote GitHub Action is pinned to a full 40-hex commit SHA.

Short hexadecimal refs once broke ``docs-vercel.yaml`` before any step ran
(2026-11-19). Floating tags and branches also let upstream changes alter CI
without a repository review. Keep the original version in a comment beside
each pin; the public-export workflow templates follow the same policy because
the exporter installs them as active workflows.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path
from typing import NamedTuple

import pytest
import yaml
from yaml.nodes import MappingNode, Node, ScalarNode, SequenceNode

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW_DIRS = (
    ROOT / ".github" / "workflows",
    ROOT / "scripts" / "public_export" / "public-workflows",
)
REMOTE_PREFIX = re.compile(r"^[\w.-]+/[\w./-]+@")
REMOTE_USE = re.compile(r"^([\w.-]+/[\w./-]+)@([^\s#]+)$")
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")
VERSION_COMMENT = re.compile(r"(?:^|[ \t])#[^\n]*?\b(v\d[\w.-]*)")
QUOTED = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\'\'|[^\'])*\'')


class ActionUse(NamedTuple):
    value: str
    line: int
    column: int
    end: int
    style: str | None


def _remote_uses(node: Node | None) -> Iterator[ActionUse]:
    if isinstance(node, MappingNode):
        for key, value in node.value:
            if key.value == "uses" and isinstance(value, ScalarNode):
                if REMOTE_PREFIX.match(value.value):
                    yield ActionUse(
                        value.value,
                        value.start_mark.line,
                        value.start_mark.column,
                        value.end_mark.column,
                        value.style,
                    )
            else:
                yield from _remote_uses(value)
    elif isinstance(node, SequenceNode):
        for value in node.value:
            yield from _remote_uses(value)


def _action_version(text: str, use: ActionUse, uses: list[ActionUse]) -> str:
    if use.style in (">", "|"):
        return ""
    line = text.splitlines()[use.line]
    later = [other.column for other in uses if other.line == use.line and other.column > use.column]
    end = min(later, default=len(line))
    unquoted = QUOTED.sub("", line[use.end : end])
    match = VERSION_COMMENT.search(unquoted)
    return match.group(1) if match else ""


def _bad_pins(text: str) -> list[str]:
    bad = []
    uses = list(_remote_uses(yaml.compose(text)))
    for use in uses:
        match = REMOTE_USE.fullmatch(use.value)
        ref = match.group(2) if match else ""
        if not FULL_SHA.fullmatch(ref) or not _action_version(text, use, uses):
            bad.append(use.value)
    return bad


def _pins_by_version(directory: Path) -> dict[tuple[str, str], set[str]]:
    pins: dict[tuple[str, str], set[str]] = {}
    for path in sorted([*directory.glob("*.yaml"), *directory.glob("*.yml")]):
        text = path.read_text()
        uses = list(_remote_uses(yaml.compose(text)))
        for use in uses:
            match = REMOTE_USE.fullmatch(use.value)
            if match:
                action, ref = match.groups()
                version = _action_version(text, use, uses)
                pins.setdefault((action, version), set()).add(ref)
    return pins


def _template_mismatches(
    active: dict[tuple[str, str], set[str]],
    templates: dict[tuple[str, str], set[str]],
) -> list[str]:
    problems = []
    for key, refs in sorted(templates.items()):
        action, version = key
        active_versions = {candidate for candidate, _ in active if candidate == action}
        if active_versions and (key not in active or refs != active[key]):
            expected = sorted(active.get(key, set()))
            problems.append(f"{action}@{version}: export {sorted(refs)} != active {expected}")
    return problems


def test_every_remote_action_is_full_sha_pinned():
    offenders = []
    for directory in WORKFLOW_DIRS:
        paths = sorted([*directory.glob("*.yaml"), *directory.glob("*.yml")])
        for path in paths:
            relative = path.relative_to(ROOT)
            offenders += [f"{relative}: {pin}" for pin in _bad_pins(path.read_text())]
    assert not offenders, "actions not pinned to full commit SHAs:\n" + "\n".join(offenders)


def test_bad_pin_detector():
    assert _bad_pins("      uses: actions/setup-node@49933ea0108b1c8f8919284d7f90d164ab1a53 # v4")
    assert _bad_pins("      - uses: actions/checkout@v5")
    assert _bad_pins("      - uses: aquasecurity/trivy-action@master")
    assert _bad_pins("      - uses: octo/repo/.github/workflows/ci.yaml@v5")
    assert not _bad_pins(
        "      uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4"
    )
    assert not _bad_pins("    uses: ./.github/workflows/reusable.yaml")


def test_pin_detector_covers_yaml_forms():
    sha = "fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09"
    assert _bad_pins("- {uses: actions/checkout@v5}")
    assert _bad_pins("uses: 'actions/checkout@v5'")
    assert _bad_pins('uses: "actions/checkout@v5"')
    assert _bad_pins("'uses': actions/checkout@v5")
    assert _bad_pins("uses: >-\n  actions/checkout@v5")
    assert not _bad_pins(f"- {{uses: actions/checkout@{sha}}} # v5")
    assert not _bad_pins(f"uses: 'actions/checkout@{sha}' # v5")
    assert _bad_pins(f"uses: >-\n  actions/checkout@{sha} # v5")


def test_pin_detector_requires_a_version_comment():
    sha = "fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09"
    assert _bad_pins(f"uses: actions/checkout@{sha}")


def test_version_comments_belong_to_their_own_source_occurrence():
    sha = "fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09"
    assert _bad_pins(f"uses: actions/checkout@{sha}\n# v5")
    assert _bad_pins(f"# uses: actions/checkout@v5\nuses: actions/checkout@{sha}")
    duplicate = f"- {{uses: actions/checkout@{sha}}}\n- {{uses: actions/checkout@{sha}}} # v5"
    assert _bad_pins(duplicate)
    same_line = f"- [{{uses: actions/checkout@{sha}}}, {{uses: actions/checkout@{sha}}}] # v5"
    assert _bad_pins(same_line)
    assert not _bad_pins(f"- {{uses: actions/checkout@{sha}, name: checkout}} # v5")
    assert _bad_pins(f"uses: >- # v5\n  actions/checkout@{sha}")


def test_version_comments_must_be_yaml_comments():
    sha = "fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09"
    assert _bad_pins(f'uses: "actions/checkout@{sha} # v5"')
    assert _bad_pins(f'- {{uses: actions/checkout@{sha}, name: "# v5"}}')
    assert _bad_pins(f'uses: "actions/checkout@{sha} trailing # v5"')
    assert _bad_pins(f"- {{uses: actions/checkout@{sha}, name: issue#v5}}")


def test_public_export_pins_track_active_dependabot_updates():
    active = _pins_by_version(WORKFLOW_DIRS[0])
    templates = _pins_by_version(WORKFLOW_DIRS[1])
    problems = _template_mismatches(active, templates)
    assert not problems, "backport active action pins to public-export:\n" + "\n".join(problems)


def test_public_export_sync_detects_version_and_ref_divergence(
    monkeypatch: pytest.MonkeyPatch,
):
    shared = "a26af69be951a213d495a4c3e4e4022e16d87065"
    old = "fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09"
    new = "d23441a48e516b6c34aea4fa41551a30e30af803"
    active = {
        ("actions/checkout", "v6"): {new},
        ("actions/setup-python", "v5"): {shared},
    }
    templates = {
        ("actions/checkout", "v5"): {old},
        ("actions/setup-python", "v5"): {shared},
    }
    monkeypatch.setitem(
        globals(),
        "_pins_by_version",
        lambda directory: active if directory == WORKFLOW_DIRS[0] else templates,
    )
    with pytest.raises(AssertionError):
        test_public_export_pins_track_active_dependabot_updates()

    active = {
        ("actions/checkout", "v5"): {old, new},
        ("actions/setup-python", "v5"): {shared},
    }
    templates[("actions/checkout", "v5")] = {old}
    monkeypatch.setitem(
        globals(),
        "_pins_by_version",
        lambda directory: active if directory == WORKFLOW_DIRS[0] else templates,
    )
    with pytest.raises(AssertionError):
        test_public_export_pins_track_active_dependabot_updates()


def test_dependabot_updates_active_action_pins():
    config = yaml.safe_load((ROOT / ".github" / "dependabot.yml").read_text())
    assert config == {
        "version": 2,
        "updates": [
            {
                "package-ecosystem": "github-actions",
                "directory": "/",
                "schedule": {"interval": "weekly"},
            }
        ],
    }
