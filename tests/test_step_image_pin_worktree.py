"""The front-host step-image build follows the login pin, not the front HEAD
(2026-12-04, RIKYU plan Slice 0).

umrs-front.yaml runs the HPC code-sync play before the deploy play moves the
front checkout, so on the first stage after a pin move the front's umrs HEAD
is still the previous pin. The front build used to stage and ship that old
pin's archive while step-image-verify.sh looked for the login node's new pin,
and the step lane closed. These tests replay the front build path of
hpc-code-sync-cluster.yaml (the role's own task text, rendered with Jinja2)
against throwaway git repos where the front HEAD differs from the login pin:
the build and the ship must name the pinned sha.

Hermetic: scratch repos under tmp_path, fake ssh/scp on PATH (they run the
remote command locally), a fake stager committed into the umrs repo, no
network, no podman.
"""

from __future__ import annotations

import os
import re
import shlex
import stat
import subprocess
from pathlib import Path

import jinja2
import jinja2.nativetypes
import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
ROLE = REPO_ROOT / "deploy/ansible/roles/front_end"
SYNC_TASKS = ROLE / "tasks/hpc-code-sync-cluster.yaml"
PIN_SCRIPT = ROLE / "files/step-image-pin-worktree.sh"
ARCH = "aarch64"

# The front build path, in role order. Anything else in the file is not run.
# Each task's `when:` list is evaluated the way Ansible does (2026-12-04 review
# S0-1), so the gating (no sha read -> no build; add failed -> no build; the
# worktree goes whenever the add ran) is exercised, not only the commands.
FRONT_PATH = (
    "{{ _cluster }} — read the login-pinned umrs sha",
    "{{ _cluster }} — resolve the front build's pin worktree",
    "{{ _cluster }} — check out the login pin in a temporary front worktree",
    "{{ _cluster }} — stage the step image on the front host",
    "{{ _cluster }} — stage the step image on the login node",
    "{{ _cluster }} — expose the step build result",
    "{{ _cluster }} — ship the built step image to the cluster",
    "{{ _cluster }} — remove the temporary pin worktree",
    "{{ _cluster }} — report why the front pin build did not run",
)
SKIPPED = {"skipped": True, "changed": False}

# Builds umrs-step-<HEAD of --checkout>-<arch>.tar (+ sidecars), like the
# real stager names its products.
FAKE_STAGER = """#!/usr/bin/env bash
set -euo pipefail
while [[ $# -gt 0 ]]; do
    case "$1" in
        --checkout) co="$2"; shift 2 ;;
        --arch) arch="$2"; shift 2 ;;
        --archive-dir) dir="$2"; shift 2 ;;
        --tmp-dir) shift 2 ;;
        *) shift ;;
    esac
done
sha12="$(git -C "$co" rev-parse HEAD | cut -c1-12)"
mkdir -p "$dir"
for s in "" .sha256 .id; do echo "$sha12" > "$dir/umrs-step-$sha12-$arch.tar$s"; done
echo '{"status":"built"}'
"""

# `ssh <dest> <cmd...>` runs <cmd...> here; `scp [-q] <src...> <dest>:<path>`
# copies here.
FAKE_SSH = '#!/usr/bin/env bash\nshift\nexec bash -c "$*"\n'
FAKE_SCP = """#!/usr/bin/env bash
args=()
for a in "$@"; do [[ "$a" == -q ]] || args+=("$a"); done
last="${args[-1]}"
unset 'args[-1]'
cp "${args[@]}" "${last#*:}"
"""


def _env(tmp_path: Path) -> dict[str, str]:
    return {
        "PATH": f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}",
        "HOME": str(tmp_path / "home"),
        "LANG": "C",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@example.invalid",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.invalid",
    }


def _sh(
    env: dict[str, str], *argv: str, stdin: str | None = None
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(argv, capture_output=True, text=True, env=env, input=stdin, check=False)


def _git(env: dict[str, str], repo: Path, *args: str) -> str:
    proc = _sh(env, "git", "-C", str(repo), *args)
    assert proc.returncode == 0, proc.stderr
    return proc.stdout.strip()


def _write_exe(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def _commit(env: dict[str, str], repo: Path, marker: str) -> str:
    (repo / "marker").write_text(marker)
    _git(env, repo, "add", "-A")
    _git(env, repo, "commit", "-qm", marker)
    return _git(env, repo, "rev-parse", "HEAD")


def _layout(tmp_path: Path) -> tuple[dict[str, str], dict[str, str]]:
    """origin umrs with old+new pins; the front clone sits at the old pin and
    does not hold the new one (the add must fetch it); the login checkout sits
    at the new pin."""
    env = _env(tmp_path)
    for name, text in (("ssh", FAKE_SSH), ("scp", FAKE_SCP)):
        _write_exe(tmp_path / "bin" / name, text)
    origin = tmp_path / "origin"
    origin.mkdir()
    _git(env, origin, "init", "-q")
    _write_exe(origin / "deploy/_common/stage_step_image.sh", FAKE_STAGER)
    old = _commit(env, origin, "old pin")
    _git(env, tmp_path, "clone", "-q", str(origin), str(tmp_path / "front/umrs"))
    new = _commit(env, origin, "new pin")
    _git(env, tmp_path, "clone", "-q", str(origin), str(tmp_path / "login/umrs"))
    return env, {"old": old, "new": new}


def _as_bool(value: object) -> bool:
    return value is True or str(value).strip().lower() in {"true", "1", "yes", "on"}


def _jinja(env_cls: type[jinja2.Environment] = jinja2.Environment) -> jinja2.Environment:
    jenv = env_cls(undefined=jinja2.StrictUndefined)
    jenv.tests["match"] = lambda value, pattern: re.match(pattern, str(value)) is not None
    jenv.tests["skipped"] = lambda value: bool(isinstance(value, dict) and value.get("skipped"))
    jenv.filters["bool"] = _as_bool
    return jenv


def _render(text: str, facts: dict) -> str:
    return _jinja().from_string(text).render(**facts).strip()


def _render_fact(text: str, facts: dict) -> object:
    """A set_fact value: a register stays a dict (Ansible's native types)."""
    native = _jinja(jinja2.nativetypes.NativeEnvironment).from_string(text.strip()).render(**facts)
    return native if isinstance(native, dict) else _render(text, facts)


def _when(task: dict, facts: dict) -> bool:
    """Ansible's `when:` list: every bare expression must be truthy."""
    conditions = task.get("when", [])
    conditions = conditions if isinstance(conditions, list) else [conditions]
    test = "{% if " + " and ".join(f"({c})" for c in conditions) + " %}1{% endif %}"
    return not conditions or _render(test, facts) == "1"


def _stdin_script(cmd: dict) -> str | None:
    found = re.search(r"files/([\w.-]+\.sh)", cmd.get("stdin", ""))
    return (ROLE / "files" / found.group(1)).read_text() if found else None


def _run_command(task: dict, facts: dict, env: dict[str, str]) -> dict:
    cmd = task["ansible.builtin.command"]
    proc = _sh(env, *shlex.split(_render(cmd["cmd"], facts)), stdin=_stdin_script(cmd))
    return {
        "rc": proc.returncode,
        "stdout": proc.stdout,
        "stderr": proc.stderr,
        "stdout_lines": proc.stdout.splitlines(),
    }


def _set_facts(task: dict, facts: dict) -> None:
    scope = dict(facts)
    for key, expr in task.get("vars", {}).items():
        scope[key] = _render(expr, scope)
    for key, expr in task["ansible.builtin.set_fact"].items():
        facts[key] = _render_fact(expr, scope)


def _run_task(task: dict, facts: dict, env: dict[str, str]) -> dict:
    if not _when(task, facts):
        return dict(SKIPPED)
    if "ansible.builtin.debug" in task:
        return {"msg": _render(task["ansible.builtin.debug"]["msg"], facts)}
    return _run_command(task, facts, env)


def _replay_front_path(tmp_path: Path, env: dict[str, str], **overrides: object) -> dict:
    """Run the role's front build path in order; return the registers."""
    facts = {
        "_hpc_step_stage": True,
        "_hpc_step_build_host": "front",
        "_hpc_step_verify_pre": {"rc": 1},
        "ansible_check_mode": False,
        "_cluster": "rccs",
        "_hpc_ssh_dest": "login",
        "_hpc_repo_dir": str(tmp_path / "login"),
        "umrs_front_repo_path": str(tmp_path / "front"),
        "_hpc_step_arch": ARCH,
        "_hpc_step_build_dir": str(tmp_path / "build"),
        "_hpc_step_build_tmp": str(tmp_path / "build-tmp"),
        "_hpc_step_archive_dir": str(tmp_path / "cluster-archives"),
        **overrides,
    }
    registers: dict[str, dict] = {}
    for task in yaml.safe_load(SYNC_TASKS.read_text()):
        name = task.get("name", "")
        if not any(name.startswith(prefix) for prefix in FRONT_PATH):
            continue
        if "ansible.builtin.set_fact" in task:
            _set_facts(task, facts)
            continue
        registers[name] = _run_task(task, facts, env)
        if task.get("register"):
            facts[task["register"]] = registers[name]
    return registers


def _names(directory: Path) -> list[str]:
    return sorted(p.name for p in directory.iterdir())


def _sha12s(names: list[str]) -> set[str]:
    return {n.split("-")[2] for n in names}


def _ran(registers: dict, prefix: str) -> dict:
    return next(r for name, r in registers.items() if name.startswith(prefix))


def _exit_codes(registers: dict) -> list[int]:
    return [r["rc"] for r in registers.values() if "rc" in r]


def test_the_front_build_and_ship_name_the_login_pin_not_the_front_head(tmp_path: Path) -> None:
    env, sha = _layout(tmp_path)
    registers = _replay_front_path(tmp_path, env)
    assert _exit_codes(registers) == [0, 0, 0, 0, 0], registers
    assert _ran(registers, FRONT_PATH[4]) == SKIPPED  # the login build
    assert _ran(registers, FRONT_PATH[8]) == SKIPPED  # nothing to report
    # Built and shipped: the login pin only, never the front's old HEAD.
    assert _sha12s(_names(tmp_path / "build")) == {sha["new"][:12]}
    assert _sha12s(_names(tmp_path / "cluster-archives")) == {sha["new"][:12]}, registers
    # The front checkout never moves; the temporary worktree is gone.
    assert _git(env, tmp_path / "front/umrs", "rev-parse", "HEAD") == sha["old"]
    assert not (tmp_path / "build-tmp/umrs-pin-rccs").exists()
    assert len(_git(env, tmp_path / "front/umrs", "worktree", "list").splitlines()) == 1


def test_the_pin_worktree_add_is_idempotent_and_refuses_a_non_sha(tmp_path: Path) -> None:
    env, sha = _layout(tmp_path)
    repo, wt = tmp_path / "front/umrs", tmp_path / "wt"
    script = PIN_SCRIPT.read_text()
    for _ in range(2):
        proc = _sh(env, "bash", "-s", "--", "add", str(repo), sha["new"], str(wt), stdin=script)
        assert proc.returncode == 0, proc.stderr
        assert _git(env, wt, "rev-parse", "HEAD") == sha["new"]
    bad = _sh(env, "bash", "-s", "--", "add", str(repo), "HEAD", str(wt), stdin=script)
    assert bad.returncode == 2
    proc = _sh(env, "bash", "-s", "--", "remove", str(repo), str(wt), stdin=script)
    assert proc.returncode == 0 and not wt.exists()


def test_the_ship_refuses_without_an_explicit_pinned_sha(tmp_path: Path) -> None:
    env, _ = _layout(tmp_path)
    ship = (ROLE / "files/step-image-ship.sh").read_text()
    args = [str(tmp_path / "build"), str(tmp_path / "out"), ARCH, "login"]
    for tail in ([str(tmp_path / "front")], ["--sha", "abc"], []):
        proc = _sh(env, "bash", "-s", "--", *args, *tail, stdin=ship)
        assert proc.returncode == 2, (tail, proc.stdout, proc.stderr)


def test_check_mode_runs_none_of_the_new_front_steps() -> None:
    tasks = {t.get("name", ""): t for t in yaml.safe_load(SYNC_TASKS.read_text())}
    for prefix in (FRONT_PATH[0], FRONT_PATH[2], FRONT_PATH[7]):
        task = next(t for n, t in tasks.items() if n.startswith(prefix))
        assert "not ansible_check_mode" in task["when"], prefix
        assert task["failed_when"] is False, prefix


def _assert_nothing_built(tmp_path: Path, env: dict[str, str], registers: dict) -> None:
    for prefix in (FRONT_PATH[3], FRONT_PATH[6]):
        assert _ran(registers, prefix) == SKIPPED, prefix
    assert not (tmp_path / "build").exists()
    assert not (tmp_path / "cluster-archives").exists()
    assert len(_git(env, tmp_path / "front/umrs", "worktree", "list").splitlines()) == 1


def test_no_login_sha_read_builds_ships_and_adds_nothing(tmp_path: Path) -> None:
    env, _ = _layout(tmp_path)
    registers = _replay_front_path(tmp_path, env, _hpc_repo_dir=str(tmp_path / "no-such-login"))
    assert _ran(registers, FRONT_PATH[0])["rc"] != 0
    for prefix in (FRONT_PATH[2], FRONT_PATH[7]):
        assert _ran(registers, prefix) == SKIPPED, prefix
    _assert_nothing_built(tmp_path, env, registers)
    assert "no 40-hex sha" in _ran(registers, FRONT_PATH[8])["msg"]


def test_a_pin_the_front_cannot_fetch_builds_nothing_and_says_why(tmp_path: Path) -> None:
    env, _ = _layout(tmp_path)
    unreachable = _commit(env, tmp_path / "login/umrs", "login-only commit")
    registers = _replay_front_path(tmp_path, env)
    assert _ran(registers, FRONT_PATH[2])["rc"] != 0
    assert _ran(registers, FRONT_PATH[7])["rc"] == 0  # the add ran: clean up
    _assert_nothing_built(tmp_path, env, registers)
    assert f"pin worktree add of {unreachable} failed" in _ran(registers, FRONT_PATH[8])["msg"]
