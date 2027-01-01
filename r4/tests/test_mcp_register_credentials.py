"""Named credential files for ``r4 mcp register`` (D-21/SH-M2)."""

from __future__ import annotations

import io
import json
import sys
from types import SimpleNamespace

import pytest

from r4 import mcp as mcp_mod
from r4.cli import _build_parser


class _Harness:
    def __init__(self):
        self.registrations = []
        self.discoveries = []

    def discover(self, url, auth_config):
        self.discoveries.append((url, auth_config))
        return []

    def register(self, **kwargs):
        self.registrations.append(kwargs)
        return {"server_id": "srv-1"}


def _args(*entries, auth_token=None, as_json=False):
    argv = ["mcp", "register", "demo", "--url", "http://localhost:8765"]
    for entry in entries:
        argv.extend(["--credential-file", entry])
    if auth_token is not None:
        argv.extend(["--auth-token", auth_token])
    if as_json:
        argv.append("--json")
    return _build_parser().parse_args(argv)


def _run(monkeypatch, harness, args):
    from r4._cli.mcp import _cmd_mcp_register

    monkeypatch.setattr(mcp_mod, "discover_tools", harness.discover)
    client = SimpleNamespace(mcp=SimpleNamespace(register_server=harness.register))
    _cmd_mcp_register(args, client)


def _refusal(monkeypatch, capsys, harness, args, key):
    with pytest.raises(SystemExit) as raised:
        _run(monkeypatch, harness, args)
    assert raised.value.code != 0
    captured = capsys.readouterr()
    assert key in captured.err
    assert not harness.registrations
    assert not harness.discoveries
    return captured


def test_register_reads_named_credential_files(tmp_path, monkeypatch, capsys):
    api_key = tmp_path / "api-key"
    region = tmp_path / "region"
    api_key.write_bytes(b"s3cret-A\n")
    region.write_bytes(b"east")
    harness = _Harness()

    _run(
        monkeypatch,
        harness,
        _args(f"api_key_2={api_key}", f"region={region}"),
    )

    assert harness.registrations[0]["auth_config"] == {
        "api_key_2": "s3cret-A",
        "region": "east",
    }
    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert "Credential keys: api_key_2, region" in output
    assert "s3cret-A" not in output
    assert "east" not in output


def test_register_combines_auth_token_with_named_files(tmp_path, monkeypatch, capsys):
    api_key = tmp_path / "api-key"
    region = tmp_path / "region"
    api_key.write_text("s3cret-A\n", encoding="utf-8")
    region.write_text("east", encoding="utf-8")
    harness = _Harness()

    _run(
        monkeypatch,
        harness,
        _args(f"api_key_2={api_key}", f"region={region}", auth_token="t"),
    )

    assert harness.registrations[0]["auth_config"] == {
        "token": "t",
        "api_key_2": "s3cret-A",
        "region": "east",
    }
    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert "Credential keys:" in output
    assert "api_key_2" in output and "region" in output and "token" in output
    assert "s3cret-A" not in output and "east" not in output


def test_register_reads_token_from_piped_stdin(monkeypatch, capsys):
    monkeypatch.setattr(sys, "stdin", io.StringIO("tok\n"))
    harness = _Harness()

    _run(monkeypatch, harness, _args("token=-"))

    assert harness.registrations[0]["auth_config"] == {"token": "tok"}
    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert "Credential keys: token" in output
    assert "tok" not in output.replace("token", "")


def test_only_one_trailing_newline_is_removed(tmp_path, monkeypatch, capsys):
    credential = tmp_path / "credential"
    credential.write_bytes(b"keep\n\n")
    harness = _Harness()

    _run(monkeypatch, harness, _args(f"api_key_2={credential}"))

    assert harness.registrations[0]["auth_config"] == {"api_key_2": "keep\n"}
    captured = capsys.readouterr()
    assert "keep" not in captured.out + captured.err


def test_crlf_is_one_trailing_newline(tmp_path, monkeypatch):
    credential = tmp_path / "credential"
    credential.write_bytes(b"keep\r\n")
    harness = _Harness()

    _run(monkeypatch, harness, _args(f"api_key_2={credential}"))

    assert harness.registrations[0]["auth_config"] == {"api_key_2": "keep"}


@pytest.mark.parametrize("key", ["1abc", "a/b", "../x", "a b", "", "a" * 64])
def test_refuses_invalid_keys_before_reading_or_registering(key, tmp_path, monkeypatch, capsys):
    credential = tmp_path / "credential"
    credential.write_text("must-not-be-read", encoding="utf-8")
    harness = _Harness()

    captured = _refusal(
        monkeypatch,
        capsys,
        harness,
        _args(f"{key}={credential}"),
        key,
    )
    assert "must-not-be-read" not in captured.err


def test_refuses_entry_without_equals(monkeypatch, capsys):
    harness = _Harness()

    captured = _refusal(monkeypatch, capsys, harness, _args("api_key_2"), "api_key_2")
    assert "KEY=PATH" in captured.err


def test_refuses_duplicate_keys_before_reading(tmp_path, monkeypatch, capsys):
    first = tmp_path / "first"
    second = tmp_path / "second"
    first.write_text("first-secret", encoding="utf-8")
    second.write_text("second-secret", encoding="utf-8")
    harness = _Harness()

    captured = _refusal(
        monkeypatch,
        capsys,
        harness,
        _args(f"api_key_2={first}", f"api_key_2={second}"),
        "api_key_2",
    )
    assert "first-secret" not in captured.err
    assert "second-secret" not in captured.err


def test_refuses_token_supplied_by_both_options(tmp_path, monkeypatch, capsys):
    credential = tmp_path / "token"
    credential.write_text("file-token", encoding="utf-8")
    harness = _Harness()

    captured = _refusal(
        monkeypatch,
        capsys,
        harness,
        _args(f"token={credential}", auth_token="argument-token"),
        "token",
    )
    assert "file-token" not in captured.err
    assert "argument-token" not in captured.err


def test_refuses_more_than_one_stdin_key(monkeypatch, capsys):
    stdin = io.StringIO("stdin-secret")
    monkeypatch.setattr(sys, "stdin", stdin)
    harness = _Harness()

    captured = _refusal(monkeypatch, capsys, harness, _args("a=-", "b=-"), "b")
    assert "stdin-secret" not in captured.err
    assert stdin.tell() == 0


def _unusable_path(tmp_path, kind):
    path = tmp_path / kind
    if kind == "missing":
        return path
    if kind == "directory":
        path.mkdir()
        return path
    if kind == "symlink":
        target = tmp_path / "target"
        target.write_text("target-secret", encoding="utf-8")
        path.symlink_to(target)
        return path
    if kind == "empty":
        path.write_bytes(b"")
        return path
    if kind == "too_long":
        path.write_bytes(b"x" * 65537)
        return path
    if kind == "non_utf8":
        path.write_bytes(b"not-utf8-\xff")
        return path
    raise AssertionError(kind)


@pytest.mark.parametrize(
    "kind", ["missing", "directory", "symlink", "empty", "too_long", "non_utf8"]
)
def test_refuses_unusable_files_before_registering(kind, tmp_path, monkeypatch, capsys):
    path = _unusable_path(tmp_path, kind)
    harness = _Harness()

    captured = _refusal(
        monkeypatch,
        capsys,
        harness,
        _args(f"api_key_2={path}"),
        "api_key_2",
    )
    assert str(path) in captured.err
    assert "target-secret" not in captured.err
    assert "not-utf8-" not in captured.err


def test_refuses_terminal_stdin_with_pipe_hint(monkeypatch, capsys):
    class Terminal(io.StringIO):
        def isatty(self):
            return True

    monkeypatch.setattr(sys, "stdin", Terminal("terminal-secret"))
    harness = _Harness()

    captured = _refusal(monkeypatch, capsys, harness, _args("api_key_2=-"), "api_key_2")
    assert "pipe" in captured.err.lower()
    assert "terminal-secret" not in captured.err


def test_json_response_stays_json_and_key_names_go_to_stderr(tmp_path, monkeypatch, capsys):
    credential = tmp_path / "credential"
    credential.write_text("json-secret", encoding="utf-8")
    harness = _Harness()

    _run(monkeypatch, harness, _args(f"api_key_2={credential}", as_json=True))

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {"server_id": "srv-1"}
    assert "Credential keys: api_key_2" in captured.err
    assert "json-secret" not in captured.out + captured.err


def test_legacy_auth_token_output_is_unchanged(monkeypatch, capsys):
    harness = _Harness()

    _run(monkeypatch, harness, _args(auth_token="t"))

    assert harness.registrations[0]["auth_config"] == {"token": "t"}
    captured = capsys.readouterr()
    assert "Credential keys" not in captured.out + captured.err


def test_register_help_documents_credential_files_and_replacement(capsys):
    with pytest.raises(SystemExit) as raised:
        _build_parser().parse_args(["mcp", "register", "--help"])

    assert raised.value.code == 0
    help_text = " ".join(capsys.readouterr().out.split())
    assert "--credential-file" in help_text
    assert "replaces the server's whole credential set" in help_text
    assert "every key must be given each time" in help_text
