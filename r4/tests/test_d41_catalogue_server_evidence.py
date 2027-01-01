"""D-41/D-60/D-80: catalogue evidence matches landed UMRS capabilities."""

import json
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CATALOGUE = _REPO_ROOT / "website" / "catalogue.json"
_FFMPEG_IMAGE = (
    "docker.io/mwader/static-ffmpeg:9.1-1@sha256:"
    "52d9dd0ea1d6521e6205634f27bb187860b1c5a4bb8f7f1279aded27184ae138"
)


def _english_function(function_id: str) -> dict:
    catalogue = json.loads(_CATALOGUE.read_text(encoding="utf-8"))
    return next(
        function
        for section in catalogue["sections"]
        for function in section["functions"]
        if function["id"] == function_id
    )


def _joined(entry: dict, field: str) -> str:
    return " ".join(entry[field])


def _assert_d41(entry: dict) -> None:
    now = _joined(entry, "now")
    assert entry["status"] == "Implemented"
    assert "only knowledge_nodes" not in now
    assert "all-planes collision/idempotency gate" in now
    for plane in ("artifacts", "documents", "nodes", "edges", "embeddings", "catalog", "A2L"):
        assert plane in now
    assert "node_embeddings" in now


def _assert_d60(entry: dict) -> None:
    now = _joined(entry, "now")
    assert entry["status"] == "Partial"
    assert "no server route" not in now
    assert "schema and claims reads" in now
    assert "/neighbors" in now
    assert "bounded, read-only neighbor pages" in now
    assert "r4 knowledge graph-neighbors" in now
    assert "graph-neighbors" in entry["surface"]


def _assert_d80(entry: dict) -> None:
    now = _joined(entry, "now")
    next_work = _joined(entry, "next")
    assert entry["status"] == "Partial"
    assert "No step image is defined" not in now
    assert "umrs/docker/Containerfile.step" in now
    assert _FFMPEG_IMAGE in now
    assert "ffmpeg and ffprobe" in now
    assert "Live only (maintainer): stage the image" in next_work
    assert "play-and-seek" not in next_work  # packages/r4-web/e2e, 2026-12-25
    assert "the browser test plays VP8, not H.264" in entry["qualifier"]


def test_catalogue_rows_match_landed_umrs_capabilities() -> None:
    _assert_d41(_english_function("D-41"))
    _assert_d60(_english_function("D-60"))
    _assert_d80(_english_function("D-80"))
