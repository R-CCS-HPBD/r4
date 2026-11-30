"""`./r4-local check --tutorial` and the dev-profile extensions guard (2026-11-23).

Plan F15 (tutorial verifier) and W3 item 3 of the tutorial readiness plan:

- each tutorial check prints one STATUS/NAME/DETAIL row from fixed inputs and
  stub tools, WARN never fails the table and any FAIL does;
- the check is read-only (no install, pull or state write) and runs the
  eikonal tests without bytecode or a pytest cache;
- its constants follow their sources (Makefile BUN_MIN, base.env
  OLLAMA_CONTEXT_LENGTH, the prework's import line);
- `up` on the dev profile warns, and goes on, when the image has no
  `umrs.extensions` entry points, naming the rebuild command.

Same harness as test_standalone_deployment_truth.py: standalone.sh is
sourced in a scratch HOME with stub engines; nothing reaches this
checkout's env/local.env or env/.state.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

import pytest
from test_standalone_deployment_truth import (
    LIB,
    R4_LOCAL,
    ROOT,
    SCRIPT,
    _bash,
    _code,
    _env,
    _isolated_env,
    _out,
    _stub,
)

CHECK_LIB = LIB / "tutorial_check.sh"


def _row(stdout: str) -> list[str]:
    lines = [line for line in stdout.splitlines() if "\t" in line]
    assert len(lines) == 1, stdout
    return lines[0].split("\t")


def _status(tmp_path: Path, code: str, **extra: str) -> list[str]:
    return _row(_out(tmp_path, code, **extra))


def _venv_python(tmp_path: Path, body: str) -> dict[str, str]:
    """A stub client venv: R4_BIN points next to a stub python."""
    venv = tmp_path / "venv" / "bin"
    venv.mkdir(parents=True, exist_ok=True)
    python = venv / "python"
    python.write_text("#!/bin/sh\n" + body)
    python.chmod(0o755)
    return {"R4_BIN": str(venv / "r4")}


# ── wiring ──────────────────────────────────────────────────────────────────


def test_check_is_a_verb_of_both_entry_points():
    assert "tutorial_check" in re.search(r"for _lib in ([^;]+);", SCRIPT.read_text()).group(1)
    assert re.search(r'^\s+check\)\s+shift; cmd_check "\$@" ;;', SCRIPT.read_text(), re.M)
    assert "check --tutorial" in R4_LOCAL.read_text()


def test_r4_local_check_needs_the_tutorial_flag(tmp_path):
    env = _isolated_env(tmp_path, {"STANDALONE_ENGINE": "docker"})
    proc = subprocess.run(
        [str(R4_LOCAL), "check"], env=env, capture_output=True, text=True, timeout=60, check=False
    )
    assert proc.returncode == 1
    assert "check --tutorial" in proc.stderr


def test_the_check_is_read_only():
    """No line of the check runs an installer, a pull or a state write."""
    writers = re.compile(
        r"^\s*(uv|pip|make|ollama|kv_set|state_set|git)\b|\bcompose (up|run|pull)\b"
    )
    assert [line for line in _code(CHECK_LIB).splitlines() if writers.search(line)] == []


# ── constants follow their sources ──────────────────────────────────────────


def _lib_value(name: str) -> str:
    match = re.search(rf'^{name}="?([^"\n]*)"?$', CHECK_LIB.read_text(), re.M)
    assert match, name
    return match.group(1)


def test_bun_floor_is_the_makefiles():
    make = re.search(r"^BUN_MIN := (\S+)", (ROOT / "Makefile").read_text(), re.M).group(1)
    assert _lib_value("TUTORIAL_BUN_MIN") == make


def test_context_expectation_is_base_env():
    assert _lib_value("TUTORIAL_CONTEXT") == _env("base.env")["OLLAMA_CONTEXT_LENGTH"] == "32768"


@pytest.mark.parametrize(
    "page",
    [
        "docs/tutorial/en/00-prework.md",
        "docs/tutorial/ja/00-prework.md",
        "docs/tutorial/kit/prework-email.en.md",
        "docs/tutorial/kit/prework-email.ja.md",
    ],
)
def test_every_tutorial_onboarding_path_selects_the_minimal_package(page):
    assert "STANDALONE_MINIMAL=1 ./r4-local up" in (ROOT / page).read_text()


@pytest.mark.parametrize(
    "page",
    ["docs/tutorial/en/00-prework.md", "docs/tutorial/ja/00-prework.md"],
)
def test_container_engine_setup_covers_linux_macos_and_wsl2(page):
    text = (ROOT / page).read_text()
    commands = (
        "apt-get install -y podman docker-compose-v2 uidmap dbus-user-session",
        "dnf install -y podman docker-compose",
        "brew install podman docker-compose",
        "podman machine init --memory 8192 --disk-size 30",
        "wsl --install -d Ubuntu",
        "printf '[boot]\\nsystemd=true\\n' | sudo tee /etc/wsl.conf",
        "systemctl --user enable --now podman.socket",
        "podman compose version",
        "docker compose version",
        "STANDALONE_MODEL_HOST=native",
    )
    for command in commands:
        assert command in text, command


@pytest.mark.parametrize(
    "page, occurrences",
    [
        ("docs/tutorial/en/00-prework.md", 2),
        ("docs/tutorial/ja/00-prework.md", 2),
        ("docs/tutorial/kit/prework-email.en.md", 1),
        ("docs/tutorial/kit/prework-email.ja.md", 1),
    ],
)
def test_engine_multilingual_and_minimal_choices_stay_inline_with_up(page, occurrences):
    text = (ROOT / page).read_text()
    assert "export STANDALONE_ENGINE=" not in text
    for engine in ("docker", "podman"):
        command = (
            f"STANDALONE_ENGINE={engine} STANDALONE_MULTILINGUAL=1 "
            "STANDALONE_MINIMAL=1 ./r4-local up"
        )
        assert text.count(command) >= occurrences, (page, command)


def test_prework_warns_that_doctor_follows_a_successful_up():
    for language in ("en", "ja"):
        text = (ROOT / "docs" / "tutorial" / language / "00-prework.md").read_text()
        assert text.index("## 1A.") < text.index("## 3.")
        assert "after a failed `up`" in text or "`up` が失敗したあと" in text


def test_python_packages_are_the_preworks():
    prework = (ROOT / "docs" / "tutorial" / "en" / "00-prework.md").read_text()
    line = re.search(r'import (numpy[^;"]*);', prework).group(1)
    wanted = {name.strip() for name in line.split(",")}
    checked = set(_lib_value("TUTORIAL_PY_REQUIRED").split()) | set(
        _lib_value("TUTORIAL_PY_OPTIONAL").split()
    )
    assert checked == wanted


@pytest.mark.parametrize("model", ["llama3.2:3b", "qwen2.5:7b", "qwen2.5:14b", "qwen3:30b"])
def test_every_picked_model_has_a_size(tmp_path, model):
    assert _out(tmp_path, f"model_size_gb {model}").strip().isdigit()


# ── one row per check ───────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "a, b, ok",
    [
        ("1.3.14", "1.3.14", True),
        ("1.3.15", "1.3.14", True),
        ("1.10.0", "1.3.14", True),
        ("1.3.9", "1.3.14", False),
        ("1.2.20", "1.3.14", False),
        ("2.0", "1.3.14", True),
    ],
)
def test_version_at_least(tmp_path, a, b, ok):
    assert (_bash(tmp_path, f"version_at_least {a} {b}").returncode == 0) is ok


@pytest.mark.parametrize(
    "version, status", [("1.3.14", "PASS"), ("1.4.0", "PASS"), ("1.2.21", "FAIL")]
)
def test_bun_version(tmp_path, version, status):
    _stub(tmp_path, "bun", f"echo {version}\n")
    assert _status(tmp_path, "tc_bun")[0] == status


def test_no_bun_is_a_warning(tmp_path):
    assert _status(tmp_path, "tc_find_bun() { :; }; tc_bun")[0] == "WARN"


@pytest.mark.parametrize(
    "out, rc, status, fix",
    [
        ("bun + this checkout", 0, "PASS", ""),
        ("release binary /home/u/.local/bin/r4-tui", 0, "PASS", ""),
        ("its node_modules is not installed", 1, "FAIL", "make tui-deps"),
        ("bun 1.2.21 is older than 1.3.14", 1, "FAIL", "bun upgrade"),
        ("bun was not found", 1, "FAIL", "r4 tui install"),
    ],
)
def test_console(tmp_path, out, rc, status, fix):
    env = _venv_python(tmp_path, f"echo '{out}'; exit {rc}\n")
    row = _status(tmp_path, "tc_console", **env)
    assert row[0] == status and out in row[2] and fix in row[2]


def test_console_asks_what_r4_console_would_run(tmp_path):
    """Not console_available(): it is true without node_modules (false PASS)."""
    log = tmp_path / "py.log"
    env = _venv_python(tmp_path, f'printf "%s" "$2" > "{log}"; echo ok\n')
    _status(tmp_path, "tc_console", **env)
    source = log.read_text()
    assert "plan_console_launch" in source and "checkout_blocker" in source
    assert "console_available" not in source


def test_console_without_node_modules_fails(tmp_path):
    """The real r4 code on a checkout with no node_modules: FAIL, not PASS."""
    pkg = tmp_path / "packages" / "r4-tui-v3"
    pkg.mkdir(parents=True)
    (pkg / "package.json").write_text("{}")
    _stub(tmp_path, "bun", "echo 1.3.14\n")
    shim = (
        f'exec "{sys.executable}" -c "import r4._cli.console as c, pathlib, sys; '
        f"c.checkout_package_dir = lambda: pathlib.Path('{pkg}'); "
        'c.resolve_tui_binary = lambda: None; exec(sys.argv[2])" "$@"\n'
    )
    env = _venv_python(tmp_path, shim)
    row = _status(tmp_path, "tc_console", PYTHONPATH=str(ROOT / "r4" / "src"), **env)
    assert row[0] == "FAIL", row
    assert "node_modules is not installed: make tui-deps" in row[2]


def test_console_without_a_client(tmp_path):
    row = _status(tmp_path, "tc_console", R4_BIN=str(tmp_path / "none" / "r4"))
    assert row[0] == "FAIL" and "./r4-local up" in row[2]


_PACKAGES = 'case "$*" in *numba*) echo "$MISS_OPT" ;; *) echo "$MISS_REQ" ;; esac\n'


@pytest.mark.parametrize(
    "req, opt, status",
    [("", "", "PASS"), ("", "numba", "WARN"), ("matplotlib pandas", "", "FAIL")],
)
def test_lab_python_packages(tmp_path, req, opt, status):
    env = _venv_python(tmp_path, _PACKAGES)
    row = _status(tmp_path, "tc_python_packages", MISS_REQ=req, MISS_OPT=opt, **env)
    assert row[0] == status
    if status != "PASS":
        assert "uv pip install --python .venv/bin/python" in row[2]


def test_a_fail_row_also_names_the_missing_optional_package(tmp_path):
    """Dry run 2026-11-23: numba's WARN never showed while a required package
    was missing, so the FAIL row names it too."""
    env = _venv_python(tmp_path, _PACKAGES)
    row = _status(tmp_path, "tc_python_packages", MISS_REQ="numpy", MISS_OPT="numba", **env)
    assert row[0] == "FAIL"
    assert "missing numpy (and optional numba)" in row[2]


def test_eikonal_runs_the_reference_tests_without_writing(tmp_path):
    log = tmp_path / "py.log"
    body = (
        f'{{ pwd; echo "$*"; echo "B=$PYTHONDONTWRITEBYTECODE I=${{EIKONAL_IMPL-unset}}"; }} > "{log}"\n'
        'echo "==== 4 passed, 1 skipped in 0.77s ===="\n'
    )
    env = _venv_python(tmp_path, body)
    row = _status(tmp_path, "tc_eikonal", EIKONAL_IMPL="my_fast", **env)
    assert row[:2] == ["PASS", "eikonal tests"]
    assert row[2] == "4 passed, 1 skipped in 0.77s"
    cwd, args, flags = log.read_text().splitlines()
    assert Path(cwd) == ROOT / "docs" / "tutorial" / "tasks" / "eikonal"
    assert args == "-m pytest -q -p no:cacheprovider test_eikonal.py"
    assert flags == "B=1 I=unset"


def test_eikonal_failure(tmp_path):
    env = _venv_python(tmp_path, "echo '1 failed'; exit 1\n")
    assert _status(tmp_path, "tc_eikonal", **env)[0] == "FAIL"


# A stub venv python: `-c` (the import probe) prints $MISSING; the pytest
# run prints $PYTEST_OUT and fails.
_EIKONAL_PY = (
    'if [ "$1" = "-c" ]; then echo "$MISSING"; exit 0; fi\nprintf "%b\\n" "$PYTEST_OUT"; exit 1\n'
)


def test_eikonal_failure_names_the_missing_lab_packages(tmp_path):
    """Dry run 2026-11-23: the row hid ModuleNotFoundError behind a rerun line."""
    env = _venv_python(tmp_path, _EIKONAL_PY)
    out = "E   ModuleNotFoundError: No module named 'numpy'\\n1 error"
    row = _status(tmp_path, "tc_eikonal", MISSING="numpy", PYTEST_OUT=out, **env)
    assert row[0] == "FAIL"
    assert "needs the lab packages (numpy missing)" in row[2]
    assert "uv pip install --python .venv/bin/python" in row[2]


def test_eikonal_failure_shows_the_first_error_line(tmp_path):
    env = _venv_python(tmp_path, _EIKONAL_PY)
    out = "F\\nE   AssertionError: max |dT| 0.3\\nE   second line\\n1 failed"
    row = _status(tmp_path, "tc_eikonal", MISSING="", PYTEST_OUT=out, **env)
    assert row[0] == "FAIL"
    assert row[2].startswith("AssertionError: max |dT| 0.3: cd docs/tutorial/tasks/eikonal")
    assert "second line" not in row[2]


@pytest.mark.parametrize("rc, status", [(0, "PASS"), (7, "WARN"), (22, "WARN")])
def test_isc_is_warn_only(tmp_path, rc, status):
    _stub(tmp_path, "curl", f"exit {rc}\n")
    assert _status(tmp_path, "tc_isc")[0] == status


def test_isc_probes_the_fdsn_service_and_fails_on_http_errors(tmp_path):
    """-f: a 403/503 page is not "reachable"; the probe asks the event
    service fetch_isc_picks.py uses, not the home page (dry run 2026-11-23)."""
    log = tmp_path / "curl.log"
    _stub(tmp_path, "curl", f'echo "$*" > "{log}"\n')
    _status(tmp_path, "tc_isc")
    args = log.read_text().split()
    assert "-sfI" in args
    assert "https://www.isc.ac.uk/fdsnws/event/1/" in args


_LAB_MODEL_GB = {"llama3.2:3b": 2, "qwen2.5:7b": 5, "qwen2.5:14b": 9, "qwen3:30b": 19}


@pytest.mark.parametrize("over, status", [(-3, "FAIL"), (-1, "WARN"), (1, "PASS")])
def test_disk_against_the_lab_model(tmp_path, over, status):
    """Sized by the model Lab 1.1 pulls (TUTORIAL_LAB_MODEL), not the 19 GB
    chat model: need = its size + the headroom; ``over`` is free minus need."""
    model = _lib_value("TUTORIAL_LAB_MODEL")
    need = _LAB_MODEL_GB[model] + int(_lib_value("TUTORIAL_DISK_HEADROOM_GB"))
    code = f"free_disk_gb() {{ echo {need + over}; }}; tc_disk"
    row = _status(tmp_path, code, STANDALONE_CHAT_MODEL="qwen3:30b")
    assert row[0] == status
    if status == "WARN":
        assert model in row[2]


def test_disk_when_the_lab_model_is_the_chat_model(tmp_path):
    """Already staged: only the headroom is needed."""
    headroom = int(_lib_value("TUTORIAL_DISK_HEADROOM_GB"))
    code = f"free_disk_gb() {{ echo {headroom + 1}; }}; tc_disk"
    model = _lib_value("TUTORIAL_LAB_MODEL")
    assert _status(tmp_path, code, STANDALONE_CHAT_MODEL=model)[0] == "PASS"


def test_lab_model_is_the_one_lab_1_1_pulls():
    labs = (ROOT / "docs" / "tutorial" / "en" / "01-part1-labs.md").read_text()
    model = _lib_value("TUTORIAL_LAB_MODEL")
    assert f"model pull {model}" in labs


@pytest.mark.parametrize("served, status", [("32768", "PASS"), ("2048", "FAIL"), ("", "FAIL")])
def test_context_of_the_container_ollama(tmp_path, served, status):
    code = f'compose() {{ [ "$*" = "exec -T models printenv OLLAMA_CONTEXT_LENGTH" ] && echo {served}; }}; tc_context'
    row = _status(tmp_path, code, STANDALONE_MODEL_HOST="container")
    assert row[0] == status
    if status == "FAIL":
        assert "./r4-local up" in row[2]


def test_a_stopped_models_container_is_named_not_an_old_setting(tmp_path):
    """Hunt item 41: after `./r4-local down` both exec calls fail; the row
    said the container ran with an old setting."""
    code = "compose() { return 1; }; tc_context"
    row = _status(tmp_path, code, STANDALONE_MODEL_HOST="container")
    assert row[0] == "FAIL"
    assert row[2] == "the models container is not running: ./r4-local up"


_PS = (
    "NAME          ID              SIZE      PROCESSOR    CONTEXT    UNTIL\\n"
    "other:1b      aaaaaaaaaaaa    1.0 GB    100% CPU     4096       4 minutes from now\\n"
    "qwen2.5:7b    845dbda0ea48    6.0 GB    100% CPU     {ctx}      4 minutes from now\\n"
)


def _compose_ps(ps: str, env_value: str) -> str:
    """A compose() stub: `ollama ps` prints PS, printenv prints ENV_VALUE."""
    return (
        'compose() { case "$*" in '
        f"'exec -T models ollama ps') printf '%b' '{ps}' ;; "
        f"'exec -T models printenv OLLAMA_CONTEXT_LENGTH') echo {env_value} ;; "
        "esac; }; "
    )


def test_context_reads_the_served_window_from_ollama_ps(tmp_path):
    """Dry run 2026-11-23: the row read the container's setting, which a
    Modelfile num_ctx overrides; `ollama ps` shows what is served."""
    code = _compose_ps(_PS.format(ctx="16384"), "32768") + "tc_context"
    row = _status(
        tmp_path, code, STANDALONE_MODEL_HOST="container", STANDALONE_CHAT_MODEL="qwen2.5:7b"
    )
    assert row[0] == "FAIL" and row[2].startswith("16384 < 32768")
    code = _compose_ps(_PS.format(ctx="32768"), "2048") + "tc_context"
    row = _status(
        tmp_path, code, STANDALONE_MODEL_HOST="container", STANDALONE_CHAT_MODEL="qwen2.5:7b"
    )
    assert row[0] == "PASS"


def test_context_falls_back_to_the_setting_when_the_model_is_not_loaded(tmp_path):
    header_only = _PS.split("\\n")[0] + "\\n"
    code = _compose_ps(header_only, "32768") + "tc_context"
    row = _status(
        tmp_path, code, STANDALONE_MODEL_HOST="container", STANDALONE_CHAT_MODEL="qwen2.5:7b"
    )
    assert row[0] == "PASS"


@pytest.mark.parametrize("model, want", [("qwen2.5:7b", "32768"), ("", "4096"), ("absent:1b", "")])
def test_ps_context_picks_the_chat_model_row(tmp_path, model, want):
    table = _PS.format(ctx="32768")
    out = _out(tmp_path, f"printf '%b' '{table}' | tc_ps_context '{model}'")
    assert out.strip() == want


def test_context_of_a_native_ollama(tmp_path):
    code = "native_context() { echo 32768; }; tc_context"
    assert _status(tmp_path, code, STANDALONE_MODEL_HOST="native")[0] == "PASS"
    code = "native_context() { echo 4096; }; tc_context"
    row = _status(tmp_path, code, STANDALONE_MODEL_HOST="native")
    assert row[0] == "FAIL" and "OLLAMA_CONTEXT_LENGTH=32768" in row[2]


def test_a_changed_context_setting_is_a_warning(tmp_path):
    row = _status(tmp_path, "tc_context", OLLAMA_CONTEXT_LENGTH="8192")
    assert row[0] == "WARN" and "32768" in row[2]


def test_lab_files_present_in_this_checkout(tmp_path):
    assert _status(tmp_path, "tc_lab_files")[0] == "PASS"


def test_lab_files_missing(tmp_path):
    row = _status(tmp_path, f'REPO_ROOT="{tmp_path}"; tc_lab_files')
    assert row[0] == "FAIL"
    assert "mcp-servers/hatch-registry/packages/platform-tools/hatch.json" in row[2]
    assert "docs/tutorial/data/skills/residual-report/SKILL.md" in row[2]
    assert "CLAUDE.md" in row[2].split()  # Lab 1.4 D: r4 loads all three


@pytest.mark.parametrize("rc, status", [(0, "PASS"), (1, "FAIL")])
def test_doctor_row(tmp_path, rc, status):
    assert _status(tmp_path, f"cmd_doctor() {{ return {rc}; }}; tc_doctor")[0] == status


@pytest.mark.parametrize(
    "model, state",
    [
        ("", "reranker off"),
        ("/models/ms-marco-MiniLM-L6-v2", "reranker on (ms-marco-MiniLM-L6-v2)"),
    ],
)
def test_doctor_row_says_whether_the_reranker_is_on(tmp_path, model, state):
    """Dry run 2026-11-23: the row said "reranker answer" with it switched off."""
    row = _status(tmp_path, "cmd_doctor() { return 0; }; tc_doctor", UMRS_RAG_RERANKER_MODEL=model)
    assert row[0] == "PASS" and row[2].endswith(state)
    assert "reranker answer" not in row[2]


def test_a_check_that_dies_is_a_fail_row(tmp_path):
    row = _status(tmp_path, 'boom() { die "no engine"; }; tc_run "stack" boom')
    assert row[:2] == ["FAIL", "stack"]


# ── the table ───────────────────────────────────────────────────────────────


def test_warn_rows_pass_the_table(tmp_path):
    rows = r"printf 'PASS\ta\tx\nWARN\tb\ty\n'"
    proc = _bash(tmp_path, f"{rows} | tc_render")
    assert proc.returncode == 0
    assert "Ready for the tutorial" in proc.stdout
    assert re.search(r"^WARN\s+b\s+y$", proc.stdout, re.M)


def test_a_fail_row_fails_the_table(tmp_path):
    rows = r"printf 'PASS\ta\tx\nFAIL\tb\ty\n'"
    proc = _bash(tmp_path, f"{rows} | tc_render")
    assert proc.returncode == 1
    assert "1 check(s) FAIL" in proc.stdout


def test_cmd_check_runs_every_check_in_one_table(tmp_path):
    checks = re.findall(r"^\s+tc_run \"[^\"]+\" (\w+)$", CHECK_LIB.read_text(), re.M)
    assert len(checks) == 9
    stubs = "".join(f"{name}() {{ tc_line PASS {name} ok; }}; " for name in checks)
    proc = _bash(tmp_path, f"{stubs}cmd_check --tutorial")
    assert proc.returncode == 0, proc.stderr
    assert [line.split()[1] for line in proc.stdout.splitlines()[1:10]] == checks


# ── W3 item 3: the dev profile on an image without umrs-r4 ──────────────────

_RUN_ENGINE = 'echo "$*" >> "$(dirname "$0")/calls"; exit "${RUN_RC:-0}"\n'


def test_extensions_guard_warns_and_goes_on(tmp_path):
    _stub(tmp_path, "podman", _RUN_ENGINE)
    proc = _bash(
        tmp_path,
        "ENGINE_BIN=podman; ACTIVE_PROFILE=dev; extensions_image_check; echo went-on",
        RUN_RC="1",
    )
    assert proc.returncode == 0, proc.stderr
    assert "went-on" in proc.stdout
    assert "umrs.extensions" in proc.stderr
    assert "STANDALONE_BUILD=1 ./r4-local up" in proc.stderr
    call = (tmp_path / "bin" / "calls").read_text()
    assert "entry_points" in call and 'group="umrs.extensions"' in call


def test_extensions_guard_is_quiet_on_a_current_image(tmp_path):
    _stub(tmp_path, "podman", _RUN_ENGINE)
    proc = _bash(tmp_path, "ENGINE_BIN=podman; ACTIVE_PROFILE=dev; extensions_image_check")
    assert proc.returncode == 0 and proc.stderr == ""


@pytest.mark.parametrize(
    "code, extra",
    [
        ("ACTIVE_PROFILE=hardened", {}),
        ("ACTIVE_PROFILE=dev", {"STANDALONE_BUILD": "1"}),
    ],
)
def test_extensions_guard_only_for_the_dev_profile_on_a_pulled_image(tmp_path, code, extra):
    _stub(tmp_path, "podman", _RUN_ENGINE)
    _out(tmp_path, f"ENGINE_BIN=podman; {code}; extensions_image_check", RUN_RC="1", **extra)
    assert not (tmp_path / "bin" / "calls").exists()


def test_up_runs_the_extensions_guard_before_compose_up():
    body = re.search(r"^cmd_up\(\) \{\n(.*?)^\}", SCRIPT.read_text(), re.M | re.S).group(1)
    assert (
        body.index("docmodels_image_check")
        < body.index("extensions_image_check")
        < body.index("compose up -d --wait")
    )
