#!/usr/bin/env python3
"""Agreement check between r4's and UMRS-org's umrs test verdicts (U4-f).

ADR-117 §7.3 / plan U4: r4 keeps its UMRS jobs until 10 consecutive umrs
commits where both pipelines agree. Inputs are the two JUnit files for the
same umrs commit: r4's ``junit-umrs`` (core + umrs-r4 + the r4 client, no
real DB/S3 test env) and UMRS-org's ``junit-r4-ext`` (core + umrs-r4, real
Postgres and SeaweedFS).

Test ids are ``module.Class::name`` with the layout prefixes dropped (r4 runs
the suite under its own rootdir, UMRS-org under the umrs root). Rules:

* **disagreement** (fails the check): the same id passed on one side and
  failed or errored on the other.
* **allowed, reported**: r4 skipped a test UMRS-org ran (UMRS-org is the
  stricter run: it has the DB/S3 env r4 lacks); a module only one side
  collects (the r4-client files, the extension's own tests); ids one side
  deselects inside a module both ran.
* **skip bound** (fails the check): UMRS-org skips more than r4 does.

Usage: python scripts/ci/umrs_agreement.py R4_JUNIT UMRS_ORG_JUNIT
Exit 0 when the two agree; prints a summary either way.
"""

from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

_LAYOUT = {"umrs", "tests", "packages", "umrs-r4"}
_FAILED = {"failed", "error"}


def normalise(classname: str, name: str) -> tuple[str, str]:
    """(module, id) with the layout prefixes dropped from the classname.

    A module-level entry (a collection error or skip) has no classname and
    names the module itself (``umrs.tests.test_x``): its id is ``test_x::``.
    """
    if not classname:
        classname, name = name, ""
    parts = classname.split(".")
    while parts and parts[0] in _LAYOUT:
        parts.pop(0)
    module = next((p for p in parts if p.startswith("test_")), ".".join(parts))
    return module, f"{'.'.join(parts)}::{name}"


def _outcome(case: ET.Element) -> str:
    tags = {child.tag for child in case}
    for tag in ("error", "failure", "skipped"):
        if tag in tags:
            return {"failure": "failed"}.get(tag, tag)
    return "passed"


def load(path: Path) -> dict[str, tuple[str, str]]:
    """id -> (module, outcome)."""
    results = {}
    for case in ET.parse(path).getroot().iter("testcase"):
        module, test_id = normalise(case.get("classname") or "", case.get("name") or "")
        results[test_id] = (module, _outcome(case))
    return results


def compare(r4: dict, org: dict) -> dict[str, list]:
    """Disagreements and the allowed differences, by kind."""
    report: dict[str, list] = {"disagree": [], "r4_skipped_org_ran": [], "one_side": []}
    for test_id in sorted(r4.keys() & org.keys()):
        a, b = r4[test_id][1], org[test_id][1]
        if {a, b} & _FAILED and "passed" in {a, b}:
            report["disagree"].append((test_id, a, b))
        elif a == "skipped" and b == "passed":
            report["r4_skipped_org_ran"].append(test_id)
    report["one_side"] = sorted(r4.keys() ^ org.keys())
    return report


def _skips(results: dict) -> int:
    return Counter(outcome for _, outcome in results.values())["skipped"]


def verdict(r4: dict, org: dict) -> tuple[bool, list[str]]:
    report = compare(r4, org)
    lines = [
        f"tests: r4 {len(r4)}, UMRS-org {len(org)}, common {len(r4.keys() & org.keys())}",
        f"skips: r4 {_skips(r4)}, UMRS-org {_skips(org)}",
        f"r4 skipped, UMRS-org ran: {len(report['r4_skipped_org_ran'])} (allowed)",
        f"collected on one side only: {len(report['one_side'])} (allowed)",
        f"disagreements: {len(report['disagree'])}",
    ]
    lines += [f"  DISAGREE {tid}: r4 {a}, UMRS-org {b}" for tid, a, b in report["disagree"]]
    skip_ok = _skips(org) <= _skips(r4)
    if not skip_ok:
        lines.append("  UMRS-org skips more than r4 (the soak's skip bound)")
    return not report["disagree"] and skip_ok, lines


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    ok, lines = verdict(load(Path(argv[1])), load(Path(argv[2])))
    print("\n".join(lines))
    print(f"umrs agreement: {'AGREE' if ok else 'DISAGREE'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
