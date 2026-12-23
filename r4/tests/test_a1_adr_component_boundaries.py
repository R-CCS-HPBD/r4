"""ADR-128 D-1/A1: historical mini-RiVault ADRs date their boundary amendments."""

from pathlib import Path

_ADR_DIR = Path(__file__).resolve().parents[2] / "docs" / "adr"
_ADRS = (
    "006-mini-rivault-container-security.md",
    "012-assistant-service-and-conversational-surfaces.md",
    "013-knowledge-portability-and-compute-separation.md",
)


def _prominent_notice(filename: str) -> str:
    document = (_ADR_DIR / filename).read_text(encoding="utf-8")
    notice = document.split("## Context", 1)[0].replace("> ", "")
    return " ".join(notice.split())


def _assert_current_boundaries(notice: str, filename: str) -> None:
    assert "2026-12-22" in notice, filename
    assert "supersed" in notice.lower(), filename
    assert "[ADR-128](128-umrs-client-and-r4-separation.md)" in notice, filename
    assert "[current component inventory](../architecture/design/components.md)" in notice, filename
    assert "UMRS owns the knowledge service" in notice, filename
    assert "local MCP execution belongs to the R4 session add-on" in notice, filename
    assert "mini-RiVault is the model-serving sandbox" in notice, filename


def _assert_preserved_decisions(notice: str, filename: str) -> None:
    assert "offline-inference" in notice, filename
    assert "portable-knowledge" in notice, filename
    assert "container isolation" in notice, filename
    assert "egress-control" in notice, filename


def test_superseded_mini_rivault_boundaries_are_dated() -> None:
    for filename in _ADRS:
        _assert_current_boundaries(_prominent_notice(filename), filename)

    for filename in (_ADRS[0], _ADRS[2]):
        _assert_preserved_decisions(_prominent_notice(filename), filename)

    assistant_notice = _prominent_notice(_ADRS[1])
    assert "removed" in assistant_notice
    assert "not a deployed feature" in assistant_notice
