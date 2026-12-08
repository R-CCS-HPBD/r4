"""S-D62-3 — the stand-alone e2e workflow and the stub model it adopts.

Decision DEC-090-CI (docs/development/decisions-2026-11-24.md §2.3): SL-CONF T2
runs on GitHub-hosted runners with docker and podman, nightly and on the
`standalone` PR label; the PR lane adopts a stub OpenAI-compatible model
through the real POST + PUT registry path; the same file is exported so the
public stack tests itself; the self-hosted runner is never used.

The workflow cannot run here, so this pins its shape, and runs the stub model
(``deploy/standalone/lib/stub_model.py``) and its ``standalone.sh`` helper
hermetically: a stub engine on PATH, no container, no network.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "standalone-e2e.yaml"
PUBLIC = ROOT / "scripts" / "public_export" / "public-workflows" / "standalone-e2e.yaml"
STANDALONE = ROOT / "deploy" / "standalone"
SCRIPT = STANDALONE / "standalone.sh"
T2 = "tests/test_standalone_live_e2e.py"


def _load(path: Path) -> dict[str, Any]:
    return yaml.safe_load(path.read_text())


def _on(wf: dict[str, Any]) -> dict[str, Any]:
    # PyYAML reads the bare key `on` as True.
    return wf.get("on") or wf[True]


@pytest.fixture(scope="module")
def wf() -> dict[str, Any]:
    return _load(WORKFLOW)


@pytest.fixture(scope="module")
def steps(wf) -> list[dict[str, Any]]:
    return wf["jobs"]["e2e"]["steps"]


def _index(steps: list[dict[str, Any]], needle: str) -> int:
    hits = [i for i, s in enumerate(steps) if needle in (s.get("run") or "")]
    assert len(hits) == 1, f"{needle!r} in {len(hits)} steps"
    return hits[0]


# ── where it runs ───────────────────────────────────────────────────────────


def test_the_public_copy_is_byte_identical():
    assert PUBLIC.read_bytes() == WORKFLOW.read_bytes()


def test_every_job_runs_on_a_github_hosted_runner(wf):
    for name, job in wf["jobs"].items():
        assert job["runs-on"] == "ubuntu-latest", name
    text = WORKFLOW.read_text()
    assert "self-hosted" not in text.replace("Never on a self-hosted runner", "")
    assert "CI_RUNS_ON" not in text and "data0" not in text


def test_no_step_or_job_is_switched_off():
    text = WORKFLOW.read_text()
    assert not re.search(r"\bfalse\s*&&", text)
    assert not re.search(r"if:\s*(?:\$\{\{\s*)?false\b", text)
    assert "continue-on-error" not in text


def test_no_secret_is_read():
    """The public copy runs fork PRs: a secret would be empty there, and
    umrs is fetched anonymously at the pin."""
    assert "secrets." not in WORKFLOW.read_text()
    assert _load(WORKFLOW)["permissions"] == {"contents": "read"}


def test_it_runs_nightly_and_on_the_standalone_label(wf):
    on = _on(wf)
    assert on["schedule"][0]["cron"]
    assert "labeled" in on["pull_request"]["types"]
    assert "workflow_dispatch" in on
    gate = wf["jobs"]["e2e"]["if"]
    assert "github.event_name != 'pull_request'" in gate
    assert "labels.*.name, 'standalone')" in gate
    assert "github.event.label.name == 'standalone'" in gate


def test_a_foreign_label_does_not_cancel_a_running_lane(wf):
    """Workflow-level concurrency binds the run before the job's `if:`. Adding
    any other label to a `standalone` PR makes a run that the gate skips; in
    the PR's shared group it would first cancel the lane in progress
    (review of S-D62-3, 2026-11-24). Such a run gets a group of its own."""
    group = wf["concurrency"]["group"]
    assert "github.event.label.name != 'standalone'" in group
    assert "github.run_id" in group
    assert wf["concurrency"]["cancel-in-progress"] is True


def test_both_engines_run(wf):
    matrix = wf["jobs"]["e2e"]["strategy"]["matrix"]
    assert '["docker","podman"]' in matrix["engine"]
    assert wf["jobs"]["e2e"]["strategy"]["fail-fast"] is False
    assert wf["jobs"]["e2e"]["env"]["STANDALONE_ENGINE"] == "${{ matrix.engine }}"


def test_podman_can_stop_pasta_on_ubuntu_2604(steps):
    """Prioritize the one scoped signal permission before rootless networking."""
    allow = _index(steps, "apparmor_parser -r")
    rootless = _index(steps, "systemctl --user start podman.socket")
    assert allow < rootless
    step = steps[allow]
    assert step["if"] == "matrix.engine == 'podman'"
    run = step["run"]
    assert "p=/etc/apparmor.d/usr.bin.pasta" in run
    assert 'if [ -f "$p" ] && ! sudo grep -q \'peer=podman\' "$p"; then' in run
    assert "signal (receive) set=(term) peer=podman," in run
    assert 'sudo apparmor_parser -r "$p"' in run


def test_a_manual_lane_can_select_docker_and_the_minimal_image(wf):
    inputs = wf[True]["workflow_dispatch"]["inputs"]
    assert inputs["engine"]["default"] == "both"
    assert set(inputs["engine"]["options"]) == {"both", "docker", "podman"}
    assert inputs["image_profile"]["default"] == "full"
    assert set(inputs["image_profile"]["options"]) == {"full", "minimal"}
    matrix = wf["jobs"]["e2e"]["strategy"]["matrix"]
    assert "inputs.engine" in matrix["engine"]
    env = wf["jobs"]["e2e"]["env"]
    assert env["STANDALONE_MINIMAL"] == "${{ inputs.image_profile == 'minimal' && '1' || '0' }}"


def test_a_manual_lane_can_opt_into_multilingual_retrieval(wf):
    inputs = wf[True]["workflow_dispatch"]["inputs"]
    env = wf["jobs"]["e2e"]["env"]
    assert inputs["multilingual"]["type"] == "boolean"
    assert inputs["multilingual"]["default"] is False
    assert env["STANDALONE_MULTILINGUAL"] == "${{ inputs.multilingual && '1' || '0' }}"


def test_the_image_is_built_from_the_checkout(wf, steps):
    """The run tests the commit, not a published image."""
    assert wf["jobs"]["e2e"]["env"]["STANDALONE_BUILD"] == "1"
    pin = next(s for s in steps if s.get("uses") == "./.github/actions/umrs-pin-checkout")
    assert pin["with"] == {"tree": "full"}


# ── the stub model, adopted through the registry ────────────────────────────


def test_the_default_lane_is_the_stub(wf, steps):
    assert wf["jobs"]["e2e"]["env"]["MODEL_LANE"] == "${{ inputs.model || 'stub' }}"
    fit = steps[_index(steps, 'STANDALONE_PROFILES=core"')]["run"]
    assert "STANDALONE_CHAT_MODEL=stub-chat" in fit


def test_the_stub_is_adopted_by_the_real_registry_path(steps):
    """up → stub start → `model register` (POST + PUT) → T2, in that order."""
    up = _index(steps, "standalone.sh up")
    start = _index(steps, "model stub start stub-chat")
    register = _index(steps, "standalone.sh model register")
    t2 = _index(steps, f"pytest {T2}")
    assert up < start < register < t2
    assert steps[start]["if"] == "env.MODEL_LANE == 'stub'"
    assert "if" not in steps[register]


def test_model_register_posts_then_puts_the_registry_row():
    body = _function(SCRIPT.read_text(), "register_model")
    post = body.index('call("POST", "/umrs/endpoints"')
    assert post < body.index('call("PUT", f"/umrs/endpoints/{job}/status", {"status": "ready"})')
    assert 'host="models"' in body  # the alias the stub takes


def test_the_stub_never_registers_itself():
    helper = (STANDALONE / "lib" / "model.sh").read_text()
    stub = helper[helper.index("# ── the stub model") :]
    assert "/umrs/endpoints" not in stub


def _function(script: str, name: str) -> str:
    match = re.search(rf"^{name}\(\) \{{\n(.*?)^\}}", script, re.S | re.M)
    assert match, f"no {name}()"
    return match.group(1)


# ── T2 must not pass by skipping, and the stack always goes ─────────────────


def test_t2_runs_with_the_e2e_tier_and_a_skip_guard(wf, steps):
    assert wf["jobs"]["e2e"]["env"]["R4_RUN_E2E"] == "1"
    run = steps[_index(steps, f"pytest {T2}")]["run"]
    assert "curl -sf" in run.split("pytest")[0]  # the module skips when no stack answers
    assert "grep -o '<skipped'" in run and "exit 1" in run


def test_it_ends_with_down_v(steps):
    last = steps[-1]
    assert last["if"] == "always()"
    assert last["run"].strip().splitlines()[-1] == "./r4-local uninstall --yes"
    assert "compose down -v" in _function(SCRIPT.read_text(), "cmd_reset")


# ── the stub server, hermetic ───────────────────────────────────────────────


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _answers(port: int) -> bool:
    try:
        return _call(port, "GET", "/health")[0] == 200
    except OSError:
        return False


@pytest.fixture(scope="module")
def stub() -> Iterator[tuple[None, int]]:
    """The stub started as the container starts it: ``python -u -c SOURCE PORT``."""
    port = _free_port()
    source = (STANDALONE / "lib" / "stub_model.py").read_text()
    proc = subprocess.Popen(
        [sys.executable, "-u", "-c", source, str(port)],
        env={**os.environ, "STUB_MODEL_NAME": "stub-chat"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 10
        while not _answers(port):
            assert proc.poll() is None and time.monotonic() < deadline, "the stub did not start"
            time.sleep(0.05)
        yield None, port
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def _call(port: int, method: str, path: str, body: dict | None = None) -> tuple[int, str]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    data = json.dumps(body).encode() if body is not None else None
    conn.request(method, path, body=data, headers={"Content-Type": "application/json"})
    response = conn.getresponse()
    text = response.read().decode()
    conn.close()
    return response.status, text


def _chat(port: int, **body: Any) -> dict[str, Any]:
    status, text = _call(port, "POST", "/v1/chat/completions", {"model": "stub-chat", **body})
    assert status == 200, text
    return json.loads(text)


def _sse(port: int, **body: Any) -> list[dict[str, Any]]:
    status, text = _call(port, "POST", "/v1/chat/completions", {"stream": True, **body})
    assert status == 200, text
    payloads = [line[6:] for line in text.splitlines() if line.startswith("data: ")]
    assert payloads[-1] == "[DONE]"
    return [json.loads(p) for p in payloads[:-1]]


HELLO = [{"role": "user", "content": "Does sodium exchange raise ZSM-5 CO2 uptake?"}]


def test_the_stub_lists_its_model(stub):
    _, port = stub
    status, text = _call(port, "GET", "/v1/models")
    assert status == 200
    assert [m["id"] for m in json.loads(text)["data"]] == ["stub-chat"]


def test_a_plain_reply_is_text_and_metered(stub):
    _, port = stub
    reply = _chat(port, messages=HELLO)
    assert reply["choices"][0]["message"]["content"].startswith("Stub answer")
    assert reply["choices"][0]["finish_reason"] == "stop"
    assert reply["usage"]["prompt_tokens"] > 0


def test_a_stream_carries_text_and_its_usage_chunk(stub):
    _, port = stub
    chunks = _sse(port, messages=HELLO, stream_options={"include_usage": True})
    text = "".join(c["choices"][0]["delta"].get("content", "") for c in chunks if c["choices"])
    assert "Stub answer" in text
    assert chunks[-1]["choices"] == [] and chunks[-1]["usage"]["prompt_tokens"] > 0


def test_a_stream_without_include_usage_meters_the_finish(stub):
    _, port = stub
    chunks = _sse(port, messages=HELLO)
    assert chunks[-1]["choices"][0]["finish_reason"] == "stop"
    assert chunks[-1]["usage"]["prompt_tokens"] > 0


def test_an_extraction_prompt_gets_a_quoted_graph(stub):
    """The knowledge plane: llm_extract's prompt, answered with a graph whose
    quotes occur in the text."""
    _, port = stub
    from_note = "ZSM-5 zeolite adsorbs carbon dioxide. A group at Hokkaido University reported it."
    reply = _chat(
        port,
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": "You extract a knowledge graph from one part of ..."},
            {"role": "user", "content": f"Document part 1 of 1.\n\n{from_note}"},
        ],
    )
    graph = json.loads(reply["choices"][0]["message"]["content"])
    names = [e["name"] for e in graph["entities"]]
    assert names[:2] == ["ZSM-5", "Hokkaido"] and "Document" not in names
    assert all(e["quote"] in from_note for e in graph["entities"])
    assert graph["relations"][0] == {
        "source": "ZSM-5",
        "target": "Hokkaido",
        "relation": "related_to",
    }


def test_a_json_schema_gets_its_required_keys(stub):
    _, port = stub
    schema = {"type": "object", "properties": {"notes": {"type": "string"}}, "required": ["notes"]}
    reply = _chat(
        port,
        messages=HELLO,
        response_format={"type": "json_schema", "json_schema": {"name": "n", "schema": schema}},
    )
    assert json.loads(reply["choices"][0]["message"]["content"]) == {"notes": "stub"}


def test_an_unknown_route_is_a_404(stub):
    _, port = stub
    assert _call(port, "POST", "/v1/embeddings", {})[0] == 404


# ── `standalone.sh model stub`, with a stub engine ──────────────────────────


def _bash(tmp_path: Path, code: str) -> subprocess.CompletedProcess:
    """CODE after sourcing standalone.sh, with a logging `docker` on PATH and
    compose() stubbed: nothing reaches a real engine."""
    bindir = tmp_path / "bin"
    bindir.mkdir(exist_ok=True)
    engine = bindir / "docker"
    engine.write_text(f'#!/bin/sh\necho "docker $*" >> "{tmp_path}/engine.log"\n')
    engine.chmod(0o755)
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("STANDALONE_", "R4_", "UMRS_", "OLLAMA_", "COMPOSE_"))
    }
    env.update(
        PATH=f"{bindir}{os.pathsep}{os.environ['PATH']}",
        HOME=str(tmp_path / "home"),
        STANDALONE_STATE_FILE=str(tmp_path / "state"),
        STANDALONE_LOCAL_ENV=str(tmp_path / "local.env"),
        STANDALONE_SECRETS_FILE=str(tmp_path / "secrets"),
    )
    prelude = (
        f'. "{SCRIPT}"\nENGINE_BIN=docker\n'
        f'compose() {{ echo "compose $*" >> "{tmp_path}/engine.log"; }}\n'
        "_umrs_image() { printf umrs-img; }\n"
    )
    return subprocess.run(
        ["bash", "-c", prelude + code],
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_the_stub_starts_as_models_on_the_models_network(tmp_path):
    proc = _bash(tmp_path, "STANDALONE_PROFILES=core stub_model_start stub-chat")
    assert proc.returncode == 0, proc.stderr
    log = (tmp_path / "engine.log").read_text()
    run = log[log.index("docker run") :]
    assert "--network ai4s-standalone_standalone-models --network-alias models" in run
    assert "--read-only --cap-drop ALL --security-opt no-new-privileges" in run
    assert "-e STUB_MODEL_NAME=stub-chat" in run
    source = (STANDALONE / "lib" / "stub_model.py").read_text().rstrip("\n")
    assert f"--entrypoint python umrs-img -u -c {source} 11434\n" in run
    assert "compose exec -T umrs python" in run  # waited until umrs reaches it


def test_the_stub_refuses_beside_the_container_ollama(tmp_path):
    proc = _bash(tmp_path, "STANDALONE_PROFILES=core,models-local stub_model_start stub-chat")
    assert proc.returncode != 0
    assert "models-local profile is on" in proc.stderr
    assert not (tmp_path / "engine.log").exists()


def test_the_stub_stops_by_name(tmp_path):
    proc = _bash(tmp_path, "stub_model_stop")
    assert proc.returncode == 0, proc.stderr
    assert (
        tmp_path / "engine.log"
    ).read_text().strip() == "docker rm -f ai4s-standalone-stub-model"


def test_model_stub_needs_a_verb(tmp_path):
    proc = _bash(tmp_path, "cmd_model_stub restart")
    assert proc.returncode != 0
    assert "usage: standalone.sh model stub {start [name]|stop}" in proc.stderr
