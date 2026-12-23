"""Tests for ADR-128 platform identity in ``r4 doctor`` reports."""

from __future__ import annotations

from types import SimpleNamespace

from r4._cli.doctor import _print_sovereignty_banner, _run_sovereignty_checks


def test_data_sovereignty_report_names_umrs_platform(capsys):
    config = SimpleNamespace(profile="test", egress_allowed_domains=[])
    checks = _run_sovereignty_checks(config)

    _print_sovereignty_banner(checks, as_json=False)

    heading = capsys.readouterr().out.splitlines()[0]
    assert heading == "Data Sovereignty Report (R4 Client + UMRS Platform)"
    assert "(R4 Platform)" not in heading
