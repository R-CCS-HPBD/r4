"""D-41: pinned knowledge-bundle tables must match their JSONL contents."""

from __future__ import annotations

from pathlib import Path

import pytest
from test_knowledge_bundle import _pin_table, _write_umrs_bundle

from r4.knowledge_bundle import validate_bundle


def test_bundle_table_count_and_digest_match_jsonl(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb")
    table = bundle / "nodes.jsonl"
    row_count = sum(1 for line in table.read_text(encoding="utf-8").splitlines() if line.strip())

    # A legacy table without either optional pin remains readable.
    validate_bundle(bundle)

    _pin_table(bundle, count=row_count)
    manifest = validate_bundle(bundle)
    assert manifest.tables["nodes"]["count"] == row_count

    # Changing only the bytes (not the JSONL record count) breaks the digest.
    original_bytes = table.read_bytes()
    table.write_bytes(original_bytes + b"\n")
    with pytest.raises(ValueError, match="Bundle table digest mismatch: nodes.jsonl"):
        validate_bundle(bundle)

    # A correct digest does not make an incorrect declared row count valid.
    table.write_bytes(original_bytes)
    _pin_table(bundle, count=row_count + 1)
    with pytest.raises(
        ValueError,
        match=(
            rf"table 'nodes' count mismatch: manifest declares {row_count + 1}, "
            f"found {row_count}"
        ),
    ):
        validate_bundle(bundle)
