"""D-12/A1: MCP and model serving have distinct sandbox policies."""

from pathlib import Path

_TRUST_MODEL = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "admin"
    / "security"
    / "SYSTEM_AUTHORITY_TRUST_MODEL.md"
)
_ARCHITECTURE_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def _line_starting(document: str, prefix: str) -> str:
    return next(line for line in document.splitlines() if line.startswith(prefix))


def test_mcp_execution_is_not_limited_to_model_sandbox() -> None:
    document = _TRUST_MODEL.read_text(encoding="utf-8")
    si_08_row = _line_starting(document, "| SI-08 |")

    assert si_08_row == (
        "| SI-08 | RAG execution belongs to the UMRS knowledge service; "
        "MCP follows the ADR-101 MCP/local-tool sandbox policy; "
        "mini-RiVault remains the model-serving sandbox | "
        "Container isolation; Gateway is routing only |"
    )


def test_mcp_component_and_route_docs_separate_model_serving() -> None:
    trust_model = _TRUST_MODEL.read_text(encoding="utf-8")
    runtime_row = _line_starting(trust_model, "| **mini-RiVault Runtime** |")
    appendix = _ARCHITECTURE_APPENDIX.read_text(encoding="utf-8")
    security_diagram = appendix.split("## Security Boundaries\n", 1)[1]

    assert runtime_row == (
        "| **mini-RiVault Runtime** | Serve models through LiteLLM and vLLM in the "
        "model-serving sandbox; execute only MCP servers explicitly mounted into the endpoint; "
        "access pre-staged model weights (read-only); write to ephemeral scratch | "
        "Access durable credentials; mutate orchestration truth; access arbitrary user data; "
        "claim blanket authority over MCP execution; reach Postgres directly; reach external "
        "networks (except through EgressGuard) |"
    )
    assert _line_starting(appendix, "/gw/mcp/*") == (
        "/gw/mcp/*   → UMRS MCP registry/tool routing → MCP execution boundary "
        "(ADR-101 MCP/local-tool sandbox policy)"
    )
    assert (
        "mini-RiVault (Model-Serving Security Boundary)" in security_diagram
        and "Mounted MCP Servers" in security_diagram
    )
    assert (
        "│  Non-mounted MCP Servers (UMRS / ADR-101)           │\n"
        "│  UMRS registry/tool routing; execution follows the  │\n"
        "│  ADR-101 MCP/local-tool sandbox policy              │"
    ) in security_diagram
