"""Fleet-literal ratchet (S-D62-5, decisions-2026-11-24 §1 and §5).

Self-hosting rule: site specifics live in config, never in code. The hosted
fleet (RIKEN R-CCS fronts, RIKYU, their hosts, partitions and domains) is one
P3 instance whose site files live in r4-ops and the per-site deploy
directories; a stand-alone (P1) or own-HPC (P2) deployment must not inherit
our hosts from core code or default config.

This test scans the exported code roots and the default config, minus test
files, paths the public export drops (scripts/public_export/exclude.txt) and
the explicit SITE_FILES allowlist, for the FLEET_LITERALS patterns. Each
(path, literal) count must not exceed tests/fleet_literals_baseline.json,
which was seeded from the tree on 2026-11-24 and may only shrink:

* a new literal, or more of an existing one, fails (fix it: move the value
  to site config);
* removing literals also fails until the baseline is lowered, so the gain
  is locked in. Lower it with
  ``PYTHONPATH=r4/src python tests/test_no_fleet_literals.py --shrink``;
  that command never raises a count and never adds a path.

Read-only: lists files with ``git ls-files`` (GIT_* stripped, so a commit
hook's GIT_INDEX_FILE cannot leak in) and reads them; writes nothing.
"""

from __future__ import annotations

import fnmatch
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASELINE = ROOT / "tests" / "fleet_literals_baseline.json"
EXPORT_EXCLUDE = ROOT / "scripts" / "public_export" / "exclude.txt"

# Core code that ships in the public export (parent) or the public UMRS
# repository (umrs submodule).
CODE_ROOTS: tuple[str, ...] = (
    "r4/src",
    "r4-contracts/src",
    "gateway",
    "packages",
    "mcp-servers",
    "mcp-apps",
    "vscode-extension/src",
    "engines",
    "umrs/src",
    "umrs/protocol/src",
    "umrs/packages",
)
# Default config a self-hoster starts from (P1 stand-alone, chart, the shared
# and template front scripts). The per-site directories (umrs/deploy/rccs,
# bdrt, octopus, ai4s, hpbd-atom, *-front, extdb) are site files: not scanned.
DEFAULT_CONFIG_ROOTS: tuple[str, ...] = (
    "deploy/standalone",
    "helm",
    "umrs/deploy/_common",
    "umrs/deploy/templates",
    "umrs/deploy/local",
    "umrs/deploy/umrs-front",
)
# Config/site files inside a scanned root: allowed to name the fleet, by
# design. Every entry needs its reason. This list does not grow to absorb a
# regression; a site value belongs in such a file, not the other way round.
SITE_FILES: tuple[str, ...] = (
    # The hosted site's own packaged profile (ADR-107). Only this one: the
    # other packaged profiles (compose-dev, lab-podman, k8s-cluster) are the
    # P1/P2 defaults and stay scanned (review 2026-11-24: the former
    # site_profiles/* glob exempted them too).
    "umrs/src/umrs/orchestrator/site_profiles/rccs-cloud.yaml",
)

CODE_SUFFIXES = frozenset(
    {
        ".py", ".pyi", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".sh", ".bash",
        ".slurm", ".sql", ".yaml", ".yml", ".json", ".toml", ".cfg", ".ini",
        ".env", ".j2", ".conf", ".tpl", ".html",
    }
)  # fmt: skip
# Bare names; "Dockerfile.gpu" / "Containerfile.vision" count too, and a
# ".example" template counts as the file it templates ("env.example").
CODE_NAMES = frozenset({"Dockerfile", "Containerfile", "Makefile", "env"})
TEST_DIRS = frozenset({"tests", "test", "__tests__", "fixtures"})

_I = re.IGNORECASE
# Named fleet literals. "R-CCS-HPBD" (the public GitHub organization that
# hosts the export) is not a fleet literal. The rccs lookarounds are case
# sensitive so a camel-case identifier ("isRccsCloud", "rccsCloud") counts.
FLEET_LITERALS: dict[str, re.Pattern[str]] = {
    "riken-domain": re.compile(r"riken\.jp", _I),
    "rikyu": re.compile(r"rikyu", _I),
    "rccs": re.compile(
        r"(?:(?<![A-Za-z0-9])|(?<=[a-z0-9])(?=R))(?i:r-?ccs)(?![a-z0-9]|(?i:-hpbd))"
    ),
    "bdrt": re.compile(r"bdrt", _I),
    "octopus": re.compile(r"octopus", _I),
    "ai4s": re.compile(r"ai4s", _I),
    "fugaku": re.compile(r"fugaku", _I),
    "partition": re.compile(r"ng-dgx-[a-z0-9]+|ai-pro6000|(?<![a-z0-9])ai-h100-\d+", _I),
    "fleet-host": re.compile(
        r"(?<![a-z0-9])data0(?![a-z0-9])|nimbus-\d|hpbd-atom|spark-atom|atop-0", _I
    ),
    "internal-ip": re.compile(r"\b(?:10\.129|10\.134|172\.19)\.\d{1,3}\.\d{1,3}\b"),
    # RIKEN's public /16: the fronts' own addresses and their CIDR.
    "riken-net": re.compile(r"\b134\.160\.\d{1,3}\.\d{1,3}\b"),
    # Site accounts and groups, and the operator's deploy home on the fronts.
    "site-account": re.compile(r"\b(?:e[a]0022|rk[pu]\d{5})\b|/(?:home|Users)/mnag[a]so\b"),
    # Character classes keep this file clean for the export gate's own scan.
    "site-path": re.compile(r"/lvs[0]/|/work/hps[0]/"),
}

Counts = dict[str, dict[str, int]]


def _is_test_path(rel: str) -> bool:
    parts = rel.split("/")
    name = parts[-1]
    if TEST_DIRS.intersection(parts[:-1]) or name == "conftest.py":
        return True
    if ".test." in name or ".spec." in name:
        return True
    # Under a src/ tree a test_*.py name is a shipped module
    # (r4/src/r4/companion/test_fix_loop.py), not a test.
    by_name = name.startswith("test_") or name.endswith("_test.py")
    return by_name and "src" not in parts[:-1]


def _is_code(rel: str) -> bool:
    name = rel.rsplit("/", 1)[-1].removesuffix(".example")
    if name.split(".", 1)[0] in CODE_NAMES:
        return True
    suffix = Path(name).suffix or ("." + name.lstrip(".") if name.startswith(".") else "")
    return suffix in CODE_SUFFIXES


def _export_excluded(rel: str, rules: list[str]) -> bool:
    for rule in rules:
        if rule.endswith("/") and (rel + "/").startswith(rule):
            return True
        if fnmatch.fnmatchcase(rel, rule):
            return True
    return False


def _load_rules(path: Path) -> list[str]:
    if not path.is_file():
        return []
    lines = (ln.split("#", 1)[0].strip() for ln in path.read_text().splitlines())
    return [ln for ln in lines if ln]


def in_scope(rel: str, rules: list[str]) -> bool:
    """A scanned file: code or config, not a test, exported, not a site file."""
    if not _is_code(rel) or _is_test_path(rel):
        return False
    if any(fnmatch.fnmatchcase(rel, glob) for glob in SITE_FILES):
        return False
    return not _export_excluded(rel, rules)


def tracked_files(root: Path, roots: tuple[str, ...]) -> list[str]:
    """Tracked files under *roots*, the umrs submodule included when present."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    out = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z", "--recurse-submodules", "--", *roots],
        check=True,
        capture_output=True,
        env=env,
    ).stdout.decode()
    return sorted(p for p in out.split("\0") if p)


def scan_text(text: str) -> dict[str, int]:
    """Occurrences of each fleet literal in *text* (zero counts omitted)."""
    counts = {name: len(rx.findall(text)) for name, rx in FLEET_LITERALS.items()}
    return {name: n for name, n in counts.items() if n}


def scan_tree(root: Path, paths: list[str], rules: list[str]) -> Counts:
    found: Counts = {}
    for rel in paths:
        target = root / rel
        if not in_scope(rel, rules) or not target.is_file():
            continue
        hits = scan_text(target.read_text(encoding="utf-8", errors="replace"))
        if hits:
            found[rel] = hits
    return found


def load_baseline(path: Path) -> Counts:
    data = json.loads(path.read_text())
    return {rel: dict(names) for rel, names in data["entries"].items()}


def regressions(found: Counts, baseline: Counts) -> list[str]:
    """(path, literal) pairs above their baseline count: new literals."""
    out: list[str] = []
    for rel, names in sorted(found.items()):
        allowed = baseline.get(rel, {})
        for name, n in sorted(names.items()):
            if n > allowed.get(name, 0):
                out.append(f"{rel}: {name} x{n} (baseline {allowed.get(name, 0)})")
    return out


def stale(found: Counts, baseline: Counts, umrs_present: bool) -> list[str]:
    """Baseline counts above what the tree has (lower them: ratchet down).

    Every row counts, a deleted directory's too; only an uninitialized umrs
    submodule makes no umrs/ row stale.
    """
    out: list[str] = []
    for rel, names in sorted(baseline.items()):
        if rel.startswith("umrs/") and not umrs_present:
            continue
        have = found.get(rel, {})
        for name, n in sorted(names.items()):
            if have.get(name, 0) < n:
                out.append(f"{rel}: {name} baseline {n}, tree {have.get(name, 0)}")
    return out


def shrink(found: Counts, baseline: Counts) -> Counts:
    """The baseline lowered to the tree: never raises a count, never adds."""
    out: Counts = {}
    for rel, names in baseline.items():
        lowered = {k: min(n, found.get(rel, {}).get(k, 0)) for k, n in names.items()}
        kept = {k: n for k, n in lowered.items() if n}
        if kept:
            out[rel] = kept
    return out


def _umrs_present(root: Path, paths: list[str]) -> bool:
    return any(p.startswith("umrs/") and (root / p).is_file() for p in paths)


def _scan_repo() -> tuple[Counts, bool]:
    paths = tracked_files(ROOT, CODE_ROOTS + DEFAULT_CONFIG_ROOTS)
    return scan_tree(ROOT, paths, _load_rules(EXPORT_EXCLUDE)), _umrs_present(ROOT, paths)


def _write_baseline(entries: Counts) -> None:
    payload = json.loads(BASELINE.read_text())
    payload["entries"] = dict(sorted(entries.items()))
    BASELINE.write_text(json.dumps(payload, indent=2, sort_keys=False) + "\n")


# --------------------------------------------------------------------- tests


@pytest.fixture(scope="module")
def repo_scan() -> tuple[Counts, bool]:
    return _scan_repo()


def test_no_new_fleet_literals(repo_scan: tuple[Counts, bool]) -> None:
    found, _ = repo_scan
    bad = regressions(found, load_baseline(BASELINE))
    assert not bad, (
        "fleet literals in core code or default config (site specifics belong in "
        "site config, decisions-2026-11-24 §1):\n  " + "\n  ".join(bad)
    )


def test_baseline_only_shrinks(repo_scan: tuple[Counts, bool]) -> None:
    found, umrs_present = repo_scan
    gone = stale(found, load_baseline(BASELINE), umrs_present)
    assert not gone, (
        "fleet literals were removed; lock the gain in with "
        "`PYTHONPATH=r4/src python tests/test_no_fleet_literals.py --shrink`:\n  "
        + "\n  ".join(gone)
    )


def umrs_gap(baseline: Counts, umrs_present: bool) -> str:
    """Why the umrs half went unchecked, or "" when it was scanned."""
    rows = sum(1 for rel in baseline if rel.startswith("umrs/"))
    if umrs_present or not rows:
        return ""
    return f"umrs submodule not populated: {rows} umrs baseline rows and every umrs regression unchecked"


def test_umrs_half_was_scanned(repo_scan: tuple[Counts, bool]) -> None:
    # Review 2026-11-24: a hosted runner without the umrs checkout (ci.yaml
    # fetches it only when CI_RUNS_ON is set) passed with no sign; now the
    # run shows a skip with the reason.
    gap = umrs_gap(load_baseline(BASELINE), repo_scan[1])
    if gap:
        pytest.skip(gap)


def test_umrs_gap_names_the_unchecked_rows() -> None:
    baseline = {"umrs/src/a.py": {"bdrt": 1}, "r4/src/b.py": {"rikyu": 1}}
    assert "1 umrs baseline rows" in umrs_gap(baseline, umrs_present=False)
    assert umrs_gap(baseline, umrs_present=True) == ""
    assert umrs_gap({"r4/src/b.py": {"rikyu": 1}}, umrs_present=False) == ""


def test_baseline_has_no_packaged_institutional_default() -> None:
    entries = load_baseline(BASELINE)
    assert "r4/src/r4/source_locality.py" not in entries
    assert all(n > 0 for names in entries.values() for n in names.values())
    assert set().union(*entries.values()) <= set(FLEET_LITERALS)


def test_scope_excludes_tests_site_files_and_unexported() -> None:
    rules = ["docs/development/", "tools/config_drift_validator.py"]
    assert in_scope("r4/src/r4/x.py", rules)
    assert not in_scope("r4/src/r4/tests/test_x.py", rules)
    assert not in_scope("vscode-extension/src/a.test.ts", rules)
    assert not in_scope("umrs/src/umrs/orchestrator/site_profiles/rccs-cloud.yaml", rules)
    assert not in_scope("tools/config_drift_validator.py", rules)
    assert not in_scope("r4/src/r4/notes.md", rules)


@pytest.mark.parametrize(
    ("text", "name"),
    [
        ('HOST = "api.rikyu.r-ccs.riken.jp"', "riken-domain"),
        ("partition: ng-dgx-m3", "partition"),
        ("RCCS_SKIP_CDI=1", "rccs"),
        ("ssh nimbus-0", "fleet-host"),
        ("root = '/lvs" + "0/dne1'", "site-path"),
        ("dial 10.12" + "9.0.31:25432", "internal-ip"),
        ("S3=http://134.16" + "0.189.136:50009", "riken-net"),
        ("SSH_TARGET=e" + "a0022@front", "site-account"),
        ("const isR" + "ccsCloud = true", "rccs"),
        ("r" + "ccsCloud()", "rccs"),
    ],
)
def test_scan_text_names_the_literal(text: str, name: str) -> None:
    assert scan_text(text).get(name, 0) >= 1


def test_public_org_and_plain_words_are_not_literals() -> None:
    assert scan_text("https://github.com/R-CCS-HPBD/r4 data01 parcels") == {}


def _fixture_tree(tmp_path: Path, rel: str, text: str) -> Counts:
    target = tmp_path / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text)
    return scan_tree(tmp_path, [rel], [])


def test_new_literal_in_a_fixture_fails(tmp_path: Path) -> None:
    found = _fixture_tree(tmp_path, "r4/src/r4/new.py", 'URL = "https://llm.ai.riken.jp"\n')
    assert regressions(found, {}) == ["r4/src/r4/new.py: riken-domain x1 (baseline 0)"]
    more = {"r4/src/r4/new.py": {"riken-domain": 2}}
    assert regressions(more, {"r4/src/r4/new.py": {"riken-domain": 1}})


def test_literal_in_site_file_or_test_passes(tmp_path: Path) -> None:
    site = "umrs/src/umrs/orchestrator/site_profiles/rccs-cloud.yaml"
    assert _fixture_tree(tmp_path, site, "login: nimbus-0\n") == {}
    assert _fixture_tree(tmp_path, "r4/src/r4/tests/test_a.py", "x = 'bdrt'\n") == {}


def test_shrink_never_raises_or_adds() -> None:
    baseline = {"a.py": {"rikyu": 2, "bdrt": 1}, "b.py": {"ai4s": 1}}
    found = {"a.py": {"rikyu": 5}, "c.py": {"rccs": 1}}
    assert shrink(found, baseline) == {"a.py": {"rikyu": 2}}
    assert stale(found, baseline, umrs_present=False) == [
        "a.py: bdrt baseline 1, tree 0",
        "b.py: ai4s baseline 1, tree 0",
    ]


def test_stale_skips_only_an_absent_umrs() -> None:
    # Review 2026-11-24: a row whose whole directory was deleted used to be
    # skipped, so it lingered and a re-added file could carry its count back.
    baseline = {"gateway/nginx/Dockerfile": {"fleet-host": 1}, "umrs/src/a.py": {"bdrt": 1}}
    assert stale({}, baseline, umrs_present=False) == [
        "gateway/nginx/Dockerfile: fleet-host baseline 1, tree 0"
    ]
    assert len(stale({}, baseline, umrs_present=True)) == 2


def test_scope_covers_default_profiles_templates_and_src_modules() -> None:
    # Review 2026-11-24: each of these was silently out of scope.
    for rel in (
        "umrs/src/umrs/orchestrator/site_profiles/compose-dev.yaml",
        "umrs/deploy/templates/frontend-multi-hpc/env.example",
        "deploy/standalone/env/secrets.env.example",
        "deploy/standalone/.env",
        "umrs/src/umrs/vision_service/Containerfile.vision",
        "mcp-apps/apps/job-monitor/index.html",
        "r4/src/r4/companion/test_fix_loop.py",
    ):
        assert in_scope(rel, []), rel
    assert not in_scope("gateway/sidecar/test_sidecar.py", [])
    assert not in_scope("deploy/standalone/.gitignore", [])


def main(argv: list[str]) -> int:
    """``--shrink`` lowers the baseline to the tree; it never raises it."""
    if argv != ["--shrink"]:
        print(__doc__)
        return 2
    found, _ = _scan_repo()
    _write_baseline(shrink(found, load_baseline(BASELINE)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
