"""D-12/A1: Gateway HTTPS requests are distinct from Gateway Python imports."""

from pathlib import Path

_DOCUMENT = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "architecture"
    / "boundaries"
    / "R4_CLIENT_ROLE_DEFINITION.md"
)


def _table_row(document: str, direction: str) -> list[str]:
    row = next(line for line in document.splitlines() if line.startswith(f"| {direction} |"))
    return [cell.strip() for cell in row.strip("|").split("|")]


def test_client_role_definition_matches_gateway_request_path() -> None:
    document = _DOCUMENT.read_text(encoding="utf-8")
    gateway_row = _table_row(document, "R4 → Gateway")
    gateway_to_umrs_row = _table_row(document, "Gateway → UMRS")

    assert gateway_row == [
        "R4 → Gateway",
        "Yes (network only)",
        "Authenticated HTTPS `/gw/...` requests",
    ]
    assert "must not import the `gateway` package" in document
    assert "| No `import gateway` in r4/ | `import_boundary_validator.py` | Hard-fail |" in document
    assert gateway_to_umrs_row[2] == "server-side HTTP to UMRS sidecar"
    assert "R4 CLI/SDK → Gateway HTTP → UMRS HTTP Sidecar" in document
