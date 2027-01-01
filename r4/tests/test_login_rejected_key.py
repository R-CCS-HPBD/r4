"""``r4 auth login`` with a key the gateway rejects fails (cycle-2 security lane, 2026-10-21).

Before, a key the gateway answered 401 to printed "✓ Credentials configured"
and exited 0, so scripts and the console treated a typo'd or revoked key as a
working login. The key is still saved (offline login is by design), but the
command says the gateway rejected it and exits 1. An unreachable gateway is
not a rejection: the login succeeds and says it is unverified.
"""

from __future__ import annotations

import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

KEY = "opaque-gateway-key-0123456789"
_ENV = ("R4_API_KEY", "R4_GATEWAY_URL", "R4_PROJECT_ID", "R4_PROFILE", "R4_SOURCE", "UMRS_CONFIG")


def _gateway(status: int):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 - http.server API
            code, body = (200, {"status": "ok"})
            if self.path.endswith("/usage/me"):
                down = {"detail": "Backend service temporarily unavailable"}
                answers = {200: {"user_id": "alice"}, 503: down}
                code, body = (status, answers.get(status, {}))
            payload = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.fixture
def xdg(tmp_path, monkeypatch):
    root = tmp_path / "xdg"
    (root / "r4").mkdir(parents=True)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(root))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.chdir(tmp_path)
    for name in _ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("R4_USE_UMRS_TRANSPORT", "0")
    import r4.auth
    import r4.config
    from r4._cli import login

    monkeypatch.setattr(r4.config, "_config", None)
    monkeypatch.setattr(r4.auth, "_auth_manager", None)
    for name in (
        "_sync_umrs_client_profile",
        "_ensure_umrs_user_config",
        "_try_zmq_session_bootstrap_with_profile",
        "_sync_projects_from_server",
    ):
        monkeypatch.setattr(login, name, lambda *a, **k: None)
    return root


def _login(monkeypatch, url: str) -> int:
    import argparse

    from r4._cli.auth import AuthCommand
    from r4._cli.login import LoginCommand

    parser = argparse.ArgumentParser(prog="r4")
    AuthCommand().register(parser.add_subparsers(dest="command"))
    monkeypatch.setattr("sys.stdin", io.StringIO(KEY))
    args = parser.parse_args(["auth", "login", "--api-key-stdin", "--gateway-url", url])
    return LoginCommand().handle(args)


def _saved() -> str | None:
    from r4.auth import APIKeyManager

    return APIKeyManager().get_api_key("default")


def test_a_rejected_key_is_saved_but_the_login_fails(xdg, monkeypatch, capsys):
    server = _gateway(401)
    try:
        rc = _login(monkeypatch, f"http://127.0.0.1:{server.server_address[1]}")
    finally:
        server.shutdown()
    out = capsys.readouterr()
    assert rc == 1
    assert "rejected" in out.err and "Credentials configured" not in out.out
    assert _saved() == KEY


def test_an_accepted_key_is_verified(xdg, monkeypatch, capsys):
    server = _gateway(200)
    try:
        rc = _login(monkeypatch, f"http://127.0.0.1:{server.server_address[1]}")
    finally:
        server.shutdown()
    out = capsys.readouterr().out
    assert rc == 0 and "Identity verified: alice" in out and "not verified" not in out


def test_an_unreachable_gateway_saves_an_unverified_login(xdg, monkeypatch, capsys):
    assert _login(monkeypatch, "http://127.0.0.1:9") == 0
    out = capsys.readouterr().out
    assert "Credentials configured" in out and "not verified" in out
    assert "could not be reached" in out
    assert _saved() == KEY


def test_a_gateway_that_answers_503_is_named_not_called_offline(xdg, monkeypatch, capsys):
    """Maintainer QA 2026-12-14: the gateway answered 503 and the login said
    "the gateway could not be asked (offline or no gateway URL)"."""
    server = _gateway(503)
    try:
        rc = _login(monkeypatch, f"http://127.0.0.1:{server.server_address[1]}")
    finally:
        server.shutdown()
    out = capsys.readouterr().out
    assert rc == 0 and _saved() == KEY
    assert "not verified: the gateway answered HTTP 503" in out
    assert "(Backend service temporarily unavailable)" in out
    assert "offline" not in out


def test_a_login_under_another_profile_says_the_active_one_did_not_move(capsys):
    from r4._cli.login import _print_other_profile_note

    _print_other_profile_note("default", "rccs-cloud")
    out = capsys.readouterr().out
    assert "Active profile: default (unchanged; this login is saved under 'rccs-cloud')" in out
    assert "export R4_PROFILE=rccs-cloud" in out


def test_a_missing_pyzmq_names_what_breaks_and_the_install_command():
    from r4._cli._helpers import zmq_skip_note

    note = zmq_skip_note(ModuleNotFoundError("No module named 'zmq'", name="zmq"))
    assert "pyzmq is not installed" in note and "pip install pyzmq" in note
    assert "umrs" in note
    assert zmq_skip_note(RuntimeError("boom")) == "ZMQ session bootstrap skipped: boom"


def test_nothing_typed_at_the_hidden_prompt_says_so(monkeypatch):
    import argparse
    import getpass
    import sys

    from r4._cli.source import _resolve_api_key_material

    monkeypatch.setattr(sys.stdin, "isatty", lambda: True, raising=False)
    monkeypatch.setattr(getpass, "getpass", lambda prompt="": "  ")
    key, _warning, error = _resolve_api_key_material(argparse.Namespace(api_key_stdin=True))
    assert key is None and "no API key was entered" in error and "stdin" not in error


@pytest.mark.parametrize(
    ("location", "address"),
    [
        ("https://gw.example/site/gw/usage/me", "https://gw.example/site"),
        ("https://gw.example:8443/site/gw/usage/me", "https://gw.example:8443/site"),
        ("https://other.example/site/gw/usage/me", None),
        ("http://gw.example/elsewhere", None),
        ("https://gw.example:bad/", None),
        (None, None),
    ],
)
def test_a_redirect_to_https_names_the_address_to_use(monkeypatch, location, address):
    """Before, the check only said "the gateway answered HTTP 301"."""
    from email.message import Message
    from urllib.error import HTTPError

    from r4._cli.login import _whoami

    def moved(request, timeout):
        headers = Message()
        if location:
            headers["Location"] = location
        raise HTTPError(request.full_url, 301, "Moved", headers, io.BytesIO(b""))

    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _url: "/gw")
    monkeypatch.setattr("r4._no_redirect.open_without_redirect", moved)
    verdict = _whoami("http://gw.example/site/", {"Authorization": f"Bearer {KEY}"})
    assert verdict.startswith("unverified: ") and "HTTP 301" in verdict and KEY not in verdict
    assert ("https" in verdict) is bool(address)
    assert not address or verdict.endswith(f"r4 auth login --gateway-url {address}`")
