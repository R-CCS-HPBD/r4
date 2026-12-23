"""Logout continues local CURVE cleanup across a profile's gateways."""

from __future__ import annotations

import json
import time

_PROFILE = "alice"
_GATEWAYS = ("https://first.example", "https://second.example")
_ENV_NAMES = (
    "R4_CONFIG_HOME",
    "R4_API_KEY",
    "R4_GATEWAY_URL",
    "R4_PROFILE",
    "R4_SOURCE",
    "UMRS_API_KEY",
    "UMRS_BASE_URL",
    "UMRS_CONFIG",
)


def _write_session(root, url, key, index):
    from r4.curve_session import (
        CurveSession,
        CurveSessionManager,
        session_file_name_for,
        session_subject,
    )

    manager = CurveSessionManager(
        config_dir=root / "r4",
        umrs_base_url=url,
        session_file_name=session_file_name_for(url),
    )
    session = CurveSession(
        session_id=f"session-{index}",
        server_public_key="a" * 40,
        client_public_key="b" * 40,
        client_secret_key="c" * 40,
        expires_at=time.time() + 3600,
        umrs_base_url=url,
        subject=session_subject(key),
    )
    manager._session_file.write_text(json.dumps(session.to_dict()), encoding="utf-8")
    return manager._session_file


def _prepare_profile(tmp_path, monkeypatch):
    from r4.config import ProfileConfigStore
    from r4.source import Source, SourceStore

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    for name in _ENV_NAMES:
        monkeypatch.delenv(name, raising=False)
    key = "test-login-key"
    ProfileConfigStore().save(_PROFILE, gateway_url=_GATEWAYS[0], api_key=key)
    SourceStore().add(Source(name=_PROFILE, kind="platform", url=_GATEWAYS[1], api_key=key))
    return {url: _write_session(tmp_path, url, key, index) for index, url in enumerate(_GATEWAYS)}


def _install_spies(monkeypatch):
    from r4.auth import AuthManager
    from r4.curve_session import CurveSessionManager

    attempts = []
    logout_calls = []
    first_attempt = True
    original_forget = CurveSessionManager.forget_session
    original_logout = AuthManager.logout

    def fail_first_cleanup(self, owned=None):
        nonlocal first_attempt
        if self._umrs_base_url not in _GATEWAYS:
            return original_forget(self, owned)
        attempts.append(self._umrs_base_url)
        if first_attempt:
            first_attempt = False
            raise OSError("first local cleanup failed")
        return original_forget(self, owned)

    def record_logout(self):
        logout_calls.append(self.profile)
        return original_logout(self)

    def no_http(*args, **kwargs):
        raise AssertionError("ordinary logout must not send an HTTP request")

    monkeypatch.setattr(CurveSessionManager, "forget_session", fail_first_cleanup)
    monkeypatch.setattr(AuthManager, "logout", record_logout)
    monkeypatch.setattr(CurveSessionManager, "_http_delete", staticmethod(no_http))
    return attempts, logout_calls


def _assert_cleanup_results(paths, attempts, logout_calls):
    assert len(attempts) == 2
    assert set(attempts) == set(_GATEWAYS)
    failed_url = attempts[0]
    later_url = (set(_GATEWAYS) - {failed_url}).pop()
    assert paths[failed_url].exists()
    assert not paths[later_url].exists()
    assert logout_calls == [_PROFILE]


def _assert_credentials_cleared():
    from r4.config import ProfileConfigStore
    from r4.source import SourceStore

    assert ProfileConfigStore().load(_PROFILE).get("api_key") is None
    assert SourceStore().get(_PROFILE).api_key is None


def _assert_warning_without_revocation(capsys, caplog):
    output = capsys.readouterr()
    assert "first local cleanup failed" in caplog.text
    assert "Traceback" not in output.out + output.err
    assert "revoked at" not in output.out + output.err


def test_one_profile_session_cleanup_error_does_not_skip_later_gateways(
    tmp_path, monkeypatch, capsys, caplog
):
    from r4._cli.logout import _logout

    paths = _prepare_profile(tmp_path, monkeypatch)
    attempts, logout_calls = _install_spies(monkeypatch)
    caplog.set_level("WARNING", logger="r4._cli.logout")

    _logout(_PROFILE)

    _assert_cleanup_results(paths, attempts, logout_calls)
    _assert_credentials_cleared()
    _assert_warning_without_revocation(capsys, caplog)
