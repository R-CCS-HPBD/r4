"""Knowledge-bundle table paths must name regular files."""

from __future__ import annotations

from pathlib import Path

import pytest
from test_knowledge_bundle import _write_umrs_bundle

from r4.knowledge_bundle import validate_bundle


def test_unpinned_table_directory_is_a_validation_error(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb")
    table_path = bundle / "nodes.jsonl"
    table_path.unlink()
    table_path.mkdir()

    with pytest.raises(ValueError, match="missing or not a regular file: nodes.jsonl"):
        validate_bundle(bundle)
