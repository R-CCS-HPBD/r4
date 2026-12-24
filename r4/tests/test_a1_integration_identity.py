"""D-12/A1: Python integration help assigns platform ownership to UMRS."""

from r4.integrations import langchain, llamaindex, mcp_use


def test_integrations_name_umrs_platform() -> None:
    cases = (
        (langchain, "model and knowledge services"),
        (langchain.R4LLM, "model services"),
        (llamaindex, "model and knowledge services"),
        (llamaindex.R4LLM, "model services"),
        (mcp_use, "model and knowledge services"),
    )

    for component, service in cases:
        docstring = " ".join((component.__doc__ or "").split())
        assert docstring, component
        assert "R4 client" in docstring, component
        assert "UMRS Platform" in docstring, component
        assert service in docstring, component
        assert "R4 Platform" not in docstring, component
