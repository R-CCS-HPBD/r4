"""Offline tests for exact relation and gold-provenance quality metrics."""

from __future__ import annotations

import pytest

from benchmarks.catalog_quality import catalog_quality, provenance_coverage, relation_metrics


def _relation(subject: str, predicate: str, object_: str, **extra: object) -> dict[str, object]:
    return {"subject": subject, "predicate": predicate, "object": object_, **extra}


def test_relation_precision_recall_and_provenance_coverage() -> None:
    gold = [
        _relation("a", "p", "b", evidence=["doc-1"]),
        _relation("c", "p", "d", reference="doc-2"),
        _relation("e", "p", "f"),
    ]
    predicted = [
        _relation("a", "p", "b"),
        _relation("a", "p", "b"),  # A duplicate is an extra false positive.
        _relation("a", "p", "wrong"),  # A partial tuple is not a match.
        _relation("c", "q", "d"),  # The predicate is part of the identity.
    ]

    scores = relation_metrics(predicted, gold)

    assert scores["precision"] == pytest.approx(1 / 4)
    assert scores["recall"] == pytest.approx(1 / 3)
    assert scores["f1"] == pytest.approx(2 / 7)
    assert provenance_coverage(gold) == pytest.approx(2 / 3)
    assert catalog_quality(predicted, gold) == {
        **scores,
        "provenance_coverage": pytest.approx(2 / 3),
    }


def test_perfect_relation_and_provenance_scores() -> None:
    gold = [
        ("a", "p", "b"),
        _relation("c", "p", "d", evidence={"source": "doc-2"}),
    ]
    predicted = [("a", "p", "b"), _relation("c", "p", "d", reference="doc-2")]

    assert relation_metrics(predicted, gold) == {"precision": 1.0, "recall": 1.0, "f1": 1.0}
    # Tuple relations are valid but cannot carry evidence/reference fields.
    assert provenance_coverage(gold) == pytest.approx(0.5)


def test_duplicate_gold_uses_multiset_counts() -> None:
    relation = ("a", "p", "b")

    assert relation_metrics([relation], [relation, relation]) == {
        "precision": 1.0,
        "recall": 0.5,
        "f1": pytest.approx(2 / 3),
    }


def test_empty_relation_sets_have_explicit_zero_rates() -> None:
    relation = ("a", "p", "b")

    assert relation_metrics([], []) == {"precision": 0.0, "recall": 0.0, "f1": 0.0}
    assert relation_metrics([], [relation]) == {"precision": 0.0, "recall": 0.0, "f1": 0.0}
    assert relation_metrics([relation], []) == {"precision": 0.0, "recall": 0.0, "f1": 0.0}
    assert provenance_coverage([]) is None
    assert catalog_quality([], []) == {
        "precision": 0.0,
        "recall": 0.0,
        "f1": 0.0,
        "provenance_coverage": None,
    }


def test_provenance_accepts_either_non_empty_evidence_or_reference() -> None:
    gold = [
        _relation("a", "p", "b", evidence="doc-1"),
        _relation("c", "p", "d", reference=["doc-2"]),
        _relation("e", "p", "f", evidence=[], reference="  "),
        _relation("g", "p", "h", evidence=None),
    ]

    assert provenance_coverage(gold) == pytest.approx(0.5)


@pytest.mark.parametrize(
    "record",
    [
        {"subject": "a", "predicate": "p"},
        {"subject": "a", "predicate": "p", "object": None},
        {"subject": "a", "predicate": "p", "object": ""},
        ("a", "p"),
        ("a", "p", "b", "extra"),
        "a-p-b",
        42,
    ],
    ids=[
        "missing-field",
        "null-field",
        "blank-field",
        "short-tuple",
        "long-tuple",
        "string",
        "number",
    ],
)
def test_malformed_relation_records_are_rejected(record: object) -> None:
    with pytest.raises(ValueError):
        relation_metrics([record], [])
    with pytest.raises(ValueError):
        provenance_coverage([record])


def test_iterables_are_consumed_without_live_dependencies() -> None:
    predicted = (record for record in [("a", "p", "b")])
    gold = (record for record in [_relation("a", "p", "b", reference="doc-1")])

    assert catalog_quality(predicted, gold) == {
        "precision": 1.0,
        "recall": 1.0,
        "f1": 1.0,
        "provenance_coverage": 1.0,
    }
