"""R4 client for UMRS external data sources, the server lane (ADR-131 S-6).

Routes (verified identity; the edge carries them as ``/gw/sources``):
    POST   /umrs/sources              connect a source
    GET    /umrs/sources              the sources the caller may use
    GET    /umrs/sources/{id}         one of them
    DELETE /umrs/sources/{id}         disconnect
    GET    /umrs/sources/{id}/tree    one directory, read by the transfer worker
    POST   /umrs/sources/{id}/import  queue files (202 with a parent job)

A credential crosses the wire once, in the create body. This client neither
logs nor keeps it: UMRS seals it for its transfer worker and no route returns
it. The import's jobs are UMRS's own (read them with ``client.jobs``).

Not to be confused with :mod:`r4.source` (the deployments and model providers
r4 talks to) and :mod:`r4.user_sources` (sealed provider keys).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from .errors import R4Error

if TYPE_CHECKING:
    from .client import Client

SOURCE_ID_RE = re.compile(r"src-[0-9a-f]{16}")


def _checked_id(source_id: str) -> str:
    """The id as a path segment; anything else could name another route."""
    if not SOURCE_ID_RE.fullmatch(source_id):
        raise R4Error("a source id looks like src- and 16 hex digits")
    return source_id


def _field(answer: Any, name: str, kind: type) -> Any:
    value = answer.get(name) if isinstance(answer, Mapping) else None
    if not isinstance(value, kind):
        raise R4Error(f"the server's answer has no {name!r}")
    return value


class ExternalSourcesClient:
    """HTTP client for ``/umrs/sources``."""

    def __init__(self, client: Client) -> None:
        self._client = client

    def _url(self, path: str = "") -> str:
        base = (self._client.config.gateway_url or "").rstrip("/")
        prefix = self._client._api_prefix
        return f"{base}{prefix}/sources{path}"

    def _call(self, method: str, url: str, **kwargs: Any) -> Any:
        """Always the platform transport: with a public model provider in
        use, ``client.http`` speaks for that provider instead."""
        return self._client.platform_http.request(method, url, **kwargs)

    def create(
        self, fields: Mapping[str, Any], credential: Mapping[str, str] | None = None
    ) -> dict[str, Any]:
        """Connect a source; *credential* is sent once and not kept."""
        body = {key: value for key, value in fields.items() if value is not None}
        if credential is not None:
            body["credential"] = dict(credential)
        return dict(_field(self._call("POST", self._url(), json_body=body), "source", dict))

    def list_sources(self) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = _field(self._call("GET", self._url()), "sources", list)
        return rows

    def get(self, source_id: str) -> dict[str, Any]:
        url = self._url(f"/{_checked_id(source_id)}")
        return dict(_field(self._call("GET", url), "source", dict))

    def delete(self, source_id: str) -> dict[str, Any]:
        return dict(self._call("DELETE", self._url(f"/{_checked_id(source_id)}")))

    def tree(self, source_id: str, path: str = "") -> list[dict[str, Any]]:
        """The entries of one directory of a server-lane source."""
        url = self._url(f"/{_checked_id(source_id)}/tree")
        entries: list[dict[str, Any]] = _field(
            self._call("GET", url, params={"path": path}), "entries", list
        )
        return entries

    def import_files(
        self,
        source_id: str,
        paths: list[str],
        bucket: str,
        *,
        prefix: str = "",
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        """Queue *paths* for import; the answer names the parent ``job_id``."""
        body: dict[str, Any] = {"paths": paths, "bucket": bucket, "prefix": prefix}
        if batch_id is not None:
            body["batch_id"] = batch_id
        url = self._url(f"/{_checked_id(source_id)}/import")
        answer = self._call("POST", url, json_body=body)
        _field(answer, "job_id", str)
        return dict(answer)
