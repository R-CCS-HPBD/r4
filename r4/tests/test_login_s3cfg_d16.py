"""D-16 / DEC-016 (2026-11-24) pins: r4 never writes ``s3cfg_*``.

The ``R4_WRITE_S3CFG=1`` write leg is removed, not gated: with the switch
set and an older server still sending ``s3cfg_content`` in connect-info,
login keeps no copy and writes no file. Logout cleanup of a file left by an
older r4 stays (``test_logout_every_copy.py``).
"""

from __future__ import annotations

import io
import json
import logging
from types import SimpleNamespace

import pytest

_SECRET = "sekret-d16"
_CONTENT = f"[default]\naccess_key = AKIA_LEGACY\nsecret_key = {_SECRET}\n"
_BODY = {
    "zmq": {"host": "umrs.example", "control_port": 5555},
    "services": {"s3_url": "http://s3.example:8333"},
    "s3cfg_content": _CONTENT,
}


@pytest.fixture
def legacy_server(monkeypatch, tmp_path):
    """connect-info answers like a pre-DEC-016 server; R4_WRITE_S3CFG=1 is set."""
    import urllib.request

    import r4._http

    monkeypatch.setenv("R4_WRITE_S3CFG", "1")
    monkeypatch.setattr(r4._http, "probe_api_prefix", lambda _url: "/gw")
    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda *_a, **_k: io.BytesIO(json.dumps(_BODY).encode()),
    )
    monkeypatch.setattr("r4.source._resolve_umrs_cfg_dir", lambda: tmp_path)
    return tmp_path


def test_connect_info_drops_s3cfg_content(legacy_server, caplog):
    import r4._cli.login as m

    with caplog.at_level(logging.INFO, logger=m.logger.name):
        info = m._fetch_connect_info("https://gw.example")
    assert info is not None and info["host"] == "umrs.example"
    assert _SECRET not in json.dumps(info)
    assert any("DEC-016" in r.getMessage() for r in caplog.records)


def test_login_autodiscovery_writes_no_s3cfg_with_legacy_switch(legacy_server, monkeypatch):
    import r4._cli.login as m
    import r4.source

    source = SimpleNamespace(kind="platform", name="default")
    store = SimpleNamespace(get=lambda _p: source, add=lambda _s: None)
    monkeypatch.setattr(r4.source, "get_source_store", lambda: store)
    monkeypatch.setattr(m, "_apply_zmq_fields", lambda _s, _z: False)
    monkeypatch.setattr(m, "_load_resolved_username", lambda _p: "alice")

    m._autodiscover_zmq_ports("default", "https://gw.example", "jwt")

    assert list(legacy_server.rglob("s3cfg_*")) == []


def test_write_leg_is_gone():
    import r4._cli.login as m

    for name in ("_deliver_s3cfg", "_write_s3cfg_from_connect_info", "_write_file_secure"):
        assert not hasattr(m, name), name
