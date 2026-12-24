"""D-12/A1: runtime and boundary guides name the combined platform."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_GUIDES = {
    "docs/architecture/runtime/TRANSPORT_PARITY_MATRIX.md": (
        "# Transport Parity Matrix — R4 + UMRS Platform",
    ),
    "docs/architecture/runtime/COMMUNICATION_ARCHITECTURE.md": (
        "# Communication Architecture — R4 + UMRS Platform",
        "> R4 + UMRS platform, the transport method chosen for each, and the reasoning",
    ),
    "docs/architecture/boundaries/INTEGRATION_POLICY.md": (
        "This document defines how the R4 + UMRS platform integrates with third-party "
        "agent frameworks, orchestration libraries, and community tools.",
    ),
    "docs/architecture/boundaries/GATEWAY_SIDECAR_BOUNDARY.md": (
        "> Audience: **operators** deploying the R4 + UMRS platform.",
        "The R4 + UMRS platform Gateway has two authentication paths that can be",
    ),
}


def test_runtime_docs_name_r4_and_umrs_platform() -> None:
    for relative_path, required_identities in _GUIDES.items():
        document = (_REPO_ROOT / relative_path).read_text(encoding="utf-8")

        assert "R4 Platform" not in document, relative_path
        for required_identity in required_identities:
            assert required_identity in document, relative_path
