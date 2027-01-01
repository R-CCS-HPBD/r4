"""``r4 hpc add`` says what to do next (2026-12-28, a real first run).

Three dead ends: ssh could not reach a site that is no ssh alias, a gate that
differed in content under the same version said "Upgrade r4" although r4 was
the newer side, and a refused key said only `Invalid or missing API key`.
"""

from __future__ import annotations

import argparse

import pytest

from r4.errors import AuthenticationError
from r4.hpc_signing import HpcSigningError


def test_ssh_that_never_connected_names_the_ssh_flag_and_case():
    from r4.hpc_remote import _ssh_failure

    text = _ssh_failure("ai4s", 255)
    assert "--ssh" in text and "case-sensitive" in text and "ssh ai4s true" in text


def test_a_remote_command_that_failed_after_connecting_gets_no_ssh_advice():
    from r4.hpc_remote import _ssh_failure

    assert "--ssh" not in _ssh_failure("ai4s", 1)


def _offer(version, sha):
    from types import SimpleNamespace

    return SimpleNamespace(gate_version=version, gate_sha256=sha)


def test_equal_versions_with_different_bytes_blame_the_older_site_not_r4(monkeypatch):
    from r4 import hpc_signing
    from r4.hpc_signing import _check_gate_skew

    monkeypatch.setattr(hpc_signing.hpc_gate, "GATE_VERSION", 5)
    with pytest.raises(HpcSigningError) as err:
        _check_gate_skew(_offer(5, "a" * 64), "b" * 64)
    assert "redeploy UMRS" in str(err.value) and "Upgrade r4" not in str(err.value)


def test_another_version_keeps_the_upgrade_advice(monkeypatch):
    from r4 import hpc_signing
    from r4.hpc_signing import _check_gate_skew

    monkeypatch.setattr(hpc_signing.hpc_gate, "GATE_VERSION", 5)
    with pytest.raises(HpcSigningError) as err:
        _check_gate_skew(_offer(6, "a" * 64), "b" * 64)
    assert "Upgrade r4" in str(err.value)


def test_a_refused_key_points_to_r4_source_add_and_never_prints_it(capsys):
    from r4._cli.hpc import _account_command

    @_account_command("add", person=False)
    def refused(args):
        raise AuthenticationError("Authentication failed: Invalid or missing API key")

    assert refused(argparse.Namespace(site="ai4s", key="SECRET-VALUE")) == 1
    err = capsys.readouterr().err
    assert "r4 source add ai4s" in err and "--api-key-stdin" in err and "SECRET-VALUE" not in err
