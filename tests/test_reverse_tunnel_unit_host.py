"""The reverse-tunnel unit runs only on the login node it was deployed to (2026-11-14).

``remote-tunnel.yaml`` writes ``umrs-reverse-tunnel-<c>.service`` into
``~/.config/systemd/user``. Where that home is shared across nodes, an
unconditioned unit can start on a second node and fight the login node for the
same loopback forwarding address. Routing and accounting calls can then land on
a node that does not own the tunnel or Slurm database.

The unit now carries ``ConditionHost=`` with the deploying node's name, so
every other node sharing the home skips it.
"""

from __future__ import annotations

from pathlib import Path

import jinja2
import yaml

ROOT = Path(__file__).resolve().parent.parent
PLAYBOOK = ROOT / "deploy/ansible/playbooks/remote-tunnel.yaml"
TEMPLATE = ROOT / "deploy/ansible/playbooks/templates/reverse-tunnel/reverse-tunnel.service.j2"


def _render(**values: str) -> str:
    env = jinja2.Environment(undefined=jinja2.StrictUndefined, keep_trailing_newline=True)
    return env.from_string(TEMPLATE.read_text()).render(**values)


def test_the_unit_is_conditioned_on_the_login_host() -> None:
    unit = _render(
        _rt_cluster="alpha",
        _rt_repo_path="/srv/code/r4",
        _rt_script_path="/srv/ops/bin/reverse_tunnel_alpha.sh",
        _rt_login_host="alpha-login.example.test",
    )
    unit_section = unit.split("[Service]", 1)[0]
    assert "ConditionHost=alpha-login.example.test\n" in unit_section


def test_the_playbook_passes_the_deploying_nodes_name() -> None:
    plays = yaml.safe_load(PLAYBOOK.read_text())
    tasks = [task for play in plays for task in play.get("tasks", [])]
    (deploy,) = [t for t in tasks if t.get("name") == "Deploy the systemd --user unit"]
    assert deploy["vars"]["_rt_login_host"] == "{{ ansible_nodename }}"
