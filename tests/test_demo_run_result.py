"""A demo that starts a run reports how the run ended.

Production, 2026-12-25: Demo 06 started a workflow that failed in its first
step and Demo 07 started a loop on it; both demos exited 0. Every test runs the
real demo scripts against a fake ``r4``.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WF, LOOP, JOB = "wf-0a1b2c3d4e5f", "loop-0a1b2c3d4e5f", "job-0a1b2c3d4e5f"
TASK = "task_7"
READY = {"endpoints": [{"status": "ready", "model_type": "llm", "instance_id": "ep1"}]}

# Answers by the longest matching command prefix; the text "exit N" sets the code.
FAKE_R4 = """#!{python}
import json, os, sys
line = " ".join(sys.argv[1:])
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(line + "\\n")
answers = json.load(open(os.environ["FAKE_ANSWERS"]))
matches = [key for key in answers if line.startswith(key) or line == key]
if matches:
    answer = answers[max(matches, key=len)]
    code = 0
    if isinstance(answer, list):
        code, answer = answer
    print(answer if isinstance(answer, str) else json.dumps(answer))
    sys.exit(code)
"""


def _answers() -> dict[str, object]:
    """A platform where everything a demo starts ends well."""
    return {
        "config show": "Project: demo-project\nModel: m1",
        "endpoint list": READY,
        "endpoint status": {"status": "ready"},
        "model list": json.dumps([{"name": "m1", "type": "llm"}]),
        "workflow trigger": f"execution_id : {WF}\nstatus       : ok",
        "workflow status": {"status": "completed"},
        "project loop start": f"Loop started: {LOOP}",
        "project loop status": {"status": "stopped", "phase": "completed"},
        "project import": f"  Job: {JOB}  (track: r4 job describe {JOB})",
        "project export": f"  Bundle ID: {JOB}\n  Archive: p/{JOB}.kb.tar.gz",
        "rag upload": f"Queued for knowledge ingest: {JOB}",
        "job describe": {"status": "completed"},
        "vision submit": f"Task submitted: {TASK}",
        "vision status": {"status": "success"},
    }


class Venue:
    """The fake platform and a place to run demos against it."""

    def __init__(self, tmp_path: Path) -> None:
        self.tmp = tmp_path
        self.bin = tmp_path / "bin"
        self.bin.mkdir()
        self.answers = _answers()
        self.log = tmp_path / "r4.log"
        self.script("r4", FAKE_R4.format(python=sys.executable))
        self.script("sleep", "#!/bin/sh\n")

    def script(self, name: str, text: str) -> None:
        path = self.bin / name
        path.write_text(text)
        path.chmod(0o755)

    def env(self, **extra: str) -> dict[str, str]:
        answers = self.tmp / "answers.json"
        answers.write_text(json.dumps(self.answers))
        return {
            "PATH": f"{self.bin}:/usr/bin:/bin",
            "HOME": str(self.tmp),
            "FAKE_ANSWERS": str(answers),
            "FAKE_LOG": str(self.log),
            "R4_DEMO_STATE_DIR": str(self.tmp / "state"),
            "R4_DEMO_WAIT_SEC": "1",
            "R4_DEMO_VISION_IMAGE": "cat.jpg",
            **extra,
        }

    def run(self, script: Path, *args: str, **extra: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", str(script), *args],
            env=self.env(**extra),
            check=False,
            capture_output=True,
            text=True,
            timeout=100,
        )

    def demo(self, name: str) -> subprocess.CompletedProcess[str]:
        return self.run(ROOT / "demos" / name / "run_demo.sh", "--auto")

    def commands(self) -> list[str]:
        return self.log.read_text().splitlines()


@pytest.fixture
def venue(tmp_path: Path) -> Venue:
    return Venue(tmp_path)


DEMOS_WITH_RUNS = [
    "02_rag",
    "03_projects_models",
    "06_complex_workflow",
    "07_ask",
    "09_vision_inference",
]


@pytest.mark.parametrize("demo", DEMOS_WITH_RUNS)
def test_a_demo_whose_runs_end_well_passes(venue: Venue, demo: str) -> None:
    done = venue.demo(demo)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "[OK] The " in done.stdout
    assert "[FAIL]" not in done.stdout


JOB_FAILED = {"status": "failed", "attempts": [{"exit_reason": "disk is full"}]}


@pytest.mark.parametrize(
    ("demo", "command", "answer", "reason"),
    [
        ("02_rag", "job describe", JOB_FAILED, "disk is full"),
        ("03_projects_models", "job describe", JOB_FAILED, "disk is full"),
        (
            "06_complex_workflow",
            "workflow status",
            {"status": "failed", "steps": [{"name": "collect_context", "status": "failed"}]},
            "failed steps: collect_context",
        ),
        (
            "06_complex_workflow",
            "workflow status",
            {"status": "failed", "error": "LLMStep: 401 Unauthorized"},
            "LLMStep: 401 Unauthorized",
        ),
        (
            "07_ask",
            "project loop status",
            {"status": "error", "phase": "failed", "metadata": {"error": "workflow failed"}},
            "workflow failed",
        ),
        ("07_ask", "job describe", JOB_FAILED, "disk is full"),
        ("09_vision_inference", "vision status", {"status": "failure"}, "ended failure"),
    ],
)
def test_a_failed_run_fails_the_demo_with_its_reason(
    venue: Venue, demo: str, command: str, answer: object, reason: str
) -> None:
    venue.answers[command] = answer
    done = venue.demo(demo)
    assert done.returncode == 1, done.stdout
    assert any(reason in line for line in done.stdout.splitlines() if line.startswith("[FAIL]"))
    assert "Next: " in done.stdout or "Optional cleanup" in done.stdout  # it went on
    assert reason in done.stdout.split("This demo failed:")[1]


@pytest.mark.parametrize(
    ("demo", "command"),
    [
        ("02_rag", "rag upload"),
        ("03_projects_models", "project import"),
        ("06_complex_workflow", "workflow trigger"),
        ("06_complex_workflow", "workflow upload"),
        ("07_ask", "project loop start"),
        ("07_ask", "project export"),
        ("09_vision_inference", "vision submit"),
    ],
)
def test_a_refused_start_fails_the_demo(venue: Venue, demo: str, command: str) -> None:
    venue.answers[command] = [1, "Error: quota used up\nhint: ask"]
    done = venue.demo(demo)
    assert done.returncode == 1, done.stdout
    assert "[FAIL]" in done.stdout


def test_a_run_that_never_ends_fails_at_the_limit(venue: Venue) -> None:
    venue.answers["workflow status"] = {"status": "running"}
    done = venue.demo("06_complex_workflow")
    assert done.returncode == 1
    assert f"{WF} was not over after 1s (last state: running)" in done.stdout


def test_an_unreadable_status_is_not_a_success(venue: Venue) -> None:
    venue.answers["workflow status"] = [1, "gateway is away"]
    done = venue.demo("06_complex_workflow")
    assert done.returncode == 1
    assert "its status could not be read" in done.stdout


@pytest.mark.parametrize(
    "ended",
    [
        {"status": "stopped", "phase": "cancelled"},
        {"status": "stopped", "phase": "completed", "metadata": {"error": "grant_ended:g1"}},
    ],
)
def test_a_loop_cut_short_is_not_done(venue: Venue, ended: dict[str, object]) -> None:
    venue.answers["project loop status"] = ended
    assert venue.demo("07_ask").returncode == 1


@pytest.mark.parametrize("demo", ["06_complex_workflow", "07_ask"])
def test_no_llm_endpoint_is_a_skip_with_its_reason(venue: Venue, demo: str) -> None:
    venue.answers["endpoint list"] = {"endpoints": []}
    done = venue.demo(demo)
    assert done.returncode == 0, done.stdout
    assert "[SKIP] " in done.stdout and "LLM endpoint" in done.stdout


def test_no_vision_endpoint_is_a_skip_with_its_reason(venue: Venue) -> None:
    venue.answers["vision submit"] = [1, "API error: 404: No ready vision endpoint for sam3"]
    done = venue.demo("09_vision_inference")
    assert done.returncode == 0, done.stdout
    assert "[SKIP] This venue has no ready vision endpoint." in done.stdout


def test_demo09_submits_its_task_once(venue: Venue) -> None:
    venue.demo("09_vision_inference")
    assert len([c for c in venue.commands() if c.startswith("vision submit")]) == 1


def test_demo03_imports_folders_that_every_checkout_has(venue: Venue) -> None:
    """images/ and texts/ hold broken links, which stop the import."""
    venue.demo("03_projects_models")
    (line,) = [c for c in venue.commands() if c.startswith("project import")]
    project, *folders = line.split()[2:]
    assert project == "demo-project"
    files = [p for folder in folders for p in Path(folder).rglob("*")]
    assert files and all(p.exists() for p in files)


@pytest.mark.parametrize("code", [0, 1])
def test_demo08_uses_r4s_python_and_reports_the_ingest(venue: Venue, code: int) -> None:
    """The python3 found first may not have r4; the one next to r4 has it."""
    tool = venue.tmp / "tool"
    tool.mkdir()
    shutil.move(venue.bin / "r4", tool / "r4")
    os.symlink(tool / "r4", venue.bin / "r4")
    (tool / "python3").write_text(f'#!/bin/sh\necho "r4 python: $1"\nexit {code}\n')
    (tool / "python3").chmod(0o755)
    done = venue.demo("08_scientific_data_management")
    assert "r4 python: " in done.stdout and "catalog_demo.py" in done.stdout
    assert done.returncode == code, done.stdout


def _copied_suite(tmp_path: Path, bodies: dict[str, str]) -> Path:
    """A demos/ folder whose demos are the given one-line scripts."""
    demos = tmp_path / "copy" / "demos"
    for name, body in bodies.items():
        (demos / name).mkdir(parents=True)
        (demos / name / "run_demo.sh").write_text(body + "\n")
    return demos


ALL = [
    "00_onboarding",
    "01_chat",
    "02_rag",
    "03_projects_models",
    "04_endpoints_jobs",
    "05_mcp_workflows",
    "06_complex_workflow",
    "07_ask",
    "08_scientific_data_management",
    "12_dashboard_workflow",
]


@pytest.mark.parametrize(("body", "code"), [("exit 0", 0), ("exit 1", 1)])
def test_run_all_exits_with_the_result_of_its_demos(venue: Venue, body: str, code: int) -> None:
    demos = _copied_suite(venue.tmp, dict.fromkeys(ALL, "exit 0") | {"07_ask": body})
    shutil.copy(ROOT / "demos" / "run_all.sh", demos)
    assert venue.run(demos / "run_all.sh", "--auto").returncode == code


def _run_ci_suite(
    venue: Venue, bodies: dict[str, str]
) -> tuple[subprocess.CompletedProcess[str], Path]:
    """Run the suite on demos with the given scripts; also its result folder."""
    demos = _copied_suite(venue.tmp, bodies)
    venue.script(
        "curl", "#!/bin/sh\ncase \"$*\" in *http_code*) printf 200;; *) echo '{}';; esac\n"
    )
    login = venue.tmp / "login"
    login.write_text("x")
    art = venue.tmp / "art"
    done = venue.run(
        ROOT / "scripts" / "e2e-demo-suite.sh",
        "site",
        E2E_REPO_DIR=str(demos.parent),
        E2E_DEMO_VENV=str(venue.tmp / "venv"),
        ART_DIR=str(art),
        E2E_SITE_GATEWAY_URL="http://127.0.0.1:9",
        E2E_TOKEN_FILE=str(login),
    )
    return done, art


def test_the_ci_suite_gives_demo08_the_same_keys_every_time(venue: Venue) -> None:
    """A new prefix each night left 20 more files in the shared project."""
    demo = "08_scientific_data_management"
    body = 'echo "prefix=${R4_DEMO_CATALOG_PREFIX:-}"'
    _, art = _run_ci_suite(venue, dict.fromkeys(ALL, "exit 0") | {demo: body})
    assert (art / f"{demo}.out").read_text() == "prefix=demo-08-nightly\n"


def test_the_ci_suite_reports_failures_and_skips_with_reasons(venue: Venue) -> None:
    bodies = dict.fromkeys(ALL, "exit 0")
    bodies["06_complex_workflow"] = """echo '[FAIL] The "run" | ended \\ badly'; exit 1"""
    bodies["07_ask"] = "echo '[SKIP] No LLM endpoint.'"
    done, art = _run_ci_suite(venue, bodies)
    assert done.returncode == 1, done.stdout + done.stderr
    (result,) = art.glob("results-*.json")
    rows = {row["demo"]: row for row in json.loads(result.read_text())["demo_results"]}
    assert rows["06_complex_workflow"]["result"] == "FAIL"
    assert rows["06_complex_workflow"]["reason"] == "The run  ended  badly"
    assert rows["07_ask"] == {"demo": "07_ask", "result": "SKIP", "reason": "No LLM endpoint."}
    assert rows["09_vision_inference"]["reason"] == "fixture-image-missing"
    assert rows["01_chat"]["result"] == "PASS"
