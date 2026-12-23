"""Read-only CLI access to the Publication stored on a research-loop round."""

from __future__ import annotations

import json
from argparse import Namespace
from copy import deepcopy
from types import SimpleNamespace

import pytest

from r4._cli import project_knowledge

LOOP_ID = "loop-publication"


class _FakeRuntime:
    """A read-only runtime whose iteration limit behaves like the real ones."""

    def __init__(self, iterations):
        self._iterations = iterations
        self.calls = []

    def list_iterations(self, loop_id, limit=50):
        self.calls.append((loop_id, limit))
        return self._iterations[-limit:]


def _iteration(number, publication=None):
    summary = {} if publication is None else {"publication": publication}
    return SimpleNamespace(iteration_number=number, summary=summary)


def _publication(**overrides):
    record = {
        "id": "pub-round-2",
        "project_id": "project-1",
        "title": "A stored research round",
        "status": "draft",
        "content_uri": "r4-publication://pub-round-2",
        "body_md": "# A stored research round\n\nStored Markdown body.\n",
        "claims": [{"id": "claim-1", "evidence": [{"id": "evidence-1"}]}],
        "provenance": {"nodes": [{"id": "node-1"}]},
        "extra_record_field": {"preserved": [1, 2, 3]},
    }
    record.update(overrides)
    return record


def _invoke(monkeypatch, runtime, iteration=2, as_json=False):
    monkeypatch.setattr(
        project_knowledge,
        "_resolve_loop_runtime",
        lambda args: runtime,
    )
    args = Namespace(
        loop_action="publication",
        target=LOOP_ID,
        iteration=iteration,
        json=as_json,
    )
    project_knowledge.project_loop(args, object())


def test_publication_json_returns_the_stored_round_record(monkeypatch, capsys):
    publication = _publication()
    original = deepcopy(publication)
    runtime = _FakeRuntime(
        [
            _iteration(1, _publication(id="pub-round-1", title="Wrong round")),
            _iteration(2, publication),
        ]
    )

    _invoke(monkeypatch, runtime, iteration=2, as_json=True)

    assert json.loads(capsys.readouterr().out) == original
    assert publication == original
    assert runtime.calls[0][0] == LOOP_ID


def test_publication_human_output_includes_metadata_and_stored_markdown(monkeypatch, capsys):
    publication = _publication()
    runtime = _FakeRuntime([_iteration(2, publication)])

    _invoke(monkeypatch, runtime)

    output = capsys.readouterr().out
    for value in (
        publication["id"],
        publication["title"],
        publication["status"],
        publication["content_uri"],
        publication["body_md"],
    ):
        assert value in output


def test_publication_human_output_renders_the_production_round_record(monkeypatch, capsys):
    publication = _publication(
        abstract="The stored abstract.",
        claims=[],
        provenance={"nodes": []},
    )
    del publication["body_md"]
    runtime = _FakeRuntime([_iteration(2, publication)])

    _invoke(monkeypatch, runtime)

    output = capsys.readouterr().out
    assert "# A stored research round" in output
    assert "The stored abstract." in output
    assert publication["content_uri"] in output


def test_publication_lookup_includes_iterations_older_than_the_default_page(monkeypatch, capsys):
    publication = _publication(id="pub-round-1")
    runtime = _FakeRuntime(
        [_iteration(1, publication), *[_iteration(number) for number in range(2, 61)]]
    )

    _invoke(monkeypatch, runtime, iteration=1, as_json=True)

    assert json.loads(capsys.readouterr().out) == publication
    assert runtime.calls[0][1] > 50


def test_publication_missing_iteration_refuses_without_writes(monkeypatch, capsys):
    runtime = _FakeRuntime([_iteration(1, _publication())])

    with pytest.raises(SystemExit) as raised:
        _invoke(monkeypatch, runtime, iteration=99)

    assert raised.value.code != 0
    error = capsys.readouterr().err
    assert "Iteration 99" in error
    assert f"r4 project loop iterations {LOOP_ID}" in error
    assert [call[0] for call in runtime.calls] == [LOOP_ID]


def test_publication_missing_record_refuses_without_writes(monkeypatch, capsys):
    runtime = _FakeRuntime([_iteration(2)])

    with pytest.raises(SystemExit) as raised:
        _invoke(monkeypatch, runtime, iteration=2)

    assert raised.value.code != 0
    error = capsys.readouterr().err
    assert "no stored publication" in error
    assert f"r4 project loop iterations {LOOP_ID}" in error
    assert [call[0] for call in runtime.calls] == [LOOP_ID]


def test_publication_parser_accepts_loop_iteration_and_json():
    from r4.cli import _build_parser

    args = _build_parser().parse_args(
        ["project", "loop", "publication", LOOP_ID, "--iteration", "2", "--json"]
    )

    assert args.loop_action == "publication"
    assert args.target == LOOP_ID
    assert args.iteration == 2
    assert args.json is True
