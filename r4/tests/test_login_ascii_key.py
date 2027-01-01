"""A key with non-ASCII characters is refused before anything is saved.

2026-12-28: a pasted placeholder was accepted by ``r4 login`` (``✓ Credentials
configured``, exit 0), saved, and only then failed with a codec error and
``Invalid or missing API key``. The key is sent in an HTTP header, so it can
never work. The refusal names the position and the next step, never the key.
"""

from __future__ import annotations

import argparse
import io

import pytest
from test_login_refuses_non_credentials import REAL, _piped_login, _stored_key, xdg  # noqa: F401

BAD = "ここにキー_abc123"


def test_login_refuses_a_non_ascii_key_and_keeps_the_stored_one(xdg, monkeypatch, capsys):  # noqa: F811
    assert _piped_login(monkeypatch, BAD + "\n") == 1
    err = capsys.readouterr().err
    assert "not plain ASCII" in err and "Nothing was saved" in err
    assert "--api-key-stdin" in err, "the next step is named"
    assert BAD not in err and "ここ" not in err, "the key text is never shown"
    assert _stored_key() == REAL


@pytest.mark.parametrize("key", ["sk-gateway-opaque-0123", "abc.def.ghi"])
def test_a_plain_ascii_key_is_not_refused_by_the_check(key):
    from r4._cli.source import non_ascii_key_error

    assert non_ascii_key_error(key) is None


def test_the_position_of_the_first_non_ascii_character_is_named():
    from r4._cli.source import non_ascii_key_error

    assert "the 3. one" in str(non_ascii_key_error("ab" + "é" + "cd"))


def test_source_add_refuses_a_non_ascii_key(monkeypatch):
    from r4._cli.source import _resolve_api_key_material

    monkeypatch.setenv("R4_TEST_BAD_KEY", BAD)
    args = argparse.Namespace(api_key_env="R4_TEST_BAD_KEY", api_key_stdin=False, api_key=None)
    key, _warning, error = _resolve_api_key_material(args)
    assert error and "not plain ASCII" in error and BAD not in error
    monkeypatch.setattr("sys.stdin", io.StringIO(BAD))
    args = argparse.Namespace(api_key_env=None, api_key_stdin=True, api_key=None)
    assert "not plain ASCII" in (_resolve_api_key_material(args)[2] or "")
