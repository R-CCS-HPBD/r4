"""Deploy-profile validator (S-D62-2, decision record 2026-11-24 §1, DEC-090).

``tools/standalone_profile_validator.py`` checks the three deploy profiles
(P1 stand-alone, P2 stand-alone + own Slurm, P3 institutional front) and
refuses by rule name: a relaxed gate in any profile, a dev knob in a
hardened overlay, uploaded code in-process outside the dev overlay, a site
file of the wrong shape. These tests pin:

- every shipped profile passes (P1 hardened and dev, the P2 overlay of wave
  1B filled and unfilled, the P3 ``frontend-multi-hpc`` template);
- each forbidden class is refused, by name, in a fixture of each profile;
- the stdlib site reader agrees with ``yaml.safe_load`` on every shipped
  site file (the host's python3 has no PyYAML guarantee);
- ``standalone.sh preflight`` runs it over the overlays the host composes
  (env/local.env and the shell's knobs) and stops on a refusal;
- it is registered in the enforcement scorer and CONSTITUTION §7's N matches.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from test_standalone_deployment_truth import LIB, ROOT, STANDALONE, _bash

from tools.enforcement_maturity_scorer import VALIDATOR_REGISTRY
from tools.standalone_profile_validator import (
    Target,
    effective_env,
    load_site,
    main,
    read_site_flat,
    shipped_targets,
    standalone_target,
    validate,
)

TOOL = ROOT / "tools" / "standalone_profile_validator.py"
P3_TEMPLATE = ROOT / "umrs" / "deploy" / "templates" / "frontend-multi-hpc"
EXAMPLE = STANDALONE / "site.hpc.example.yaml"


def _rules(refusals) -> set[str]:
    return {r.rule for r in refusals}


@pytest.fixture
def stack(tmp_path: Path) -> Path:
    """A copy of the shipped stand-alone files (env/ and the site files)."""
    root = tmp_path / "standalone"
    shutil.copytree(STANDALONE / "env", root / "env")
    for name in ("site.yaml", "site.hpc.example.yaml"):
        shutil.copy(STANDALONE / name, root / name)
    shutil.copy(EXAMPLE, root / "site.hpc.yaml")
    return root


def _local(stack: Path, text: str) -> Path:
    path = stack / "env" / "local.env"
    path.write_text(text)
    return path


def _p1(stack: Path, env_profile: str = "hardened", local: str = "") -> list:
    extra = (_local(stack, local),) if local else ()
    return validate(standalone_target("P1", env_profile, stack, extra))


def _p3(tmp_path: Path, site_text: str, env_text: str) -> list:
    site, env = tmp_path / "site.front.yaml", tmp_path / "front.env"
    site.write_text(site_text)
    env.write_text(env_text)
    return validate(Target("P3", "hardened", site, (env,)))


# ── the shipped profiles pass ──────────────────────────────────────────────


def test_every_shipped_profile_passes():
    names = {(t.profile, t.env_profile, t.site.name) for t in shipped_targets()}
    assert ("P2", "hardened", "site.hpc.example.yaml") in names
    assert {"P1", "P2", "P3"} == {p for p, _, _ in names}
    for target in shipped_targets():
        assert validate(target) == [], target


def test_the_cli_passes_on_the_shipped_files():
    proc = subprocess.run(
        [sys.executable, "-I", str(TOOL)], capture_output=True, text=True, timeout=60, check=False
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "OK (P1/hardened, P1/dev, P2/hardened" in proc.stdout


def test_the_p2_overlay_passes_under_both_env_profiles(stack):
    for env_profile in ("hardened", "dev"):
        assert validate(standalone_target("P2", env_profile, stack)) == []


# ── P1: hardened refuses every dev knob, by name ───────────────────────────


@pytest.mark.parametrize(
    ("local", "rule"),
    [
        ("GATEWAY_ALLOW_INSECURE_DEV_AUTH=true\n", "SP-DEV-AUTH"),
        ("UMRS_AUTH_MODE=mvp\n", "SP-AUTH"),
        ("UMRS_ZMQ_AUTH_TYPE=none\n", "SP-ZMQ"),
        ("UMRS_ZMQ_SESSION_IDENTITY=off\n", "SP-ZMQ"),
        ("UMRS_ZMQ_CURVE_ALLOW_ANY_CLIENT_KEY=1\n", "SP-ZMQ"),
        ("GATEWAY_ENVIRONMENT=development\n", "SP-GATEWAY"),
        ("UMRS_STEP_UPLOADED_CODE=legacy_in_process\n", "SP-UPLOADED"),
        ("UMRS_STEP_EXECUTOR=inproc\n", "SP-EXECUTOR"),
        ("JWT_SECRET=dev-secret-change-in-production\n", "SP-SECRET"),
        ("S3_ROOT_PASSWORD='minioadmin'  # copied from a tutorial\n", "SP-SECRET"),
    ],
)
def test_hardened_refuses_a_dev_knob_from_local_env(stack, local, rule):
    refusals = _p1(stack, local=local)
    assert rule in _rules(refusals), refusals
    assert all(str(r).startswith(f"REFUSED [{r.rule}] ") for r in refusals)


def test_a_dev_knob_inside_the_hardened_overlay_is_refused(stack):
    overlay = stack / "env" / "profile.hardened.env"
    overlay.write_text(overlay.read_text() + "UMRS_STEP_UPLOADED_CODE=legacy_in_process\n")
    assert _rules(_p1(stack)) == {"SP-UPLOADED"}


def test_the_dev_overlay_keeps_the_gate(stack):
    """dev relaxes credentials and durability, never authentication."""
    assert _p1(stack, "dev") == []
    assert _rules(_p1(stack, "dev", local="UMRS_AUTH_MODE=mvp\n")) == {"SP-AUTH"}
    assert _rules(_p1(stack, "dev", "GATEWAY_ALLOW_INSECURE_DEV_AUTH=yes\n")) == {"SP-DEV-AUTH"}


def test_a_dev_overlay_copied_over_hardened_is_refused(stack):
    shutil.copy(stack / "env" / "profile.dev.env", stack / "env" / "profile.hardened.env")
    # The dev overlay no longer sets UMRS_STEP_UPLOADED_CODE (S-D64-3,
    # 2026-11-27), so SP-UPLOADED is not among these; the knob alone is
    # still refused (test_a_dev_knob_inside_the_hardened_overlay_is_refused).
    assert {"SP-PROFILE", "SP-ZMQ", "SP-EXECUTOR"} <= _rules(_p1(stack))


def test_an_overlay_without_a_step_executor_is_refused(stack):
    overlay = stack / "env" / "profile.dev.env"
    overlay.write_text(re.sub(r"(?m)^UMRS_STEP_EXECUTOR=.*\n", "", overlay.read_text()))
    assert _rules(_p1(stack, "dev")) == {"SP-EXECUTOR"}


def test_the_shell_wins_over_the_env_files(stack):
    files = standalone_target("P1", "hardened", stack).env_files
    env = effective_env(files, {"UMRS_ZMQ_AUTH_TYPE": "none", "HOME": "/x"})
    assert env["UMRS_ZMQ_AUTH_TYPE"] == "none" and "HOME" not in env
    target = standalone_target("P1", "hardened", stack)
    assert _rules(validate(target, {"UMRS_AUTH_MODE": "off"})) == {"SP-AUTH"}


# Review 2026-11-24: each of these was accepted by the first version and is
# what `docker compose config` (v5.6.1) delivers to the container.
@pytest.mark.parametrize(
    ("local", "rule"),
    [
        ("UMRS_AUTH_MODE = mvp\n", "SP-AUTH"),
        ("UMRS_ZMQ_AUTH_TYPE: none\n", "SP-ZMQ"),
        ("GATEWAY_ENVIRONMENT: development\n", "SP-GATEWAY"),
        ("Z=none\nUMRS_ZMQ_AUTH_TYPE=${Z}\n", "SP-ZMQ"),
        ("E=inproc\nUMRS_STEP_EXECUTOR=$E\n", "SP-EXECUTOR"),
        ('UMRS_ZMQ_AUTH_TYPE="${UNSET:-none}"\n', "SP-ZMQ"),
        ("D=r4-dev\nPOSTGRES_PASSWORD=${D}\n", "SP-SECRET"),
    ],
)
def test_compose_env_file_syntax_cannot_hide_a_dev_knob(stack, local, rule):
    assert rule in _rules(_p1(stack, local=local))


def test_references_resolve_from_the_shell_first_then_earlier_files(stack):
    files = (*standalone_target("P1", "hardened", stack).env_files, _local(stack, "X=${Z}\n"))
    assert effective_env(files, {"Z": "none"})["X"] == "none"
    assert effective_env(files, None)["X"] == ""
    _local(stack, "X='${UMRS_STEP_EXECUTOR}'\nY=${UMRS_STEP_EXECUTOR:+set}\n")
    env = effective_env(files, None)
    assert env["X"] == "${UMRS_STEP_EXECUTOR}" and env["Y"] == "set"


@pytest.mark.parametrize(
    "block",
    [
        "  lanes: {uploaded_code: legacy_in_process}\n",
        '  "uploaded_code": legacy_in_process\n',
        "  uploaded_code: *mode\n",
        "  uploaded_code: !!str legacy_in_process\n",
    ],
    ids=["flow-map", "quoted-key", "alias", "tag"],
)
def test_a_site_line_the_reader_cannot_read_is_refused(stack, block):
    """yaml.safe_load (and so UMRS) applies these; the reader would skip them."""
    site = stack / "site.yaml"
    site.write_text(site.read_text().replace("  kind: podman\n", f"  kind: podman\n{block}"))
    refusals = _p1(stack)
    assert _rules(refusals) == {"SP-SITE"} and "cannot read" in str(refusals[0])


def test_uploaded_code_in_process_in_the_p1_site_is_refused(stack):
    site = stack / "site.yaml"
    site.write_text(
        site.read_text().replace(
            "  kind: podman\n", "  kind: podman\n  uploaded_code: legacy_in_process\n"
        )
    )
    assert _rules(_p1(stack)) == {"SP-UPLOADED"}
    assert _rules(_p1(stack, "dev")) == {"SP-UPLOADED"}


def test_a_p1_site_on_another_scheduler_is_refused(stack):
    site = stack / "site.yaml"
    site.write_text(site.read_text().replace("kind: compose", "kind: slurm-remote"))
    refusals = _p1(stack)
    assert _rules(refusals) == {"SP-SITE"} and "scheduler.kind" in str(refusals[0])


def test_a_missing_overlay_is_refused_by_name(stack):
    (stack / "env" / "profile.hardened.env").unlink()
    refusals = _p1(stack)
    assert _rules(refusals) == {"SP-MISSING"} and "profile.hardened.env" in str(refusals[0])


# ── P2: the overlay of wave 1B ─────────────────────────────────────────────


@pytest.mark.parametrize(
    ("old", "new", "rule"),
    [
        ("kind: slurm-remote", "kind: compose", "SP-SITE"),
        ("remote_enabled: true", "remote_enabled: false", "SP-SITE"),
        ("extends: site.yaml", "extends: site.dev.yaml", "SP-MISSING"),
        ("name: standalone", "name: my-cluster", "SP-SITE"),
        ("uploaded_code: refuse ", "uploaded_code: legacy_in_process ", "SP-UPLOADED"),
    ],
)
def test_a_p2_overlay_of_the_wrong_shape_is_refused(stack, old, new, rule):
    site = stack / "site.hpc.yaml"
    assert old in site.read_text()
    site.write_text(site.read_text().replace(old, new))
    assert rule in _rules(validate(standalone_target("P2", "hardened", stack)))


def test_p2_without_site_hpc_yaml_is_refused_by_name(stack):
    (stack / "site.hpc.yaml").unlink()
    refusals = validate(standalone_target("P2", "hardened", stack))
    assert _rules(refusals) == {"SP-MISSING"} and "site.hpc.yaml" in str(refusals[0])


def test_p2_hardened_refuses_the_same_dev_knobs(stack):
    _local(stack, "UMRS_ZMQ_AUTH_TYPE=none\n")
    target = standalone_target("P2", "hardened", stack, (stack / "env" / "local.env",))
    assert _rules(validate(target)) == {"SP-ZMQ"}


# ── P3: the institutional front ────────────────────────────────────────────

_P3_SITE = (
    "name: front-a\nscheduler:\n  kind: slurm-remote\nstep_executor:\n  remote_enabled: true\n"
)


def test_p3_template_and_a_minimal_front_pass(tmp_path):
    assert _p3(tmp_path, _P3_SITE, "UMRS_AUTH_MODE=strict\n") == []


@pytest.mark.parametrize(
    ("site", "env", "rule"),
    [
        (_P3_SITE.replace("slurm-remote", "compose"), "", "SP-SITE"),
        (_P3_SITE + "  uploaded_code: legacy_in_process\n", "", "SP-UPLOADED"),
        (_P3_SITE, "UMRS_AUTH_MODE=mvp\n", "SP-AUTH"),
        (_P3_SITE, "GATEWAY_ALLOW_INSECURE_DEV_AUTH=on\n", "SP-DEV-AUTH"),
        (_P3_SITE, "UMRS_ZMQ_AUTH_TYPE=none\n", "SP-ZMQ"),
        (_P3_SITE, "UMRS_STEP_UPLOADED_CODE=legacy_in_process\n", "SP-UPLOADED"),
        (_P3_SITE, "POSTGRES_PASSWORD=r4-dev\n", "SP-SECRET"),
    ],
)
def test_p3_refuses_by_name(tmp_path, site, env, rule):
    assert rule in _rules(_p3(tmp_path, site, env))


def test_p3_needs_no_stand_alone_overlay_keys(tmp_path):
    """A front names neither STANDALONE_PROFILE nor UMRS_STEP_EXECUTOR."""
    assert _p3(tmp_path, _P3_SITE, "") == []


def test_the_cli_refuses_with_rule_names_and_exit_1(tmp_path):
    site, env = tmp_path / "s.yaml", tmp_path / "e.env"
    site.write_text(_P3_SITE)
    env.write_text("UMRS_AUTH_MODE=mvp\n")
    args = ["--profile", "P3", "--site", str(site), "--env", str(env)]
    assert main(args) == 1
    with pytest.raises(SystemExit):
        main(["--profile", "P3"])


# ── the stdlib site reader ─────────────────────────────────────────────────


def _yaml_leaves(node, prefix: str = "") -> dict:
    """Dotted scalar leaves of parsed YAML; sequences carry numeric parts."""
    if isinstance(node, list):
        return {
            key: leaf
            for index, value in enumerate(node)
            for key, leaf in _yaml_leaves(value, f"{prefix}.{index}").items()
        }
    if not isinstance(node, dict):
        return {prefix: node}
    out: dict = {}
    for key, value in node.items():
        out.update(_yaml_leaves(value, f"{prefix}.{key}" if prefix else str(key)))
    return out


def _comparable_leaves(path: Path) -> dict:
    """Non-empty scalars outside ``<placeholder>`` keys, as PyYAML reads them."""
    leaves = _yaml_leaves(yaml.safe_load(path.read_text()))
    return {
        k: v
        for k, v in leaves.items()
        if not isinstance(v, (list, dict)) and v not in ("", None) and "<" not in k
    }


def _same(flat: str, leaf) -> bool:
    return flat == leaf if isinstance(leaf, str) else yaml.safe_load(flat) == leaf


_SHIPPED_SITES = [
    STANDALONE / "site.yaml",
    EXAMPLE,
    P3_TEMPLATE / "site.cluster-a.yaml",
    P3_TEMPLATE / "site.cluster-b.yaml",
]


@pytest.mark.parametrize("path", _SHIPPED_SITES, ids=lambda p: p.name)
def test_the_site_reader_agrees_with_yaml(path):
    flat = {k: v for k, v in read_site_flat(path.read_text()).items() if "<" not in k}
    leaves = _comparable_leaves(path)
    wrong = {k: (v, leaves.get(k)) for k, v in flat.items() if not _same(v, leaves.get(k))}
    assert wrong == {}
    assert "scheduler.kind" in flat and "name" in flat


def test_the_site_reader_indexes_embedding_space_entries():
    flat = read_site_flat((STANDALONE / "site.yaml").read_text())
    prefix = "knowledge.embedding_spaces.0"
    assert flat[f"{prefix}.space_id"] == "me5b"
    assert flat[f"{prefix}.model_name"] == "/models/me5b"
    assert flat[f"{prefix}.dimension"] == "768"
    assert flat[f"{prefix}.query_prefix"] == "query: "


def test_load_site_follows_extends():
    merged = load_site(EXAMPLE)
    assert merged["scheduler.kind"] == "slurm-remote"
    assert merged["database.host"] == "postgres"  # from site.yaml


# ── standalone.sh preflight runs it ────────────────────────────────────────


def _preflight_profile(tmp_path: Path, **env: str) -> subprocess.CompletedProcess:
    code = 'for f in preflight_profile; do [ "$(type -t "$f")" = function ] || exit 99; done; preflight_profile'
    return _bash(tmp_path, code, **env)


def test_preflight_passes_the_shipped_hardened_profile(tmp_path):
    proc = _preflight_profile(tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "profile P1 (hardened)" in proc.stdout + proc.stderr


def test_preflight_refuses_a_relaxation_in_local_env(tmp_path):
    (tmp_path / "local.env").write_text("UMRS_AUTH_MODE=mvp\n")
    proc = _preflight_profile(tmp_path)
    assert proc.returncode not in (0, 99), proc.stderr
    assert "REFUSED [SP-AUTH]" in proc.stderr
    assert "P1 hardened profile is refused" in proc.stderr


def test_preflight_refuses_a_dev_knob_from_the_shell(tmp_path):
    proc = _preflight_profile(tmp_path, UMRS_STEP_UPLOADED_CODE="legacy_in_process")
    assert proc.returncode not in (0, 99), proc.stderr
    assert "REFUSED [SP-UPLOADED]" in proc.stderr


def test_preflight_refuses_a_knob_in_the_secrets_file(tmp_path):
    """load_env passes env/.env.secrets last: a knob there wins at compose time."""
    (tmp_path / "secrets").write_text("JWT_SECRET=x\nUMRS_ZMQ_AUTH_TYPE=none\n")
    proc = _preflight_profile(tmp_path)
    assert proc.returncode not in (0, 99), proc.stderr
    assert "REFUSED [SP-ZMQ]" in proc.stderr


def test_preflight_validates_the_dev_profile_when_chosen(tmp_path):
    proc = _preflight_profile(tmp_path, STANDALONE_PROFILE="dev")
    assert proc.returncode == 0, proc.stderr
    assert "profile P1 (dev)" in proc.stdout + proc.stderr


def test_cmd_preflight_calls_it():
    body = re.search(
        r"^cmd_preflight\(\) \{\n(.*?)^\}", (LIB / "preflight.sh").read_text(), re.M | re.S
    )
    assert body and "preflight_profile" in body.group(1)


# ── registration (CONSTITUTION §5.2 / §7) ──────────────────────────────────


def test_registered_hard_fail_with_this_test_file():
    spec = [s for s in VALIDATOR_REGISTRY if s.tool == "tools/standalone_profile_validator.py"]
    assert len(spec) == 1
    assert spec[0].test_file == "tests/test_standalone_profile_validator.py"
    assert spec[0].enforcement_level == "hard_fail"


def test_constitution_scorecard_n_matches_the_registry():
    text = (ROOT / "CONSTITUTION.md").read_text()
    match = re.search(r"\(N=(\d+), \d+ tests", text)
    assert match and int(match.group(1)) == len(VALIDATOR_REGISTRY)
