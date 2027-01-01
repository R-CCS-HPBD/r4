"""``r4 auth login --key`` and ``r4 auth key`` (ADR-137 D-11, ST-12).

The login service is the real ``umrs.issuer`` of the pinned umrs; the security
key and ``ssh-keygen`` are software (``fake_ssh_keygen``).
"""

from __future__ import annotations

import io
import json
import logging
import sys
from pathlib import Path

import fake_ssh_keygen as soft
import pytest
from login_service_fakes import free_port, open_institution, person_with_a_browser
from test_site_tokens import _grant, _read, _rows, _run, home  # noqa: F401 — a fixture

from r4 import security_key
from r4.auth import TokenStore
from r4.knowledge import COMPANION_SHELL_ENV


class _Terminal(io.StringIO):
    def isatty(self) -> bool:
        return True


@pytest.fixture(autouse=True)
def person(request, tmp_path, monkeypatch):
    """A person at a terminal, with a home and an ssh-keygen; its calls."""
    root = request.getfixturevalue("home")
    monkeypatch.setenv("HOME", str(root))
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setenv("SSH_AUTH_SOCK", "/an/agent")
    monkeypatch.setenv("SSH_ASKPASS", "/a/program")
    monkeypatch.setattr("sys.stdin", _Terminal("\n" * 9))
    calls = soft.install(tmp_path / "bin")
    monkeypatch.setenv("PATH", f"{calls.parent}:/usr/bin:/bin")
    return calls


@pytest.fixture
def institution(person, tmp_path, monkeypatch):
    port = free_port()
    monkeypatch.setenv("R4_OIDC_CALLBACK_PORT", str(port))
    methods = ("provider", "security_key")
    found, server = open_institution(tmp_path, real=True, methods=methods, port=port)
    found.issuer.second_factor = True
    monkeypatch.setattr("webbrowser.open", person_with_a_browser(found))
    yield found
    server.shutdown()
    server.server_close()


@pytest.fixture
def key(person):
    """The person's security key at the usual place; its fingerprint."""
    return soft.write_key(_usual())


def _usual() -> Path:
    return Path(security_key.DEFAULT_PATH).expanduser()


def _calls(person) -> list[dict]:
    return [json.loads(line) for line in person.read_text().splitlines()]


def _login(institution, *argv: str) -> int:
    return _run("login", "--gateway-url", institution.site("site-a"), *argv)


def _key(*argv: str) -> int:
    return _r4("auth", "key", *argv)


def _r4(*argv: str) -> int:
    """``r4 ...`` as the program runs it."""
    from r4.cli import main

    before, sys.argv = sys.argv, ["r4", *argv]
    try:
        return int(main() or 0)
    except SystemExit as done:
        return int(done.code or 0)
    finally:
        sys.argv = before


@pytest.fixture
def enrolled(institution, key):
    """The person logged in in the browser and added the key."""
    assert _login(institution) == 0
    assert _key("add") == 0
    institution.seen.clear()
    return key


# ── the login ────────────────────────────────────────────────────────────────


def _stored_fields() -> dict[str, set[str]]:
    stored = json.loads(TokenStore()._token_file.read_text())
    return {name: set(entry) for name, entry in stored.items()}


def test_a_login_with_the_key_is_stored_as_one_in_the_browser_is(
    institution, enrolled, monkeypatch, capsys
):
    before = _stored_fields()
    monkeypatch.setattr("webbrowser.open", lambda _url: pytest.fail("no browser"))
    assert _login(institution, "--key") == 0
    assert "Logged in as alice, for every site" in capsys.readouterr().out
    assert _stored_fields() == before
    assert {_read(site)["site"] for site in _rows()} == {"site-a", "site-b"}


def test_a_login_with_the_key_ends_the_one_it_replaces(institution, enrolled):
    first = _grant()
    assert _login(institution, "--key") == 0
    assert _grant() != first and _grant().url == first.url
    ended = [json.loads(r.body)["grant"] for r in institution.sent_to("/login/logout")]
    assert ended == [first.grant]


def test_the_signed_texts_and_the_namespace_are_those_of_umrs():
    issuer = pytest.importorskip("umrs.issuer.security_key")
    url, challenge = "https://login.example.org/umrs", "c" * 43
    assert security_key.NAMESPACE == issuer.NAMESPACE
    assert set(security_key.KEY_TYPES) == set(issuer._KEY_TYPES)
    assert security_key.login_text(url, challenge) == issuer.login_text(url, challenge)
    texts = [m.enrolment_text(url, "alice", challenge) for m in (security_key, issuer)]
    assert texts[0] == texts[1]


def test_what_is_signed_names_the_address_that_r4_knows(institution, enrolled, person):
    assert _login(institution, "--key") == 0
    adding, login = _calls(person)
    address = f"issuer: {institution.url}/login\n"
    assert adding["text"].startswith(
        f"UMRS security key enrolment\n{address}account: alice\nchallenge: "
    )
    assert login["text"].startswith(f"UMRS login\n{address}challenge: ")


@pytest.mark.parametrize("route", ["key-start", "key-add-start"])
def test_a_challenge_with_an_address_of_its_own_is_not_signed(
    institution, enrolled, person, capsys, route
):
    person.write_text("")
    said = {"challenge": f"{'c' * 43}\nissuer: x", "username": "alice", "issuer": "https://x"}
    institution.instead[f"/login/{route}"] = (200, {}, said)
    done = _login(institution, "--key") if route == "key-start" else _key("add")
    assert done == 1 and not _calls(person)
    assert "no challenge to sign" in capsys.readouterr().err


def test_the_enrolment_of_another_account_is_not_signed(institution, enrolled, person, capsys):
    person.write_text("")
    said = {"challenge": "c" * 43, "username": "mallory"}
    institution.instead["/login/key-add-start"] = (200, {}, said)
    assert _key("add") == 1 and not _calls(person)
    assert "named another account" in capsys.readouterr().err


@pytest.mark.parametrize("act", ["login", "add"])
def test_a_service_of_another_name_gets_no_signature(institution, enrolled, person, capsys, act):
    person.write_text("")
    info = {"issuer": "https://elsewhere.example/umrs", "login_methods": ["security_key"]}
    institution.instead["/login/info"] = (200, {}, info)
    assert (_login(institution, "--key") if act == "login" else _key("add")) == 1
    assert not _calls(person) and not institution.sent_to("/login/key-")
    assert "goes by another name" in capsys.readouterr().err


def test_a_service_that_takes_no_keys(institution, key, person, capsys):
    info = {"issuer": f"{institution.url}/login", "login_methods": ["provider"]}
    institution.instead["/login/info"] = (200, {}, info)
    assert _login(institution, "--key") == 1
    err = capsys.readouterr().err
    assert "does not accept security keys" in err and "Log in without --key" in err
    assert not _calls(person) and not TokenStore().grants()


def test_a_service_that_takes_keys_only_says_so(institution, capsys):
    info = {"issuer": f"{institution.url}/login", "login_methods": ["security_key"]}
    institution.instead["/login/info"] = (200, {}, info)
    assert _login(institution) == 1
    named = f"r4 auth login --gateway-url {institution.site('site-a')} --key"
    assert named in capsys.readouterr().err


def test_a_gateway_without_a_login_service(institution, key, person, capsys):
    institution.names = None
    assert _login(institution, "--key") == 1
    printed = capsys.readouterr()
    assert "names no login service" in printed.err and "Auth method" not in printed.out
    assert not _calls(person) and not TokenStore().list_profiles()


def test_a_key_that_was_not_added(institution, key, capsys):
    assert _login(institution, "--key") == 1
    err = capsys.readouterr().err
    assert "not enrolled" in err and "r4 auth key add" in err
    assert not TokenStore().grants() and not _rows()


@pytest.mark.parametrize("argv", [("auth", "login"), ("login",)], ids=" ".join)
def test_a_pasted_key_is_not_lost_beside_the_option(home, monkeypatch, argv):  # noqa: F811
    """Through the program's own parser. It fails when the option ``--key`` and the
    credential that a login found have one name in ``args`` again."""
    from r4._cli import login

    checked = []
    monkeypatch.setattr(login, "_whoami", lambda _url, header: checked.append(header) or "offline")
    monkeypatch.setattr("sys.stdin", io.StringIO("PASTED-KEY"))
    monkeypatch.setenv("R4_API_KEY", "ENVIRONMENT-KEY")
    url = "http://127.0.0.1:1/site-a"
    assert _r4(*argv, "--api-key-stdin", "--gateway-url", url) == 0
    assert checked == [{"Authorization": "Bearer PASTED-KEY"}]


def test_the_next_command_names_a_key_file_of_ones_own(institution, tmp_path, capsys):
    path = tmp_path / "my key"
    soft.write_key(path)
    assert _login(institution, "--key", str(path)) == 1
    assert f"r4 auth key add '{path}'." in capsys.readouterr().err
    assert _login(institution) == 0
    assert _key("add", str(path)) == 0
    assert f": r4 auth login --key '{path}'\n" in capsys.readouterr().out


def test_the_next_command_names_no_usual_key_file(institution, key, capsys):
    assert _login(institution, "--key", str(_usual())) == 1
    assert "r4 auth key add." in capsys.readouterr().err
    assert _login(institution) == 0
    assert _key("add") == 0
    assert ": r4 auth login --key\n" in capsys.readouterr().out


# ── who may, and with what ───────────────────────────────────────────────────

_ACTS = {
    "login": lambda: _run("login", "--key", "--gateway-url", "https://hpc.invalid/site-a"),
    "add": lambda: _key("add"),
    "remove": lambda: _key("remove", "SHA256:" + "A" * 43),
}


@pytest.fixture
def nothing_happens(person, monkeypatch):
    """No question, no request and no ssh-keygen."""
    monkeypatch.setattr("builtins.input", lambda *_a: pytest.fail("asked"))
    monkeypatch.setattr("r4.login_service._send", lambda *_a: pytest.fail("sent"))
    yield
    assert not _calls(person)


@pytest.mark.parametrize("act", _ACTS)
def test_the_assistant_cannot_use_the_key(key, nothing_happens, monkeypatch, capsys, act):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    assert _ACTS[act]() == 1
    assert "person's act" in capsys.readouterr().err


@pytest.mark.parametrize("act", _ACTS)
def test_a_script_cannot_use_the_key(key, nothing_happens, monkeypatch, capsys, act):
    monkeypatch.setattr("sys.stdin", io.StringIO("\n" * 9))
    assert _ACTS[act]() == 1
    assert "needs a terminal" in capsys.readouterr().err


def test_the_key_itself_refuses_the_assistant(key, nothing_happens, monkeypatch):
    found = security_key.find("")
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    with pytest.raises(security_key.SecurityKeyError, match="person's act"):
        found.sign(b"text")


@pytest.mark.parametrize("act", ["login", "add"])
@pytest.mark.parametrize("content", ["plain", "pem", "none", "text"])
def test_another_kind_of_key_is_refused_before_the_network(nothing_happens, capsys, act, content):
    if content == "plain":
        soft.write_key(_usual(), "ssh-ed25519")
    elif content != "none":
        _usual().parent.mkdir()
        pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----\n"
        _usual().write_text(pem if content == "pem" else "é not base64")
    assert _ACTS[act]() == 1
    err = capsys.readouterr().err
    assert ("No readable key file" if content == "none" else "not a FIDO2 security key") in err
    assert "ssh-keygen -t ed25519-sk -O verify-required" in err


def test_the_public_half_is_named_as_such(nothing_happens, capsys):
    soft.write_key(_usual())
    public = _usual().with_suffix(".pub")
    public.write_text("sk-ssh-ed25519@openssh.com AAAA me\n")
    assert _run("login", "--key", str(public), "--gateway-url", "https://hpc.invalid/a") == 1
    err = capsys.readouterr().err
    assert "public half: give the key file without .pub" in err
    assert str(public) not in err and "ssh-keygen" not in err


def test_both_kinds_of_security_key_are_taken(person):
    for kind in (soft.SK_ED25519, soft.SK_ECDSA):
        made = soft.write_key(_usual(), kind)
        assert security_key.find(str(_usual())).fingerprint == made


@pytest.mark.parametrize("word", ["TOKEN-LIKE-WORD", "~TOKEN-LIKE-WORD/k"])
def test_a_token_typed_as_the_path_is_not_repeated(nothing_happens, capsys, word):
    assert _run("login", "--key", word, "--gateway-url", "https://hpc.invalid/a") == 1
    printed = capsys.readouterr()
    assert "TOKEN-LIKE-WORD" not in printed.out + printed.err


@pytest.mark.parametrize("known_by", ["file", "record"])
def test_the_key_that_signs_jobs_is_refused(nothing_happens, home, capsys, known_by):  # noqa: F811
    from r4 import hpc_signing

    fingerprint = soft.write_key(_usual())
    if known_by == "record":
        hpc_signing.update_site_record("site-a", fingerprint=fingerprint)
    else:
        job_key = hpc_signing.key_path("sk", "site-a")
        job_key.parent.mkdir(parents=True)
        job_key.write_text(_usual().read_text())
    for act in ("login", "add"):
        assert _ACTS[act]() == 1
        assert "signs your jobs" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("version", "said"),
    [("OpenSSH_8.3p1", "this one is 8.3"), ("LibreSSL", "unknown version"), (None, "not found")],
)
def test_ssh_keygen_is_missing_or_too_old(key, nothing_happens, monkeypatch, capsys, version, said):
    if version is None:
        monkeypatch.setattr("r4.hpc_signing.shutil.which", lambda _name: None)
        monkeypatch.setattr("r4.hpc_signing.os.access", lambda *_a: False)
    else:
        ssh = Path(security_key.hpc_signing.ssh_client())
        ssh.write_text(f"#!/bin/sh\necho {version} >&2\n")
    assert _ACTS["login"]() == 1
    err = capsys.readouterr().err
    assert said in err and "OpenSSH 8.4 or newer" in err


@pytest.mark.parametrize(
    "other", [("--oidc",), ("--api-key-stdin",), ("--oidc-issuer", "https://i")]
)
def test_the_key_is_a_way_of_its_own(key, nothing_happens, capsys, other):
    assert _run("login", "--key", *other, "--gateway-url", "https://hpc.invalid/site-a") == 1
    assert "give no other one" in capsys.readouterr().err


# ── ssh-keygen ───────────────────────────────────────────────────────────────


def test_ssh_keygen_asks_the_person_and_no_agent(institution, enrolled, person, capfd):
    capfd.readouterr()
    assert _login(institution, "--key") == 0
    assert soft.PIN_PROMPT in capfd.readouterr().err
    call = _calls(person)[-1]
    assert call["argv"][:-1] == ["-Y", "sign", "-f", str(_usual()), "-n", "umrs-login-v1"]
    assert call["agent"] == {"SSH_AUTH_SOCK": ""}


def test_a_key_that_is_away(institution, enrolled, monkeypatch, capsys):
    before = _grant()
    monkeypatch.setenv("FAKE_KEY_IS_AWAY", "1")
    assert _login(institution, "--key") == 1
    err = capsys.readouterr().err
    assert "signed nothing" in err and f"--key {_usual()}" in err
    assert not institution.sent_to("/login/key-complete")
    assert _grant() == before


def test_nothing_secret_is_shown_or_given_to_a_program(
    institution, enrolled, person, capfd, caplog, monkeypatch
):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr("sys.stdin", _Terminal("\n" * 9))
    assert _login(institution, "--key") == 0 and _key("list") == 0
    shown = "".join(capfd.readouterr()) + caplog.text
    shown += "".join(" ".join(call["argv"]) for call in _calls(person))
    (sent,) = institution.sent_to("/login/key-complete")
    for secret in (_grant().grant, *json.loads(sent.body).values()):
        assert secret not in shown


# ── the keys of an account ───────────────────────────────────────────────────


def test_the_keys_are_listed(institution, enrolled, capsys):
    capsys.readouterr()
    assert _key("list") == 0
    out = capsys.readouterr().out
    assert enrolled in out and "by person" in out and "last used never" in out


def test_a_removed_key_opens_nothing(institution, enrolled, capsys):
    assert _login(institution, "--key") == 0
    assert _key("remove", enrolled) == 0
    out = capsys.readouterr().out
    assert "can no longer log in" in out and "ended 1 login(s)" in out
    assert _login(institution, "--key") == 1
    assert "not enrolled" in capsys.readouterr().err


def _lose_answers(monkeypatch, lost_route: str, code: str) -> None:
    """The service does what ``lost_route`` asks, and its answer does not arrive."""
    from r4 import login_service

    call = login_service._call

    def answer_lost(url, route, fields=None):
        answer = call(url, route, fields)
        if route == lost_route:
            raise login_service.LoginRefused(code, "The login service did not answer")
        return answer

    monkeypatch.setattr(login_service, "_call", answer_lost)


@pytest.mark.parametrize("act", ["add", "remove"])
@pytest.mark.parametrize("lost", ["login.unreachable", "login.bad_answer"])
def test_a_lost_answer_is_not_told_as_no_change(institution, key, monkeypatch, capsys, act, lost):
    removed = {"add": (), "remove": (key,)}[act]
    steps = [_login(institution), *(_key("add") for _ in removed)]
    assert not any(steps)
    _lose_answers(monkeypatch, f"key-{act}", lost)
    capsys.readouterr()
    assert _key(act, *removed) == 1
    err = capsys.readouterr().err
    assert "not known whether this was done. Look with: r4 auth key list" in err
    assert "Nothing was changed" not in err
    assert _key("list") == 0
    assert (key in capsys.readouterr().out) is (act == "add")


def test_no_answer_before_the_change_is_told_as_no_change(institution, enrolled, capsys):
    institution.instead["/login/key-add-start"] = (502, {}, {})
    assert _key("add") == 1
    assert "Nothing was changed" in capsys.readouterr().err


def test_the_assistant_may_read_the_list(institution, enrolled, monkeypatch):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    assert _key("list") == 0


def test_a_login_without_a_second_factor_adds_no_key(institution, key, person, capsys):
    institution.issuer.second_factor = False
    assert _login(institution) == 0
    assert _key("add") == 1
    err = capsys.readouterr().err
    assert "second factor" in err and "r4 auth login --gateway-url" in err
    assert not _calls(person)


def test_an_old_login_adds_and_removes_no_key(institution, enrolled, capsys):
    institution.clock.ahead = 16 * 60
    for act in (("add",), ("remove", enrolled)):
        assert _key(*act) == 1
        assert "Log in again" in capsys.readouterr().err


def test_a_key_is_added_once(institution, enrolled, capsys):
    assert _key("add") == 1
    assert "enrolled already" in capsys.readouterr().err


def test_without_a_login_there_are_no_keys(key, nothing_happens, capsys):
    for act in (("add",), ("list",), ("remove", key)):
        assert _key(*act) == 1
        assert "Log in first: r4 auth login" in capsys.readouterr().err


def test_a_word_that_is_no_fingerprint_is_not_sent(institution, enrolled, capsys):
    assert _key("remove", "all") == 1
    assert "no fingerprint" in capsys.readouterr().err
    assert not institution.sent_to("/login/key-remove")


# ── the permission ladder ────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("command", "fenced"),
    [
        ("r4 auth login --key", True),
        ("r4 login --gateway-url https://h/s '--key' ~/k", True),
        ("r4 --source a auth login --ke", True),
        ("r4 auth key add", True),
        ("r4 auth key $X", True),
        ("r4 auth key remove SHA256:x", True),
        ("r4 auth key list", False),
        ("r4 auth login --oidc", False),
    ],
)
def test_the_assistant_never_runs_it_unasked(command, fenced):
    from r4.companion import permissions

    flat = permissions._FLATTEN_RE.sub("", command)
    found = any(p.search(flat) for p in permissions._SHELL_NEVER_AUTO_FLAT_PATTERNS)
    assert found is fenced
