"""Console functions the 2026-12-03 tutorial needs (plan W2: F2, F3, F6, F10).

- F2: ``/rag upload <dir>`` ingests every supported file of a folder as a
  human action (it sent the directory itself as one upload).
- F3: ``code_rpc_timeout_sec`` is the timeout a client gives a long ``/code``
  run (v3 waited a flat 60 s and reported a timeout while the job ran on).
- F6: ``/rag router off|auto|on|default`` is a session override read before
  ``R4_RAG_ROUTER``, shown in ``/context`` and ``/knowledge``.
- F10: ``/mcp register <name> --url U`` registers (it printed a hint naming a
  ``--command`` flag that does not exist).
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from r4.companion import retrieval_router as rr
from r4.tui import commands

PROJECT = "example-project-t"


class _Renderer:
    def __init__(self) -> None:
        self.info_lines: list[str] = []
        self.error_lines: list[str] = []
        self.system_lines: list[str] = []

    def info(self, text: str) -> None:
        self.info_lines.append(text)

    def error(self, text: str) -> None:
        self.error_lines.append(text)

    def system(self, text: str) -> None:
        self.system_lines.append(text)


def _app(**client_parts: Any) -> Any:
    client = SimpleNamespace(config=SimpleNamespace(project_id=PROJECT), **client_parts)
    return SimpleNamespace(client=client, renderer=_Renderer())


# ── F2: folder upload ───────────────────────────────────────────────────────


def _knowledge_pack(tmp_path):
    pack = tmp_path / "pack"
    (pack / "sub").mkdir(parents=True)
    (pack / "a.md").write_text("# a\n")
    (pack / "b.txt").write_text("b\n")
    (pack / "blob.bin").write_bytes(b"\x00")
    (pack / "sub" / "c.md").write_text("# c\n")
    return pack


def _recording_rag(uploads: list[tuple[str, str]]) -> Any:
    def _upload(path: str, *, project_id: str) -> Any:
        uploads.append((path, project_id))
        return SimpleNamespace(document_id=f"job-{len(uploads)}", status="queued-central")

    return SimpleNamespace(upload=_upload)


def test_rag_upload_dir_uploads_each_supported_file(tmp_path):
    pack = _knowledge_pack(tmp_path)
    uploads: list[tuple[str, str]] = []
    app = _app(rag=_recording_rag(uploads))
    commands._cmd_rag(app, ["upload", str(pack)])
    assert uploads == [(str(pack / "a.md"), PROJECT), (str(pack / "b.txt"), PROJECT)]
    assert any("2 sent, 0 failed" in line for line in app.renderer.system_lines)


def test_rag_upload_dir_recursive_takes_subfolders(tmp_path):
    pack = _knowledge_pack(tmp_path)
    uploads: list[tuple[str, str]] = []
    app = _app(rag=_recording_rag(uploads))
    commands._cmd_rag(app, ["upload", "-r", str(pack)])
    assert [path for path, _ in uploads] == [
        str(pack / "a.md"),
        str(pack / "b.txt"),
        str(pack / "sub" / "c.md"),
    ]


def test_rag_upload_dir_reports_a_failed_file_and_goes_on(tmp_path):
    pack = _knowledge_pack(tmp_path)
    seen: list[str] = []

    def _upload(path: str, *, project_id: str) -> Any:
        seen.append(path)
        if path.endswith("a.md"):
            raise RuntimeError("413 too large")
        return SimpleNamespace(document_id="job", status="queued-central")

    app = _app(rag=SimpleNamespace(upload=_upload))
    commands._cmd_rag(app, ["upload", str(pack)])
    assert len(seen) == 2
    assert any("a.md: 413 too large" in line for line in app.renderer.error_lines)
    assert any("1 sent, 1 failed" in line for line in app.renderer.system_lines)


def test_rag_upload_single_file_is_unchanged(tmp_path):
    paper = tmp_path / "paper.md"
    paper.write_text("# p\n")
    uploads: list[tuple[str, str]] = []
    app = _app(rag=_recording_rag(uploads))
    commands._cmd_rag(app, ["upload", str(paper)])
    assert uploads == [(str(paper), PROJECT)]
    assert any("queued for knowledge ingest (job job-1)" in x for x in app.renderer.info_lines)


def test_rag_upload_dir_is_a_human_action(tmp_path, monkeypatch):
    """No agent mark: the server's proposal guard applies only to the agent.

    The probe is the real ``KnowledgeClient.actor`` (what ``x-r4-actor``
    carries), read inside each upload, so a folder loop wrapped in
    ``agent_mutation`` would record ``agent`` and fail here."""
    from r4.companion.knowledge_graph_tools import agent_mutation
    from r4.knowledge import AGENT_ACTOR, COMPANION_SHELL_ENV, KnowledgeClient

    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    pack = _knowledge_pack(tmp_path)
    actors: list[str | None] = []
    knowledge = KnowledgeClient(SimpleNamespace())  # type: ignore[arg-type]

    def _upload(path: str, *, project_id: str) -> Any:
        actors.append(knowledge.actor)
        return SimpleNamespace(document_id="job", status="queued-central")

    app = _app(rag=SimpleNamespace(upload=_upload), knowledge=knowledge)
    with agent_mutation(app.client):  # the probe sees the agent mark
        _upload("probe", project_id=PROJECT)
    assert actors == [AGENT_ACTOR]
    actors.clear()
    commands._cmd_rag(app, ["upload", str(pack)])
    assert len(actors) == 2
    assert AGENT_ACTOR not in actors


# ── F6: /rag router session override ────────────────────────────────────────


def _session(**metadata: Any) -> Any:
    return SimpleNamespace(metadata=dict(metadata))


def test_session_override_wins_over_env(monkeypatch):
    monkeypatch.setenv(rr.ROUTER_ENV, "on")
    session = _session()
    assert rr.router_mode(session) == "on"
    rr.set_session_router_mode(session, "off")
    assert rr.router_mode(session) == "off"
    assert rr.router_mode_label(session) == "off (session)"
    rr.set_session_router_mode(session, None)
    assert rr.router_mode(session) == "on"
    assert rr.router_mode_label(session) == f"on ({rr.ROUTER_ENV})"


def test_bad_override_is_refused():
    with pytest.raises(ValueError):
        rr.set_session_router_mode(_session(), "sometimes")


def test_route_session_turn_reads_the_session_override(monkeypatch):
    monkeypatch.delenv(rr.ROUTER_ENV, raising=False)
    calls: list[str] = []

    def _decision(session: Any, message: str, **_: Any) -> rr.RouteDecision:
        calls.append(message)
        return rr.RouteDecision(message="PACKED", action="skip", reason="test")

    monkeypatch.setattr(rr, "route_turn_decision", _decision)
    session = _session()
    rr.set_session_router_mode(session, "on")
    assert rr.route_session_turn(session, "what is a P wave?") == "PACKED"
    assert calls == ["what is a P wave?"]


def test_rag_router_command_switches_and_reports(monkeypatch):
    monkeypatch.delenv(rr.ROUTER_ENV, raising=False)
    app = _app()
    app._companion_session = _session()
    commands._cmd_rag(app, ["router", "auto"])
    assert rr.router_mode(app._companion_session) == "auto"
    assert app.renderer.info_lines[-1] == "rag router: auto (session)"
    commands._cmd_rag(app, ["router", "default"])
    assert app.renderer.info_lines[-1] == "rag router: off (default)"
    commands._cmd_rag(app, ["router", "maybe"])
    assert "usage: /rag router" in app.renderer.info_lines[-1]
    assert rr.router_mode(app._companion_session) == "off"


def test_rag_router_without_companion_session_says_so():
    app = _app()
    commands._cmd_rag(app, ["router", "on"])
    assert app.renderer.error_lines == ["/rag router needs a companion chat session"]


def test_context_and_knowledge_show_the_router(monkeypatch):
    monkeypatch.delenv(rr.ROUTER_ENV, raising=False)
    app = _app()
    app._companion_session = _session(**{rr.SESSION_ROUTER_MODE_KEY: "on"})
    app.session = SimpleNamespace(
        total_prompt_tokens=1, total_completion_tokens=2, turns=[], messages=[]
    )
    commands._cmd_context(app, [])
    assert "  rag router: on (session)" in app.renderer.info_lines
    commands._cmd_knowledge(app, [])
    assert app.renderer.info_lines[-1] == "rag router: on (session)"


# ── F10: /mcp register ──────────────────────────────────────────────────────


def test_mcp_register_forwards_to_the_client():
    calls: list[dict[str, Any]] = []

    def _register(**kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        return {"server_id": "srv-1"}

    app = _app(mcp=SimpleNamespace(register_server=_register))
    commands._cmd_mcp(
        app, ["register", "hatch", "--url", "http://127.0.0.1:9000", "-d", "Hatch tools"]
    )
    assert calls == [
        {"name": "hatch", "url": "http://127.0.0.1:9000", "description": "Hatch tools"}
    ]
    assert app.renderer.system_lines == ["registered MCP server: hatch (id srv-1)"]


@pytest.mark.parametrize(
    "args",
    [[], ["hatch"], ["--url", "http://x"], ["hatch", "--url"], ["hatch", "--command", "x"]],
)
def test_mcp_register_malformed_prints_the_url_usage(args):
    app = _app(mcp=SimpleNamespace(register_server=lambda **_: pytest.fail("called")))
    commands._cmd_mcp(app, ["register", *args])
    assert app.renderer.info_lines == [commands._MCP_REGISTER_USAGE]
    assert "--command" not in app.renderer.info_lines[0]


def test_mcp_register_failure_is_an_error():
    def _register(**_: Any) -> dict[str, Any]:
        raise RuntimeError("409 exists")

    app = _app(mcp=SimpleNamespace(register_server=_register))
    commands._cmd_mcp(app, ["register", "hatch", "--url", "http://x"])
    assert app.renderer.error_lines == ["MCP register failed: 409 exists"]


# ── F3: the /code RPC timeout contract ──────────────────────────────────────


@pytest.mark.parametrize(
    ("command", "seconds"),
    [
        ("/code run japan_event.py --timeout 120", 130),  # Python: 1 step x 120 + 10
        ("/code run japan_event.py", 70),  # default 60 s, 1 step
        ("/code run analysis.R --timeout 100", 110),  # R: 1 step
        ("/code run src --language python --timeout 100", 110),
        ("/code run src/main.cpp --timeout 60", 190),  # compiled: 3 steps (CMake)
        ("/code run src", 190),  # language unknown: compiled worst case
        ("/code run main.c -- --input data.py", 190),  # passthrough is the binary's
        ("/code test tests --timeout 300", 310),
        ("/code test", 190),
        ("/code tests --timeout 600", 610),
        ("/coding compile src", 250),
        ("/code build --timeout 300", 610),
        ("/code check", 250),
        ("/code compile --lang r src", 130),
        ("/code run x.py --timeout 10", 60),  # the floor
        ("/code status", 60),
        ("/code run x.py --timeout", 70),  # no value: verb default, as v3
        ("/code run x.py --timeout -5", 70),  # not positive: verb default
        ("/rag upload docs", 60),
        ("/code", 60),
    ],
)
def test_code_rpc_timeout(command, seconds):
    assert commands.code_rpc_timeout_sec(command) == seconds


def test_compiled_run_steps_match_the_contract(tmp_path):
    """A compiled run in a CMake root with no build/ dir runs configure +
    build + the binary: the contract's run step count is the real worst case."""
    from r4.companion import coding

    (tmp_path / "CMakeLists.txt").write_text("project(x C)\n", encoding="utf-8")
    source = tmp_path / "main.c"
    source.write_text("int main(void){return 0;}\n", encoding="utf-8")
    steps = coding._compiled_run_steps(tmp_path, source, "c", [], 60)
    assert [step.label for step in steps] == [
        "cmake configure",
        "cmake build",
        "run compiled binary",
    ]
    assert commands.CODE_PROCESS_VERBS["run"][1] == len(steps)
    assert commands.code_rpc_timeout_sec("/code run main.c --timeout 60") == len(steps) * 60 + 10


def test_python_run_is_one_step(tmp_path):
    from r4.companion import coding

    source = tmp_path / "japan_event.py"
    source.write_text("print(1)\n", encoding="utf-8")
    steps = coding._source_run_steps(tmp_path, source, "python", [], 120)
    assert len(steps) == 1
    assert commands.code_rpc_timeout_sec("/code run japan_event.py --timeout 120") == 130


def test_code_verbs_use_the_contract_defaults():
    seen: dict[str, int] = {}

    def _impl(name: str):
        def run(_path: str, **kwargs: Any) -> str:
            seen[name] = kwargs["timeout"]
            return "ok"

        return run

    impls = {"run_code": _impl("run"), "test_code": _impl("test"), "compile_code": _impl("compile")}
    app = _app()
    commands._code_run_run(app, ".", {}, impls)
    commands._code_run_test(app, ".", {}, impls)
    commands._code_run_compile(app, ".", {}, impls)
    assert seen == {
        verb: commands.CODE_PROCESS_VERBS[verb][0] for verb in ("run", "test", "compile")
    }
