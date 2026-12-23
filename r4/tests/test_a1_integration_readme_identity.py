"""D-12/A1: integration and demo READMEs assign platform ownership to UMRS."""

from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_README_CASES = {
    "demos/README.md": (
        (
            "User-facing demo suite for the UMRS platform.",
            "Every demo uses the real `r4` CLI client.",
        ),
        ("demo suite for the R4 platform",),
    ),
    "vscode-extension/README.md": (
        (
            "Chat with UMRS-hosted LLM models directly in VS Code Chat.",
            "Registers UMRS-hosted LLM endpoints as native language models",
            "drive Copilot chat / edit / agent on UMRS-hosted models",
        ),
        (
            "R4 platform LLM models",
            "R4 Platform LLM endpoints",
            "R4 Platform models",
        ),
    ),
    "n8n/README.md": (
        (
            "# n8n Integration for the UMRS Platform via Gateway",
            "runs against the UMRS platform's external REST surface through the Gateway",
            "connects with the UMRS Platform through the Gateway",
        ),
        (
            "n8n Integration for R4 Platform",
            "R4 platform's external REST surface",
            "connects with the R4 Platform",
        ),
    ),
}


def test_integration_readmes_name_umrs_platform() -> None:
    for relative_path, (expected, former) in _README_CASES.items():
        readme = (_ROOT / relative_path).read_text(encoding="utf-8")
        normalized = " ".join(readme.split())
        missing = [phrase for phrase in expected if phrase not in normalized]
        lingering = [phrase for phrase in former if phrase in normalized]
        assert not missing and not lingering, (relative_path, missing, lingering)
