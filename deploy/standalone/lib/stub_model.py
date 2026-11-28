"""A canned OpenAI-compatible chat model for stand-alone CI (S-D62-3, 2026-11-24).

The GitHub-hosted e2e lane (``.github/workflows/standalone-e2e.yaml``) cannot
afford an ollama model on a 2-core runner, so it adopts this stub instead,
through the same registry path as a real model: ``standalone.sh model stub
start`` runs it on the egress-less models network under the alias ``models``,
then ``standalone.sh model register`` POSTs and PUTs its EndpointRegistry row
(DEC-090-CI). Nothing about UMRS or r4 knows it is a stub.

It answers deterministically and never calls a tool:

* a knowledge-extraction prompt (``umrs.knowledge.llm_extract``) gets a JSON
  graph of the capitalised names in the text, each quoted exactly;
* a ``json_schema`` response format gets an object with the schema's
  required keys;
* anything else gets one sentence of text.

Usage is metered (prompt tokens ~ characters / 4), streamed or not.
Standard library only, so it runs in the UMRS image with ``python -c``.
Not a model: for CI and smoke tests, never for research.

    python stub_model.py [PORT]     # default 11434; STUB_MODEL_NAME names it
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

MODEL = os.environ.get("STUB_MODEL_NAME", "stub-chat")
#: The phrase llm_extract.system_prompt opens with.
GRAPH_PROMPT = "extract a knowledge graph"
#: Capitalised names, with digits and hyphens: ZSM-5, CO2, Hokkaido.
NAME = re.compile(r"\b[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*\b")
ENTITIES_MAX = 6
SCHEMA_DEFAULTS: dict[str, Any] = {
    "string": "stub",
    "number": 0,
    "integer": 0,
    "boolean": False,
    "array": [],
    "object": {},
}


def message_text(content: Any) -> str:
    """The text of a message's content: a string, or a list of text parts."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [p.get("text", "") for p in content if isinstance(p, dict)]
        return " ".join(p for p in parts if isinstance(p, str))
    return ""


def prompt_tokens(messages: list[dict[str, Any]]) -> int:
    chars = sum(len(message_text(m.get("content"))) for m in messages)
    return max(1, chars // 4)


def _texts(messages: list[dict[str, Any]], role: str) -> list[str]:
    return [message_text(m.get("content")) for m in messages if m.get("role") == role]


def _document_body(text: str) -> str:
    """The window text of an extraction message, without its header and hints."""
    body = text.split("\n\n", 1)[-1]
    return body.split("\n\nCandidate entities", 1)[0]


def graph_reply(text: str) -> str:
    names: list[str] = []
    for match in NAME.finditer(_document_body(text)):
        name = match.group(0)
        if len(name) > 1 and name not in names:
            names.append(name)
        if len(names) == ENTITIES_MAX:
            break
    entities = [
        {
            "name": name,
            "type": "material" if any(c.isdigit() for c in name) else "concept",
            "aliases": [],
            "quote": name,
        }
        for name in names
    ]
    relations = [
        {"source": a, "target": b, "relation": "related_to"}
        for a, b in zip(names, names[1:3], strict=False)
    ]
    return json.dumps({"entities": entities, "relations": relations})


def schema_object(schema: dict[str, Any]) -> dict[str, Any]:
    """An object with every required key of ``schema``, typed by its property."""
    props = schema.get("properties") or {}
    out: dict[str, Any] = {}
    for key in schema.get("required") or []:
        kind = (props.get(key) or {}).get("type", "string")
        out[key] = SCHEMA_DEFAULTS.get(kind if isinstance(kind, str) else "string", "stub")
    return out


def _schema_reply(fmt: dict[str, Any]) -> str:
    return json.dumps(schema_object((fmt.get("json_schema") or {}).get("schema") or {}))


def _last_user(messages: list[dict[str, Any]]) -> str:
    users = _texts(messages, "user")
    return users[-1] if users else ""


def reply_text(body: dict[str, Any]) -> str:
    messages = body.get("messages") or []
    fmt = body.get("response_format") or {}
    if fmt.get("type") == "json_schema":
        return _schema_reply(fmt)
    last = _last_user(messages)
    if any(GRAPH_PROMPT in s for s in _texts(messages, "system")):
        return graph_reply(last)
    if fmt.get("type") == "json_object":
        return json.dumps({"answer": "stub"})
    return f"Stub answer from {MODEL}: {' '.join(last.split())[:160]}"


def usage(body: dict[str, Any], text: str) -> dict[str, int]:
    prompt = prompt_tokens(body.get("messages") or [])
    completion = max(1, len(text) // 4)
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": prompt + completion,
    }


def completion(body: dict[str, Any]) -> dict[str, Any]:
    text = reply_text(body)
    return {
        "id": f"chatcmpl-stub-{time.time_ns()}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": body.get("model") or MODEL,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": text},
                "finish_reason": "stop",
            }
        ],
        "usage": usage(body, text),
    }


def _chunk(base: dict[str, Any], delta: dict[str, Any], finish: str | None) -> dict[str, Any]:
    return {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


def stream_chunks(body: dict[str, Any]) -> list[dict[str, Any]]:
    """The SSE chunks of one streamed reply. The usage rides on its own
    ``choices: []`` chunk when ``stream_options.include_usage`` asks for it
    (OpenAI's shape), else on the finishing chunk."""
    full = completion(body)
    text = full["choices"][0]["message"]["content"]
    base = {k: full[k] for k in ("id", "created", "model")} | {"object": "chat.completion.chunk"}
    words = text.split(" ")
    pieces = [" ".join(words[: len(words) // 2]) + " ", " ".join(words[len(words) // 2 :])]
    chunks = [_chunk(base, {"role": "assistant", "content": ""}, None)]
    chunks += [_chunk(base, {"content": p}, None) for p in pieces if p.strip()]
    finish = _chunk(base, {}, "stop")
    if (body.get("stream_options") or {}).get("include_usage"):
        return [*chunks, finish, {**base, "choices": [], "usage": full["usage"]}]
    return [*chunks, {**finish, "usage": full["usage"]}]


class Handler(BaseHTTPRequestHandler):
    server_version = "stub-model/1"

    def _json(self, status: int, payload: dict[str, Any]) -> None:
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802 — the http.server hook name
        path = self.path.split("?", 1)[0].rstrip("/")
        if path == "/v1/models":
            self._json(200, {"object": "list", "data": [_model_entry()]})
        elif path in ("/health", "/api/version"):
            self._json(200, {"status": "ok", "version": "stub"})
        else:
            self._json(404, {"error": {"message": f"no route {path}"}})

    def do_POST(self) -> None:  # noqa: N802 — the http.server hook name
        if self.path.split("?", 1)[0].rstrip("/") != "/v1/chat/completions":
            self._json(404, {"error": {"message": f"no route {self.path}"}})
            return
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
        except ValueError:
            self._json(400, {"error": {"message": "the body is not JSON"}})
            return
        if body.get("stream"):
            self._stream(body)
        else:
            self._json(200, completion(body))

    def _stream(self, body: dict[str, Any]) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        for chunk in stream_chunks(body):
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")
        self.close_connection = True


def _model_entry() -> dict[str, Any]:
    return {"id": MODEL, "object": "model", "created": 0, "owned_by": "stub"}


def serve(host: str, port: int) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), Handler)


def main(argv: list[str]) -> None:
    port = int(argv[1]) if len(argv) > 1 else 11434
    print(f"stub model {MODEL} on :{port}", flush=True)
    serve("0.0.0.0", port).serve_forever()  # noqa: S104 — the models network only


if __name__ == "__main__":
    main(sys.argv)
