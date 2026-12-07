"""Cross-client parity for the UMRS session-subject derivation."""

from __future__ import annotations

import importlib

from test_client_curve_session_fail_closed import _jwt

import r4.curve_session


def test_umrs_client_subject_matches_r4():
    client = importlib.import_module("client_umrs")
    for credential in (_jwt("alice"), "opaque-api-key-0123"):
        assert client._session_subject(credential) == r4.curve_session.session_subject(credential)
