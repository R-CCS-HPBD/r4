"""Tests for the runtime support matrix validator."""

from __future__ import annotations

from tools.runtime_support_matrix import (
    ACCEPTED_SUPPORT_LEVELS,
    MatrixEntry,
    evaluate_composition,
    load_matrix,
    validate_default_matrix,
    validate_matrix_data,
)


def test_default_matrix_has_blessed_envelopes() -> None:
    matrix_data = load_matrix()

    assert matrix_data["blessed_envelopes"] == ["hpc", "k8s", "dev-server", "standalone"]


def test_default_matrix_validates_without_findings() -> None:
    report = validate_default_matrix()

    assert report.findings == []


def test_blessed_envelopes_have_accepted_entries() -> None:
    report = validate_default_matrix()
    accepted_envelopes = {
        entry.envelope for entry in report.entries if entry.support_level in ACCEPTED_SUPPORT_LEVELS
    }

    assert set(report.blessed_envelopes) <= accepted_envelopes


def test_missing_required_fields_reported() -> None:
    report = validate_matrix_data(
        {
            "blessed_envelopes": ["hpc"],
            "entries": [{"id": "bad"}],
        }
    )

    assert any("missing required fields" in finding.message for finding in report.findings)


def test_invalid_values_reported() -> None:
    matrix_data = load_matrix()
    matrix_data["entries"][0]["gateway"] = "magic-gateway"

    report = validate_matrix_data(matrix_data)

    assert any("invalid gateway" in finding.message for finding in report.findings)


def test_duplicate_ids_reported() -> None:
    matrix_data = load_matrix()
    matrix_data["entries"][1]["id"] = matrix_data["entries"][0]["id"]

    report = validate_matrix_data(matrix_data)

    assert any("duplicate entry id" in finding.message for finding in report.findings)


def test_python_gateway_cannot_be_supported() -> None:
    matrix_data = load_matrix()
    python_gateway_entry = next(
        entry for entry in matrix_data["entries"] if entry["gateway"] == "python-gateway"
    )
    python_gateway_entry["support_level"] = "supported"

    report = validate_matrix_data(matrix_data)

    assert any("python-gateway" in finding.message for finding in report.findings)


def test_hybrid_wrapper_must_remain_experimental() -> None:
    matrix_data = load_matrix()
    hybrid_entry = next(
        entry for entry in matrix_data["entries"] if entry["runtime_wrapper"] == "hybrid-wrapper"
    )
    hybrid_entry["support_level"] = "supported"

    report = validate_matrix_data(matrix_data)

    assert any("hybrid-wrapper" in finding.message for finding in report.findings)


def test_supported_hpc_podman_composition_accepted() -> None:
    report = validate_default_matrix()
    decision = evaluate_composition(
        {"profile": "hpc-full", "runtime_wrapper": "slurm-podman", "gateway": "nginx-sidecar"},
        report.entries,
    )

    assert decision.accepted is True
    assert decision.support_level == "supported"
    assert decision.entry_ids == ["hpc-slurm-podman"]


def test_experimental_hybrid_composition_rejected() -> None:
    report = validate_default_matrix()
    decision = evaluate_composition({"runtime_wrapper": "hybrid-wrapper"}, report.entries)

    assert decision.accepted is False
    assert decision.support_level == "experimental"
    assert decision.entry_ids == ["hybrid-slurm-wrapper"]


def _standalone_entries() -> list[MatrixEntry]:
    report = validate_default_matrix()
    return [entry for entry in report.entries if entry.envelope == "standalone"]


def test_standalone_envelope_is_blessed() -> None:
    """DEC-090-ENV (decisions-2026-11-24): the hardened stand-alone profile is
    a production-class envelope; the dev profile stays under dev-server."""
    report = validate_default_matrix()

    assert "standalone" in report.blessed_envelopes
    assert [entry.id for entry in _standalone_entries()] == ["standalone-hardened"]


def test_standalone_hardened_entry_is_supported_production_shape() -> None:
    entry = _standalone_entries()[0]

    assert (entry.support_level, entry.execution_authority, entry.gateway) == (
        "supported",
        "compose",
        "nginx-sidecar",
    )
    assert entry.readiness_gate and "stage (i)" in entry.validation


def test_standalone_hardened_composition_accepted() -> None:
    report = validate_default_matrix()
    decision = evaluate_composition(
        {"envelope": "standalone", "profile": "standalone-hardened"}, report.entries
    )

    assert decision.accepted is True
    assert decision.support_level == "supported"
    assert decision.entry_ids == ["standalone-hardened"]


def test_unknown_envelope_still_rejected() -> None:
    matrix_data = load_matrix()
    matrix_data["blessed_envelopes"] = [*matrix_data["blessed_envelopes"], "laptop"]

    report = validate_matrix_data(matrix_data)

    assert any("invalid blessed envelope" in finding.message for finding in report.findings)
