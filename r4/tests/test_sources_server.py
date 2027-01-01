"""ADR-131 S-6: the server-lane verbs of ``r4 sources``, over a mocked edge."""

from __future__ import annotations

import io
import json
from argparse import ArgumentParser
from collections.abc import Callable
from typing import Any

import httpx
import pytest

from r4._cli import sources_server
from r4._cli.sources_pull import SourcesPullCommand
from r4.client import Client
from r4.config import Config

SOURCE_ID = "src-0123456789abcdef"
URL = "https://files.site-a.example/dav"
SECRET = "test-only-source-secret"
NO_WORKER = "server lane not available: no transfer worker answers"
ROW = {
    "id": SOURCE_ID,
    "name": "camera",
    "kind": "webdav",
    "scope": "user",
    "lane": "server",
    "base_url": URL,
    "root_path": "/runs",
    "has_credential": True,
}
Answer = tuple[int, Any]


class _Edge:
    """Answers by method and path; a list answers one call at a time."""

    def __init__(self) -> None:
        self.answers: dict[tuple[str, str], Answer | list[Answer]] = {
            ("GET", "/gw/sources"): (200, {"sources": [ROW]}),
            ("GET", f"/gw/sources/{SOURCE_ID}"): (200, {"status": "ok", "source": dict(ROW)}),
        }
        self.calls: list[tuple[str, str, dict[str, str], Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        key = (request.method, request.url.path)
        self.calls.append((*key, dict(request.url.params), body))
        answer = self.answers.get(key, (404, {"message": "not found"}))
        if isinstance(answer, list):
            answer = answer.pop(0) if len(answer) > 1 else answer[0]
        status, payload = answer
        headers = {}
        if status >= 400 and "error_id" in payload:
            headers["x-platform-error-code"] = payload["error_id"]
        return httpx.Response(status, json=payload, headers=headers)

    def sent(self, method: str) -> list[tuple[str, Any]]:
        return [(path, body) for verb, path, _params, body in self.calls if verb == method]


@pytest.fixture
def edge(monkeypatch: pytest.MonkeyPatch) -> _Edge:
    recorder = _Edge()
    real = httpx.Client

    def mocked(*args: Any, **kwargs: Any) -> httpx.Client:
        kwargs["transport"] = httpx.MockTransport(recorder)
        return real(*args, **kwargs)

    monkeypatch.setattr(httpx, "Client", mocked)
    config = Config(gateway_url="http://localhost:8000", api_key="test-key", project_id="p1")

    def client() -> Client:
        built = Client(config=config)
        built._is_umrs_direct = False
        return built

    monkeypatch.setattr("r4.client.Client", client)
    return recorder


def _run(*argv: str) -> int:
    command = SourcesPullCommand()
    parser = ArgumentParser()
    command.register(parser.add_subparsers(dest="command"))
    return command.handle(parser.parse_args(["sources", *argv]))


def _refusal(code: str, message: str, **details: Any) -> dict[str, Any]:
    return {"error_id": code, "message": message, "details": details}


class _Terminal(io.StringIO):
    def isatty(self) -> bool:
        return True


# -- add and its credential --------------------------------------------------------


def _ways_to_give_the_secret(tmp_path: Any) -> dict[str, tuple[list[str], io.StringIO]]:
    named = tmp_path / "secret"
    named.write_text(SECRET + "\n", encoding="utf-8")
    return {
        "prompt": ([], _Terminal()),
        "stdin": (["--credential-stdin"], io.StringIO(SECRET + "\n")),
        "file": (["--credential-file", str(named)], io.StringIO()),
    }


@pytest.mark.parametrize("way", ["prompt", "stdin", "file"])
def test_add_sends_the_password_once_and_never_shows_it(edge, monkeypatch, tmp_path, capsys, way):
    edge.answers["POST", "/gw/sources"] = (201, {"source": ROW})
    flags, stdin = _ways_to_give_the_secret(tmp_path)[way]
    monkeypatch.setattr("sys.stdin", stdin)
    monkeypatch.setattr("getpass.getpass", lambda _prompt: SECRET)

    assert _run("add", "camera", URL, "--root", "/runs", "--username", "ana", *flags) == 0

    assert edge.sent("POST") == [
        (
            "/gw/sources",
            {
                "name": "camera",
                "kind": "webdav",
                "base_url": URL,
                "root_path": "/runs",
                "lane": "server",
                "credential": {"password": SECRET, "username": "ana"},
            },
        )
    ]
    shown = capsys.readouterr()
    assert SOURCE_ID in shown.out
    assert SECRET not in shown.out + shown.err


def test_no_flag_takes_a_credential_value(capsys):
    for flag in ("--password", "--token", "--credential"):
        with pytest.raises(SystemExit):
            _run("add", "camera", URL, flag, SECRET)
    capsys.readouterr()


def test_without_a_terminal_the_prompt_is_refused_not_echoed(edge, monkeypatch, capsys):
    monkeypatch.setattr("sys.stdin", io.StringIO(SECRET))
    assert _run("add", "camera", URL, "--username", "ana") == 1
    assert "--credential-stdin" in capsys.readouterr().err
    assert edge.calls == []


def test_a_credential_never_leaves_over_plain_http(edge, monkeypatch, capsys):
    config = Config(gateway_url="http://gateway.site-a.example", api_key="k", project_id="p1")
    monkeypatch.setattr("r4.client.Client", lambda: Client(config=config))
    monkeypatch.setattr("sys.stdin", io.StringIO(SECRET))
    assert _run("add", "camera", URL, "--auth", "token", "--credential-stdin") == 1
    assert "plain http" in capsys.readouterr().err
    assert edge.calls == []


@pytest.mark.parametrize(
    "argv",
    [
        ["add", "camera", "https://ana:pw@files.site-a.example/dav"],
        ["add", "camera", URL, "--credential-stdin"],
        ["add", "camera", URL, "--auth", "password"],
        ["add", "camera", URL, "--username", "ana", "--lane", "client"],
    ],
    ids=["url-with-password", "secret-of-no-kind", "no-username", "client-lane"],
)
def test_add_refuses_before_sending(edge, capsys, argv):
    assert _run(*argv) == 1
    assert "pw@" not in capsys.readouterr().err
    assert edge.calls == []


def test_a_refused_add_names_the_fields_and_redacts_the_secret(edge, monkeypatch, capsys):
    problems = [{"loc": ["body", "name"], "type": "string_pattern_mismatch", "msg": "bad name"}]
    edge.answers["POST", "/gw/sources"] = (
        400,
        _refusal("sources.bad_request", f"invalid source {SECRET}", problems=problems),
    )
    monkeypatch.setattr("sys.stdin", io.StringIO(SECRET))
    assert _run("add", "camera", URL, "--auth", "token", "--credential-stdin") == 1
    err = capsys.readouterr().err
    assert "body.name: bad name" in err and "sources.bad_request" in err
    assert SECRET not in err and "r4 sources pull" not in err


def test_a_client_lane_source_names_pull(edge, capsys):
    edge.answers["POST", "/gw/sources"] = (201, {"source": {**ROW, "lane": "client"}})
    assert _run("add", "camera", URL) == 0
    assert f"r4 sources pull {URL} /runs --source-id {SOURCE_ID}" in capsys.readouterr().out


# -- ls, show, tree, rm ------------------------------------------------------------


def test_ls_and_tree_print_no_terminal_escapes(edge, capsys):
    entry = {"path": "day\x1b[2J1", "is_dir": True, "size": None}
    edge.answers["GET", f"/gw/sources/{SOURCE_ID}/tree"] = (200, {"entries": [entry]})
    assert _run("ls") == 0
    assert _run("tree", "camera", "sub dir") == 0
    out = capsys.readouterr().out
    assert "camera" in out and "credential stored" in out
    assert "dir\t\tday" in out and "\x1b" not in out
    assert edge.calls[-1][2] == {"path": "sub dir"}


def test_sources_show_displays_server_record_without_credentials(edge, capsys):
    detail = f"/gw/sources/{SOURCE_ID}"
    assert _run("show", SOURCE_ID) == 0
    shown = capsys.readouterr()
    assert all(
        field in shown.out
        for field in (SOURCE_ID, "camera", "server", "user", "/runs", "credential stored")
    )
    assert SECRET not in shown.out + shown.err

    assert _run("show", SOURCE_ID, "--json") == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload == ROW
    assert SECRET not in json.dumps(payload)
    assert edge.calls == [("GET", detail, {}, None), ("GET", detail, {}, None)]


def test_sources_show_missing_source_uses_existing_error_path(edge, capsys):
    detail = f"/gw/sources/{SOURCE_ID}"
    edge.answers["GET", detail] = (
        404,
        _refusal("sources.not_found", f"source {SOURCE_ID} not found"),
    )
    assert _run("show", SOURCE_ID) == 1
    shown = capsys.readouterr()
    assert f"source {SOURCE_ID} not found" in shown.err
    assert "sources.not_found" in shown.err
    assert shown.out == ""
    assert [call[:2] for call in edge.calls] == [("GET", detail)]


def test_a_shared_name_asks_for_the_id(edge, capsys):
    other = {**ROW, "id": "src-fedcba9876543210", "scope": "project"}
    edge.answers["GET", "/gw/sources"] = (200, {"sources": [ROW, other]})
    assert _run("tree", "camera") == 1
    err = capsys.readouterr().err
    assert SOURCE_ID in err and other["id"] in err


@pytest.mark.parametrize(("reply", "deleted"), [("n", 0), ("y", 1)])
def test_rm_asks_first(edge, monkeypatch, reply, deleted):
    edge.answers["DELETE", f"/gw/sources/{SOURCE_ID}"] = (200, {"tombstoned": True})
    monkeypatch.setattr("sys.stdin", _Terminal())
    monkeypatch.setattr("builtins.input", lambda _prompt: reply)
    assert _run("rm", "camera") == 1 - deleted
    assert len(edge.sent("DELETE")) == deleted


# -- the server lane is not there ----------------------------------------------------


@pytest.mark.parametrize("code", sorted(sources_server.CLIENT_LANE_CODES))
@pytest.mark.parametrize("verb", ["tree", "import"])
def test_a_missing_server_lane_shows_its_message_and_names_pull(edge, capsys, verb, code):
    method, rest = {
        "tree": ("GET", ["camera"]),
        "import": ("POST", ["camera", "a.mp4", "--bucket", "b1"]),
    }[verb]
    refusal = (503, _refusal(code, NO_WORKER))
    edge.answers[method, f"/gw/sources/{SOURCE_ID}/{verb}"] = refusal
    assert _run(verb, *rest) == 1
    err = capsys.readouterr().err
    assert NO_WORKER in err and code in err
    assert f"r4 sources pull {URL} /runs --source-id {SOURCE_ID}" in err


def test_other_refusals_do_not_name_pull(edge, capsys):
    edge.answers["GET", f"/gw/sources/{SOURCE_ID}/tree"] = (
        502,
        _refusal("sources.remote_failed", "the source refused the credential"),
    )
    assert _run("tree", SOURCE_ID) == 1  # an id is looked up, not listed
    err = capsys.readouterr().err
    assert "r4 sources pull" not in err


# -- import and follow -----------------------------------------------------------------


def _queue(edge: _Edge) -> None:
    edge.answers["POST", f"/gw/sources/{SOURCE_ID}/import"] = (202, {"job_id": "p", "files": 2})


def test_import_prints_the_job(edge, monkeypatch, capsys):
    monkeypatch.setenv("R4_SOURCES_BUCKET", "my-bucket")
    _queue(edge)
    assert _run("import", "camera", "a.mp4", "b.mp4", "--batch", "day-1") == 0
    assert "job: p" in capsys.readouterr().out
    assert edge.sent("POST")[0][1] == {
        "paths": ["a.mp4", "b.mp4"],
        "bucket": "my-bucket",
        "prefix": "",
        "batch_id": "day-1",
    }


def test_import_needs_a_bucket_of_the_caller(edge, monkeypatch, capsys):
    monkeypatch.delenv("R4_SOURCES_BUCKET", raising=False)
    assert _run("import", "camera", "a.mp4") == 1
    assert "--bucket" in capsys.readouterr().err
    assert edge.calls == []


def _child(name: str, status: str) -> dict[str, Any]:
    return {"job_id": name, "status": status, "spec": {"path": f"{name}.mp4"}}


def _parent(status: str) -> Answer:
    return (200, {"job_id": "p", "status": status, "fan_out_child_job_ids": ["a", "b"]})


@pytest.fixture
def ticks(monkeypatch: pytest.MonkeyPatch) -> list[set[str]]:
    """No test waits: each wait of the watching helper returns at once."""
    waited: list[set[str]] = []

    def wait_any(_self: Any, handles: set[str], _timeout: float) -> list[dict[str, Any]]:
        waited.append(handles)
        assert len(waited) < 5, "the follow loop did not end"
        return []

    monkeypatch.setattr("r4.companion.job_watch.JobWatch.wait_any", wait_any)
    return waited


Pages = list[Answer]


def _pages(*states: tuple[str, str]) -> Pages:
    return [(200, {"jobs": [_child("a", a), _child("b", b)]}) for a, b in states]


@pytest.mark.parametrize(
    ("parent", "pages", "code", "waits"),
    [
        ("all_complete", _pages(("running", "completed"), ("completed", "completed")), 0, 1),
        # The parent fails at its first failed file; the other still runs.
        ("failed", _pages(("failed", "running"), ("failed", "completed")), 1, 1),
        # The files decide, whatever the parent still reads.
        ("running", _pages(("cancelled", "completed")), 1, 0),
    ],
    ids=["lands", "one-fails", "one-cancelled"],
)
def test_follow_waits_for_every_file(edge, ticks, capsys, parent, pages, code, waits):
    _queue(edge)
    edge.answers["GET", "/gw/jobs/p"] = _parent(parent)
    edge.answers["GET", "/gw/jobs"] = pages
    edge.answers["GET", "/gw/jobs/a"] = (
        200,
        {**_child("a", "failed"), "attempts": [{"attempt_id": "1", "exit_reason": "HTTP 403"}]},
    )
    assert _run("import", "camera", "a.mp4", "b.mp4", "--bucket", "b1", "--follow") == code
    assert ticks == [{"p"}] * waits
    err = capsys.readouterr().err
    assert ("a.mp4\ta\tHTTP 403" in err) == bool(code)


BUSY: Answer = (502, {"message": "bad gateway"})


def _follow(edge: _Edge, parent: Answer | Pages, children: Answer | Pages) -> int:
    _queue(edge)
    edge.answers["GET", "/gw/jobs/p"] = parent
    edge.answers["GET", "/gw/jobs"] = children
    return _run("import", "camera", "a.mp4", "b.mp4", "--bucket", "b1", "--follow")


def test_follow_outlasts_a_failed_read(edge, ticks, monkeypatch, capsys):
    """Failures count only while consecutive: two here, with one allowed in a row."""
    monkeypatch.setattr(sources_server, "_MAX_READ_FAILURES", 1, raising=False)
    parent = _parent("running")
    (running,), (landed,) = _pages(("running", "running")), _pages(("completed", "completed"))
    assert _follow(edge, [BUSY, parent], [running, BUSY, landed]) == 0
    err = capsys.readouterr().err
    assert "Error:" not in err and "2 file(s): 2 completed" in err


def test_follow_that_cannot_read_says_the_import_goes_on(edge, ticks, monkeypatch, capsys):
    monkeypatch.setattr(sources_server, "_MAX_READ_FAILURES", 2, raising=False)
    assert _follow(edge, BUSY, []) == 1
    assert len(ticks) == 2
    err = capsys.readouterr().err
    assert "goes on as p" in err and "result is unknown" in err


@pytest.mark.parametrize(("parent", "code"), [("failed", 1), ("cancelled", 1), ("all_complete", 0)])
def test_follow_names_a_file_the_job_list_lacks(edge, ticks, capsys, parent, code):
    listed: Answer = (200, {"jobs": [_child("a", "completed")]})
    assert _follow(edge, _parent(parent), listed) == code
    assert ("unknown\t\tb\t" in capsys.readouterr().err) == bool(code)


def test_follow_that_is_interrupted_is_no_success(edge, monkeypatch, capsys):
    def interrupt(*_args: Any) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr("r4.companion.job_watch.JobWatch.wait_any", interrupt)
    assert _follow(edge, _parent("running"), _pages(("running", "running"))) == 130
    assert "goes on as p" in capsys.readouterr().err


def test_job_list_can_name_the_import_jobs():
    from r4._cli.job import JobCommand

    parser = ArgumentParser()
    register: Callable[..., Any] = JobCommand().register
    register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["job", "list", "--type", "source_import"])
    assert "source_import" in vars(args).values()
