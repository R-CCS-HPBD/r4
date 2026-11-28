"""Pure, dependency-free eligibility/outcome seams for the bounded M1 bake-off."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from dataclasses import dataclass

MAX_MUTANTS_PER_MODULE = 12
NORMALIZED_STATES = frozenset(
    {
        "killed",
        "survived",
        "equivalent",
        "invalid",
        "arid",
        "error",
        "timeout",
        "not_run",
        "incomplete",
    }
)


def _digest(value: object) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


@dataclass(frozen=True)
class NativeMutation:
    tool: str
    native_id: str
    native_operator: str
    relative_path: str
    function_name: str | None
    source_line: int
    original_ast: str
    mutated_ast: str | None

    @property
    def semantic_fingerprint(self) -> str:
        return _digest(
            [
                self.relative_path,
                self.function_name,
                self.original_ast,
                self.mutated_ast,
            ]
        )

    @property
    def line_fingerprint(self) -> str:
        return _digest(
            [self.relative_path, self.function_name, self.source_line, self.original_ast]
        )

    @property
    def stable_native_order(self) -> tuple[str, str, int, str]:
        return self.native_operator, self.native_id, self.source_line, self.tool


@dataclass(frozen=True)
class Observation:
    valid_selection: bool = True
    complete_pass: bool = False
    failed_nodes: tuple[str, ...] = ()
    unexpected_error: str | None = None


def _is_test_path(path: str) -> bool:
    parts = path.split("/")
    return "tests" in parts or parts[-1].startswith("test_") or parts[-1].endswith("_test.py")


def _group(
    rows: Iterable[NativeMutation],
) -> tuple[dict[str, list[NativeMutation]], list[tuple[NativeMutation, str]]]:
    grouped: dict[str, list[NativeMutation]] = {}
    excluded = []
    for row in rows:
        if _is_test_path(row.relative_path):
            excluded.append((row, "test_file_mutation_forbidden"))
        elif row.mutated_ast is None:
            excluded.append((row, "native_mutant_has_no_valid_ast"))
        else:
            grouped.setdefault(row.semantic_fingerprint, []).append(row)
    return grouped, excluded


def _eligible_groups(
    rows: Iterable[NativeMutation],
) -> tuple[dict[str, dict[str, list[NativeMutation]]], list[tuple[NativeMutation, str]]]:
    grouped: dict[str, dict[str, list[NativeMutation]]] = {}
    excluded = []
    for row in rows:
        grouped.setdefault(row.tool, {})
        tool_group, row_excluded = _group([row])
        for key, native_rows in tool_group.items():
            grouped[row.tool].setdefault(key, []).extend(native_rows)
        excluded.extend(row_excluded)
    return grouped, excluded


def _first_by_tool(
    grouped: dict[str, dict[str, list[NativeMutation]]], key: str, tool: str
) -> NativeMutation:
    return min(grouped[tool][key], key=lambda row: row.stable_native_order)


def _selected_pairs(
    grouped: dict[str, dict[str, list[NativeMutation]]], ranked: list[str], cap: int
) -> list[tuple[NativeMutation, NativeMutation]]:
    return [
        (_first_by_tool(grouped, key, "mutmut"), _first_by_tool(grouped, key, "cosmic-ray"))
        for key in ranked[:cap]
    ]


def _unselected_rows(
    grouped: dict[str, dict[str, list[NativeMutation]]], common: set[str], selected: set[str]
) -> list[tuple[NativeMutation, str]]:
    not_run = []
    for tool, tool_group in grouped.items():
        for key, candidates in tool_group.items():
            if key not in common:
                not_run.extend((row, "no_semantically_identical_pair") for row in candidates)
            elif key not in selected:
                not_run.extend((row, "cap") for row in candidates)
            else:
                first = _first_by_tool(grouped, key, tool)
                not_run.extend(
                    (row, "duplicate_semantic_key") for row in candidates if row != first
                )
    return not_run


def paired_sample(
    rows: Iterable[NativeMutation], *, cap: int = MAX_MUTANTS_PER_MODULE, seed: str = "m1-v1"
) -> tuple[list[tuple[NativeMutation, NativeMutation]], list[tuple[NativeMutation, str]]]:
    """Select stable common mutants; unselected native rows remain explicit."""
    if not 0 <= cap <= MAX_MUTANTS_PER_MODULE:
        raise ValueError(f"cap must be between 0 and {MAX_MUTANTS_PER_MODULE}")
    grouped, not_run = _eligible_groups(rows)
    common = set(grouped.get("mutmut", {})) & set(grouped.get("cosmic-ray", {}))
    ranked = sorted(common, key=lambda key: _digest([seed, key]))
    pairs = _selected_pairs(grouped, ranked, cap)
    not_run.extend(_unselected_rows(grouped, common, set(ranked[:cap])))
    return pairs, not_run


def _observed_result(outcome: str, observation: Observation | None) -> tuple[str, str | None]:
    if observation is None:
        return outcome, None
    if not observation.valid_selection:
        return "error", "test_selection_flip"
    if observation.unexpected_error:
        return "error", observation.unexpected_error
    if outcome == "survived" and not observation.complete_pass:
        return "error", "incomplete_or_nonpass_observation"
    if outcome == "killed" and not observation.failed_nodes:
        return "error", "missing_failed_node"
    return outcome, None


def _normalize_mutmut(raw_status: object) -> str:
    if raw_status == 0:
        return "survived"
    if raw_status == 1:
        return "killed"
    if raw_status in {24, -24, 36, 152, 255}:
        return "timeout"
    if raw_status in {34, None}:
        return "not_run"
    return "error"


def _contains_timeout(output: str) -> bool:
    return any(marker in output.lower() for marker in ("timeout", "timed out"))


def _is_cosmic_timeout(test: object, output: str) -> bool:
    return output.strip() == "timeout" or (test == "incompetent" and _contains_timeout(output))


def _normalize_cosmic(raw_status: object, output: str) -> str:
    if not isinstance(raw_status, tuple) or len(raw_status) != 2:
        return "error"
    worker, test = raw_status
    if _is_cosmic_timeout(test, output):
        return "timeout"
    if worker == "skipped":
        return "not_run"
    if worker != "normal":
        return "error"
    if test == "survived":
        return "survived"
    if test == "killed":
        return "killed"
    return "error"


def normalize_outcome(
    tool: str,
    raw_status: object,
    *,
    output: str = "",
    observation: Observation | None = None,
) -> tuple[str, str | None]:
    """Normalize native rows, failing closed on observation/raw disagreement."""
    if tool == "mutmut":
        outcome = _normalize_mutmut(raw_status)
    elif tool == "cosmic-ray":
        outcome = _normalize_cosmic(raw_status, output)
    else:
        outcome = "error"
    normalized, error = _observed_result(outcome, observation)
    if normalized not in NORMALIZED_STATES:
        return "error", "unknown_normalized_state"
    return normalized, error
