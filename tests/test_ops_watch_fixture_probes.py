"""Hermetic tests for the bounded ADR-106 embedding fixture probe."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import httpx

from tools import ops_watch_fixture_probes as probes

MODEL = "example-embedding"
BASE_URL = "http://fixture.invalid"


def _entry(model: str = MODEL) -> dict[str, Any]:
    return {
        "models": [model],
        "dimension": 2,
        "items": [
            {"text": "first", "vector": [1.0, 0.0]},
            {"text": "second", "vector": [0.0, 1.0]},
        ],
    }


def _write_fixture(directory: Path, entries: list[dict[str, Any]] | None = None) -> None:
    selected = [_entry()] if entries is None else entries
    (directory / "embedding.json").write_text(
        json.dumps({"fixtures": selected}, allow_nan=False), encoding="utf-8"
    )


def _response(*, reversed_rows: bool = False) -> dict[str, Any]:
    rows = [
        {"index": 0, "embedding": [1.0, 0.0]},
        {"index": 1, "embedding": [0.0, 1.0]},
    ]
    return {"data": list(reversed(rows)) if reversed_rows else rows}


def _transport(
    *,
    requests: list[dict[str, Any]] | None = None,
    body: dict[str, Any] | None = None,
    raw: bytes | None = None,
    status: int = 200,
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/embeddings"
        if requests is not None:
            requests.append(json.loads(request.content))
        content = raw if raw is not None else json.dumps(body or _response()).encode("utf-8")
        return httpx.Response(status, content=content, headers={"Content-Type": "application/json"})

    return httpx.MockTransport(handler)


def _run(directory: Path, transport: httpx.BaseTransport) -> probes.ProbeResult:
    return probes.probe_role(
        "embedding",
        directory,
        MODEL,
        BASE_URL,
        transport=transport,
        timeout_sec=1.0,
    )


def _assert_failure(directory: Path, body: dict[str, Any], error: str, name: str) -> None:
    result = _run(directory, _transport(body=body))
    assert isinstance(result, probes.ProbeResult), name
    assert not result.ok, name
    assert result.error == error, name
    assert result.detail, name
    assert result.as_dict()["role"] == "embedding"


def test_embedding_probe_checks_dimension_and_cosine(tmp_path):
    """Pinned semantics pass; wrong vectors and boundary values fail closed."""

    _write_fixture(tmp_path)
    requests: list[dict[str, Any]] = []
    passing = _run(
        tmp_path,
        _transport(requests=requests, body=_response(reversed_rows=True)),
    )

    assert passing.ok, passing
    assert passing.as_dict() == {"role": "embedding", "ok": True, "error": None, "detail": ""}
    assert requests == [{"model": MODEL, "input": ["first", "second"]}]

    threshold_vector = [0.999, math.sqrt(1.0 - 0.999**2)]
    swapped = {
        "data": [
            {"index": 0, "embedding": [0.0, 1.0]},
            {"index": 1, "embedding": [1.0, 0.0]},
        ]
    }
    cases = [
        ("swapped", swapped, "cosine_below_threshold"),
        (
            "missing",
            {"data": [{"index": 0}, {"index": 1, "embedding": [0.0, 1.0]}]},
            "missing_vector",
        ),
        (
            "dimension",
            {"data": [{"index": 0, "embedding": [1.0]}, {"index": 1, "embedding": [0.0, 1.0]}]},
            "wrong_dimension",
        ),
        (
            "non-finite",
            {
                "data": [
                    {"index": 0, "embedding": [math.nan, 0.0]},
                    {"index": 1, "embedding": [0.0, 1.0]},
                ]
            },
            "non_finite_vector",
        ),
        (
            "threshold",
            {
                "data": [
                    {"index": 0, "embedding": threshold_vector},
                    {"index": 1, "embedding": [0.0, 1.0]},
                ]
            },
            "cosine_below_threshold",
        ),
    ]
    for name, body, error in cases:
        _assert_failure(tmp_path, body, error, name)


def test_fixture_selection_rejects_bad_manifests_before_transport(tmp_path):
    calls: list[httpx.Request] = []

    def offline_if_called(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json=_response())

    transport = httpx.MockTransport(offline_if_called)
    assert _run(tmp_path, transport).error == "fixture_missing"

    (tmp_path / "embedding.json").write_text("{not json", encoding="utf-8")
    assert _run(tmp_path, transport).error == "fixture_malformed"

    malformed_entries = [
        (_entry() | {"unexpected": True}, "fixture_malformed"),
        (_entry("another-model"), "fixture_missing"),
        (_entry() | {"dimension": 0}, "fixture_malformed"),
        (_entry() | {"models": [MODEL, MODEL]}, "fixture_malformed"),
    ]
    for entry, error in malformed_entries:
        _write_fixture(tmp_path, [entry])
        assert _run(tmp_path, transport).error == error

    _write_fixture(tmp_path, [_entry(), _entry()])
    assert _run(tmp_path, transport).error == "fixture_malformed"

    unknown_item = _entry()
    unknown_item["items"][0]["unexpected"] = True
    _write_fixture(tmp_path, [unknown_item])
    assert _run(tmp_path, transport).error == "fixture_malformed"

    missing_vector = _entry()
    del missing_vector["items"][0]["vector"]
    _write_fixture(tmp_path, [missing_vector])
    assert _run(tmp_path, transport).error == "missing_vector"

    assert calls == []


def test_zero_pinned_vector_fails_before_transport(tmp_path):
    entry = _entry()
    entry["items"][0]["vector"] = [0.0, 0.0]
    _write_fixture(tmp_path, [entry])
    calls: list[httpx.Request] = []
    transport = httpx.MockTransport(
        lambda request: calls.append(request) or httpx.Response(200, json=_response())
    )

    assert _run(tmp_path, transport).error == "zero_vector"
    assert calls == []


def test_only_the_single_entry_naming_the_model_is_posted(tmp_path):
    other = _entry("another-model")
    other["items"] = [{"text": "not selected", "vector": [0.0, 1.0]}]
    _write_fixture(tmp_path, [other, _entry()])
    requests: list[dict[str, Any]] = []

    result = _run(tmp_path, _transport(requests=requests))

    assert result.ok, result
    assert requests == [{"model": MODEL, "input": ["first", "second"]}]


def test_response_indices_cover_every_item_exactly_once(tmp_path):
    _write_fixture(tmp_path)
    valid = _response()["data"]
    cases = [
        ({"data": [valid[0], valid[0]]}, "wrong_vector_indices"),
        ({"data": [valid[0], {"index": 2, "embedding": [0.0, 1.0]}]}, "wrong_vector_indices"),
        ({"data": [valid[0]]}, "missing_vector"),
        ({"data": [*valid, {"index": 2, "embedding": [1.0, 1.0]}]}, "wrong_vector_count"),
        ({"data": [{"embedding": [1.0, 0.0]}, valid[1]]}, "bad_response"),
    ]
    for body, error in cases:
        result = _run(tmp_path, _transport(body=body))
        assert not result.ok
        assert result.error == error

    mislabeled = {
        "data": [
            {"index": 1, "embedding": [1.0, 0.0]},
            {"index": 0, "embedding": [0.0, 1.0]},
        ]
    }
    assert _run(tmp_path, _transport(body=mislabeled)).error == "cosine_below_threshold"


def test_transport_status_timeout_and_json_failures_are_structured(tmp_path):
    _write_fixture(tmp_path)

    def connect_error(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("injected offline failure", request=request)

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("injected timeout", request=request)

    def builtin_timeout(request: httpx.Request) -> httpx.Response:
        raise TimeoutError("injected timeout")

    cases = [
        (httpx.MockTransport(connect_error), "transport_failed"),
        (httpx.MockTransport(timeout), "transport_timeout"),
        (httpx.MockTransport(builtin_timeout), "transport_timeout"),
        (_transport(status=503), "bad_status"),
        (_transport(raw=b"{not json"), "bad_response"),
        (_transport(raw=b"[]"), "bad_response"),
    ]
    for transport, error in cases:
        result = _run(tmp_path, transport)
        assert isinstance(result, probes.ProbeResult)
        assert not result.ok
        assert result.error == error
        assert result.detail


def test_fixture_payload_and_response_bounds_fail_closed(tmp_path, monkeypatch):
    calls: list[httpx.Request] = []
    transport = httpx.MockTransport(
        lambda request: calls.append(request) or httpx.Response(200, json=_response())
    )
    _write_fixture(tmp_path)

    monkeypatch.setattr(probes, "MAX_FIXTURE_BYTES", 8)
    assert _run(tmp_path, transport).error == "fixture_too_large"
    monkeypatch.setattr(probes, "MAX_FIXTURE_BYTES", 1024 * 1024)
    monkeypatch.setattr(probes, "MAX_PAYLOAD_BYTES", 8)
    assert _run(tmp_path, transport).error == "payload_too_large"
    assert calls == []

    monkeypatch.setattr(probes, "MAX_PAYLOAD_BYTES", 2 * 1024 * 1024)
    monkeypatch.setattr(probes, "MAX_RESPONSE_BYTES", 8)
    result = _run(tmp_path, transport)
    assert result.error == "response_too_large"
    assert len(calls) == 1


def test_unknown_role_and_invalid_arguments_return_probe_results(tmp_path):
    transport = _transport()
    unknown = probes.probe_role(
        "rerank", tmp_path, MODEL, BASE_URL, transport=transport, timeout_sec=1.0
    )
    assert unknown.as_dict() == {
        "role": "rerank",
        "ok": False,
        "error": "unknown_role",
        "detail": "no such fixture probe",
    }

    invalid = probes.probe_role(
        "embedding", tmp_path, MODEL, BASE_URL, transport=transport, timeout_sec=math.nan
    )
    assert invalid.error == "invalid_timeout"
    assert isinstance(invalid, probes.ProbeResult)
