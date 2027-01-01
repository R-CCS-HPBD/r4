"""host_security role: a server with a global and an internal NIC (ADR-125).

The role installs a host firewall as one own nft table, an sshd drop-in,
fail2ban, connection logs, audit rules, log forwarding and a periodic check.
A mistake in it either locks the maintainer out of a production host or
silently removes protection, and neither shows in a service converge. These
tests pin the properties the guideline calls out as traps:

* no path flushes the whole ruleset or stops ``nftables.service`` (that
  deletes the log tables, fail2ban's bans and container rules);
* a rollback is scheduled before new rules load and cancelled only after a
  new SSH connection works;
* site facts come from the inventory and a missing one stops the play;
* the periodic check never reports "healthy" when it could not look.

Templates are rendered with jinja2 and the synthetic fixture inventory; the
check script runs against stub commands. No host, no network, no Ansible.
"""

from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
from pathlib import Path

import jinja2
import pytest
import yaml
from ops_fixtures import ANSIBLE_ROOT

REPO_ROOT = Path(__file__).resolve().parents[1]
ANSIBLE_DIR = REPO_ROOT / "deploy/ansible"
ROLE = ANSIBLE_DIR / "roles/host_security"
PLAYBOOK = ANSIBLE_DIR / "playbooks/host-security.yaml"
EXAMPLE = ANSIBLE_DIR / "inventory/host-security.example.yaml"
FIXTURE_INVENTORY = ANSIBLE_ROOT / "inventory/host-security"
FIXTURE_VARS = FIXTURE_INVENTORY / "group_vars/host_security.yaml"
CHECK_SCRIPT = ROLE / "files/host-security-check.sh"
STUBBED = (
    "nft",
    "systemctl",
    "ip",
    "sysctl",
    "sshd",
    "fail2ban-client",
    "auditctl",
    "getenforce",
    "id",
)


def _yaml(path: Path):
    return yaml.safe_load(path.read_text())


def _vars(**overrides) -> dict:
    merged = {**_yaml(ROLE / "defaults/main.yaml"), **_yaml(FIXTURE_VARS)}
    merged["host_security_audit_expected_rules"] = "0"
    merged["host_security_rsyslog_load_imfile"] = True
    merged.update(overrides)
    return merged


def _to_bool(value) -> bool:
    return str(value).lower() in ("true", "yes", "1")


def _render(name: str, **overrides) -> str:
    env = jinja2.Environment(
        loader=jinja2.FileSystemLoader(str(ROLE / "templates")),
        trim_blocks=True,
        keep_trailing_newline=True,
        undefined=jinja2.StrictUndefined,
    )
    env.filters["bool"] = _to_bool
    return env.get_template(name).render(**_vars(**overrides))


def _tasks(name: str) -> list[dict]:
    return _yaml(ROLE / "tasks" / name)


def _task_names(name: str) -> list[str]:
    return [task["name"] for task in _tasks(name)]


def _index(names: list[str], fragment: str) -> int:
    hits = [i for i, name in enumerate(names) if fragment in name]
    assert len(hits) == 1, f"{fragment!r} matches {len(hits)} tasks"
    return hits[0]


def _code_lines(text: str) -> list[str]:
    return [
        line for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")
    ]


def _role_files() -> list[Path]:
    return [p for p in ROLE.rglob("*") if p.is_file()]


# --- nothing flushes the ruleset ---------------------------------------------


@pytest.mark.parametrize("path", _role_files(), ids=lambda p: str(p.relative_to(ROLE)))
def test_no_file_flushes_the_whole_ruleset(path: Path):
    for line in _code_lines(path.read_text()):
        assert "flush ruleset" not in line, f"{path.name}: {line.strip()}"


def test_nftables_service_is_disabled_and_masked_but_never_stopped():
    retire = next(t for t in _tasks("firewall.yaml") if "retire nftables.service" in t["name"])
    script = retire["ansible.builtin.shell"]
    assert "systemctl disable nftables.service" in script
    assert "systemctl mask nftables.service" in script
    assert "--now" not in script and "stop" not in script and "restart" not in script


def test_no_task_stops_or_restarts_nftables_service():
    text = (ROLE / "tasks/firewall.yaml").read_text()
    for line in _code_lines(text):
        assert not re.search(r"systemctl (stop|restart|reload) nftables", line), line


@pytest.mark.parametrize("unit", ["nft-load.service.j2", "conntrack-global-log.service.j2"])
def test_units_have_no_exec_stop(unit: str):
    assert "ExecStop" not in "\n".join(_code_lines((ROLE / "templates" / unit).read_text()))


def test_role_units_load_after_a_firewall_unit_the_host_keeps():
    # A host may keep the distribution nftables.service (the first live host
    # does). Started second at boot, it could flush the tables this role loaded.
    unit = (ROLE / "templates/nft-load.service.j2").read_text()
    assert "After=nftables.service firewalld.service" in _code_lines(unit)
    assert "Before=network-pre.target" in _code_lines(unit)


# --- firewall rules -----------------------------------------------------------


def test_hostfw_replaces_only_its_own_table_in_one_transaction():
    code = _code_lines(_render("hostfw.nft.j2"))
    assert code[:3] == ["table inet hostfw", "delete table inet hostfw", "table inet hostfw {"]


def test_hostfw_drops_by_default_and_sorts_nics_into_two_chains():
    rules = _render("hostfw.nft.j2")
    assert "type filter hook input priority filter; policy drop;" in rules
    assert 'iifname "eth-g" jump in_global' in rules
    assert 'iifname "eth-i" jump in_internal' in rules
    assert 'iifname "podman*" jump in_internal' in rules
    assert 'log prefix "nft-in-other-drop: "' in rules


def test_hostfw_global_side_opens_only_the_inventory_ports():
    rules = _render("hostfw.nft.j2")
    assert "elements = { 22, 443, 41000-41005 }" in rules
    assert "udp dport" not in rules
    closed = _render("hostfw.nft.j2", host_security_global_tcp_ports=[])
    assert "tcp dport" not in closed


SSH_FROM_SITE = [{"ports": [22], "sources": ["198.51.100.0/24", "203.0.113.0/24"]}]


def test_hostfw_can_open_a_global_port_to_named_sources_only():
    # The first live host takes SSH on its global NIC from the site's own
    # range: open-to-all would loosen it, closed would lock the operator out.
    rules = _render(
        "hostfw.nft.j2",
        host_security_global_tcp_ports=[443],
        host_security_global_tcp_from=SSH_FROM_SITE,
    )
    chain = _code_lines(rules.split("chain in_global {")[1].split("chain in_internal")[0])
    restricted = "ip saddr { 198.51.100.0/24, 203.0.113.0/24 } tcp dport { 22 } accept"
    assert restricted in [line.strip() for line in chain]
    assert "elements = { 443 }" in rules
    position = [line.strip() for line in chain].index(restricted)
    assert any("reject with" in line for line in chain[position + 1 :])
    assert any("@bogon4" in line for line in chain[:position])


def test_hostfw_internal_source_rules_apply_only_when_the_side_is_narrowed():
    narrowed = _render(
        "hostfw.nft.j2",
        host_security_internal_tcp_ports=[443],
        host_security_internal_tcp_from=SSH_FROM_SITE,
    )
    chain = narrowed.split("chain in_internal {")[1]
    assert "ip saddr { 198.51.100.0/24, 203.0.113.0/24 } tcp dport { 22 } accept" in chain
    assert chain.index("tcp dport { 22 } accept") < chain.index("counter drop")
    accept_all = _render("hostfw.nft.j2", host_security_internal_tcp_from=SSH_FROM_SITE)
    assert "tcp dport { 22 }" not in accept_all.split("chain in_internal {")[1]


def test_source_restricted_rules_default_to_none_and_are_validated():
    defaults = _yaml(ROLE / "defaults/main.yaml")
    assert defaults["host_security_global_tcp_from"] == []
    assert defaults["host_security_internal_tcp_from"] == []
    check = next(t for t in _tasks("inputs.yaml") if "source-restricted rule" in t["name"])
    assert "item.sources | length > 0" in check["ansible.builtin.assert"]["that"]


def test_hostfw_keeps_icmp_needed_for_path_mtu_discovery():
    rules = _render("hostfw.nft.j2")
    assert (
        "icmp type { echo-request, destination-unreachable, time-exceeded, parameter-problem } accept"
        in rules
    )


def test_hostfw_logs_a_global_reject_right_before_rejecting():
    code = _code_lines(_render("hostfw.nft.j2"))
    reject = next(
        i for i, line in enumerate(code) if "reject with icmpx type admin-prohibited" in line
    )
    assert 'log prefix "nft-in-global-reject: "' in code[reject - 1]
    assert "limit rate" in code[reject - 1]


def test_hostfw_forward_chain_only_on_a_host_that_forwards_nothing():
    assert "hook forward" not in _render("hostfw.nft.j2", host_security_forward_policy="unmanaged")
    drop = _render("hostfw.nft.j2", host_security_forward_policy="drop")
    assert "type filter hook forward priority filter; policy drop;" in drop


@pytest.mark.parametrize("cgnat_internal", [False, True])
def test_cgnat_is_treated_the_same_by_firewall_and_connection_logs(cgnat_internal: bool):
    fw = _render("hostfw.nft.j2", host_security_cgnat_is_internal=cgnat_internal)
    log = _render("netlog.nft.j2", host_security_cgnat_is_internal=cgnat_internal)
    # Internal CGNAT: not a spoofed source, and not logged as a global peer.
    assert ("100.64.0.0/10" in fw) is (not cgnat_internal)
    assert ("100.64.0.0/10" in log) is cgnat_internal


def test_internal_side_can_be_narrowed_to_listed_ports():
    rules = _render("hostfw.nft.j2", host_security_internal_tcp_ports=[22, 9100])
    chain = rules.split("chain in_internal {")[1]
    assert "elements = { 22, 9100 }" in rules
    assert "tcp dport @internal_tcp accept" in chain
    assert 'log prefix "nft-in-internal-drop: "' in chain
    assert "meta l4proto { icmp, ipv6-icmp } accept" in chain
    assert "\t\taccept\n" not in chain


# --- firewall task order (lockout guard) --------------------------------------


def test_rollback_is_scheduled_before_the_load_and_cancelled_after_reconnect():
    names = _task_names("firewall.yaml")
    schedule = _index(names, "schedule the rollback")
    load = _index(names, "replace the table in one transaction")
    reconnect = _index(names, "a new SSH connection must work")
    cancel = _index(names, "cancel the rollback")
    assert schedule < load < reconnect < cancel


def test_old_firewall_is_retired_only_after_the_new_one_is_confirmed():
    names = _task_names("firewall.yaml")
    cancel = _index(names, "cancel the rollback")
    for fragment in ("retire nftables.service", "retire firewalld", "delete the named tables"):
        assert _index(names, fragment) > cancel


def test_rules_file_is_syntax_checked_before_it_is_written():
    write = next(t for t in _tasks("firewall.yaml") if "write the rules file" in t["name"])
    assert write["ansible.builtin.template"]["validate"] == "/usr/sbin/nft -c -f %s"


def test_rollback_helper_restores_previous_file_or_removes_the_table(tmp_path: Path):
    calls = tmp_path / "calls"
    stub_dir = tmp_path / "bin"
    stub_dir.mkdir()
    for name in ("logger",):
        stub = stub_dir / name
        stub.write_text("#!/bin/bash\nexit 0\n")
        stub.chmod(0o755)
    helper = tmp_path / "hostfw-rollback"
    text = (
        (ROLE / "files/hostfw-rollback.sh")
        .read_text()
        .replace("/usr/sbin/nft", str(stub_dir / "nft"))
    )
    helper.write_text(text)
    helper.chmod(0o755)
    (stub_dir / "nft").write_text(f'#!/bin/bash\necho "$@" >> {shlex.quote(str(calls))}\n')
    (stub_dir / "nft").chmod(0o755)
    env = {**os.environ, "PATH": f"{stub_dir}:{os.environ['PATH']}"}
    rules, prev = tmp_path / "hostfw.nft", tmp_path / "hostfw.nft.prev"

    rules.write_text("new")
    prev.write_text("old")
    subprocess.run([str(helper), str(rules), str(prev), "hostfw"], check=True, env=env)
    assert rules.read_text() == "old"

    prev.unlink()
    rules.write_text("new")
    subprocess.run([str(helper), str(rules), str(prev), "hostfw"], check=True, env=env)
    assert not rules.exists(), "a first-install rules file must not be loaded at the next boot"
    assert calls.read_text().splitlines()[-1] == "delete table inet hostfw"


# --- inputs -------------------------------------------------------------------

SITE_FACTS = (
    "host_security_components",
    "host_security_global_ifs",
    "host_security_internal_ifs",
    "host_security_global_tcp_ports",
    "host_security_global_udp_ports",
    "host_security_forward_policy",
    "host_security_ip_forward_zero",
    "host_security_retire_nftables_service",
    "host_security_retire_firewalld",
    "host_security_netlog_forward_hook",
    "host_security_log_server",
)


@pytest.mark.parametrize("name", SITE_FACTS)
def test_site_facts_have_no_role_default_and_are_asserted(name: str):
    assert name not in _yaml(ROLE / "defaults/main.yaml")
    assert f"{name} is defined" in (ROLE / "tasks/inputs.yaml").read_text()


def test_first_task_refuses_an_unprivileged_run():
    first = _tasks("inputs.yaml")[0]
    assert first["ansible.builtin.assert"]["that"] == [
        "host_security_privileged | default(false) | bool"
    ]


def test_inputs_run_before_any_component():
    entry = _tasks("main.yaml")
    assert entry[0]["ansible.builtin.import_tasks"] == "inputs.yaml"


def test_playbook_targets_the_group_and_never_escalates_by_default():
    play = _yaml(PLAYBOOK)[0]
    assert play["hosts"] == "host_security"
    assert play["become"] is False
    assert play["roles"] == [{"role": "host_security"}]


@pytest.mark.parametrize("path", [EXAMPLE, FIXTURE_VARS], ids=["example", "fixture"])
def test_committed_inventories_carry_no_real_address(path: Path):
    documentation = re.compile(
        r"^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|198\.51\.100\.|203\.0\.113\.)"
    )
    for address in re.findall(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", path.read_text()):
        assert documentation.match(address), f"{path.name}: {address}"


# --- sshd / fail2ban ----------------------------------------------------------


def test_sshd_dropin_writes_every_default_explicitly():
    conf = _render("sshd-auth.conf.j2")
    for line in (
        "PubkeyAuthentication yes",
        "PasswordAuthentication no",
        "KbdInteractiveAuthentication no",
        "GSSAPIAuthentication no",
        "HostbasedAuthentication no",
        "PermitRootLogin no",
        "UsePAM yes",
    ):
        assert line in conf.splitlines()


def test_sshd_exceptions_apply_to_private_sources_only():
    conf = _render("sshd-auth.conf.j2")
    assert (
        "Match Address 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16\n    GSSAPIAuthentication yes"
        in conf
    )
    assert "Match Address 10.0.0.0/16\n    HostbasedAuthentication yes" in conf
    plain = _render(
        "sshd-auth.conf.j2",
        host_security_sshd_internal_gssapi=False,
        host_security_sshd_hostbased_cidrs=[],
    )
    assert "Match" not in plain


def test_sshd_is_reloaded_only_after_the_effective_values_are_asserted():
    names = _task_names("sshd.yaml")
    assert _index(names, "only public key is offered") < _index(names, "reload")


def test_sshd_evaluation_uses_a_source_address():
    text = (ROLE / "tasks/sshd.yaml").read_text()
    assert text.count("sshd -T -C addr=") == 2


def test_fail2ban_bans_with_nftables_and_never_bans_private_sources():
    jail = _render("fail2ban-sshd.local.j2")
    assert "banaction = nftables[type=multiport]" in jail
    assert "ignoreip  = 127.0.0.1/8 ::1 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16" in jail
    absent = _tasks("fail2ban.yaml")[0]["ansible.builtin.package"]
    assert absent == {"name": "fail2ban-firewalld", "state": "absent"}


# --- connection logs ----------------------------------------------------------


def test_connection_logs_only_record():
    rules = _render("netlog.nft.j2")
    assert "policy drop" not in rules
    assert not re.search(r"\b(drop|reject)\b", "\n".join(_code_lines(rules)))


def test_connection_logs_count_all_and_logged_separately():
    rules = _render("netlog.nft.j2")
    for comment in (
        "egress-all",
        "egress-logged",
        "ingress-all",
        "ingress-logged",
        "forward-all",
        "forward-logged",
    ):
        assert f'comment "{comment}"' in rules
    assert "flags skuid" in rules
    assert "hook prerouting priority mangle" in rules
    assert "hook forward" not in _render("netlog.nft.j2", host_security_netlog_forward_hook=False)


def test_outbound_log_ignores_the_host_calling_its_own_global_address():
    # On the first live host (2026-12-14) services that call the host's own
    # global address filled the log: that traffic leaves through "lo".
    egress = [line for line in _code_lines(_render("netlog.nft.j2")) if "egress-" in line]
    assert len(egress) == 2
    assert all('oifname != "lo"' in line for line in egress)


def test_conntrack_recorder_follows_the_nft_mark():
    unit = _render("conntrack-global-log.service.j2")
    assert "--mark 16 " in unit
    assert "ct mark set 0x00000010" in _render("netlog.nft.j2")


# --- audit rules --------------------------------------------------------------


def _audit_rules(**overrides) -> list[str]:
    return [
        line
        for line in _render("audit-ops.rules.j2", **overrides).splitlines()
        if line.startswith("-")
    ]


def test_audit_rule_lines_carry_no_trailing_comment():
    for rule in _audit_rules():
        assert "#" not in rule, rule


def test_audit_never_rules_stand_before_every_watch():
    rules = _audit_rules()
    never = [i for i, rule in enumerate(rules) if rule.startswith("-a never")]
    first_watch = next(i for i, rule in enumerate(rules) if rule.startswith("-w "))
    assert never and max(never) < first_watch


def test_audit_exec_and_module_rules_cover_32_bit_syscalls():
    rules = _audit_rules(host_security_audit_user_commands=True)
    for rule in rules:
        if "arch=b64" in rule and ("execve" in rule or "init_module" in rule):
            assert rule.replace("arch=b64", "arch=b32") in rules, rule


def test_audit_user_commands_are_off_by_default_and_follow_root_commands():
    assert not any("usercmd" in rule for rule in _audit_rules())
    rules = _audit_rules(host_security_audit_user_commands=True)
    last_root = max(i for i, rule in enumerate(rules) if rule.endswith("ops_rootcmd"))
    assert min(i for i, rule in enumerate(rules) if rule.endswith("ops_usercmd")) > last_root


def test_audit_keyed_rule_count_matches_the_expression_the_role_uses():
    keyed = [rule for rule in _audit_rules() if re.match(r"-[aw] .* -k ", rule)]
    expression = (ROLE / "vars/main.yaml").read_text()
    assert "select('match', '-[aw] .* -k ')" in expression
    assert len(keyed) == 49  # 44 common + 5 from the fixture's additions
    assert all(rule.split(" -k ")[1].startswith("ops_") for rule in keyed)


def test_auditd_suspends_and_never_halts_on_a_full_disk():
    conf = _yaml(ROLE / "defaults/main.yaml")["host_security_auditd_conf"]
    assert conf["log_format"] == "RAW" and conf["name_format"] == "HOSTNAME"
    assert conf["admin_space_left_action"] == "SUSPEND" and conf["disk_full_action"] == "SUSPEND"
    assert "HALT" not in conf.values()


def test_auditd_is_restarted_through_the_service_wrapper():
    text = "\n".join(_code_lines((ROLE / "tasks/audit.yaml").read_text()))
    assert "service auditd restart" in text
    assert "systemctl restart auditd" not in text
    names = _task_names("audit.yaml")
    assert _index(names, "restart auditd") < _index(names, "rotate so the current file holds RAW")


# --- log forwarding -----------------------------------------------------------


def test_rsyslog_loads_imfile_at_most_once():
    assert _render("remote-audit.conf.j2").count('module(load="imfile")') == 1
    assert 'module(load="imfile")' not in _render(
        "remote-audit.conf.j2", host_security_rsyslog_load_imfile=False
    )


def test_rsyslog_streams_have_their_own_disk_queues_and_long_records():
    conf = _render("remote-audit.conf.j2")
    queues = re.findall(r'queue\.filename="([^"]+)"', conf)
    assert sorted(queues) == ["fwd_audit", "fwd_conntrack", "fwd_nftlog"]
    assert 'global(maxMessageSize="16k")' in conf
    assert conf.count('action.resumeRetryCount="-1"') == 3
    assert 'File="/var/log/audit/audit.log"' in conf


def test_rsyslog_forwards_only_what_the_host_records():
    conf = _render("remote-audit.conf.j2", host_security_components=["netlog", "log_forward"])
    code = "\n".join(_code_lines(conf))
    assert "audit.log" not in code and "fwd_audit" not in code and "fwd_conntrack" in code


def test_selinux_module_grants_read_only():
    te = "\n".join(_code_lines((ROLE / "files/local_rsyslog_auditlog.te").read_text()))
    for permission in ("write", "append", "unlink", "create", "setattr"):
        assert not re.search(rf"\b{permission}\b", te), permission


def test_selinux_module_is_installed_before_rsyslog_is_configured():
    names = _task_names("log-forward.yaml")
    assert _index(names, "build and install the SELinux module") < _index(names, "— rsyslog file")
    assert _index(names, "remove a file rsyslog cannot parse") < _index(names, "restart rsyslog")


# --- periodic check -----------------------------------------------------------

STUB = r"""#!/bin/bash
# Test stub: answers from a directory of canned replies, by command name.
name=$(basename "$0")
key="${name}__$(echo "$*" | tr -c 'A-Za-z0-9\n' '_')"
for candidate in "$STUB_DIR/$key" "$STUB_DIR/${name}__default"; do
    if [ -e "$candidate.rc" ]; then
        [ -e "$candidate" ] && cat "$candidate"
        exit "$(cat "$candidate.rc")"
    fi
done
exit 0
"""

HEALTHY_CONF = """COMPONENTS="firewall sshd fail2ban netlog audit log_forward"
FW_TABLE="hostfw"
GLOBAL_IFS="eth-g"
INTERNAL_IFS="eth-i podman*"
EXPECT_IP_FORWARD="0"
SSHD_PROBE_GLOBAL="198.51.100.1"
AUDIT_KEY_PREFIX="ops_"
AUDIT_EXPECT_RULES="2"
RSYSLOG_CONF="{rsyslog_conf}"
"""

SSHD_OK = "\n".join(
    f"{key} no"
    for key in (
        "passwordauthentication",
        "kbdinteractiveauthentication",
        "gssapiauthentication",
        "hostbasedauthentication",
        "permitrootlogin",
    )
)


class Host:
    """A stubbed host the check script runs against."""

    def __init__(self, root: Path):
        self.root = root
        self.replies = root / "replies"
        self.replies.mkdir()
        self.bin = root / "bin"
        self.bin.mkdir()
        for name in STUBBED:
            stub = self.bin / name
            stub.write_text(STUB)
            stub.chmod(0o755)
        rsyslog_conf = root / "remote-audit.conf"
        rsyslog_conf.write_text("")
        self.conf = root / "check.conf"
        self.conf.write_text(HEALTHY_CONF.format(rsyslog_conf=rsyslog_conf))
        self._healthy()

    def reply(self, command: str, args: str, out: str = "", rc: int = 0) -> None:
        key = "default" if args == "*" else re.sub(r"[^A-Za-z0-9\n]", "_", args)
        path = self.replies / f"{command}__{key}"
        path.write_text(out + "\n" if out else "")
        Path(f"{path}.rc").write_text(str(rc))

    def _healthy(self) -> None:
        self.reply("id", "-u", "0")
        self.reply("getenforce", "", "Enforcing")
        self.reply(
            "nft", "list tables", "table inet hostfw\ntable inet egresslog\ntable inet ingresslog"
        )
        self.reply(
            "nft",
            "list chain inet hostfw input",
            'iifname "eth-g" jump in_global\niifname "eth-i" jump in_internal\niifname "podman*" jump in_internal',
        )
        self.reply("nft", "list chain inet hostfw in_global", 'log prefix "nft-in-global-reject: "')
        self.reply(
            "nft",
            "list set inet f2b-table addr-set-sshd",
            "elements = { 203.0.113.7, 203.0.113.9 }",
        )
        self.reply("systemctl", "*", "inactive", rc=3)
        for unit in ("hostfw.service", "netlog.service"):
            self.reply("systemctl", f"is-enabled {unit}", "enabled")
        for unit in (
            "fail2ban.service",
            "conntrack-global-log.service",
            "auditd.service",
            "rsyslog.service",
        ):
            self.reply("systemctl", f"is-active {unit}", "active")
        self.reply("ip", "-br link", "lo UNKNOWN\neth-g UP\neth-i UP\npodman0 UP\neth-spare DOWN")
        self.reply("ip", "-6 addr show scope global", "")
        self.reply("sysctl", "-n net.ipv4.ip_forward", "0")
        self.reply("sshd", "*", SSHD_OK)
        self.reply("fail2ban-client", "status sshd", "|- Currently banned: 2")
        self.reply(
            "auditctl",
            "-s",
            "enabled 1\nbacklog 3\nbacklog_limit 8192\nlost 0\nloginuid_immutable 1 locked",
        )
        self.reply(
            "auditctl",
            "-l",
            "-w /etc/passwd -p wa -k ops_account\n-a always,exit -F key=ops_rootcmd",
        )

    def run(self, mode: str) -> subprocess.CompletedProcess:
        env = {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "STUB_DIR": str(self.replies),
            "HOST_SECURITY_CHECK_CONF": str(self.conf),
        }
        return subprocess.run(
            ["bash", str(CHECK_SCRIPT), mode], env=env, capture_output=True, text=True, check=False
        )

    def status(self) -> str:
        return self.run("status").stdout.strip()

    def detail(self) -> str:
        return self.run("detail").stdout.strip()


@pytest.fixture
def host(tmp_path: Path) -> Host:
    return Host(tmp_path)


def test_check_reports_zero_on_a_healthy_host(host: Host):
    assert host.detail().startswith("OK: "), host.detail()
    assert host.status() == "0"
    assert host.run("run").returncode == 0


def test_check_never_reports_healthy_when_it_cannot_look(host: Host):
    host.reply("nft", "list tables", rc=1)
    assert host.status() == "-1"
    assert host.detail().startswith("ERROR: ")
    assert host.run("run").returncode == 2


def test_check_refuses_to_judge_without_root(host: Host):
    host.reply("id", "-u", "1000")
    assert host.status() == "-1"


def test_check_cannot_read_settings_is_an_error_not_a_pass(host: Host):
    host.conf.unlink()
    assert host.status() == "-1"


@pytest.mark.parametrize(
    ("command", "args", "out", "rc", "expected"),
    [
        ("systemctl", "is-enabled nftables.service", "enabled", 0, "nftables.service is enabled"),
        ("systemctl", "is-active firewalld.service", "active", 0, "firewalld is active"),
        ("systemctl", "is-enabled hostfw.service", "disabled", 1, "hostfw.service not enabled"),
        ("nft", "list chain inet hostfw input", "", 1, "table inet hostfw not loaded"),
        ("nft", "list chain inet hostfw in_global", "tcp dport 22 accept", 0, "no reject log"),
        (
            "ip",
            "-br link",
            "lo UNKNOWN\neth-g UP\neth-i UP\neth-new UP",
            0,
            "NIC eth-new is up but on neither list",
        ),
        (
            "ip",
            "-6 addr show scope global",
            "inet6 2001:db8::1/64 scope global",
            0,
            "global IPv6 address",
        ),
        ("sysctl", "-n net.ipv4.ip_forward", "1", 0, "ip_forward=1"),
        ("getenforce", "", "Permissive", 0, "SELinux is Permissive"),
        (
            "fail2ban-client",
            "status sshd",
            "|- Currently banned: 3",
            0,
            "fail2ban bans=3 but firewall holds 2",
        ),
        (
            "systemctl",
            "is-active conntrack-global-log.service",
            "failed",
            3,
            "conntrack-global-log not active",
        ),
        ("systemctl", "is-active auditd.service", "inactive", 3, "auditd not active"),
        (
            "auditctl",
            "-l",
            "-w /etc/passwd -p wa -k ops_account",
            0,
            "audit rules=1 (expected >= 2)",
        ),
        ("systemctl", "is-active rsyslog.service", "inactive", 3, "rsyslog not active"),
    ],
)
def test_check_names_each_drift(
    host: Host, command: str, args: str, out: str, rc: int, expected: str
):
    host.reply(command, args, out, rc)
    result = host.run("run")
    detail = result.stdout.strip()
    assert detail.startswith("PROBLEM: ") and expected in detail, detail
    assert detail.count(";") == 0, "one drift must be one problem"
    assert result.returncode == 1


def test_check_status_counts_problems(host: Host):
    host.reply("getenforce", "", "Permissive")
    assert host.status() == "1"


@pytest.mark.parametrize("mode", ["status", "detail"])
def test_check_reporting_modes_exit_zero_even_with_a_problem(host: Host, mode: str):
    # Only "run" (the timer) signals through its exit code. "detail" exiting 1
    # made the play fail with a bare command error on 2026-12-14.
    host.reply("getenforce", "", "Permissive")
    assert host.run(mode).returncode == 0


def test_check_flags_password_login_from_a_global_source(host: Host):
    host.reply(
        "sshd", "*", SSHD_OK.replace("passwordauthentication no", "passwordauthentication yes")
    )
    assert "sshd passwordauthentication is not 'no'" in host.detail()


def test_check_flags_a_mutable_login_uid_and_a_full_backlog(host: Host):
    host.reply(
        "auditctl",
        "-s",
        "enabled 1\nbacklog 5000\nbacklog_limit 8192\nlost 0\nloginuid_immutable 0 unlocked",
    )
    detail = host.detail()
    assert "loginuid_immutable=0" in detail and "audit backlog=5000" in detail
    assert host.status() == "2"


def test_check_lost_mode_reports_the_counter_or_minus_one(host: Host):
    host.reply("auditctl", "-s", "enabled 1\nlost 7")
    assert host.run("lost").stdout.strip() == "7"
    host.reply("auditctl", "-s", rc=1)
    assert host.run("lost").stdout.strip() == "-1"


def test_check_skips_components_the_host_does_not_use(host: Host):
    conf = host.conf.read_text().replace(
        'COMPONENTS="firewall sshd fail2ban netlog audit log_forward"', 'COMPONENTS="netlog"'
    )
    host.conf.write_text(conf)
    host.reply("auditctl", "-s", rc=1)
    host.reply("nft", "list chain inet hostfw input", rc=1)
    assert host.status() == "0"


def test_check_settings_template_lists_components_in_inventory_order():
    conf = _render("check.conf.j2")
    assert 'COMPONENTS="firewall sshd fail2ban netlog audit log_forward"' in conf
    assert 'INTERNAL_IFS="eth-i podman*"' in conf


# --- a preview (--check) on a host the role never touched ---------------------

ROLE_UNITS = (
    "hostfw.service",
    "netlog.service",
    "conntrack-global-log.service",
    "host-security-check.timer",
    "fail2ban.service",
)


def _all_tasks() -> list[dict]:
    return [task for path in sorted((ROLE / "tasks").glob("*.yaml")) for task in _yaml(path)]


@pytest.mark.parametrize("path", sorted((ROLE / "tasks").glob("*.yaml")), ids=lambda p: p.name)
def test_every_task_file_is_valid_yaml_with_named_tasks(path: Path):
    # "ansible-playbook --syntax-check" does not parse files reached through
    # include_tasks; an unquoted "match('OK: ')" got past it on 2026-12-14.
    tasks = _yaml(path)
    assert tasks and all("name" in task for task in tasks)


def _when(task: dict) -> list[str]:
    when = task.get("when", [])
    return [str(item) for item in (when if isinstance(when, list) else [when])]


@pytest.mark.parametrize("unit", ROLE_UNITS)
def test_units_the_role_creates_are_not_started_in_a_preview(unit: str):
    # --check writes no unit file and installs no package: on 2026-12-14 the
    # first preview on a real host failed with "Could not find the requested
    # service netlog.service".
    tasks = [t for t in _all_tasks() if t.get("ansible.builtin.systemd", {}).get("name") == unit]
    assert len(tasks) == 1
    assert "not ansible_check_mode" in _when(tasks[0])


def _writes_into_role_dir(task: dict) -> bool:
    modules = ("ansible.builtin.template", "ansible.builtin.copy")
    return any("host_security_etc_dir" in str(task.get(m, {}).get("dest", "")) for m in modules)


def test_files_for_a_directory_a_preview_did_not_create_are_skipped():
    guarded = [task for task in _all_tasks() if _writes_into_role_dir(task)]
    assert len(guarded) == 2
    for task in guarded:
        assert "not host_security_preview_without_dir | bool" in _when(task), task["name"]


def test_fail2ban_jail_is_skipped_in_a_preview_without_the_package():
    jail = next(t for t in _tasks("fail2ban.yaml") if t["name"].endswith("sshd jail"))
    assert "not (ansible_check_mode and not host_security_f2b_dir.stat.exists)" in _when(jail)


def test_preview_guard_only_applies_in_check_mode():
    expression = _yaml(ROLE / "vars/main.yaml")["host_security_preview_without_dir"]
    assert expression.strip().startswith("{{ ansible_check_mode and not ")


# --- the playbook parses ------------------------------------------------------


def test_playbook_passes_ansible_syntax_check(tmp_path: Path):
    ansible = shutil.which("ansible-playbook")
    if ansible is None:
        pytest.skip("ansible-playbook is not installed")
    result = subprocess.run(
        [ansible, "-i", str(FIXTURE_INVENTORY / "hosts.yaml"), str(PLAYBOOK), "--syntax-check"],
        cwd=ANSIBLE_DIR,
        env={
            **os.environ,
            "ANSIBLE_LOG_PATH": str(tmp_path / "ansible.log"),
            "HOME": str(tmp_path),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


# --- log retention (2026-12-23) -----------------------------------------------


def _retention_task(fragment: str) -> dict:
    tasks = _tasks("log-retention.yaml")
    return tasks[_index([task["name"] for task in tasks], fragment)]


def _expand(text: str) -> str:
    env = jinja2.Environment(undefined=jinja2.StrictUndefined)
    values = _vars()
    values["host_security_log_keep_weeks"] = env.from_string(
        values["host_security_log_keep_weeks"]
    ).render(**values)
    return env.from_string(text).render(**values)


def test_logs_are_kept_for_a_year_by_default() -> None:
    """The package default (four weeks, a journal lost at reboot) was too short
    for the incident review of 2026-12."""
    journald = _expand(_retention_task("keep the journal")["ansible.builtin.copy"]["content"])
    assert "Storage=persistent" in journald and "MaxRetentionSec=365day" in journald
    block = _expand(_retention_task("rotation period")["ansible.builtin.blockinfile"]["block"])
    assert block.split() == ["weekly", "rotate", "53", "compress"]


def test_the_journal_directory_is_made_by_systemd_before_journald_writes_to_it() -> None:
    """journald made the directory itself on 2026-12-24: root:root, no ACL, and
    the wheel group could no longer read the system journal."""
    names = [task["name"] for task in _tasks("log-retention.yaml")]
    made = _index(names, "systemd's group and read access")
    assert made < _index(names, "restart journald")
    task = _retention_task("systemd's group and read access")
    assert task["ansible.builtin.command"] == "systemd-tmpfiles --create --prefix /var/log/journal"
    assert "gr_name != 'systemd-journal'" in task["when"]


def test_the_conntrack_record_follows_the_retention_period() -> None:
    tasks = _tasks("netlog.yaml")
    task = tasks[_index([t["name"] for t in tasks], "rotate the conntrack record")]
    assert "rotate 365\n" in _expand(task["ansible.builtin.copy"]["content"])


def test_log_retention_is_a_component_the_inventory_opts_into() -> None:
    main = (ROLE / "tasks/main.yaml").read_text()
    assert "'log_retention' in host_security_components" in main
    assert "log_retention" in (ROLE / "tasks/inputs.yaml").read_text()
    files = _vars()["host_security_log_retention_logrotate_files"]
    assert files == ["/etc/logrotate.d/rsyslog"]  # a site names its web server's file
