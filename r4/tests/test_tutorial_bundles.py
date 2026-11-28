"""The tutorial's Part 2 bundles pass what an upload checks (W0, 2026-11-23).

``docs/tutorial/workflows/seismic-wf`` and every failure-clinic bundle
``make_fault_set.FAULTS`` derives from it are built in memory and run
through ``r4 workflow lint`` (client), the r4 upload pre-check, and, where
UMRS is importable, the server's own ``_package_check``. ADR-113 made
``version`` a SemVer (MAJOR.MINOR.PATCH): the bundle's ``"1.0"`` was
refused by every current server while lint said OK.
"""

from __future__ import annotations

import copy
import json
import runpy
from pathlib import Path

import pytest

from r4.errors import R4Error
from r4.workflow_lint import lint_bundle_manifest
from r4.workflows import _check_upload_contract

_REPO = Path(__file__).resolve().parents[2]
_WORKFLOWS = _REPO / "docs" / "tutorial" / "workflows"
_BASE = _WORKFLOWS / "seismic-wf" / "workflow.json"


def _faults() -> dict:
    """make_fault_set.FAULTS: the docs script run as data (no module is
    registered, nothing is spliced onto sys.path; main() does not run)."""
    namespace = runpy.run_path(
        str(_WORKFLOWS / "make_fault_set.py"), run_name="tutorial_make_fault_set"
    )
    return namespace["FAULTS"]


def _base() -> dict:
    return json.loads(_BASE.read_text(encoding="utf-8"))


def _bundles() -> dict[str, dict]:
    """seismic-wf plus each fault, as make_fault_set builds them."""
    faults = _faults()
    built = {"seismic-wf": _base()}
    for name, (mutate, _symptom, _fix) in faults.items():
        wf = _base()
        wf["name"] = f"seismic-{name}"
        mutate(wf)
        built[name] = wf
    return built


_BUNDLES = _bundles()


def _lint_errors(wf: dict) -> list[str]:
    text = json.dumps(wf, indent=2)
    return [
        f"{d.code}: {d.message}"
        for d in lint_bundle_manifest(text, file_path="workflow.json")
        if d.severity == "error"
    ]


def _server_check():
    try:
        from umrs.server.file_handling import _package_check, _UploadRefused
    except ImportError:  # r4 CI without the umrs tree
        pytest.skip("umrs.server.file_handling is not importable: server half skipped")
    return _package_check, _UploadRefused


@pytest.mark.parametrize("name", sorted(_BUNDLES))
def test_the_tutorial_bundle_passes_r4_lint(name):
    assert _lint_errors(_BUNDLES[name]) == []


@pytest.mark.parametrize("name", sorted(_BUNDLES))
def test_the_tutorial_bundle_passes_the_upload_precheck(name):
    _check_upload_contract(json.dumps(_BUNDLES[name]).encode(), name)


@pytest.mark.parametrize("name", sorted(_BUNDLES))
def test_the_tutorial_bundle_passes_the_server_package_check(name):
    package_check, _refused = _server_check()
    _warnings, version = package_check(json.dumps(_BUNDLES[name]).encode())
    assert version == _BUNDLES[name]["version"]


def _two_part_version() -> dict:
    wf = copy.deepcopy(_BUNDLES["seismic-wf"])
    wf["version"] = "1.0"
    return wf


def test_lint_refuses_a_two_part_version_naming_adr113_and_the_fix():
    errors = _lint_errors(_two_part_version())
    assert len(errors) == 1
    assert errors[0].startswith("invalid_version: ")
    assert "ADR-113" in errors[0] and "1.0.0" in errors[0]
    assert "bump the patch version" in errors[0]


def test_lint_points_at_the_version_line():
    text = json.dumps(_two_part_version(), indent=2)
    (diag,) = [d for d in lint_bundle_manifest(text, file_path="w") if d.severity == "error"]
    assert '"version"' in text.splitlines()[diag.line - 1]


def test_the_upload_precheck_refuses_a_two_part_version():
    with pytest.raises(R4Error, match=r"version: must be a semantic version .*ADR-113"):
        _check_upload_contract(json.dumps(_two_part_version()).encode(), "seismic-wf")


def test_the_server_refuses_what_lint_refuses():
    package_check, refused = _server_check()
    with pytest.raises(refused):
        package_check(json.dumps(_two_part_version()).encode())


@pytest.mark.parametrize("version", ["1.0.0", "0.1.0", "2.10.3-rc.1"])
def test_lint_accepts_semver(version):
    wf = copy.deepcopy(_BUNDLES["seismic-wf"])
    wf["version"] = version
    assert not [e for e in _lint_errors(wf) if e.startswith("invalid_version")]


@pytest.mark.parametrize("version", [None, "", "1", "1.0", "v1.0.0", "01.0.0", 1.0])
def test_lint_refuses_what_umrs_refuses(version):
    wf = copy.deepcopy(_BUNDLES["seismic-wf"])
    if version is None:
        wf.pop("version", None)
    else:
        wf["version"] = version
    assert [e for e in _lint_errors(wf) if e.startswith("invalid_version")]


def test_the_semver_rule_is_the_one_umrs_enforces():
    try:
        from umrs.server.workflow_versions import SEMVER_RE as umrs_semver
    except ImportError:
        pytest.skip("umrs.server.workflow_versions is not importable: drift check skipped")
    from r4.workflow_lint import SEMVER_RE

    assert SEMVER_RE.pattern == umrs_semver.pattern
