"""Logout also removes this login's session from UMRS's settings folder."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

GW = "https://gw.example"
OTHER_GW = "https://other.example"
ALICE = "alice-test-key"
BOB = "bob-test-key"


@pytest.fixture
def xdg(tmp_path, monkeypatch):
    """Keep login and UMRS settings in a disposable config home."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    for name in (
        "R4_CONFIG_HOME",
        "R4_API_KEY",
        "R4_API_KEY_ALICE",
        "R4_GATEWAY_URL",
        "R4_PROFILE",
        "R4_SOURCE",
        "UMRS_API_KEY",
        "UMRS_BASE_URL",
        "UMRS_CONFIG",
    ):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


@pytest.fixture
def server_calls(monkeypatch):
    """Fail the test if ordinary logout tries to revoke over HTTP."""
    from r4.curve_session import CurveSessionManager

    calls = []

    def revoke(*args):
        calls.append(args)
        return True

    monkeypatch.setattr(CurveSessionManager, "revoke_on_server", staticmethod(revoke))
    return calls


def _login() -> None:
    from r4.auth import AuthManager
    from r4.config import ProfileConfigStore

    AuthManager(profile="alice").save_api_key(ALICE)
    ProfileConfigStore().save("alice", login_gateway_url=GW)


def _session(
    config_dir: Path,
    *,
    credential: str = ALICE,
    gateway: str = GW,
    session_id: str = "umrs-session",
) -> Path:
    from r4.curve_session import CurveSession, session_subject

    config_dir.mkdir(parents=True, exist_ok=True)
    session = CurveSession(
        session_id=session_id,
        server_public_key="k" * 40,
        client_public_key="k" * 40,
        client_secret_key="k" * 40,
        expires_at=4102444800.0,
        umrs_base_url=gateway,
        subject=session_subject(credential),
    )
    path = config_dir / "curve-session.json"
    path.write_text(json.dumps(session.to_dict()), encoding="utf-8")
    return path


def _logout():
    from r4.auth import AuthManager

    manager = AuthManager(profile="alice")
    assert manager.logout()
    return manager.forgotten_curve_sessions


def test_owned_umrs_session_is_deleted_and_reported(xdg, monkeypatch, server_calls):
    umrs_dir = xdg / "custom-umrs"
    monkeypatch.setenv("UMRS_CONFIG", str(umrs_dir))
    _login()
    path = _session(umrs_dir)

    forgotten = _logout()

    assert not path.exists()
    assert [session.session_id for session in forgotten] == ["umrs-session"]
    assert server_calls == []


def test_logout_uses_umrs_config_for_session_cleanup(xdg, monkeypatch):
    umrs_dir = xdg / "configured-umrs"
    monkeypatch.setenv("UMRS_CONFIG", str(umrs_dir))
    _login()
    configured_path = _session(umrs_dir)
    default_path = _session(xdg / "umrs")
    content = default_path.read_text(encoding="utf-8")

    forgotten = _logout()

    assert [session.session_id for session in forgotten] == ["umrs-session"]
    assert not configured_path.exists()
    assert default_path.read_text(encoding="utf-8") == content


def test_logout_cleans_umrs_session_when_default_cleanup_raises(xdg, monkeypatch, server_calls):
    from r4.curve_session import CurveSessionManager

    umrs_dir = xdg / "custom-umrs"
    monkeypatch.setenv("UMRS_CONFIG", str(umrs_dir))
    _login()
    path = _session(umrs_dir)
    original_forget_session = CurveSessionManager.forget_session

    def fail_default_cleanup(self, owned):
        if self._config_dir == xdg / "r4":
            raise OSError("default session cleanup failed")
        return original_forget_session(self, owned)

    monkeypatch.setattr(CurveSessionManager, "forget_session", fail_default_cleanup)

    forgotten = _logout()

    assert not path.exists()
    assert [session.session_id for session in forgotten] == ["umrs-session"]
    assert server_calls == []


def test_owned_umrs_session_uses_xdg_config_home(xdg):
    _login()
    path = _session(xdg / "umrs")

    forgotten = _logout()

    assert not path.exists()
    assert [session.session_id for session in forgotten] == ["umrs-session"]


@pytest.mark.parametrize(
    ("credential", "gateway"),
    [(BOB, GW), (ALICE, OTHER_GW)],
    ids=["another-login", "another-deployment"],
)
def test_umrs_session_of_another_login_or_deployment_stays(xdg, credential, gateway):
    _login()
    path = _session(xdg / "umrs", credential=credential, gateway=gateway)

    assert _logout() == []
    assert path.exists()


@pytest.mark.parametrize("content", ["not json", "{}"], ids=["invalid-json", "missing-fields"])
def test_unreadable_umrs_session_stays(xdg, content):
    _login()
    umrs_dir = xdg / "umrs"
    umrs_dir.mkdir()
    path = umrs_dir / "curve-session.json"
    path.write_text(content, encoding="utf-8")

    assert _logout() == []
    assert path.read_text(encoding="utf-8") == content


def test_umrs_session_read_error_stays(xdg, monkeypatch):
    _login()
    path = _session(xdg / "umrs")
    original_read_text = Path.read_text

    def fail_umrs_read(self, *args, **kwargs):
        if self == path:
            raise OSError("session file is unreadable")
        return original_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", fail_umrs_read)

    assert _logout() == []
    assert path.exists()


@pytest.mark.parametrize("create_folder", [False, True], ids=["missing-folder", "missing-file"])
def test_missing_umrs_session_is_no_error_and_creates_no_folder(xdg, monkeypatch, create_folder):
    _login()
    umrs_dir = xdg / "new-umrs"
    monkeypatch.setenv("UMRS_CONFIG", str(umrs_dir))
    if create_folder:
        umrs_dir.mkdir()

    assert _logout() == []
    assert not (umrs_dir / "curve-session.json").exists()
    assert umrs_dir.exists() is create_folder
