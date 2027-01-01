"""Deterministic, offline quality metrics for catalog relations.

The input schema is deliberately independent of a catalog runner's serialization:
each relation is either a three-item ``(subject, predicate, object)`` sequence or
a mapping with those three string fields.  A mapping may also carry ``evidence``
or ``reference``; either field supplies provenance when it contains a non-blank
string, or a non-empty nested mapping/sequence containing one.

Relation matching is exact on the complete tuple.  Counts are multiset counts:
duplicate predictions consume at most the number of matching gold tuples, and
extra duplicates are false positives.  With no predicted or gold relations, the
corresponding undefined precision/recall/F1 values are ``0.0``.  Provenance is
measured over gold relations only and is ``None`` for an empty gold set.  A
malformed relation record raises ``ValueError`` rather than silently changing
the denominator.

No I/O, model, network, or catalog storage is involved.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from typing import TypeAlias, cast

Relation: TypeAlias = tuple[str, str, str]
RelationRecord: TypeAlias = Mapping[str, object] | Sequence[object]

RELATION_FIELDS = ("subject", "predicate", "object")
PROVENANCE_FIELDS = ("evidence", "reference")

__all__ = [
    "Relation",
    "RelationRecord",
    "catalog_quality",
    "provenance_coverage",
    "relation_metrics",
    "relation_scores",
]


def _relation_tuple(record: object, label: str) -> Relation:
    """Read one explicitly shaped relation, rejecting ambiguous records."""
    if isinstance(record, Mapping):
        values = tuple(record.get(field) for field in RELATION_FIELDS)
    elif isinstance(record, Sequence) and not isinstance(record, (str, bytes, bytearray)):
        if len(record) != 3:
            raise ValueError(f"{label} must contain exactly subject, predicate, object")
        values = tuple(record)
    else:
        raise ValueError(f"{label} must be a relation mapping or three-item sequence")
    if any(not isinstance(value, str) or not value.strip() for value in values):
        raise ValueError(f"{label} subject, predicate, and object must be non-blank strings")
    return cast(Relation, values)


def _relation_tuples(records: Iterable[RelationRecord], label: str) -> list[Relation]:
    return [_relation_tuple(record, f"{label}[{index}]") for index, record in enumerate(records)]


def relation_metrics(
    predicted: Iterable[RelationRecord], gold: Iterable[RelationRecord]
) -> dict[str, float]:
    """Return exact-tuple relation ``precision``, ``recall``, and ``f1``.

    ``0.0`` is used when a rate has no denominator, including the empty/empty
    case.  The input iterables are consumed once and never modified.
    """
    predicted_counts = Counter(_relation_tuples(predicted, "predicted"))
    gold_counts = Counter(_relation_tuples(gold, "gold"))
    true_positives = sum((predicted_counts & gold_counts).values())
    predicted_total = sum(predicted_counts.values())
    gold_total = sum(gold_counts.values())
    precision = true_positives / predicted_total if predicted_total else 0.0
    recall = true_positives / gold_total if gold_total else 0.0
    f1_denominator = predicted_total + gold_total
    f1 = 2 * true_positives / f1_denominator if f1_denominator else 0.0
    return {"precision": precision, "recall": recall, "f1": f1}


# The retrieval metric module uses the ``*_scores`` spelling; keep that concise
# spelling available without introducing a second implementation.
relation_scores = relation_metrics


def _usable_reference(value: object) -> bool:
    """Whether a JSON-like evidence/reference value contains a usable reference."""
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, Mapping):
        return any(_usable_reference(item) for item in value.values())
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return any(_usable_reference(item) for item in value)
    return False


def _has_provenance(record: object) -> bool:
    if not isinstance(record, Mapping):
        return False
    return any(_usable_reference(record.get(field)) for field in PROVENANCE_FIELDS)


def provenance_coverage(gold: Iterable[RelationRecord]) -> float | None:
    """Return the fraction of gold relations with evidence or a reference.

    Tuple-form gold relations have no provenance fields and therefore count as
    uncovered.  Empty gold returns ``None`` because no fraction is defined.
    Relation validation still applies to every record before scoring.
    """
    records = list(gold)
    _relation_tuples(records, "gold")
    if not records:
        return None
    return sum(_has_provenance(record) for record in records) / len(records)


def catalog_quality(
    predicted: Iterable[RelationRecord], gold: Iterable[RelationRecord]
) -> dict[str, float | None]:
    """Return relation metrics and gold-relation provenance coverage together."""
    predicted_records = list(predicted)
    gold_records = list(gold)
    return {
        **relation_metrics(predicted_records, gold_records),
        "provenance_coverage": provenance_coverage(gold_records),
    }
