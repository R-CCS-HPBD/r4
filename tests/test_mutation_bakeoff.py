"""Focused eligibility/normalizer seams for the M1 bake-off."""

from __future__ import annotations

import pytest

from tools.mutation_bakeoff import NativeMutation, Observation, normalize_outcome, paired_sample


def _row(
    tool: str, index: int, *, variant: str = "same", native_id: str | None = None
) -> NativeMutation:
    return NativeMutation(
        tool=tool,
        native_id=native_id or f"{tool}-{index:02d}",
        native_operator=f"operator-{index:02d}",
        relative_path="src/pkg/module.py",
        function_name="decision",
        source_line=10 + index,
        original_ast=f"original-{index}",
        mutated_ast=f"mutated-{index}-{variant}",
    )


def _common_rows(count: int = 14) -> list[NativeMutation]:
    return [_row(tool, index) for index in range(count) for tool in ("mutmut", "cosmic-ray")]


def test_cap_changes_preserve_the_existing_priority_prefix() -> None:
    rows = _common_rows(14)
    full, full_not_run = paired_sample(rows, cap=12, seed="fixed")
    small, small_not_run = paired_sample(rows, cap=3, seed="fixed")

    assert [left.semantic_fingerprint for left, _ in small] == [
        left.semantic_fingerprint for left, _ in full[:3]
    ]
    assert len(full) == 12
    assert len(full_not_run) == 4
    assert {reason for _, reason in full_not_run} == {"cap"}
    assert len(small_not_run) == 22


def test_non_equivalent_and_invalid_native_rows_are_not_run() -> None:
    rows = _common_rows(1)
    rows.extend(
        [
            _row("mutmut", 99, variant="only-mutmut"),
            _row("cosmic-ray", 98, variant="only-cosmic"),
            NativeMutation(
                tool="cosmic-ray",
                native_id="syntax-error",
                native_operator="operator",
                relative_path="src/pkg/module.py",
                function_name="decision",
                source_line=2,
                original_ast="original",
                mutated_ast=None,
            ),
            NativeMutation(
                tool="mutmut",
                native_id="test-target",
                native_operator="operator",
                relative_path="tests/test_module.py",
                function_name="test_decision",
                source_line=2,
                original_ast="original",
                mutated_ast="mutated",
            ),
        ]
    )

    pairs, not_run = paired_sample(rows)

    assert len(pairs) == 1
    reasons = {row.native_id: reason for row, reason in not_run}
    assert reasons["mutmut-99"] == "no_semantically_identical_pair"
    assert reasons["cosmic-ray-98"] == "no_semantically_identical_pair"
    assert reasons["syntax-error"] == "native_mutant_has_no_valid_ast"
    assert reasons["test-target"] == "test_file_mutation_forbidden"


def test_duplicate_semantics_keep_an_explicit_not_run_audit_row() -> None:
    rows = _common_rows(1)
    duplicate = _row("mutmut", 0, native_id="duplicate-native")
    rows.append(duplicate)

    pairs, not_run = paired_sample(rows)

    assert len(pairs) == 1
    duplicates = [row for row, reason in not_run if reason == "duplicate_semantic_key"]
    assert len(duplicates) == 1
    assert duplicates[0].native_id != pairs[0][0].native_id
    assert {duplicates[0].native_id, pairs[0][0].native_id} == {"mutmut-00", "duplicate-native"}


def test_semantic_and_line_fingerprints_are_stable_and_distinct() -> None:
    row = _row("mutmut", 1)
    other = NativeMutation(
        tool="mutmut",
        native_id="other",
        native_operator="operator-01",
        relative_path=row.relative_path,
        function_name=row.function_name,
        source_line=999,
        original_ast=row.original_ast,
        mutated_ast="different-mutant",
    )

    assert row.semantic_fingerprint != other.semantic_fingerprint
    assert row.line_fingerprint != other.line_fingerprint
    assert row.semantic_fingerprint == _row("mutmut", 1).semantic_fingerprint


@pytest.mark.parametrize("cap", [-1, 13])
def test_cap_is_hard_bounded(cap: int) -> None:
    with pytest.raises(ValueError, match="cap must be between"):
        paired_sample([], cap=cap)


@pytest.mark.parametrize(
    ("tool", "raw", "output", "expected"),
    [
        ("mutmut", 0, "", "survived"),
        ("mutmut", 1, "", "killed"),
        ("mutmut", 36, "", "timeout"),
        ("mutmut", 3, "", "error"),
        ("mutmut", 33, "", "error"),
        ("mutmut", None, "", "not_run"),
        ("cosmic-ray", ("normal", "survived"), "", "survived"),
        ("cosmic-ray", ("normal", "killed"), "", "killed"),
        ("cosmic-ray", ("normal", "killed"), "timeout", "timeout"),
        ("cosmic-ray", ("exception", "incompetent"), "test timed out", "timeout"),
        ("cosmic-ray", ("exception", "incompetent"), "fixture failed", "error"),
        ("cosmic-ray", ("skipped", None), "", "not_run"),
        ("unknown-tool", 0, "", "error"),
    ],
)
def test_known_outcome_normalizer_probe(tool: str, raw: object, output: str, expected: str) -> None:
    normalized, reason = normalize_outcome(tool, raw, output=output)

    assert normalized == expected
    assert normalized not in {"equivalent", "arid"}
    if expected in {"killed", "survived", "timeout", "not_run"}:
        assert reason is None


def test_observation_health_never_turns_an_error_into_a_kill() -> None:
    selection_flip = Observation(valid_selection=False)
    missing_failure = Observation()
    complete_pass = Observation(complete_pass=True)
    failed = Observation(failed_nodes=("tests/test_module.py::test_decision",))

    assert normalize_outcome("mutmut", 1, observation=selection_flip) == (
        "error",
        "test_selection_flip",
    )
    assert normalize_outcome("mutmut", 1, observation=missing_failure) == (
        "error",
        "missing_failed_node",
    )
    assert normalize_outcome("mutmut", 0, observation=missing_failure)[0] == "error"
    assert normalize_outcome("mutmut", 0, observation=complete_pass)[0] == "survived"
    assert normalize_outcome("mutmut", 1, observation=failed)[0] == "killed"


def test_survival_is_not_inferred_to_be_equivalent_or_arid() -> None:
    normalized, _ = normalize_outcome("cosmic-ray", ("normal", "survived"))

    assert normalized == "survived"
    assert normalized not in {"equivalent", "arid"}
