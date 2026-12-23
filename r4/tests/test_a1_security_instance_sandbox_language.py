"""ADR-128 D-1: the security appendix names model-sandbox endpoints."""

from pathlib import Path

_APPENDIX = Path(__file__).resolve().parents[2] / "docs/user-manual/appendix-d-security.md"


def test_security_appendix_names_model_sandbox_endpoints() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")

    assert (
        "EgressGuard is a mandatory proxy layer for any endpoint in the "
        "mini-RiVault model sandbox requiring network access."
    ) in appendix
    assert (
        "Each endpoint in the mini-RiVault model sandbox is a self-contained security boundary:"
    ) in appendix
    assert "mini-RiVault instance" not in appendix
