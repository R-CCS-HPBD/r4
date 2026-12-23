"""D-12/A1: the UMRS demos guide links the endpoint lifecycle demos."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEMOS_GUIDE = _REPO_ROOT / "docs/user-manual/23-umrs-demos.md"


def test_umrs_demos_guide_names_endpoint_lifecycle() -> None:
    document = _DEMOS_GUIDE.read_text(encoding="utf-8")
    lifecycle = document.split("## Endpoint Lifecycle\n", 1)[1].split("\n## ", 1)[0]

    assert "provision or reuse" in lifecycle.lower()
    assert "inspect" in lifecycle.lower()
    for command in ("up", "list", "status", "logs"):
        assert f"`r4 endpoint {command}" in lifecycle

    for demo in ("00_onboarding", "04_endpoints_jobs"):
        link = f"../../demos/{demo}/README.md"
        assert link in lifecycle
        assert (_DEMOS_GUIDE.parent / link).resolve().is_file()
