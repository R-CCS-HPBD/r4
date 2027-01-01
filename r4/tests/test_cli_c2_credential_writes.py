"""Credential-bearing config files are written 0600 from the first byte, atomically
(production-quality cycle 2, cli lane, 2026-10-21).

`r4 auth login` run under an audit hook showed config.json (profile api_key),
umrs connections/<name>.json and connections/<name>.token holding their
content at -rw-r--r-- until a later chmod(0o600); and write_text truncates in
place, so an interrupted save left config.json half-written — which
ProfileConfigStore._load_all reads as {} (every profile silently lost).
"""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import pytest

_EXPOSED: list[str] = []
_WATCH = {"on": False}


def _audit(event: str, args: tuple) -> None:
    if not _WATCH["on"] or event != "os.chmod":
        return
    path = args[0]
    if not isinstance(path, (str, bytes, os.PathLike)):
        return
    try:
        st = os.stat(path)
    except OSError:
        return
    if st.st_size > 0 and st.st_mode & 0o077:
        _EXPOSED.append(f"{os.fsdecode(path)} {stat.filemode(st.st_mode)}")


sys.addaudithook(_audit)


@pytest.fixture
def exposure(monkeypatch):
    old = os.umask(0o022)
    _EXPOSED.clear()
    _WATCH["on"] = True
    try:
        yield _EXPOSED
    finally:
        _WATCH["on"] = False
        os.umask(old)


def _store(tmp_path: Path):
    from r4.config import ProfileConfigStore

    return ProfileConfigStore(config_dir=tmp_path)


def test_profile_save_never_holds_the_key_world_readable(tmp_path, exposure):
    store = _store(tmp_path)

    store.save("default", gateway_url="http://gw.test:8080", api_key="k" * 40)

    assert exposure == []
    assert stat.S_IMODE((tmp_path / "config.json").stat().st_mode) == 0o600


def test_interrupted_profile_save_keeps_the_stored_profiles(tmp_path, monkeypatch):
    store = _store(tmp_path)
    store.save("default", gateway_url="http://gw.test:8080", project_id="p1")
    store.save("other", gateway_url="http://other.test:8080")

    def _torn_write_text(self, data, *args, **kwargs):
        with open(self, "w", encoding="utf-8") as handle:
            handle.write(data[: len(data) // 2])
        raise OSError("No space left on device")

    def _torn_os_write(fd, data):
        raise OSError("No space left on device")

    monkeypatch.setattr(Path, "write_text", _torn_write_text)
    monkeypatch.setattr(os, "write", _torn_os_write)
    with pytest.raises(OSError):
        store.save("default", project_id="p2")
    monkeypatch.undo()

    assert store.load("default")["project_id"] == "p1"
    assert store.load("other")["gateway_url"] == "http://other.test:8080"
    json.loads((tmp_path / "config.json").read_text())


def test_umrs_profile_and_token_never_world_readable(tmp_path, monkeypatch, exposure):
    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    source = Source(name="lab", kind="platform", url="http://gw.test:8080", api_key="t" * 40)

    profile = sync_umrs_connection_profile(source, username="alice")

    assert exposure == []
    token = tmp_path / "umrs" / "connections" / "lab.token"
    assert profile is not None
    assert stat.S_IMODE(profile.stat().st_mode) == 0o600
    assert stat.S_IMODE(token.stat().st_mode) == 0o600
    assert token.read_text().strip() == "t" * 40


def test_sync_profile_characterization_public_source_noop(tmp_path, monkeypatch):
    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    source = Source(
        name="public",
        kind="public",
        url="https://public.example",
        api_key="not-a-platform-key",
    )

    assert sync_umrs_connection_profile(source) is None
    assert not (tmp_path / "umrs").exists()


def test_sync_profile_characterization_empty_platform_url_uses_loopback(tmp_path, monkeypatch):
    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    source = Source(name="lab", kind="platform", url="")

    profile = sync_umrs_connection_profile(source)

    assert profile is not None
    data = json.loads(profile.read_text())
    assert data["zmq"]["host"] == "127.0.0.1"
    assert data["services"] == {
        "minio_url": "http://127.0.0.1:9000",
        "rag_url": "http://127.0.0.1:8081",
    }
    # The current sync does not invent a gateway URL for an empty source URL.
    assert "gateway_url" not in data


def test_sync_profile_characterization_legacy_overrides_are_preserved(tmp_path, monkeypatch):
    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    connections = tmp_path / "umrs" / "connections"
    connections.mkdir(parents=True)
    legacy_ssh = {
        "host": "ssh.example",
        "local_forwards": [{"local_port": 5555, "remote_port": 5555}],
    }
    (connections / "lab.json").write_text(
        json.dumps(
            {
                "ssh": legacy_ssh,
                "gateway_url": "http://legacy.example:8080",
                "username": "legacy-user",
                "zmq": {
                    "tunnel_mode": True,
                    "health_check_timeout_ms": 1234,
                    "auth_type": "curve",
                },
                "services": {
                    "minio_url": "http://legacy.example:9000",
                    "rag_url": "http://legacy.example:8081",
                },
            }
        )
    )
    source = Source(name="lab", kind="platform", url="")

    profile = sync_umrs_connection_profile(source)

    assert profile is not None
    data = json.loads(profile.read_text())
    assert data["ssh"] == legacy_ssh
    assert (data["mode"], data["gateway_url"], data["username"]) == (
        "ssh_tunnel",
        "http://legacy.example:8080",
        "legacy-user",
    )
    assert data["zmq"] == {
        "host": "127.0.0.1",
        "control_port": 5555,
        "data_base_port": 5556,
        "data_port_range": {"start": 5556, "end": 5563},
        "tunnel_mode": True,
        "health_check_timeout_ms": 1234,
        "auth_type": "curve",
    }
    assert data["services"] == {
        "minio_url": "http://legacy.example:9000",
        "rag_url": "http://legacy.example:8081",
    }


def test_sync_profile_characterization_unknown_fields_are_discarded(tmp_path, monkeypatch):
    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    connections = tmp_path / "umrs" / "connections"
    connections.mkdir(parents=True)
    (connections / "lab.json").write_text(
        json.dumps(
            {
                "unknown_top_level": {"keep": False},
                "zmq": {"unknown_zmq_field": "discard"},
                "services": {"unknown_service": "discard"},
            }
        )
    )
    source = Source(name="lab", kind="platform", url="http://gw.example:8080")

    profile = sync_umrs_connection_profile(source)

    assert profile is not None
    data = json.loads(profile.read_text())
    assert set(data) == {"name", "mode", "zmq", "services", "gateway_url"}
    assert "unknown_zmq_field" not in data["zmq"]
    assert data["services"] == {
        "minio_url": "http://gw.example:9000",
        "rag_url": "http://gw.example:8081",
    }


def test_sync_profile_characterization_malformed_json_is_rebuilt(tmp_path, monkeypatch):
    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    connections = tmp_path / "umrs" / "connections"
    connections.mkdir(parents=True)
    profile_path = connections / "lab.json"
    profile_path.write_text('{"zmq":')
    source = Source(name="lab", kind="platform", url="http://gw.example:8080/")

    profile = sync_umrs_connection_profile(source)

    assert profile == profile_path
    data = json.loads(profile_path.read_text())
    assert data["name"] == "lab"
    assert data["mode"] == "direct"
    assert data["gateway_url"] == "http://gw.example:8080"


@pytest.mark.parametrize(
    ("raw_profile", "exception_type"),
    [("[]", AttributeError), ("null", TypeError)],
    ids=["array", "null"],
)
def test_sync_profile_characterization_valid_non_object_json_fails_without_write(
    tmp_path, monkeypatch, raw_profile, exception_type
):
    import r4.source as source_module

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    connections = tmp_path / "umrs" / "connections"
    connections.mkdir(parents=True)
    profile_path = connections / "lab.json"
    profile_path.write_text(raw_profile)
    writes = []
    monkeypatch.setattr(
        source_module,
        "atomic_write_text",
        lambda path, _text, *, mode: writes.append((path, mode)),
    )
    source = source_module.Source(name="lab", kind="platform", url="http://gw.example:8080")

    with pytest.raises(exception_type):
        source_module.sync_umrs_connection_profile(source)

    assert profile_path.read_text() == raw_profile
    assert writes == []
    assert list(connections.iterdir()) == [profile_path]


def test_sync_profile_characterization_token_write_is_atomic_and_private(
    tmp_path, monkeypatch, exposure
):
    from r4 import _atomic
    from r4.source import Source, sync_umrs_token

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    token = tmp_path / "umrs" / "connections" / "lab.token"
    api_key = "t" * 40
    renamed_tokens = []
    real_rename = os.rename

    def checked_rename(src, dst):
        if Path(dst) == token:
            temporary = Path(src)
            assert temporary.parent == token.parent
            assert stat.S_IMODE(temporary.stat().st_mode) == 0o600
            assert temporary.read_text() == api_key + "\n"
            renamed_tokens.append(token)
        return real_rename(src, dst)

    monkeypatch.setattr(_atomic.os, "rename", checked_rename)
    source = Source(name="lab", kind="platform", url="http://gw.example:8080", api_key=api_key)

    assert sync_umrs_token(source) == token

    assert renamed_tokens == [token]
    assert token.read_text() == api_key + "\n"
    assert stat.S_IMODE(token.stat().st_mode) == 0o600
    assert not token.with_suffix(".json").exists()
    assert exposure == []


def test_sync_profile_characterization_missing_api_key_deletes_stale_token(tmp_path, monkeypatch):
    import inspect

    from r4.source import Source, sync_umrs_connection_profile

    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    connections = tmp_path / "umrs" / "connections"
    connections.mkdir(parents=True)
    stale_token = connections / "lab.token"
    stale_token.write_text("stale\n")
    source = Source(name="lab", kind="platform", url="http://gw.example:8080")

    profile = sync_umrs_connection_profile(source)

    assert profile is not None
    assert not stale_token.exists()
    parameters = inspect.signature(sync_umrs_connection_profile).parameters
    assert list(parameters) == ["source", "username"]
    assert parameters["username"].kind is inspect.Parameter.KEYWORD_ONLY


def test_login_user_config_never_world_readable(tmp_path, monkeypatch, exposure):
    from argparse import Namespace

    from r4._cli import login as login_cli

    monkeypatch.setattr(login_cli, "_load_resolved_username", lambda profile: "alice")
    monkeypatch.setattr(login_cli, "_resolve_umrs_cfg_dir", lambda: str(tmp_path / "umrs"))

    login_cli._ensure_umrs_user_config(Namespace(profile="default"))

    path = tmp_path / "umrs" / "users" / "alice.json"
    assert exposure == []
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert json.loads(path.read_text())


def test_profile_save_through_a_symlinked_config_updates_the_target(tmp_path):
    """A dotfiles-managed config.json symlink keeps pointing at the updated file.

    Stab cycle 3 (data-integrity#2): the atomic rename replaced the symlink
    itself with a regular file, so the target kept the old project / api_key.
    """
    cfg = tmp_path / "cfg"
    dot = tmp_path / "dotfiles"
    cfg.mkdir()
    dot.mkdir()
    target = dot / "r4-config.json"
    target.write_text(json.dumps({"profiles": {"default": {"gateway_url": "https://a"}}}))
    link = cfg / "config.json"
    link.symlink_to(target)

    _store(cfg).save("default", project_id="p1")

    assert link.is_symlink()
    saved = json.loads(target.read_text())["profiles"]["default"]
    assert saved == {"gateway_url": "https://a", "project_id": "p1"}
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert sorted(p.name for p in cfg.iterdir()) == ["config.json"]
