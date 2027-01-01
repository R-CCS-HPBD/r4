"""Bounded, fixture-driven model probes for Ops Watch (ADR-106 D-7).

This module currently implements the embedding role.  Its ``embedding.json``
manifest has the established shape::

    {"fixtures": [{"models": ["example-embedding"], "dimension": 2,
                   "items": [{"text": "first", "vector": [1.0, 0.0]}]}]}

Exactly one entry must name the requested model.  Fixture and response bytes
are bounded, the HTTP transport is injected by the caller, and every expected
failure is returned as a :class:`ProbeResult` rather than raised.  No fixtures
or model outputs are included in the repository.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

MAX_FIXTURE_BYTES = 1024 * 1024
MAX_PAYLOAD_BYTES = 2 * 1024 * 1024
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_FIXTURES = 64
MAX_MODELS_PER_FIXTURE = 32
MAX_EMBEDDING_ITEMS = 16
MAX_DIMENSION = 65_536
MAX_TEXT_CHARS = 2_000
MAX_MODEL_CHARS = 256
EMBEDDING_COSINE_THRESHOLD = 0.999


@dataclass(frozen=True, slots=True)
class ProbeResult:
    """A machine-readable probe outcome with a stable named error."""

    role: str
    ok: bool
    error: str | None = None
    detail: str = ""

    def as_dict(self) -> dict[str, Any]:
        """Serialize the outcome for a later Ops Watch finding."""

        return {
            "role": self.role,
            "ok": self.ok,
            "error": self.error,
            "detail": self.detail,
        }

    @property
    def code(self) -> str:
        """Return ``ok`` or the stable failure code for finding reporters."""

        return "ok" if self.ok else self.error or "probe_failed"


class ProbeError(Exception):
    """An expected probe failure that is safe to report by name."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail


@dataclass(frozen=True, slots=True)
class _Context:
    fixture_dir: Path
    model: str
    base_url: str
    transport: httpx.BaseTransport
    timeout_sec: float


@dataclass(frozen=True, slots=True)
class _EmbeddingFixture:
    texts: list[str]
    vectors: list[list[float]]


def probe_role(
    role: str,
    fixture_dir: str | Path,
    model: str,
    base_url: str,
    *,
    transport: httpx.BaseTransport,
    timeout_sec: float = 30.0,
) -> ProbeResult:
    """Probe one supported role; currently only ``embedding`` is implemented."""

    if role != "embedding":
        return ProbeResult(role, False, "unknown_role", "no such fixture probe")
    try:
        _validate_arguments(model, base_url, timeout_sec)
        context = _Context(Path(fixture_dir), model, base_url, transport, timeout_sec)
        _embedding(context)
    except ProbeError as exc:
        return ProbeResult(role, False, exc.code, exc.detail)
    except (httpx.TimeoutException, TimeoutError):
        return ProbeResult(role, False, "transport_timeout", "the HTTP transport timed out")
    except httpx.InvalidURL:
        return ProbeResult(role, False, "invalid_url", "the base URL is invalid")
    except httpx.HTTPError as exc:
        detail = f"HTTP transport failed with {type(exc).__name__}"
        return ProbeResult(role, False, "transport_failed", detail)
    except Exception as exc:  # The public monitoring boundary must fail closed.
        detail = f"unexpected {type(exc).__name__} while running the probe"
        return ProbeResult(role, False, "probe_failed", detail)
    return ProbeResult(role, True)


def _validate_arguments(model: Any, base_url: Any, timeout_sec: Any) -> None:
    if not isinstance(model, str) or not 0 < len(model) <= MAX_MODEL_CHARS:
        raise ProbeError("invalid_model", "model must be a nonempty string of at most 256 chars")
    if not isinstance(base_url, str) or not base_url.strip():
        raise ProbeError("invalid_url", "base URL must be a nonempty string")
    if isinstance(timeout_sec, bool) or not isinstance(timeout_sec, (int, float)):
        raise ProbeError("invalid_timeout", "timeout must be a finite positive number")
    if not math.isfinite(timeout_sec) or timeout_sec <= 0:
        raise ProbeError("invalid_timeout", "timeout must be a finite positive number")


def _read_fixture(path: Path) -> bytes:
    try:
        with path.open("rb") as stream:
            raw = stream.read(MAX_FIXTURE_BYTES + 1)
    except FileNotFoundError as exc:
        raise ProbeError("fixture_missing", "embedding.json is missing") from exc
    except OSError as exc:
        raise ProbeError("fixture_unreadable", "cannot read embedding.json") from exc
    if len(raw) > MAX_FIXTURE_BYTES:
        raise ProbeError("fixture_too_large", f"fixture exceeds {MAX_FIXTURE_BYTES} bytes")
    if not raw:
        raise ProbeError("fixture_malformed", "embedding.json is empty")
    return raw


def _load_manifest(context: _Context) -> list[Any]:
    raw = _read_fixture(context.fixture_dir / "embedding.json")
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise ProbeError("fixture_malformed", "embedding.json is not valid JSON") from exc
    if not isinstance(manifest, dict) or set(manifest) != {"fixtures"}:
        raise ProbeError("fixture_malformed", "manifest must contain only a fixtures list")
    entries = manifest["fixtures"]
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_FIXTURES:
        raise ProbeError("fixture_malformed", "fixtures must contain 1 to 64 entries")
    return entries


def _models(entry: dict[str, Any]) -> list[str]:
    models = entry.get("models")
    if not isinstance(models, list) or not 1 <= len(models) <= MAX_MODELS_PER_FIXTURE:
        raise ProbeError("fixture_malformed", "models must be a bounded nonempty string list")
    if any(not isinstance(model, str) or not 0 < len(model) <= MAX_MODEL_CHARS for model in models):
        raise ProbeError("fixture_malformed", "every model must be a nonempty bounded string")
    if len(set(models)) != len(models):
        raise ProbeError("fixture_malformed", "models must not contain duplicates")
    return models


def _vector(value: Any, dimension: int) -> list[float]:
    if value is None:
        raise ProbeError("missing_vector", "embedding vector is missing")
    if not isinstance(value, list):
        raise ProbeError("invalid_vector", "embedding vector must be a list")
    if len(value) != dimension:
        raise ProbeError("wrong_dimension", f"embedding dimension is not {dimension}")
    vector = []
    for number in value:
        if isinstance(number, bool) or not isinstance(number, (int, float)):
            raise ProbeError("invalid_vector", "embedding entries must be numbers")
        if not math.isfinite(number):
            raise ProbeError("non_finite_vector", "embedding entries must be finite")
        vector.append(float(number))
    if not any(vector):
        raise ProbeError("zero_vector", "cosine is undefined for a zero vector")
    return vector


def _embedding_item(item: Any, dimension: int) -> tuple[str, list[float]]:
    if not isinstance(item, dict) or set(item) - {"text", "vector"}:
        raise ProbeError("fixture_malformed", "items must contain only text and vector")
    text = item.get("text")
    if not isinstance(text, str) or not 0 < len(text) <= MAX_TEXT_CHARS:
        raise ProbeError("fixture_malformed", "item text must be a nonempty bounded string")
    if "vector" not in item:
        raise ProbeError("missing_vector", "a pinned embedding vector is missing")
    return text, _vector(item["vector"], dimension)


def _parse_entry(entry: Any) -> tuple[list[str], _EmbeddingFixture]:
    allowed = {"models", "dimension", "items"}
    if not isinstance(entry, dict) or set(entry) != allowed:
        raise ProbeError("fixture_malformed", "fixture keys must be models, dimension and items")
    models = _models(entry)
    return models, _parse_items(entry)


def _parse_items(entry: dict[str, Any]) -> _EmbeddingFixture:
    dimension = entry["dimension"]
    if isinstance(dimension, bool) or not isinstance(dimension, int):
        raise ProbeError("fixture_malformed", "dimension must be an integer")
    if not 1 <= dimension <= MAX_DIMENSION:
        raise ProbeError("fixture_malformed", "dimension is outside the supported bound")
    items = entry["items"]
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_EMBEDDING_ITEMS:
        raise ProbeError("fixture_malformed", "items must contain 1 to 16 entries")
    parsed = [_embedding_item(item, dimension) for item in items]
    return _EmbeddingFixture([text for text, _ in parsed], [vector for _, vector in parsed])


def _embedding_fixture(context: _Context) -> _EmbeddingFixture:
    selected = None
    for entry in _load_manifest(context):
        models, fixture = _parse_entry(entry)
        if context.model in models:
            if selected is not None:
                raise ProbeError("fixture_malformed", "more than one fixture names the model")
            selected = fixture
    if selected is None:
        raise ProbeError("fixture_missing", "no embedding fixture names this model")
    return selected


def _post(context: _Context, payload: dict[str, Any]) -> bytes:
    try:
        encoded = json.dumps(
            payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ProbeError("payload_malformed", "request payload is not finite JSON") from exc
    if len(encoded) > MAX_PAYLOAD_BYTES:
        raise ProbeError("payload_too_large", f"request exceeds {MAX_PAYLOAD_BYTES} bytes")
    url = context.base_url.rstrip("/") + "/v1/embeddings"
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    with (
        httpx.Client(transport=context.transport, timeout=context.timeout_sec) as client,
        client.stream("POST", url, content=encoded, headers=headers) as response,
    ):
        if not 200 <= response.status_code < 300:
            raise ProbeError("bad_status", f"server returned HTTP {response.status_code}")
        return _bounded_response(response)


def _bounded_response(response: httpx.Response) -> bytes:
    data = bytearray()
    for chunk in response.iter_bytes():
        if len(data) + len(chunk) > MAX_RESPONSE_BYTES:
            raise ProbeError("response_too_large", f"response exceeds {MAX_RESPONSE_BYTES} bytes")
        data.extend(chunk)
    return bytes(data)


def _json_object(raw: bytes) -> dict[str, Any]:
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise ProbeError("bad_response", "response is not valid JSON") from exc
    if not isinstance(value, dict):
        raise ProbeError("bad_response", "response JSON must be an object")
    return value


def _rows_by_index(body: dict[str, Any], count: int) -> dict[int, dict[str, Any]]:
    rows = body.get("data")
    if not isinstance(rows, list):
        raise ProbeError("bad_response", "embedding response data must be a list")
    if len(rows) < count:
        raise ProbeError("missing_vector", "embedding response has too few vectors")
    if len(rows) != count:
        raise ProbeError("wrong_vector_count", "response must contain one vector per fixture item")
    indexed = {}
    for row in rows:
        if not isinstance(row, dict) or type(row.get("index")) is not int:
            raise ProbeError("bad_response", "each embedding row needs an integer index")
        index = row["index"]
        if index in indexed or not 0 <= index < count:
            raise ProbeError(
                "wrong_vector_indices", "response indices are not a complete permutation"
            )
        indexed[index] = row
    return indexed


def _cosine(left: list[float], right: list[float]) -> float:
    left_norm = math.hypot(*left)
    right_norm = math.hypot(*right)
    if not math.isfinite(left_norm) or not math.isfinite(right_norm):
        raise ProbeError("non_finite_vector", "embedding norm is not finite")
    if left_norm == 0 or right_norm == 0:
        raise ProbeError("zero_vector", "cosine is undefined for a zero vector")
    return math.fsum((a / left_norm) * (b / right_norm) for a, b in zip(left, right, strict=True))


def _check_embedding(row: dict[str, Any], pinned: list[float], index: int) -> None:
    if "embedding" not in row:
        raise ProbeError("missing_vector", f"embedding response vector {index} is missing")
    actual = _vector(row["embedding"], len(pinned))
    cosine = _cosine(actual, pinned)
    if not cosine > EMBEDDING_COSINE_THRESHOLD:
        raise ProbeError(
            "cosine_below_threshold",
            f"item {index} cosine {cosine:.9f} is not above 0.999",
        )


def _embedding(context: _Context) -> None:
    fixture = _embedding_fixture(context)
    payload = {"model": context.model, "input": fixture.texts}
    body = _json_object(_post(context, payload))
    rows = _rows_by_index(body, len(fixture.vectors))
    for index, pinned in enumerate(fixture.vectors):
        _check_embedding(rows[index], pinned, index)


__all__ = ["EMBEDDING_COSINE_THRESHOLD", "ProbeResult", "probe_role"]
