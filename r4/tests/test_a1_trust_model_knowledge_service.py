"""ADR-128 D-1: the trust model assigns RAG execution to UMRS."""

from pathlib import Path

_TRUST_MODEL = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "admin"
    / "security"
    / "SYSTEM_AUTHORITY_TRUST_MODEL.md"
)


def test_security_invariants_assign_rag_to_umrs() -> None:
    document = _TRUST_MODEL.read_text(encoding="utf-8")
    lines = document.splitlines()
    runtime_row = next(line for line in lines if line.startswith("| **mini-RiVault Runtime** |"))
    si_08_row = next(line for line in lines if line.startswith("| SI-08 |"))

    assert runtime_row == (
        "| **mini-RiVault Runtime** | Serve models through LiteLLM and vLLM in the "
        "model-serving sandbox; execute only MCP servers explicitly mounted into the endpoint; "
        "access pre-staged model weights (read-only); write to ephemeral scratch | "
        "Access durable credentials; mutate orchestration truth; access arbitrary user data; "
        "claim blanket authority over MCP execution; reach Postgres directly; reach external "
        "networks (except through EgressGuard) |"
    )
    assert si_08_row == (
        "| SI-08 | RAG execution belongs to the UMRS knowledge service; "
        "MCP follows the ADR-101 MCP/local-tool sandbox policy; "
        "mini-RiVault remains the model-serving sandbox | "
        "Container isolation; Gateway is routing only |"
    )
