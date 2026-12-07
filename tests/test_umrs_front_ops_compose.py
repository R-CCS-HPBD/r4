"""Keep umrs-front's mutable runtime beside start.sh with an external Compose file.

ADR-107 O-2 allows Ansible to keep the Compose definition under r4-ops while the
existing code checkout continues to own .env, build paths, mutable state, and
secret mounts. The atomic configuration root shared by all four fronts is relocatable.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml
from ops_fixtures import FRONT_DIR, FRONTS, PRIMARY, SECONDARY

COMPOSE = FRONT_DIR / "docker-compose.yaml"
START_SH = FRONT_DIR / "start.sh"
STOP_SH = FRONT_DIR / "stop.sh"
CONFIG_MOUNTS = {
    f"umrs-server-{PRIMARY}": [
        (PRIMARY.upper(), "alpha-front/site.yaml", "/etc/umrs/site.yaml:ro,z"),
        (PRIMARY.upper(), "alpha/pool-alpha.yaml", "/etc/umrs/pool-alpha.yaml:ro,z"),
    ],
    f"umrs-server-{SECONDARY}": [
        (SECONDARY.upper(), "beta-front/site.yaml", "/etc/umrs/site.yaml:ro,z"),
    ],
}
RUNTIME_MOUNTS = {
    site: [
        f"./conf_umrs_{site}.json:/etc/umrs/conf_umrs.json:z",
        f"./user_files_{site}:/etc/umrs/user_files:z",
        "./workflow_state:/var/lib/umrs-workflows:z",
        "./s3cfg:/etc/umrs/s3cfg:ro,z",
        "./models:/models:ro,z",
    ]
    for site in FRONTS
}
START_PRECEDENCE_VARS = (
    "UMRS_FRONT_COMPOSE_FILE",
    "UMRS_FRONT_CONFIG_ROOT",
)


def _compose_data() -> dict:
    return yaml.safe_load(COMPOSE.read_text())


def _config_mount(relative: str, target: str) -> str:
    return f"${{UMRS_FRONT_CONFIG_ROOT:-..}}/{relative}:{target}"


def _all_config_mounts() -> list[tuple[str, str, str, str]]:
    return [
        (service, front, relative, target)
        for service, mounts in CONFIG_MOUNTS.items()
        for front, relative, target in mounts
    ]


@pytest.mark.parametrize(
    ("service", "front", "relative", "target"),
    _all_config_mounts(),
    ids=[
        f"{service.removeprefix('umrs-server-')}-{Path(relative).name}"
        for service, _, relative, _ in _all_config_mounts()
    ],
)
def test_each_declared_site_config_mount_is_parameterized(
    service: str, front: str, relative: str, target: str
) -> None:
    mount = _config_mount(relative, target)
    assert mount in _compose_data()["services"][service]["volumes"]
    assert f"../{relative}:{target}" == mount.replace("${UMRS_FRONT_CONFIG_ROOT:-..}", "..")


def test_one_shared_config_root_and_a_front_may_omit_its_roster() -> None:
    text = COMPOSE.read_text()
    roots = set(re.findall(r"\$\{(UMRS_[A-Z0-9]+_CONFIG_ROOT):-", text))
    assert roots == {"UMRS_FRONT_CONFIG_ROOT"}
    service = _compose_data()["services"][f"umrs-server-{SECONDARY}"]
    assert not any("pool-" in volume for volume in service["volumes"] if isinstance(volume, str))
    assert "UMRS_PROVISION_ROSTER" not in service["environment"]


@pytest.mark.parametrize("site", FRONTS)
def test_runtime_secret_and_state_mounts_stay_relative_to_the_code_checkout(site: str) -> None:
    volumes = _compose_data()["services"][f"umrs-server-{site}"]["volumes"]
    relative_volumes = [
        volume for volume in volumes if isinstance(volume, str) and volume.startswith("./")
    ]
    assert relative_volumes == RUNTIME_MOUNTS[site]


def test_build_env_and_other_runtime_paths_do_not_relocate() -> None:
    data = _compose_data()
    services = data["services"]
    for site in FRONTS:
        service = services[f"umrs-server-{site}"]
        assert service["build"] == {
            "context": "../../../",
            "dockerfile": "umrs/docker/Dockerfile.server",
        }
        assert service["env_file"] == ".env"
    assert services["mcp-apps"]["build"]["context"] == "../../../mcp-apps"
    assert services["seaweedfs"]["volumes"][1] == (
        "./seaweedfs/iam.json:/etc/seaweedfs/iam.json:ro,z"
    )
    assert services["umrs-docmodels"]["volumes"] == ["./models:/models:ro,z"]
    assert "/opt/r4-ops" not in COMPOSE.read_text() + START_SH.read_text() + STOP_SH.read_text()


def _real_compose_commands(path: Path) -> list[str]:
    logical_lines = re.sub(r"\\\n\s*", " ", path.read_text())
    return re.findall(r"(?m)^\s*(?:if )?(podman compose [^\n]+)", logical_lines)


@pytest.mark.parametrize("path", [START_SH, STOP_SH])
def test_every_real_compose_invocation_uses_shared_safe_arguments(path: Path) -> None:
    commands = _real_compose_commands(path)
    assert commands
    prefix = 'podman compose "${COMPOSE_ARGS[@]}" '
    for command in commands:
        assert command.startswith(prefix)
        assert not command.removeprefix(prefix).startswith(("--project-directory ", "-f "))


def test_compose_file_defaults_and_project_directory_are_pinned_in_both_scripts() -> None:
    required = (
        'SCRIPT_DIR="$(pwd)"',
        'COMPOSE_FILE="${UMRS_FRONT_COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.yaml}"',
        'COMPOSE_ARGS=(--project-directory "$SCRIPT_DIR" -f "$COMPOSE_FILE")',
    )
    for path in (START_SH, STOP_SH):
        text = path.read_text()
        for line in required:
            assert line in text
    start = START_SH.read_text()
    assert 'ENV_UMRS_FRONT_COMPOSE_FILE="${UMRS_FRONT_COMPOSE_FILE:-}"' in start
    assert (
        '[[ -n "$ENV_UMRS_FRONT_COMPOSE_FILE" ]] && UMRS_FRONT_COMPOSE_FILE="$ENV_UMRS_FRONT_COMPOSE_FILE"'
        in start
    )
    stop = STOP_SH.read_text()
    assert "source .env" in stop
    assert '[[ -f "$COMPOSE_FILE" ]]' in stop


def _start_env_loading_block() -> str:
    text = START_SH.read_text()
    begin = text.index('ENV_UMRS_SERVER_HOST="${UMRS_SERVER_HOST:-}"')
    end_marker = 'COMPOSE_ARGS=(--project-directory "$SCRIPT_DIR" -f "$COMPOSE_FILE")'
    end = text.index(end_marker, begin) + len(end_marker)
    return text[begin:end]


def _write_precedence_dotenv(tmp_path: Path) -> tuple[Path, dict[str, str]]:
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    values = {name: str(tmp_path / "dotenv values" / name) for name in START_PRECEDENCE_VARS}
    (runtime / ".env").write_text("".join(f'{name}="{value}"\n' for name, value in values.items()))
    return runtime, values


def _precedence_environment(tmp_path: Path, explicit: bool) -> dict[str, str]:
    env = os.environ.copy()
    for name in START_PRECEDENCE_VARS:
        env.pop(name, None)
    if explicit:
        env.update(
            {name: str(tmp_path / "explicit values" / name) for name in START_PRECEDENCE_VARS}
        )
    return env


def _execute_start_env_loading(runtime: Path, env: dict[str, str]) -> dict[str, str]:
    print_values = "".join(
        f"printf '%s=%s\\n' {name} \"${{{name}}}\"\n"
        for name in [*START_PRECEDENCE_VARS, "COMPOSE_FILE"]
    )
    result = subprocess.run(
        [
            "bash",
            "-c",
            f'set -euo pipefail\nSCRIPT_DIR="$(pwd)"\n{_start_env_loading_block()}\n{print_values}',
        ],
        cwd=runtime,
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    return dict(line.split("=", 1) for line in result.stdout.splitlines())


@pytest.mark.parametrize("explicit", [False, True], ids=["dotenv", "explicit-env"])
def test_start_config_root_precedence_executes_the_real_env_loading_block(
    tmp_path: Path, explicit: bool
) -> None:
    """Explicit root overrides must survive the same .env load used by start.sh."""
    runtime, expected = _write_precedence_dotenv(tmp_path)
    env = _precedence_environment(tmp_path, explicit)
    actual = _execute_start_env_loading(runtime, env)
    if explicit:
        expected = {name: env[name] for name in START_PRECEDENCE_VARS}
    assert {name: actual[name] for name in START_PRECEDENCE_VARS} == expected
    assert actual["COMPOSE_FILE"] == expected["UMRS_FRONT_COMPOSE_FILE"]


def _run_stop_with_fake_podman(
    tmp_path: Path, dotenv: str = "", explicit_compose_file: Path | None = None
) -> tuple[Path, list[dict]]:
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    shutil.copy(STOP_SH, runtime / "stop.sh")
    (runtime / "docker-compose.yaml").touch()
    if dotenv:
        (runtime / ".env").write_text(dotenv)
    record = tmp_path / "podman.jsonl"
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    fake = fake_bin / "podman"
    fake.write_text(
        "#!/usr/bin/env python3\n"
        "import json, os, sys\n"
        "row = {'argv': sys.argv[1:], 'dotenv_marker': os.environ.get('STOP_SH_TEST_MARKER')}\n"
        "with open(os.environ['PODMAN_RECORD'], 'a') as stream:\n"
        "    stream.write(json.dumps(row) + '\\n')\n"
    )
    fake.chmod(0o755)
    env = os.environ.copy()
    env.pop("UMRS_FRONT_COMPOSE_FILE", None)
    env.update({"PATH": f"{fake_bin}:{env['PATH']}", "PODMAN_RECORD": str(record)})
    if explicit_compose_file is not None:
        env["UMRS_FRONT_COMPOSE_FILE"] = str(explicit_compose_file)
    subprocess.run(["bash", str(runtime / "stop.sh"), "--server"], env=env, check=True)
    rows = [json.loads(line) for line in record.read_text().splitlines()]
    return runtime, rows


def _compose_calls(rows: list[dict]) -> list[list[str]]:
    return [row["argv"] for row in rows if row["argv"][0] == "compose"]


def test_stop_default_compose_path_is_unchanged(tmp_path: Path) -> None:
    runtime, rows = _run_stop_with_fake_podman(tmp_path)
    calls = _compose_calls(rows)
    assert len(calls) == 2
    for call in calls:
        assert call[:5] == [
            "compose",
            "--project-directory",
            str(runtime),
            "-f",
            str(runtime / "docker-compose.yaml"),
        ]


def test_stop_discovers_external_compose_file_without_loading_other_dotenv_state(
    tmp_path: Path,
) -> None:
    compose_file = tmp_path / "r4 ops" / "front.yaml"
    compose_file.parent.mkdir()
    compose_file.touch()
    dotenv = (
        f'export UMRS_FRONT_COMPOSE_FILE="{compose_file}"\n'
        "export STOP_SH_TEST_MARKER=must-not-leak\n"
    )
    runtime, rows = _run_stop_with_fake_podman(tmp_path, dotenv)
    for call in _compose_calls(rows):
        assert call[:5] == [
            "compose",
            "--project-directory",
            str(runtime),
            "-f",
            str(compose_file),
        ]
    assert all(row["dotenv_marker"] is None for row in rows)


def test_explicit_stop_compose_file_wins_over_dotenv(tmp_path: Path) -> None:
    from_dotenv = tmp_path / "from-dotenv.yaml"
    from_dotenv.touch()
    explicit = tmp_path / "explicit.yaml"
    explicit.touch()
    _, rows = _run_stop_with_fake_podman(
        tmp_path, f"UMRS_FRONT_COMPOSE_FILE={from_dotenv}\n", explicit
    )
    assert all(call[4] == str(explicit) for call in _compose_calls(rows))


def _rendered_mount_sources(rendered: dict, service: str) -> dict[str, str]:
    sources = {}
    for mount in rendered["services"][service]["volumes"]:
        if isinstance(mount, dict):
            if "source" in mount:
                sources[mount["target"]] = mount["source"]
        else:
            source, target, _ = mount.rsplit(":", 2)
            sources[target] = source
    return sources


def _render_external_compose(tmp_path: Path) -> tuple[Path, dict[str, Path], dict]:
    if subprocess.run(
        ["podman", "compose", "version"], capture_output=True, check=False
    ).returncode:
        pytest.skip("podman has no compose provider")
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    external = tmp_path / "ops" / "front.yaml"
    external.parent.mkdir()
    shutil.copy(COMPOSE, external)
    root = tmp_path / "site configs"
    env_lines = [
        "POSTGRES_PASSWORD=render-only",
        "S3_ROOT_USER=render-only",
        "S3_ROOT_PASSWORD=render-only",
        f"UMRS_FRONT_CONFIG_ROOT={root}",
    ]
    (runtime / ".env").write_text("\n".join(env_lines) + "\n")
    result = subprocess.run(
        [
            "podman",
            "compose",
            "--project-directory",
            str(runtime),
            "-f",
            str(external),
            "config",
        ],
        cwd=tmp_path,
        env={"PATH": os.environ["PATH"], "HOME": str(tmp_path)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return runtime, root, yaml.safe_load(result.stdout)


def _assert_rendered_config_roots(rendered: dict, root: Path) -> None:
    for service, _, relative, target in _all_config_mounts():
        mounts = _rendered_mount_sources(rendered, service)
        assert mounts[target.split(":")[0]] == str(root / relative)


def _assert_rendered_runtime_paths(rendered: dict, runtime: Path) -> None:
    for site, mounts in RUNTIME_MOUNTS.items():
        sources = _rendered_mount_sources(rendered, f"umrs-server-{site}")
        for mount in mounts:
            relative, target, _ = mount.rsplit(":", 2)
            assert sources[target] == str(runtime / relative)


@pytest.mark.skipif(shutil.which("podman") is None, reason="needs podman compose")
def test_podman_compose_render_uses_external_file_but_runtime_project_directory(
    tmp_path: Path,
) -> None:
    runtime, root, rendered = _render_external_compose(tmp_path)
    _assert_rendered_config_roots(rendered, root)
    _assert_rendered_runtime_paths(rendered, runtime)
    build = rendered["services"][f"umrs-server-{PRIMARY}"]["build"]
    assert Path(build["context"]) == Path(os.path.abspath(runtime / "../../../"))
