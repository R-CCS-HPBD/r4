"""Converge wiring of the demo account (2026-12-04).

roles/front_end/tasks/demo-user.yaml keeps one ``demo_user`` (role user, never
admin) on each front, in its own project, and mints no token unless the
maintainer asks with a tag and a variable. Two layers:

* static pins on the task file, the import, the role defaults and the
  umrs-front inventory;
* a live run of the task file under ansible-playbook on localhost, with a
  stand-in ``podman`` that keeps one JSON record per front in a scratch
  directory and answers like ``umrs-server admin`` does (``user show`` exits 2
  with "not found" for a missing account).
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import jinja2
import pytest
import yaml
from ops_fixtures import FRONTS as FIXTURE_FRONTS
from ops_fixtures import GROUP_VARS, PRIMARY, SECONDARY

REPO_ROOT = Path(__file__).resolve().parents[1]
ROLE = REPO_ROOT / "deploy/ansible/roles/front_end"
TASKS = ROLE / "tasks/demo-user.yaml"
FRONT = ROLE / "tasks/umrs-front.yaml"
DEFAULTS = ROLE / "defaults/main.yaml"
DOC = REPO_ROOT / "docs/user-manual/20-user-management.md"
FRONTS = list(FIXTURE_FRONTS)
ENABLED = "umrs_front_demo_user_enabled | default(false) | bool"
MINT_ASKED = "umrs_front_demo_user_mint_token | default(false) | bool"
APPLY_ONLY = "not ansible_check_mode"
WRITES = ("add", "set-role", "add-to-project")
STUB_TOKEN = "STUBTOKEN"


def _tasks() -> list[dict]:
    return yaml.safe_load(TASKS.read_text())


def _when(task: dict) -> list[str]:
    when = task.get("when") or []
    return [when] if isinstance(when, str) else list(when)


def _module(task: dict) -> str:
    return next(key for key in task if key.startswith("ansible.builtin."))


def _text(task: dict) -> str:
    return json.dumps(task[_module(task)])


def _is_token_task(task: dict) -> bool:
    return "demo_user_token" in task.get("tags", []) and "never" in task.get("tags", [])


def _admin_verb(task: dict) -> str:
    """The ``umrs-server admin user <verb>`` a command task runs, or ''."""
    argv = task.get("ansible.builtin.command", {}).get("argv", [])
    return argv[argv.index("user") + 1] if "user" in argv else ""


# --- static pins -------------------------------------------------------------


def test_the_task_file_parses_and_every_task_is_gated_by_the_enable_flag():
    tasks = _tasks()
    assert len(tasks) > 10
    for task in tasks:
        assert _when(task)[0] == ENABLED, task["name"]


def test_no_task_passes_the_roles_override_or_issues_a_token_at_creation():
    text = TASKS.read_text()
    assert "--roles" not in text
    assert "--issue-token" not in text
    assert "admin" not in [arg for task in _tasks() for arg in _role_args(task)]


def _role_args(task: dict) -> list[str]:
    argv = task.get("ansible.builtin.command", {}).get("argv", [])
    return [argv[i + 1] for i, arg in enumerate(argv) if arg == "--role"] + (
        argv[-1:] if _admin_verb(task) == "set-role" else []
    )


def test_the_account_is_created_as_role_user_in_the_demo_project():
    add = next(task for task in _tasks() if _admin_verb(task) == "add")
    argv = add["ansible.builtin.command"]["argv"]
    assert argv[argv.index("add") + 1] == "demo_user"
    assert argv[argv.index("--role") + 1] == "user"
    assert argv[argv.index("--fullname") + 1] == "Demo User"
    assert argv[argv.index("--project") + 1] == "{{ demo_user_project }}"
    # Created only where `user show` said "not found".
    assert "(item.rc | default(1)) == 2" in _when(add)
    assert "'not found' in (item.stderr | default(''))" in _when(add)


def _names(tasks: list[dict]) -> list[str]:
    return [task["name"] for task in tasks]


def _writes(task: dict) -> bool:
    """A task that may change the host; the two declared readers are pinned below."""
    if task.get("check_mode") is False:
        return False
    return _admin_verb(task) in WRITES or _module(task).endswith((".shell", ".file"))


def test_check_mode_runs_nothing_that_writes():
    unguarded = [t for t in _tasks() if _writes(t) and APPLY_ONLY not in _when(t)]
    assert _names(unguarded) == []


def test_only_read_only_tasks_run_in_check_mode():
    readers = [task for task in _tasks() if task.get("check_mode") is False]
    assert len(readers) == 2
    assert [task["changed_when"] for task in readers] == [False, False]
    assert [_admin_verb(task) for task in readers if "podman" in _text(task)] == ["show"]


def test_token_tasks_need_the_tag_and_the_variable_and_never_run_in_check_mode():
    token_tasks = [task for task in _tasks() if _is_token_task(task)]
    assert any("generate-jwt" in _text(task) for task in token_tasks)
    loose = [
        task
        for task in token_tasks
        if task["tags"] != ["never", "demo_user_token"]
        or not {MINT_ASKED, APPLY_ONLY} <= set(_when(task))
    ]
    assert _names(loose) == []


def test_no_other_task_mints_or_carries_the_never_tag():
    others = [task for task in _tasks() if not _is_token_task(task)]
    minting = [t for t in others if "generate-jwt" in _text(t) or "never" in t.get("tags", [])]
    assert _names(minting) == []


def _touches_a_token(task: dict) -> bool:
    if "generate-jwt" in _text(task):
        return True
    return ".token" in _text(task) and not _module(task).endswith((".debug", ".assert"))


def test_every_task_that_touches_a_token_is_no_log():
    touching = [task for task in _tasks() if _touches_a_token(task)]
    assert len(touching) >= 2
    assert _names([task for task in touching if task.get("no_log") is not True]) == []


def test_the_minted_token_goes_to_a_file_and_never_into_a_variable():
    mint = next(task for task in _tasks() if "generate-jwt" in _text(task))
    cmd = mint["ansible.builtin.shell"]["cmd"]
    assert "umask 077" in cmd
    # stdout of the mint pipeline goes to the file, so `register` holds no token.
    assert cmd.index("generate-jwt") < cmd.index('> "$tmp"')
    assert "{{ demo_user_token_days | int }}" in cmd


def _prints_the_mint_result(task: dict) -> bool:
    return _module(task).endswith(".debug") and "demo_user_token_mint" in _text(task)


def test_no_debug_task_prints_the_mint_result():
    assert _names(list(filter(_prints_the_mint_result, _tasks()))) == []


def _render_fronts(**variables: object) -> list[str]:
    settings = next(t for t in _tasks() if t["name"] == "Demo user — settings")
    expr = settings["ansible.builtin.set_fact"]["demo_user_fronts"]
    wrapped = expr.replace("{{", "{{ (").replace("}}", ") | tojson }}")
    variables.setdefault(
        "_fronts_raw",
        variables.get("umrs_front_demo_user_fronts", variables.get("umrs_front_clusters", [])),
    )
    environment = jinja2.Environment()
    environment.filters["from_json"] = json.loads
    return json.loads(environment.from_string(wrapped).render(**variables))


def test_the_loop_follows_an_explicit_inventory_front_list():
    inventory = yaml.safe_load(GROUP_VARS.read_text())

    assert _render_fronts(umrs_front_clusters=inventory["umrs_front_clusters"]) == FRONTS
    assert _render_fronts(umrs_front_clusters='["alpha", "beta"]') == FRONTS


def test_empty_settings_remain_empty_for_the_required_roster_assertion():
    assert _render_fronts(umrs_front_clusters=[]) == []
    assert "demo_user_fronts | length > 0" in TASKS.read_text()


def _loops_over_the_fronts(task: dict) -> bool:
    return task.get("loop") == "{{ demo_user_fronts }}"


def test_each_front_loop_addresses_that_fronts_own_server_container():
    looped = list(filter(_loops_over_the_fronts, _tasks()))
    assert "show" in set(map(_admin_verb, looped))
    assert ["umrs-server-{{ item }}" in _text(task) for task in looped] == [True] * len(looped)


def test_demo_account_and_token_minting_are_off_by_default():
    defaults = yaml.safe_load(DEFAULTS.read_text())
    assert defaults["umrs_front_demo_user_enabled"] is False
    assert defaults["umrs_front_demo_user_mint_token"] is False
    assert defaults["umrs_front_demo_user_project"] != "default"
    assert "demo_user_project != 'default'" in TASKS.read_text()


def test_umrs_front_imports_it_after_the_serving_verdict_and_summary_without_tags():
    tasks = yaml.safe_load(FRONT.read_text())
    names = [task.get("name", "") for task in tasks]
    index = next(
        i
        for i, task in enumerate(tasks)
        if task.get("ansible.builtin.import_tasks") == "demo-user.yaml"
    )
    verdict = next(i for i, name in enumerate(names) if name.startswith("Platform serving — every"))
    assert verdict < names.index("Deployment summary") < index
    assert tasks[index]["when"] == ENABLED
    # A tag on the import would reach the `never` tasks and switch them on.
    assert "tags" not in tasks[index]


def _flat(text: str) -> str:
    """*text* without comment markers, on one line with single spaces."""
    return " ".join(text.replace("#", " ").split())


def _doc_section() -> str:
    """The manual's demo-account section, flattened."""
    section = DOC.read_text().split("## The demo account", 1)[1].split("\n## ", 1)[0]
    return _flat(section)


# Review 2026-12-04: the header and the manual said the project has "no owner"
# and that the account "cannot act in another project". Neither is a boundary:
# any signed-in account may register a free id and own it (umrs api/projects.py
# create_project), and demo_user may register projects of its own.
OVERCLAIMS = ("no owner", "act in another project")
DOC_LIMITS = (
    "unowned until someone registers it",
    "register further projects",
    "not a security boundary",
    "r4 project register demo-commons",
    "does not see the projects table",
)
HEADER_LIMITS = (
    "unowned until someone registers it",
    "never the projects table",
    "can register further projects",
)


def _found(needles: tuple[str, ...], text: str) -> list[str]:
    return [needle for needle in needles if needle in text]


def test_the_manual_states_the_limits_of_the_demo_project_and_the_closing_step():
    section = _doc_section()
    assert _found(OVERCLAIMS, section.lower()) == []
    assert _found(DOC_LIMITS, section) == list(DOC_LIMITS)


def test_the_task_header_does_not_claim_an_owned_or_closed_project():
    header = _flat(TASKS.read_text().split("\n- name:", 1)[0])
    assert _found(OVERCLAIMS, header.lower()) == []
    assert _found(HEADER_LIMITS, header) == list(HEADER_LIMITS)


# --- live run ------------------------------------------------------------------

PODMAN_STUB = '''#!{python}
"""Stand-in for `podman exec umrs-server-<front> umrs-server admin ...`."""
import json, pathlib, sys

ROOT = pathlib.Path({root!r})
front = sys.argv[2].removeprefix("umrs-server-")
args = sys.argv[5:]
record = ROOT / f"{{front}}.json"
with (ROOT / "calls.log").open("a") as log:
    log.write(front + " " + " ".join(args) + "\\n")
if (ROOT / f"{{front}}.down").exists():
    print("Error: no container with name or ID", file=sys.stderr)
    sys.exit(125)


def show():
    if not record.exists():
        print("error: User 'demo_user' not found at " + str(record), file=sys.stderr)
        sys.exit(2)
    print(record.read_text())


def save(**changes):
    data = json.loads(record.read_text()) if record.exists() else {{"disabled": False, "projects": []}}
    data.update(changes)
    record.write_text(json.dumps(data))
    return data


if args[:2] == ["user", "show"]:
    show()
elif args[:2] == ["user", "add"]:
    save(role=args[args.index("--role") + 1], projects=[args[args.index("--project") + 1]])
elif args[:2] == ["user", "set-role"]:
    save(role=args[3])
    if (ROOT / f"{{front}}.nodb").exists():
        print("warning: users row not updated", file=sys.stderr)
        sys.exit(1)
    (ROOT / f"{{front}}.row").write_text(args[3])
elif args[:2] == ["user", "add-to-project"]:
    save(projects=save()["projects"] + [args[3]])
elif args[:2] == ["token", "generate-jwt"]:
    print(json.dumps({{"token": "{token}." + front}}))
else:
    sys.exit(64)
'''

PLAYBOOK = """
- hosts: localhost
  connection: local
  gather_facts: false
  tags: [deploy, gateway, nginx_sidecar]
  vars:
    umrs_front_clusters: {fronts}
    umrs_front_demo_user_enabled: true
    umrs_front_demo_user_project: demo-commons
    umrs_front_gateway_env_root: "{env_root}"
  tasks:
    - ansible.builtin.import_tasks: "{tasks}"
      when: {enabled}
"""


def _working_ansible() -> str | None:
    path = shutil.which("ansible-playbook")
    if not path:
        return None
    try:
        probe = subprocess.run([path, "--version"], capture_output=True, timeout=60, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return path if probe.returncode == 0 else None


ANSIBLE = _working_ansible()


class _Site:
    """A scratch host: stub podman on PATH, one record file per front."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.store = root / "store"
        self.env_root = root / "gateway"
        for path in (self.store, self.env_root, root / "bin", root / "home"):
            path.mkdir()
        stub = root / "bin/podman"
        stub.write_text(
            PODMAN_STUB.format(python=sys.executable, root=str(self.store), token=STUB_TOKEN)
        )
        stub.chmod(0o755)
        (root / "play.yaml").write_text(
            PLAYBOOK.format(
                fronts=json.dumps(FRONTS), env_root=self.env_root, tasks=TASKS, enabled=ENABLED
            )
        )

    def run(self, *args: str) -> subprocess.CompletedProcess[str]:
        env = {
            "PATH": f"{self.root / 'bin'}:{os.environ['PATH']}",
            "HOME": str(self.root / "home"),
            "ANSIBLE_LOCAL_TEMP": str(self.root / "atmp"),
            "ANSIBLE_REMOTE_TEMP": str(self.root / "atmp"),
            "ANSIBLE_NOCOLOR": "1",
            "LANG": "C.UTF-8",
        }
        return subprocess.run(
            [ANSIBLE or "ansible-playbook", "-i", "localhost,", "play.yaml", *args],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )

    def records(self) -> dict[str, dict]:
        return {p.stem: json.loads(p.read_text()) for p in sorted(self.store.glob("*.json"))}

    def calls(self) -> str:
        log = self.store / "calls.log"
        return log.read_text() if log.exists() else ""

    def token_files(self) -> list[Path]:
        return sorted(self.env_root.rglob("*.token"))


@pytest.fixture
def site(tmp_path: Path) -> _Site:
    if ANSIBLE is None:
        pytest.skip("no working ansible-playbook (missing, or its Python lacks ansible)")
    return _Site(tmp_path)


def test_live_check_mode_creates_nothing(site: _Site):
    result = site.run("--check")
    assert result.returncode == 0, result.stdout + result.stderr
    assert site.records() == {}
    assert "demo_user is missing; an apply creates it" in result.stdout
    assert {line.split(" ", 1)[1] for line in site.calls().splitlines()} == {"user show demo_user"}


def test_live_apply_creates_once_and_a_second_apply_changes_nothing(site: _Site):
    first = site.run()
    assert first.returncode == 0, first.stdout + first.stderr
    expected = {"role": "user", "projects": ["demo-commons"], "disabled": False}
    assert site.records() == dict.fromkeys(sorted(FRONTS), expected)
    second = site.run()
    assert second.returncode == 0, second.stdout + second.stderr
    assert "changed=0" in second.stdout
    assert site.calls().count("user add demo_user") == len(FRONTS)
    assert "generate-jwt" not in site.calls()
    assert site.token_files() == []


def test_live_apply_repairs_role_and_project_and_leaves_a_disabled_account_disabled(site: _Site):
    assert site.run().returncode == 0
    (site.store / f"{PRIMARY}.json").write_text(
        json.dumps({"role": "admin", "projects": ["default"], "disabled": True})
    )
    result = site.run()
    assert result.returncode == 0, result.stdout + result.stderr
    assert site.records()[PRIMARY] == {
        "role": "user",
        "projects": ["default", "demo-commons"],
        "disabled": True,
    }


def test_live_a_role_the_database_missed_is_written_by_the_next_apply(site: _Site):
    """`set-role` that ends with 1 changed the account file, not the record."""
    assert site.run().returncode == 0
    account, row = site.store / f"{PRIMARY}.json", site.store / f"{PRIMARY}.row"
    account.write_text(json.dumps(site.records()[PRIMARY] | {"role": "admin"}))
    row.write_text("admin")
    (site.store / f"{PRIMARY}.nodb").touch()
    assert site.run().returncode != 0
    assert (site.records()[PRIMARY]["role"], row.read_text()) == ("user", "admin")
    (site.store / f"{PRIMARY}.nodb").unlink()
    assert site.run().returncode == 0
    assert row.read_text() == "user"


def test_live_apply_fails_by_name_when_a_user_store_does_not_answer(site: _Site):
    (site.store / f"{SECONDARY}.down").touch()
    result = site.run()
    assert result.returncode != 0
    assert f"demo_user is not in the expected state on {SECONDARY}" in result.stdout
    assert sorted(site.records()) == [PRIMARY]
    check = site.run("--check")
    assert check.returncode == 0, check.stdout + check.stderr
    assert f"{SECONDARY}: the user store did not answer (rc=125)" in check.stdout


def test_live_the_play_tags_and_the_bare_tag_mint_no_token(site: _Site):
    assert site.run().returncode == 0
    for args in (["--tags", "deploy"], ["--tags", "demo_user_token"]):
        result = site.run(*args)
        assert result.returncode == 0, result.stdout + result.stderr
    assert "generate-jwt" not in site.calls()
    assert site.token_files() == []


MINT_ARGS = ("--tags", "demo_user_token", "-e", "umrs_front_demo_user_mint_token=true")


def test_live_an_explicit_ask_writes_0600_tokens_and_prints_none(site: _Site):
    site.run()
    result = site.run("-vvv", *MINT_ARGS)
    assert result.returncode == 0, result.stdout + result.stderr
    assert STUB_TOKEN not in result.stdout + result.stderr
    files = site.token_files()
    assert {path.name: path.read_text() for path in files} == {
        f"{front}.token": f"{STUB_TOKEN}.{front}\n" for front in FRONTS
    }
    modes = {stat.S_IMODE(path.stat().st_mode) for path in files}
    assert (modes, stat.S_IMODE(files[0].parent.stat().st_mode)) == ({0o600}, 0o700)


def test_live_the_mint_command_carries_the_short_lifetime_and_no_role_override(site: _Site):
    site.run()
    assert site.run(*MINT_ARGS).returncode == 0
    mints = [line for line in site.calls().splitlines() if "generate-jwt" in line]
    assert mints == [
        f"{front} token generate-jwt --user demo_user --project demo-commons --days 7 --json"
        for front in FRONTS
    ]


def test_live_no_token_for_a_disabled_account(site: _Site):
    assert site.run().returncode == 0
    (site.store / f"{PRIMARY}.json").write_text(
        json.dumps({"role": "user", "projects": ["demo-commons"], "disabled": True})
    )
    result = site.run(*MINT_ARGS)
    assert result.returncode != 0
    assert "generate-jwt" not in site.calls()
    assert site.token_files() == []
