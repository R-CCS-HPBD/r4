"""The tunnel key and the assistant service get only what they use (2026-12-26).

* The tunnel key may open exactly the ports the tunnel script asks for. The
  script and the key options are both rendered from the playbook's own facts.
* The assistant service has no login: it listens on loopback unless the site
  says otherwise, and gets only the variables its code reads.
"""

from __future__ import annotations

import base64
import os
import re
import shlex
import shutil
import subprocess
from pathlib import Path
from typing import Any

import jinja2
import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
ANSIBLE_DIR = ROOT / "deploy/ansible"
PLAYBOOK = ANSIBLE_DIR / "playbooks/remote-tunnel.yaml"
WRAPPER = ANSIBLE_DIR / "playbooks/templates/reverse-tunnel/reverse_tunnel.sh.j2"
ROLE = ANSIBLE_DIR / "roles/front_end"
COMPOSE = ROLE / "templates/frontend-assistant-service.yaml.j2"
ROLE_TASKS = ROLE / "tasks/frontend-assistant-service.yaml"
SERVICE = ROOT / "umrs/src/umrs/api/assistant_service.py"
WRITE_ENV = "Write the assistant frontend's own environment file"
AUTHORIZE = "Authorize each cluster's dedicated tunnel public key (restricted)"
HOST = "site-a-login-adhoc"
KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIB" + "A" * 42
MODULE = Path.home() / ".ansible/collections/ansible_collections/ansible/posix/plugins/modules"

ENV = jinja2.Environment(undefined=jinja2.StrictUndefined, trim_blocks=True)  # noqa: S701 - no HTML
ENV.filters["b64decode"] = lambda text: base64.b64decode(text).decode()
ENV.filters["regex_findall"] = lambda text, pattern: re.findall(pattern, text)


def _render(value: Any, variables: dict[str, Any]) -> Any:
    """Render every string of a task value, as Ansible does."""
    if isinstance(value, dict):
        return {key: _render(item, variables) for key, item in value.items()}
    if isinstance(value, list):
        return [_render(item, variables) for item in value]
    return ENV.from_string(value).render(variables) if isinstance(value, str) else value


def _task(tasks: list[dict[str, Any]], name: str) -> dict[str, Any]:
    return next(task for task in tasks if task.get("name") == name)


def _plays() -> list[dict[str, Any]]:
    return yaml.safe_load(PLAYBOOK.read_text())


# --- the tunnel key ---------------------------------------------------------


def _login_facts(data_range: str) -> dict[str, Any]:
    """The facts Play 2 sets on a login node."""
    facts: dict[str, Any] = {
        "rt": {
            "sshback_port": 2299,
            "http_port": 8101,
            "zmq_port": 8102,
            "rag_port": 8103,
            "minio_port": 9100,
            "data_port_range": data_range,
        }
    }
    for task in _plays()[1]["tasks"][:3]:
        for name, value in task["ansible.builtin.set_fact"].items():
            facts[name] = _render(value, facts)
    return facts


def _opened(facts: dict[str, Any]) -> tuple[list[str], list[str]]:
    """(-L targets on the front, -R listen addresses on the front) of the script."""
    task = _task(_plays()[1]["tasks"], "Deploy the reverse-tunnel wrapper script")
    ports = ("_rt_data_target_base", "_rt_data_listen_base", "_rt_data_count")
    variables = {name: _render(task["vars"][name], facts) for name in ports}
    variables["_rt_forward_pairs"] = facts["_rt_reverse_forwards"]
    variables["_rt_local_forward_ports"] = facts["_rt_local_forward_ports"]
    lenient = ENV.overlay(undefined=jinja2.Undefined)
    script = lenient.from_string(WRAPPER.read_text()).render(variables)
    local = re.findall(r'^ +-L "[\d.]+:\d+:([\d.]+:\d+)"$', script, re.M)
    remote = re.findall(r'^ +-R "([\d.]+:\d+):[\d.]+:\d+"$', script, re.M)
    return local, remote


def _key_options(facts: dict[str, Any]) -> str:
    task = _task(_plays()[2]["tasks"], AUTHORIZE)
    variables: dict[str, Any] = {"hostvars": {HOST: facts}, "item": {"name": "site-a"}}
    variables["_rt_login"] = facts
    base = task.get("vars", {}).get("_rt_data_listen_base", "")
    variables["_rt_data_listen_base"] = _render(base, variables)
    return _render(task["ansible.posix.authorized_key"]["key_options"], variables)


@pytest.mark.parametrize("data_range", ["8110-8117", "8110"])
def test_the_key_may_open_exactly_the_ports_of_the_tunnel(data_range: str) -> None:
    facts = _login_facts(data_range)
    local, remote = _opened(facts)
    options = _key_options(facts)
    assert local == ["127.0.0.1:9100"]
    assert len(remote) == (12 if "-" in data_range else 5)
    assert re.findall(r'permitopen="([^"]+)"', options) == local
    assert re.findall(r'permitlisten="([^"]+)"', options) == remote


def test_the_key_runs_no_command_and_its_options_hold_no_space() -> None:
    options = _key_options(_login_facts("8110-8117"))
    assert options.startswith('restrict,port-forwarding,command="/bin/false",')
    assert not re.search(r"\s", options)


def _ansible_runs() -> bool:
    """A PATH entry whose Python cannot import ansible counts as absent."""
    ansible = shutil.which("ansible-playbook")
    if not ansible:
        return False
    probe = subprocess.run([ansible, "--version"], capture_output=True, timeout=60, check=False)
    return probe.returncode == 0


ANSIBLE = _ansible_runs()
needs_ansible = pytest.mark.skipif(not ANSIBLE, reason="no working ansible-playbook")


@needs_ansible
@pytest.mark.skipif(not (MODULE / "authorized_key.py").exists(), reason="needs ansible.posix")
def test_the_wide_line_is_replaced_and_a_second_run_changes_nothing(tmp_path: Path) -> None:
    keys = tmp_path / "authorized_keys"
    other = f"ssh-ed25519 {KEY[:-1]}B other\n"
    keys.write_text(
        f"{other}restrict,port-forwarding ssh-ed25519 {KEY} umrs-reverse-tunnel-site-a\n"
    )
    options = _key_options(_login_facts("8110-8117"))
    variables = {
        "user": os.environ.get("USER", "root"),
        "path": str(keys),
        "manage_dir": False,
        "key": f"ssh-ed25519 {KEY}",
        "key_options": options,
        "comment": "umrs-reverse-tunnel-site-a",
    }
    arguments = " ".join(f"{name}={shlex.quote(str(value))}" for name, value in variables.items())
    command = ["ansible", "localhost", "-c", "local", "-m", "ansible.posix.authorized_key"]
    env = dict(os.environ, ANSIBLE_LOCAL_TEMP=str(tmp_path), ANSIBLE_REMOTE_TEMP=str(tmp_path))
    runs = [
        subprocess.run(
            [*command, "-a", arguments],
            env=env,
            capture_output=True,
            text=True,
            timeout=90,
            check=True,
        ).stdout
        for _ in range(2)
    ]
    assert keys.read_text() == f"{other}{options} ssh-ed25519 {KEY} umrs-reverse-tunnel-site-a\n"
    assert "CHANGED" in runs[0] and "SUCCESS" in runs[1]


# --- the assistant service --------------------------------------------------


def _service(**variables: str) -> dict[str, Any]:
    text = ENV.from_string(COMPOSE.read_text()).render(variables)
    return yaml.safe_load(text)["services"]["assistant-frontend"]


def _env_task() -> dict[str, Any]:
    return _task(yaml.safe_load(ROLE_TASKS.read_text()), WRITE_ENV)


def test_the_service_listens_on_loopback_unless_the_site_says_otherwise() -> None:
    assert "--host 127.0.0.1 " in _service()["command"]
    wider = _service(umrs_front_assistant_frontend_host="192.0.2.10")
    assert "--host 192.0.2.10 " in wider["command"]


def test_the_service_gets_the_variables_its_code_reads_and_no_other() -> None:
    if not SERVICE.exists():
        pytest.skip("the umrs submodule is not checked out")
    named = set(re.findall(r'"((?:ASSISTANT|LITELLM|VLLM)_[A-Z_]+)"', SERVICE.read_text()))
    # main() alone reads these two; the container starts uvicorn itself.
    read = named - {"ASSISTANT_BIND_HOST", "ASSISTANT_PORT"}
    # umrs.shared.endpoint_locality reads this one to class the upstream.
    read.add("UMRS_INSTITUTIONAL_PROVIDER_HOSTS")
    service = _service()
    assert service["env_file"] == ["./assistant.env"]
    given = set(service["environment"]) | set(_env_task()["vars"]["assistant_frontend_env_names"])
    assert given - {"TZ"} == read


def test_only_the_named_lines_of_the_environment_file_are_copied() -> None:
    task = _env_task()
    lines = [
        "POSTGRES_USER=fixture",
        "LITELLM_MASTER_KEY=fixture=1",
        "#VLLM_API_KEY=commented",
        "UMRS_LITELLM_MASTER_KEY=other",
        "UMRS_INSTITUTIONAL_PROVIDER_HOSTS=",
    ]
    content = base64.b64encode("\n".join(lines).encode()).decode()
    variables: dict[str, Any] = {"assistant_frontend_env_slurp": {"content": content}}
    variables.update(task["vars"])
    pattern = _render(task["vars"]["assistant_frontend_env_line"], variables)
    variables["assistant_frontend_env_line"] = pattern
    copy = task["ansible.builtin.copy"]
    written = _render(copy["content"], variables)
    assert written.split() == [lines[1], lines[4]]
    assert copy["mode"] == "0600" and task["no_log"] is True


@needs_ansible
def test_ansible_writes_one_line_for_each_variable(tmp_path: Path) -> None:
    """Ansible reads an escape in a task differently from plain Jinja."""
    (tmp_path / ".env").write_text("A=1\nVLLM_API_KEY=fixture\nLITELLM_MASTER_KEY=x y\n")
    (tmp_path / "assistant-frontend").mkdir()
    tasks = yaml.safe_load(ROLE_TASKS.read_text())
    play = {
        "hosts": "localhost",
        "connection": "local",
        "gather_facts": False,
        "vars": {
            "umrs_front_assistant_frontend_enabled": True,
            "umrs_front_deploy_dir": str(tmp_path),
            "umrs_front_env_file": str(tmp_path / ".env"),
        },
        "tasks": [_task(tasks, "Read .env for the assistant frontend"), _task(tasks, WRITE_ENV)],
    }
    book = tmp_path / "play.yaml"
    book.write_text(yaml.safe_dump([play]))
    env = dict(os.environ, ANSIBLE_LOCAL_TEMP=str(tmp_path), ANSIBLE_REMOTE_TEMP=str(tmp_path))
    command = ["ansible-playbook", "-i", "localhost,", str(book)]
    subprocess.run(command, env=env, capture_output=True, timeout=90, check=True)
    written = (tmp_path / "assistant-frontend/assistant.env").read_text()
    assert written.split("\n") == ["VLLM_API_KEY=fixture", "LITELLM_MASTER_KEY=x y", ""]
