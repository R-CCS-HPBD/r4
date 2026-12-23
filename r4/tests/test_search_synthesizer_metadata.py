"""Tests for search synthesizer catalog metadata in source context."""

from __future__ import annotations

from r4.search.core import Source, SourceType
from r4.search.synthesizer import ResultSynthesizer


def _catalog_source(metadata, relevance_score=0.0):
    """Build a catalog-entry source carrying the given metadata."""
    return Source(
        type=SourceType.CATALOG_ENTRY,
        title="scan_001.dcm.png",
        content="Chest CT with bilateral infiltrates.",
        metadata=metadata,
        relevance_score=relevance_score,
    )


def test_build_source_context_includes_catalog_metadata():
    synthesizer = ResultSynthesizer(client=None, config=None)  # type: ignore[arg-type]
    sources = [
        Source(
            type=SourceType.CATALOG_ENTRY,
            title="scan_001.dcm.png",
            content="Chest CT with bilateral infiltrates.",
            metadata={
                "s3_key": "proj-1/uploads/scan_001.dcm.png",
                "state": "ready",
                "detected_modality": "image",
                "tags": ["vision_captioned", "chest"],
                "deterministic_summary": "Image file scan_001.dcm.png",
                "perception_summary": "Chest CT with bilateral infiltrates.",
                "perception_model": "Kimi-K2.7",
            },
            relevance_score=2.5,
        )
    ]

    context = synthesizer._build_source_context(sources)

    assert "s3_key: proj-1/uploads/scan_001.dcm.png" in context
    assert "modality: image" in context
    assert "tags: vision_captioned, chest" in context
    assert "perception_summary: Chest CT with bilateral infiltrates." in context
    assert "relevance_score: 2.50" in context
    assert "Chest CT with bilateral infiltrates." in context


def test_source_to_detail_dict_exposes_catalog_fields():
    source = Source(
        type=SourceType.CATALOG_ENTRY,
        title="batch.csv",
        content="Yield results for batch 3.",
        metadata={
            "s3_key": "proj-1/data/batch.csv",
            "tags": ["col_a", "col_b"],
            "deterministic_summary": "columns: col_a, col_b",
            "perception_summary": "Batch 3 protein yield run.",
        },
        relevance_score=1.0,
    )

    detail = source.to_detail_dict()

    assert detail["s3_key"] == "proj-1/data/batch.csv"
    assert detail["tags"] == ["col_a", "col_b"]
    assert detail["deterministic_summary"] == "columns: col_a, col_b"
    assert detail["perception_summary"] == "Batch 3 protein yield run."
    assert detail["type"] == "catalog_entry"


def test_format_source_metadata_pins_every_field_label_and_order():
    source = _catalog_source(
        {
            "s3_key": "proj-1/uploads/scan_001.dcm.png",
            "state": "ready",
            "detected_modality": "image",
            "tags": ["vision_captioned", "chest"],
            "filename_signals": ["chest", "ct"],
            "deterministic_summary": "Image file scan_001.dcm.png",
            "perception_summary": "Chest CT with bilateral infiltrates.",
            "perception_model": "Kimi-K2.7",
        },
        relevance_score=2.5,
    )

    assert ResultSynthesizer._format_source_metadata(source) == "\n".join(
        [
            "s3_key: proj-1/uploads/scan_001.dcm.png",
            "state: ready",
            "modality: image",
            "deterministic_summary: Image file scan_001.dcm.png",
            "perception_summary: Chest CT with bilateral infiltrates.",
            "perception_model: Kimi-K2.7",
            "tags: vision_captioned, chest",
            "filename_signals: chest, ct",
            "relevance_score: 2.50",
        ]
    )


def test_format_source_metadata_omits_every_falsey_scalar_value():
    source = _catalog_source(
        {
            "s3_key": "",
            "state": None,
            "detected_modality": 0,
            "deterministic_summary": [],
            "perception_summary": {},
            "perception_model": False,
        }
    )

    assert ResultSynthesizer._format_source_metadata(source) == ""


def test_format_source_metadata_keeps_truthy_scalars_next_to_falsey_ones():
    source = _catalog_source(
        {
            "s3_key": "proj-1/data/batch.csv",
            "state": "",
            "detected_modality": "table",
            "deterministic_summary": None,
            "perception_summary": "Batch 3 protein yield run.",
            "perception_model": 0,
        },
        relevance_score=1.0,
    )

    assert ResultSynthesizer._format_source_metadata(source) == "\n".join(
        [
            "s3_key: proj-1/data/batch.csv",
            "modality: table",
            "perception_summary: Batch 3 protein yield run.",
            "relevance_score: 1.00",
        ]
    )


def test_format_source_metadata_omits_empty_tags_and_joins_populated_ones():
    empty_tags = _catalog_source({"s3_key": "proj-1/data/batch.csv", "tags": []})
    populated_tags = _catalog_source({"tags": ["col_a", "col_b"]})

    assert ResultSynthesizer._format_source_metadata(empty_tags) == (
        "s3_key: proj-1/data/batch.csv"
    )
    assert ResultSynthesizer._format_source_metadata(populated_tags) == "tags: col_a, col_b"


def test_format_source_metadata_pins_relevance_score_branches():
    zero = _catalog_source({"s3_key": "k"}, relevance_score=0.0)
    tiny = _catalog_source({"s3_key": "k"}, relevance_score=0.004)
    rounded = _catalog_source({"s3_key": "k"}, relevance_score=1.234)

    assert ResultSynthesizer._format_source_metadata(zero) == "s3_key: k"
    assert ResultSynthesizer._format_source_metadata(tiny) == ("s3_key: k\nrelevance_score: 0.00")
    assert ResultSynthesizer._format_source_metadata(rounded) == (
        "s3_key: k\nrelevance_score: 1.23"
    )


def test_format_source_metadata_returns_empty_block_without_metadata():
    assert ResultSynthesizer._format_source_metadata(_catalog_source({})) == ""
    assert ResultSynthesizer._format_source_metadata(_catalog_source(None)) == ""


def test_build_source_context_places_metadata_block_after_type_header():
    synthesizer = ResultSynthesizer(client=None, config=None)  # type: ignore[arg-type]
    source = _catalog_source(
        {
            "s3_key": "proj-1/uploads/scan_001.dcm.png",
            "state": "ready",
            "detected_modality": "image",
            "tags": ["vision_captioned", "chest"],
            "deterministic_summary": "Image file scan_001.dcm.png",
            "perception_summary": "Chest CT with bilateral infiltrates.",
            "perception_model": "Kimi-K2.7",
        },
        relevance_score=2.5,
    )

    context = synthesizer._build_source_context([source])

    expected_block = "\n".join(
        [
            "s3_key: proj-1/uploads/scan_001.dcm.png",
            "state: ready",
            "modality: image",
            "deterministic_summary: Image file scan_001.dcm.png",
            "perception_summary: Chest CT with bilateral infiltrates.",
            "perception_model: Kimi-K2.7",
            "tags: vision_captioned, chest",
            "relevance_score: 2.50",
        ]
    )
    assert f"Type: catalog_entry\n{expected_block}\n---" in context
