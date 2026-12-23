"""ADR-128 D-1: security introductions name mini-RiVault's model sandbox."""

from pathlib import Path

_APPENDIX = Path(__file__).resolve().parents[2] / "docs/user-manual/appendix-d-security.md"


def test_security_appendix_names_model_sandbox() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    egressguard = appendix.partition("## EgressGuard\n\n")[2].partition("\n\n")[0]
    container = appendix.partition("## Container Isolation\n\n")[2].partition("\n\n")[0]

    assert egressguard == (
        "EgressGuard is a mandatory proxy layer for any endpoint in the "
        "mini-RiVault model sandbox requiring network access."
    )
    assert container == (
        "Each endpoint in the mini-RiVault model sandbox is a self-contained security boundary:"
    )
    assert "mini-RiVault instance" not in egressguard
    assert "mini-RiVault instance" not in container
