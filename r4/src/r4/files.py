"""Gateway file transfer client for r4.

Uploads use ``POST /gw/files/upload``. Downloads use the streaming relay or,
where the site's policy allows it, a short-lived object capability obtained
from ``POST /gw/files/download-capability``. The capability's signed URL is
kept out of logs and errors and is never sent the platform token.
"""

from __future__ import annotations

import hashlib
import json
import mimetypes
import re
from collections.abc import Iterable, Mapping
from pathlib import Path, PureWindowsPath
from typing import Any, NoReturn, cast

import httpx

from ._http import HTTPCore, probe_api_prefix, raise_for_status, raise_if_web_login
from .config import Config, get_config
from .errors import APIError, AuthenticationError, R4Error

_SHA256_HEX_RE = re.compile(r"[0-9a-f]{64}\Z")
_TRANSFER_MODES = frozenset({"auto", "relay", "direct"})
_CAPABILITY_RELAY_CODES = frozenset(
    {"files.direct_not_configured", "intake.transfer_mode_not_allowed"}
)


class _DirectDownloadError(R4Error):
    """A direct-transfer error that cannot retain an httpx URL exception."""

    def __init__(self, message: str = "Direct object download failed") -> None:
        super().__init__(message)
        self.__suppress_context__ = True

    def __setattr__(self, name: str, value: Any) -> None:
        if name == "__context__":
            value = None
        super().__setattr__(name, value)


def _raise_direct_download_error(message: str) -> NoReturn:
    """Raise a sanitized error and clear context assigned during ``raise``."""
    error = _DirectDownloadError(message)
    try:
        raise error from None
    finally:
        error.__context__ = None


def _direct_http_client(*, timeout: float, verify: bool) -> httpx.Client:
    """Build an isolated object-store client with no redirect following."""
    return httpx.Client(timeout=timeout, verify=verify, follow_redirects=False)


def _mapping_error_code(payload: Mapping[str, Any]) -> str | None:
    """Read a typed error code without including the response in an error."""
    for field in ("code", "error_code", "error"):
        value = payload.get(field)
        if isinstance(value, str) and value:
            return value
    return None


def _body_error_code(body: Any) -> str | None:
    """Extract a code from a gateway JSON error body, if one is present."""
    if not isinstance(body, str):
        return None
    try:
        payload = json.loads(body)
    except (TypeError, ValueError):
        return None
    if not isinstance(payload, Mapping):
        return None
    detail = payload.get("detail")
    if isinstance(detail, Mapping):
        return _mapping_error_code(detail) or _mapping_error_code(payload)
    return _mapping_error_code(payload)


def _details_error_code(details: Any) -> str | None:
    """Read the typed code from an SDK error's details mapping."""
    if not isinstance(details, Mapping):
        return None
    code = _mapping_error_code(details)
    if code is not None:
        return code
    return _body_error_code(details.get("response_body"))


def _error_code(error: R4Error) -> str | None:
    """Get a platform error code without rendering response content."""
    code = _details_error_code(getattr(error, "details", {}))
    return code or _body_error_code(getattr(error, "response_body", None))


def _capability_falls_back_to_relay(error: R4Error) -> bool:
    """Only an old route or an explicit policy refusal may select the relay."""
    status = getattr(error, "status_code", None)
    details = getattr(error, "details", {})
    if status is None and isinstance(details, Mapping):
        status = details.get("status_code")
    code = _error_code(error)
    if status == 404:
        # A coded 404 is an object/access refusal, not an old-server signal.
        return code is None
    return status == 409 and code in _CAPABILITY_RELAY_CODES


def intake_part_falls_back_to_relay(error: R4Error) -> bool:
    """Whether a part-capability refusal should use the relay part route."""
    return _capability_falls_back_to_relay(error)


def _capability_key_matches(returned: Any, key: str, project_id: Any) -> bool:
    """Accept the server's project namespace, but no unrelated object key."""
    if not isinstance(returned, str):
        return False
    normalized = key.strip("/")
    if returned == normalized:
        return True
    return (
        isinstance(project_id, str)
        and bool(project_id)
        and returned == f"{project_id}/{normalized}"
    )


def _validate_capability_identity(
    capability: Mapping[str, Any], key: str, bucket: str | None, project_id: Any
) -> None:
    """Bind a capability to the requested object before using its URL."""
    if not _capability_key_matches(capability.get("key"), key, project_id):
        raise R4Error("UMRS returned a capability for a different object key")
    if bucket is not None and capability.get("bucket") != bucket:
        raise R4Error("UMRS returned a capability for a different bucket")


def _validate_capability_url(url: Any) -> None:
    """Validate the URL without ever putting its value in an exception."""
    if not isinstance(url, str):
        raise R4Error("UMRS returned an invalid download capability URL")
    from urllib.parse import urlsplit

    try:
        parsed = urlsplit(url)
        # Accessing ``port`` validates malformed numeric and out-of-range ports.
        _ = parsed.port
    except (ValueError, UnicodeError, httpx.InvalidURL):
        _raise_direct_download_error("Download capability has an invalid object URL")
    if (
        parsed.scheme.lower() != "https"
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise R4Error("Download capability must use an HTTPS object URL")


def _validate_download_capability(
    capability: Any, key: str, bucket: str | None, project_id: Any
) -> None:
    """Validate the small capability contract before any direct request."""
    if not isinstance(capability, Mapping):
        raise R4Error("UMRS returned an invalid download capability")
    mode = capability.get("mode")
    if mode == "relay":
        return
    if mode != "direct" or capability.get("method") != "GET":
        raise R4Error("UMRS returned an invalid download capability")
    _validate_capability_identity(capability, key, bucket, project_id)
    _validate_capability_url(capability.get("url"))


def _part_capability_headers_are_strings(headers: Any) -> bool:
    """Check the signed headers without copying or logging their values."""
    if not isinstance(headers, Mapping):
        return False
    return all(isinstance(key, str) and isinstance(value, str) for key, value in headers.items())


def _validate_part_capability(capability: Any, upload_id: str, part_number: int) -> dict[str, Any]:
    """Validate a direct part capability before returning its bearer URL."""
    if not isinstance(capability, Mapping):
        raise R4Error("UMRS returned an invalid direct part capability")
    if any(
        (
            capability.get("mode") != "direct",
            capability.get("method") != "PUT",
            capability.get("manifest_id") != upload_id,
            capability.get("part") != part_number,
        )
    ):
        raise R4Error("UMRS returned an invalid direct part capability")
    size = capability.get("size_bytes")
    if type(size) is not int or size < 0:
        raise R4Error("UMRS returned an invalid direct part capability")
    if not _part_capability_headers_are_strings(capability.get("headers")):
        raise R4Error("UMRS returned an invalid direct part capability")
    _validate_capability_url(capability.get("url"))
    return dict(capability)


def _direct_response_code(response: Any) -> str | None:
    """Read only the typed status code from a direct response."""
    headers = getattr(response, "headers", {})
    code = headers.get("x-platform-error-code") if hasattr(headers, "get") else None
    return str(code) if code else None


def _check_direct_download_status(response: Any) -> None:
    """Reject redirects and access failures without retaining response data."""
    status = getattr(response, "status_code", 0)
    history = getattr(response, "history", None)
    if (isinstance(history, (list, tuple)) and history) or 300 <= status < 400:
        raise R4Error("Direct download returned a redirect; refusing object data")
    if status in (401, 403):
        raise AuthenticationError("Direct object access was refused", status_code=status)
    if status >= 400:
        raise APIError(
            "Direct object download failed",
            status_code=status,
            response_body=None,
            error_code=_direct_response_code(response),
        )


def _looks_like_html(content: Any) -> bool:
    """Recognize a browser document without retaining or reporting its body."""
    return isinstance(content, bytes) and content.lstrip().lower().startswith(
        (b"<html", b"<!doctype html")
    )


def _check_direct_download_response(response: Any) -> None:
    """Reject redirects, access errors and browser HTML before saving bytes."""
    _check_direct_download_status(response)
    raise_if_web_login(response)
    headers = getattr(response, "headers", {})
    content_type = str(headers.get("content-type", "")) if hasattr(headers, "get") else ""
    if "html" in content_type.lower():
        raise R4Error("Direct download returned HTML instead of object bytes")
    streaming = not getattr(response, "is_stream_consumed", False) and not getattr(
        response, "is_closed", False
    )
    content = b"" if streaming else getattr(response, "content", b"")
    if _looks_like_html(content):
        raise R4Error("Direct download returned HTML instead of object bytes")


def _validate_lookup_path(path: Any) -> str:
    """Require a non-empty relative path without parent traversal."""
    if not isinstance(path, str) or not path:
        raise ValueError("upload lookup entry path must be a non-empty string")
    relative = Path(path)
    windows_relative = PureWindowsPath(path)
    if any((relative.is_absolute(), relative.drive, windows_relative.drive, windows_relative.root)):
        raise ValueError("upload lookup entry path must be relative")
    if ".." in relative.parts or ".." in windows_relative.parts:
        raise ValueError("upload lookup entry path must not contain parent traversal")
    return path


def _validate_lookup_entry(entry: Any) -> dict[str, Any]:
    """Validate and convert one local inventory entry for the lookup route."""
    if not isinstance(entry, Mapping):
        raise ValueError("upload lookup entry must be an object")
    path = _validate_lookup_path(entry.get("path"))
    size = entry.get("size")
    if type(size) is not int or size < 0:
        raise ValueError("upload lookup entry size must be a non-negative integer")
    sha256 = entry.get("sha256")
    if not isinstance(sha256, str) or _SHA256_HEX_RE.fullmatch(sha256) is None:
        raise ValueError("upload lookup entry sha256 must be 64 lowercase hex characters")
    return {"rel_path": path, "size": size, "sha256": sha256}


def _lookup_items(files: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate the complete inventory while preserving its original order."""
    items: list[dict[str, Any]] = []
    paths: set[str] = set()
    for entry in files:
        item = _validate_lookup_entry(entry)
        path = item["rel_path"]
        if path in paths:
            raise ValueError("upload lookup contains a duplicate path")
        paths.add(path)
        items.append(item)
    return items


def _update_download_hash(hasher: Any, chunk: bytes) -> None:
    """Add a received chunk to an optional download digest."""
    if hasher is not None:
        hasher.update(chunk)


def _verify_download_hash(
    hasher: Any, expected: str | None, key: str, partial: Path | None = None
) -> None:
    """Raise on a digest mismatch, removing a streamed partial destination."""
    if hasher is None or expected is None:
        return
    if hasher.hexdigest() == expected.lower():
        return
    if partial is not None:
        partial.unlink(missing_ok=True)
    raise R4Error(f"sha256 mismatch for {key}")


def _validate_tree_object_provenance(obj: Mapping[str, Any], index: int) -> None:
    """Require supplied object provenance to be a mapping or null."""
    provenance = obj.get("provenance")
    if provenance is not None and not isinstance(provenance, Mapping):
        raise ValueError(
            f"malformed file listing: objects[{index}].provenance must be an object or null"
        )


def _validate_tree_level(level: Mapping[str, Any]) -> None:
    """Reject listing entries that the tree renderers cannot safely consume."""
    if not isinstance(level, Mapping):
        raise ValueError("malformed file listing: level must be an object")
    for field, expected_type, description in (
        ("prefixes", str, "a string"),
        ("objects", Mapping, "an object"),
    ):
        entries = level.get(field)
        if entries is None:
            continue
        if not isinstance(entries, list):
            raise ValueError(f"malformed file listing: {field} must be an array")
        for index, entry in enumerate(entries):
            if not isinstance(entry, expected_type):
                raise ValueError(f"malformed file listing: {field}[{index}] must be {description}")
            if field == "objects" and isinstance(entry, Mapping):
                _validate_tree_object_provenance(entry, index)


class FilesClient:
    """Gateway-backed file upload/download helper (project-namespace aware)."""

    def __init__(self, config: Config | None = None):
        self._config = config or get_config()
        self._http = HTTPCore(self._config)
        self._prefix: str | None = None

    @property
    def _api_prefix(self) -> str:
        """'/gw' behind the edge, '/umrs' for a direct UMRS base URL."""
        if self._prefix is None:
            self._prefix = probe_api_prefix(self._config)
        return self._prefix

    # ------------------------------------------------------------------
    def _url(self, path: str) -> str:
        """Absolute URL for *path* in the deployment's mode.

        Callers pass the edge shape (``/gw/…``); against a direct-UMRS base
        it maps to ``/umrs/…`` (2026-10-20, plan H-10.2).
        """
        base = (self._config.gateway_url or "").rstrip("/")
        path = path if path.startswith("/") else "/" + path
        if path.startswith("/gw/") and self._api_prefix == "/umrs":
            path = "/umrs/" + path[len("/gw/") :]
        return f"{base}{path}"

    # ------------------------------------------------------------------
    # Upload
    # ------------------------------------------------------------------
    def upload_file(
        self,
        path: str | Path,
        *,
        key: str | None = None,
        purpose: str = "general",
        bucket: str | None = None,
        timeout: float | None = None,
        create_only: bool = False,
    ) -> dict[str, Any]:
        """Upload one local file into the project bucket — or, with
        ``bucket``, at ``key`` (default: the file name) in a bucket you own
        (ADR-079; see :meth:`create_bucket`). The body streams; nothing is
        held in memory.

        Returns the gateway payload: ``key``, ``bucket``, ``uri``, ``size``.
        ``key`` is server-prefixed with the active project id — callers pass
        the path *under* the project namespace (e.g. ``clips/sample.mp4``).
        """
        import httpx

        from ._http import map_httpx_error

        file_path = Path(path)
        content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        headers = self._http.build_headers()
        headers.pop("Content-Type", None)
        data = {"purpose": purpose}
        if key:
            data["key"] = key
        if bucket:
            data["bucket"] = bucket
            timeout = timeout or 7200.0
        if create_only:
            data["create_only"] = "true"

        try:
            with self._http._client(timeout) as client:  # noqa: SLF001 - shared HTTP config
                with file_path.open("rb") as handle:
                    response = client.post(
                        self._url("/gw/files/upload"),
                        files={"file": (file_path.name, handle, content_type)},
                        data=data,
                        headers=headers,
                    )
                raise_for_status(response)
                raise_if_web_login(response)
                return response.json()
        except httpx.RequestError as exc:
            raise map_httpx_error(exc, gateway_url=self._config.gateway_url) from exc

    # ------------------------------------------------------------------
    # Download
    # ------------------------------------------------------------------
    def download_file(
        self,
        key: str,
        *,
        dest: str | Path | None = None,
        bucket: str | None = None,
        timeout: float | None = None,
        expected_sha256: str | None = None,
        transfer: str = "auto",
    ) -> bytes | None:
        """Download one object through the selected transfer mode.

        ``bucket`` selects the S3 bucket (e.g. ``r4-data-output``); default is
        the upload bucket from server config. If ``dest`` is given, bytes are
        written there and ``None`` is returned; otherwise bytes are returned.
        ``expected_sha256`` verifies the received bytes before replacing
        ``dest`` and raises :class:`R4Error` on a mismatch.

        ``transfer`` is ``auto`` (ask for a capability, then use the relay if
        the server requires it), ``relay`` (never ask for a capability), or
        ``direct`` (fail rather than silently changing to the relay).
        """
        if transfer not in _TRANSFER_MODES:
            raise R4Error("transfer must be 'auto', 'relay', or 'direct'")
        if transfer == "relay":
            return self._download_relay(key, dest, bucket, timeout, expected_sha256)
        try:
            capability = self._download_capability(key, bucket)
        except R4Error as exc:
            if transfer == "auto" and _capability_falls_back_to_relay(exc):
                return self._download_relay(key, dest, bucket, timeout, expected_sha256)
            raise
        if capability.get("mode") == "relay":
            if transfer == "direct":
                raise R4Error("Direct download was refused; use transfer='relay'")
            return self._download_relay(key, dest, bucket, timeout, expected_sha256)
        return self._download_direct(capability, dest, expected_sha256, timeout, key)

    def _download_relay(
        self,
        key: str,
        dest: str | Path | None,
        bucket: str | None,
        timeout: float | None,
        expected_sha256: str | None,
    ) -> bytes | None:
        """Stream one object through the unchanged gateway relay route."""
        from urllib.parse import quote

        from ._http import map_httpx_error

        raw = quote(key.lstrip("/"), safe="/")
        url = self._url(f"/gw/files/download/{raw}")
        params = {"bucket": bucket} if bucket else None
        hasher = hashlib.sha256() if expected_sha256 is not None else None
        headers = self._http.build_headers()
        # JSON listed too: an expired credential then gets the gateway's JSON
        # 401 instead of a 302 to the HTML login page saved as the file.
        headers["Accept"] = "application/octet-stream, application/json"

        try:
            with self._http._client(timeout or 600.0) as client:  # noqa: SLF001
                if dest is None:
                    response = client.get(url, params=params, headers=headers)
                    raise_for_status(response)
                    raise_if_web_login(response)
                    _update_download_hash(hasher, response.content)
                    _verify_download_hash(hasher, expected_sha256, key)
                    return response.content
                # Stream to disk: result files can be larger than memory.
                target = Path(dest)
                target.parent.mkdir(parents=True, exist_ok=True)
                partial = target.with_name(target.name + ".part")
                with client.stream("GET", url, params=params, headers=headers) as response:
                    if response.is_error:
                        response.read()
                    raise_for_status(response)
                    raise_if_web_login(response)
                    with partial.open("wb") as handle:
                        for chunk in response.iter_bytes(chunk_size=8 * 1024 * 1024):
                            _update_download_hash(hasher, chunk)
                            handle.write(chunk)
                _verify_download_hash(hasher, expected_sha256, key, partial)
                partial.replace(target)
                return None
        except httpx.RequestError as exc:
            raise map_httpx_error(exc, gateway_url=self._config.gateway_url) from exc

    def _download_capability(self, key: str, bucket: str | None) -> Mapping[str, Any]:
        """Ask UMRS for one object capability without exposing its URL."""
        body: dict[str, Any] = {"key": key}
        if bucket is not None:
            body["bucket"] = bucket
        capability = cast(
            "Mapping[str, Any]",
            self._json("POST", "/gw/files/download-capability", body=body),
        )
        _validate_download_capability(
            capability, key, bucket, getattr(self._config, "project_id", None)
        )
        return capability

    def _download_direct(
        self,
        capability: Mapping[str, Any],
        dest: str | Path | None,
        expected_sha256: str | None,
        timeout: float | None,
        key: str,
    ) -> bytes | None:
        """Fetch a capability with no platform credentials or redirect following."""
        url = cast(str, capability["url"])
        hasher = hashlib.sha256() if expected_sha256 is not None else None
        configured_timeout = cast(float, getattr(self._config, "timeout", 600.0))
        try:
            with _direct_http_client(
                timeout=timeout or configured_timeout,
                verify=getattr(self._config, "verify_ssl", True),
            ) as client:
                if dest is None:
                    return self._download_direct_bytes(client, url, hasher, expected_sha256, key)
                self._download_direct_to_path(client, url, Path(dest), hasher, expected_sha256, key)
                return None
        except (httpx.HTTPError, httpx.InvalidURL):
            # HTTP and URL exceptions can carry the signed request URL.
            _raise_direct_download_error("Direct object download failed")

    @staticmethod
    def _download_direct_bytes(
        client: Any, url: str, hasher: Any, expected_sha256: str | None, key: str
    ) -> bytes:
        """Read and verify an in-memory direct download."""
        response = client.get(url)
        _check_direct_download_response(response)
        content = cast(bytes, response.content)
        _update_download_hash(hasher, content)
        _verify_download_hash(hasher, expected_sha256, key)
        return content

    def _download_direct_to_path(
        self,
        client: Any,
        url: str,
        target: Path,
        hasher: Any,
        expected_sha256: str | None,
        key: str,
    ) -> None:
        """Stream direct bytes through the same atomic destination discipline."""
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(target.name + ".part")
        try:
            with client.stream("GET", url) as response:
                if getattr(response, "status_code", 0) >= 400:
                    response.read()
                _check_direct_download_response(response)
                self._stream_to_destination(response, partial, target, hasher, expected_sha256, key)
        finally:
            partial.unlink(missing_ok=True)

    @staticmethod
    def _stream_to_destination(
        response: Any,
        partial: Path,
        target: Path,
        hasher: Any,
        expected_sha256: str | None,
        key: str,
    ) -> None:
        """Verify streamed bytes before atomically replacing the destination."""
        try:
            with partial.open("wb") as handle:
                first_chunk = True
                for chunk in response.iter_bytes(chunk_size=8 * 1024 * 1024):
                    if first_chunk and _looks_like_html(chunk):
                        raise R4Error("Direct download returned HTML instead of object bytes")
                    first_chunk = False
                    _update_download_hash(hasher, chunk)
                    handle.write(chunk)
            _verify_download_hash(hasher, expected_sha256, key, partial)
            partial.replace(target)
        except Exception:
            partial.unlink(missing_ok=True)
            raise

    # ------------------------------------------------------------------
    # Owned buckets (ADR-079): the server performs every S3 call.
    # ------------------------------------------------------------------
    def _json(self, method: str, path: str, *, params=None, body=None, timeout=None) -> Any:
        import httpx

        from ._http import map_httpx_error

        headers = self._http.build_headers()
        headers["Accept"] = "application/json"
        try:
            with self._http._client(timeout or 60.0) as client:  # noqa: SLF001
                response = client.request(
                    method, self._url(path), params=params, json=body, headers=headers
                )
                raise_for_status(response)
                raise_if_web_login(response)
                return response.json()
        except httpx.RequestError as exc:
            raise map_httpx_error(exc, gateway_url=self._config.gateway_url) from exc

    def create_bucket(self, project: str, alias: str, model: str | None = None) -> dict[str, Any]:
        """Create (or re-confirm) your ``<user>.<project>.<alias>`` bucket and
        its ``-output`` pair (``POST /gw/buckets``)."""
        body: dict[str, str] = {"project": project, "alias": alias}
        if model is not None:
            body["model"] = model
        return self._json("POST", "/gw/buckets", body=body)

    def list_buckets(self) -> list[dict[str, Any]]:
        """Your personal and provisioned buckets (``GET /gw/buckets``)."""
        return list(self._json("GET", "/gw/buckets").get("buckets") or [])

    def bucket_status(self, bucket: str) -> dict[str, Any]:
        """The native object-pipeline status of ``bucket`` over HTTPS."""
        from urllib.parse import quote

        return cast(
            dict[str, Any],
            self._json("GET", f"/gw/buckets/{quote(bucket, safe='')}/status"),
        )

    def data_ready(self, bucket: str, objects: list[dict[str, Any]]) -> dict[str, Any]:
        """Submit uploaded object references to UMRS data-ready (ADR-128 A4).

        The response is returned unchanged so callers retain its request and
        linked job identities.
        """
        from urllib.parse import quote

        path = f"{self._api_prefix}/buckets/{quote(bucket, safe='')}/ready"
        body = {"objects": objects}
        return cast(dict[str, Any], self._json("POST", path, body=body))

    def lookup_uploads(
        self,
        bucket: str,
        files: list[dict[str, Any]],
        *,
        root_label: str = "root",
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        """Return server-verified states for local ``path/size/sha256`` entries.

        ADR-115 S5 exposes the UMRS lookup through the gateway. This is a
        read-only presence check: it neither uploads files nor creates a batch.
        """
        if not isinstance(root_label, str) or not root_label or len(root_label) > 64:
            raise ValueError("root_label must be a non-empty string of at most 64 characters")
        if not 1 <= len(files) <= 1000:
            raise ValueError("upload lookup requires between 1 and 1000 files")
        items = _lookup_items(files)
        # Keep the route on the existing mode-aware URL builder. The server
        # route is intentionally supplied by the ADR-115 server slice.
        path = "/gw/" + "uploads/lookup"
        return dict(
            self._json(
                "POST",
                path,
                body={
                    "bucket": bucket,
                    "root_label": root_label,
                    "batch_id": batch_id,
                    "items": items,
                },
            )
        )

    def create_multipart_upload(self, metadata: Mapping[str, Any]) -> dict[str, Any]:
        """Create a resumable intake upload from its declared metadata.

        The server response contains the upload identifier used by the part
        and resume operations. The metadata is sent unchanged as JSON; the
        server remains responsible for validating and persisting it.
        """
        # The ADR-115 server slice owns this route; the edge location lands
        # with that slice. Keep the client on the existing mode-aware builder.
        path = "/gw/" + "uploads/manifests"
        return dict(self._json("POST", path, body=dict(metadata)))

    def list_upload_manifests(
        self,
        bucket: str,
        *,
        prefix: str | None = None,
        status: str | None = None,
    ) -> dict[str, Any]:
        """List the caller's intake manifests, optionally filtered for resume."""
        params = {"bucket": bucket}
        if prefix is not None:
            params["prefix"] = prefix
        if status is not None:
            params["status"] = status
        path = "/gw/" + "uploads/manifests"
        return dict(self._json("GET", path, params=params))

    def get_upload_state(self, upload_id: str) -> dict[str, Any]:
        """Return the server state for an intake upload, including resume data."""
        from urllib.parse import quote

        path = "/gw/" + f"uploads/manifests/{quote(upload_id, safe='')}"
        return dict(self._json("GET", path))

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        """Complete the native multipart upload and queue checksum verification.

        UMRS answers ``verifying``; the durable record later becomes
        ``verified`` or ``mismatch``/``failed``.  This method does not wait
        for that asynchronous verdict.
        """
        from urllib.parse import quote

        path = "/gw/" + f"uploads/manifests/{quote(upload_id, safe='')}/complete"
        return dict(self._json("POST", path))

    def abort_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        """Abandon an intake upload and discard its received parts."""
        from urllib.parse import quote

        path = "/gw/" + f"uploads/manifests/{quote(upload_id, safe='')}"
        return dict(self._json("DELETE", path))

    def get_received_parts(self, upload_id: str) -> list[Any]:
        """Return the server's received-part list for an intake upload."""
        state = self.get_upload_state(upload_id)
        manifest = state.get("manifest", state)
        return list(manifest.get("received_parts") or [])

    def part_capability(
        self, upload_id: str, part_number: int, *, ttl_sec: int | None = None
    ) -> dict[str, Any]:
        """Obtain one signed direct-PUT capability for an intake part."""
        from urllib.parse import quote

        if isinstance(part_number, bool) or not isinstance(part_number, int) or part_number < 1:
            raise ValueError("part_number must be a positive integer")
        body = {"ttl_sec": ttl_sec} if ttl_sec is not None else None
        path = "/gw/" + (
            f"uploads/manifests/{quote(upload_id, safe='')}/parts/{part_number}/capability"
        )
        capability = self._json("POST", path, body=body)
        if not isinstance(capability, Mapping):
            raise R4Error("UMRS returned an invalid part capability")
        return _validate_part_capability(capability, upload_id, part_number)

    def put_direct_part(
        self,
        capability: Mapping[str, Any],
        body: bytes | Iterable[bytes],
        *,
        timeout: float | None = None,
    ) -> None:
        """PUT a part with only its signed headers, without following redirects."""
        url = capability["url"]
        headers = dict(capability["headers"])
        try:
            with _direct_http_client(
                timeout=timeout or self._config.timeout,
                verify=self._config.verify_ssl,
            ) as client:
                response = client.put(url, content=body, headers=headers)
            if response.status_code >= 300:
                _raise_direct_download_error("Direct part upload failed")
        except (httpx.HTTPError, httpx.InvalidURL):
            _raise_direct_download_error("Direct part upload failed")

    def upload_part(
        self,
        upload_id: str,
        part_number: int,
        body: Any,
        *,
        sha256: str,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        """Stream one numbered part through the gateway with its SHA-256.

        ``body`` is passed directly to httpx as streaming content. In
        particular, a file handle or byte iterator is not read into a
        temporary bytes object by this client.
        """
        from urllib.parse import quote

        import httpx

        from ._http import map_httpx_error

        if isinstance(part_number, bool) or not isinstance(part_number, int) or part_number < 1:
            raise ValueError("part_number must be a positive integer")
        if not isinstance(sha256, str) or not _SHA256_HEX_RE.fullmatch(sha256):
            raise ValueError("sha256 must be 64 lowercase hex characters")

        headers = self._http.build_headers()
        headers["Content-Type"] = "application/octet-stream"
        headers["X-Part-SHA256"] = sha256
        path = "/gw/" + f"uploads/manifests/{quote(upload_id, safe='')}/parts/{part_number}"
        try:
            with self._http._client(timeout) as client:  # noqa: SLF001
                response = client.put(self._url(path), content=body, headers=headers)
                raise_for_status(response)
                raise_if_web_login(response)
                return dict(response.json())
        except httpx.RequestError as exc:
            raise map_httpx_error(exc, gateway_url=self._config.gateway_url) from exc

    def list_objects(self, bucket: str, prefix: str = "") -> list[dict[str, Any]]:
        """Every object under *prefix* in a bucket you own (all pages)."""
        objects: list[dict[str, Any]] = []
        token: str | None = None
        seen_tokens: set[str] = set()
        while True:
            params = {"bucket": bucket, "prefix": prefix}
            if token:
                params["token"] = token
            page = self._json("GET", "/gw/files/list", params=params)
            objects.extend(page.get("objects") or [])
            next_token = page.get("next_token")
            if not next_token:
                return objects
            if next_token in seen_tokens:
                raise R4Error("UMRS returned a repeated pagination token")
            seen_tokens.add(next_token)
            token = next_token

    def list_level(
        self, bucket: str, prefix: str = "", *, provenance: bool = False
    ) -> dict[str, list[Any]]:
        """One folder level under *prefix* (ADR-115 D-4, ``delimiter=/``):
        ``{"prefixes": [...], "objects": [...]}`` over every page. With
        ``provenance`` each object carries its server-side provenance row
        (sha256 and its state; ``legacy`` when UMRS holds none)."""
        level: dict[str, list[Any]] = {"prefixes": [], "objects": []}
        params: dict[str, str] = {"bucket": bucket, "prefix": prefix, "delimiter": "/"}
        if provenance:
            params["fields"] = "provenance"
        seen_tokens: set[str] = set()
        while True:
            page = self._json("GET", "/gw/files/list", params=params)
            _validate_tree_level(page)
            level["prefixes"].extend(page.get("prefixes") or [])
            level["objects"].extend(page.get("objects") or [])
            token = page.get("next_token")
            if not token:
                return level
            if token in seen_tokens:
                raise R4Error("UMRS returned a repeated pagination token")
            seen_tokens.add(token)
            params["token"] = token

    def metadata(self, bucket: str, key: str) -> dict[str, Any]:
        """``bucket/key`` exactly as the bucket holds it (no project prefix):
        ContentType, ETag, size and provenance (``GET /gw/files/metadata/``)."""
        from urllib.parse import quote

        raw = quote(key.lstrip("/"), safe="/")
        return dict(self._json("GET", f"/gw/files/metadata/{raw}", params={"bucket": bucket}))
