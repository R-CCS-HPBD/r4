"""S-3: WebDAV folders enter the intake with client-lane provenance."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import threading
from argparse import ArgumentParser, Namespace
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any
from unittest.mock import patch
from urllib.parse import unquote, urlsplit

import requests

from r4._cli import sources_pull
from r4.files import _validate_lookup_entry

_USERNAME = "researcher"
_PASSWORD = "test-only-webdav-secret"
_SOURCE_ID = "src-0123456789abcdef"
_FILES = {
    "alpha.txt": b"alpha from WebDAV\n",
    "nested/beta.bin": b"\x00\x01beta from WebDAV\xff",
    "nested/rejected.dat": b"rejected WebDAV content\n",
}


class _WebDAVHandler(BaseHTTPRequestHandler):
    """Small read-only WebDAV fixture; no external service is contacted."""

    server: Any

    def log_message(self, format: str, *args: Any) -> None:
        self.server.log_lines.append(format % args)

    def _record(self, body: bytes = b"") -> None:
        self.server.request_bodies.append(body)
        self.server.request_paths.append((self.command, self.path))

    def _authorized(self) -> bool:
        expected = base64.b64encode(f"{_USERNAME}:{_PASSWORD}".encode()).decode()
        if self.headers.get("Authorization") == f"Basic {expected}":
            return True
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="test"')
        self.end_headers()
        return False

    def do_PROPFIND(self) -> None:  # noqa: N802 - HTTP handler API
        length = int(self.headers.get("Content-Length", "0"))
        self._record(self.rfile.read(length))
        if not self._authorized():
            return
        path = unquote(urlsplit(self.path).path)
        if path == "/dav/data/":
            responses = [
                _response("/dav/data/", directory=True),
                _response("/dav/data/alpha.txt", _FILES["alpha.txt"]),
                _response("/dav/data/nested/", directory=True),
            ]
        elif path == "/dav/data/nested/":
            responses = [
                _response("/dav/data/nested/", directory=True),
                _response("/dav/data/nested/beta.bin", _FILES["nested/beta.bin"]),
                _response("/dav/data/nested/rejected.dat", _FILES["nested/rejected.dat"]),
            ]
        elif path.removeprefix("/dav/data/") in _FILES:
            name = path.removeprefix("/dav/data/")
            responses = [_response(path, _FILES[name])]
        else:
            self.send_error(404)
            return
        body = (
            '<?xml version="1.0"?><d:multistatus '
            'xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">'
            + "".join(responses)
            + "</d:multistatus>"
        ).encode()
        self.send_response(207)
        self.send_header("Content-Type", "application/xml")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802 - HTTP handler API
        self._record()
        if not self._authorized():
            return
        name = unquote(urlsplit(self.path).path).removeprefix("/dav/data/")
        content = _FILES.get(name)
        if content is None:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


def _response(href: str, content: bytes = b"", directory: bool = False) -> str:
    resource = "<d:collection/>" if directory else ""
    size = "" if directory else f"<d:getcontentlength>{len(content)}</d:getcontentlength>"
    checksum = ""
    if content:
        checksum = (
            "<oc:checksums><oc:checksum>SHA256:"
            + hashlib.sha256(content).hexdigest()
            + "</oc:checksum></oc:checksums>"
        )
    etag = "folder" if directory else href.rsplit("/", 1)[-1] + "-v1"
    return (
        f"<d:response><d:href>{href}</d:href><d:propstat><d:prop>"
        f"<d:resourcetype>{resource}</d:resourcetype>{size}"
        f'<d:getetag>"{etag}"</d:getetag>{checksum}'
        "</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
    )


class _FakeIntake:
    def __init__(self) -> None:
        self.created: list[dict[str, Any]] = []
        self.parts: list[tuple[str, int, bytes]] = []
        self.completed: list[str] = []
        self.lookup_calls: list[dict[str, Any]] = []
        self.verified: set[str] = set()
        self._manifests: dict[str, dict[str, Any]] = {}

    def lookup_uploads(
        self, bucket: str, files: list[dict[str, Any]], **kwargs: Any
    ) -> dict[str, Any]:
        self.lookup_calls.append({"bucket": bucket, "files": files, **kwargs})
        return {
            "items": [
                {
                    "rel_path": item["path"],
                    "state": ("present_verified" if item["sha256"] in self.verified else "absent"),
                    "size": item["size"],
                    "sha256": item["sha256"],
                }
                for item in files
            ]
        }

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        self.created.append(metadata)
        upload_id = f"upload-{len(self.created)}"
        self._manifests[upload_id] = metadata
        return {
            "manifest": {
                "manifest_id": upload_id,
                "status": "created",
                "received_parts": [],
            }
        }

    def get_received_parts(self, upload_id: str) -> list[int]:
        return []

    def upload_part(
        self, upload_id: str, part_number: int, body: Any, **kwargs: Any
    ) -> dict[str, Any]:
        content = b"".join(body)
        self.parts.append((upload_id, part_number, content))
        return {"etag": hashlib.sha256(content).hexdigest(), "part_number": part_number}

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.completed.append(upload_id)
        self.verified.add(self._manifests[upload_id]["sha256_declared"])
        return {"status": "verified", "manifest": {"manifest_id": upload_id}}


class _StrictIntake(_FakeIntake):
    def lookup_uploads(
        self, bucket: str, files: list[dict[str, Any]], **kwargs: Any
    ) -> dict[str, Any]:
        for entry in files:
            _validate_lookup_entry(entry)
        return super().lookup_uploads(bucket, files, **kwargs)


def _server() -> tuple[HTTPServer, threading.Thread]:
    server = HTTPServer(("127.0.0.1", 0), _WebDAVHandler)
    server.request_bodies = []
    server.request_paths = []
    server.log_lines = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def _args(url: str) -> Namespace:
    return Namespace(
        sources_command="pull",
        webdav_url=url,
        remote_dir="/data",
        source_id=_SOURCE_ID,
        bucket="research-inputs",
        batch=None,
        select=[],
        username=None,
    )


def test_pull_imports_each_remote_file_once_with_its_origin(monkeypatch, capsys) -> None:
    server, thread = _server()
    intake = _FakeIntake()
    monkeypatch.setenv("R4_WEBDAV_USERNAME", _USERNAME)
    monkeypatch.setenv("R4_WEBDAV_PASSWORD", _PASSWORD)
    monkeypatch.setattr(sources_pull, "FilesClient", lambda: intake)
    url = f"http://127.0.0.1:{server.server_port}/dav"
    try:
        assert sources_pull.SourcesPullCommand().handle(_args(url)) == 0
        first_output = capsys.readouterr()
        assert sources_pull.SourcesPullCommand().handle(_args(url)) == 0
        second_output = capsys.readouterr()
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    _assert_imported_once(intake, server, first_output, second_output)


def test_injected_session_uses_s1_webdav_adapter() -> None:
    server, thread = _server()
    intake = _FakeIntake()
    session = requests.Session()
    url = f"http://127.0.0.1:{server.server_port}/dav"
    try:
        sources_pull.pull(
            url,
            "/data",
            client=intake,
            credential=(_USERNAME, _PASSWORD),
            session=session,
        )
    finally:
        session.close()
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    assert session.auth == (_USERNAME, _PASSWORD)
    assert len(intake.created) == len(_FILES)
    assert len(intake.completed) == len(_FILES)
    assert {create["origin"]["remote_path"] for create in intake.created} == set(_FILES)


def test_pull_namespaces_intake_root_by_source_id() -> None:
    server, thread = _server()
    intake = _FakeIntake()
    session = requests.Session()
    selected = ["alpha.txt", "nested/beta.bin"]
    try:
        results = sources_pull.pull(
            f"http://127.0.0.1:{server.server_port}/dav",
            "/data",
            source_id=_SOURCE_ID,
            client=intake,
            credential=(_USERNAME, _PASSWORD),
            session=session,
            select=selected,
        )
    finally:
        session.close()
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    assert [result["path"] for result in results] == selected
    assert len(intake.created) == len(selected)
    for create in intake.created:
        assert create["key"].startswith(f"intake/local/{_SOURCE_ID}/")
        assert create["root_label"] == _SOURCE_ID
        assert create["origin"]["source_id"] == _SOURCE_ID


def test_pull_without_source_uses_webdav_root() -> None:
    server, thread = _server()
    intake = _FakeIntake()
    session = requests.Session()
    try:
        sources_pull.pull(
            f"http://127.0.0.1:{server.server_port}/dav",
            "/data",
            client=intake,
            credential=(_USERNAME, _PASSWORD),
            session=session,
            select=["alpha.txt", "nested/beta.bin"],
        )
    finally:
        session.close()
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    assert len(intake.created) == 2
    for create in intake.created:
        assert create["key"].startswith("intake/local/webdav/")
        assert create["root_label"] == "webdav"
        assert create["origin"]["source_id"] is None


def test_pull_select_filters_before_download(monkeypatch, capsys) -> None:
    server, thread = _server()
    intake = _FakeIntake()
    monkeypatch.setenv("R4_WEBDAV_USERNAME", _USERNAME)
    monkeypatch.setenv("R4_WEBDAV_PASSWORD", _PASSWORD)
    monkeypatch.setattr(sources_pull, "FilesClient", lambda: intake)
    url = f"http://127.0.0.1:{server.server_port}/dav"
    try:
        args = _args(url)
        args.select = ["*.txt", "nested/*.bin"]
        assert sources_pull.SourcesPullCommand().handle(args) == 0
        output = capsys.readouterr()
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    _assert_selected_import(intake, server, output)


def test_pull_skips_download_of_verified_remote_file() -> None:
    server, thread = _server()
    intake = _FakeIntake()
    session = requests.Session()
    try:
        first, second = _pull_twice(server, intake, session)
    finally:
        session.close()
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    expected_first = [{"path": path, "status": "verified"} for path in sorted(_FILES)]
    expected_second = [{"path": path, "status": "present_verified"} for path in sorted(_FILES)]
    expected_gets = [f"/dav/data/{path}" for path in _FILES]
    assert (first, second) == (expected_first, expected_second)
    assert [path for method, path in server.request_paths if method == "GET"] == expected_gets
    assert len(intake.created) == len(_FILES)


def test_pull_forwards_one_batch_to_lookup_and_upload() -> None:
    server, thread = _server()
    session = requests.Session()
    batch_id = "batch-webdav-1"
    parser = ArgumentParser()
    sources_pull.SourcesPullCommand().register(parser.add_subparsers(dest="command"))
    parsed = parser.parse_args(
        ["sources", "pull", "https://example.test/dav", "/data", "--batch", batch_id]
    )
    assert parsed.batch == batch_id
    try:
        with patch.object(sources_pull, "push_entry", wraps=sources_pull.push_entry) as push:
            intake = _FakeIntake()
            sources_pull.pull(
                f"http://127.0.0.1:{server.server_port}/dav",
                "/data",
                client=intake,
                credential=(_USERNAME, _PASSWORD),
                session=session,
                batch_id=parsed.batch,
            )
            no_batch = _FakeIntake()
            sources_pull.pull(
                f"http://127.0.0.1:{server.server_port}/dav",
                "/data",
                client=no_batch,
                credential=(_USERNAME, _PASSWORD),
                session=session,
            )
    finally:
        session.close()
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    _assert_batch_forwarding(intake, push.call_args_list, batch_id)
    _assert_no_batch_forwarding(no_batch, push.call_args_list)


def _assert_batch_forwarding(intake: _FakeIntake, calls: list[Any], batch_id: str) -> None:
    assert len(intake.lookup_calls) == 1
    assert len(intake.lookup_calls[0]["files"]) == len(_FILES)
    assert intake.lookup_calls[0]["batch_id"] == batch_id
    batch_calls = calls[: len(_FILES)]
    assert [call.kwargs["batch_id"] for call in batch_calls] == [batch_id] * len(_FILES)
    assert all(create["batch_id"] == batch_id for create in intake.created)


def _assert_no_batch_forwarding(no_batch: _FakeIntake, calls: list[Any]) -> None:
    no_batch_calls = calls[len(_FILES) :]
    assert len(no_batch_calls) == len(_FILES)
    assert all("batch_id" not in call.kwargs for call in no_batch_calls)
    assert len(no_batch.lookup_calls) == 1
    assert "batch_id" not in no_batch.lookup_calls[0]
    assert all("batch_id" not in create for create in no_batch.created)


def _pull_twice(
    server: HTTPServer, intake: _FakeIntake, session: requests.Session
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    url = f"http://127.0.0.1:{server.server_port}/dav"
    results = [
        sources_pull.pull(
            url,
            "/data",
            client=intake,
            credential=(_USERNAME, _PASSWORD),
            session=session,
        )
        for _ in range(2)
    ]
    return results[0], results[1]


def test_pull_downloads_changed_and_unidentified_remote_files(monkeypatch: Any) -> None:
    server, thread = _server()
    intake = _StrictIntake()
    session = requests.Session()
    url = f"http://127.0.0.1:{server.server_port}/dav"
    original_checksum = sources_pull._remote_checksum
    try:
        sources_pull.pull(
            url,
            "/data",
            client=intake,
            credential=(_USERNAME, _PASSWORD),
            session=session,
        )
        monkeypatch.setitem(_FILES, "alpha.txt", b"changed alpha from WebDAV\n")

        def checksum(source: Any, remote: Any) -> str | None:
            if remote.path == "nested/beta.bin":
                return None
            return original_checksum(source, remote)

        monkeypatch.setattr(sources_pull, "_remote_checksum", checksum)
        second = sources_pull.pull(
            url,
            "/data",
            client=intake,
            credential=(_USERNAME, _PASSWORD),
            session=session,
        )
    finally:
        session.close()
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    _assert_changed_and_unidentified_import(intake, server, second)


def _assert_changed_and_unidentified_import(
    intake: _FakeIntake, server: HTTPServer, results: list[dict[str, str]]
) -> None:
    assert results == [
        {"path": "alpha.txt", "status": "verified"},
        {"path": "nested/beta.bin", "status": "present_verified"},
        {"path": "nested/rejected.dat", "status": "present_verified"},
    ]
    gets = [path for method, path in server.request_paths if method == "GET"]
    assert gets.count("/dav/data/alpha.txt") == 2
    assert gets.count("/dav/data/nested/beta.bin") == 2
    assert gets.count("/dav/data/nested/rejected.dat") == 1
    assert len(intake.created) == len(_FILES) + 1


def _assert_selected_import(intake: _FakeIntake, server: HTTPServer, output: Any) -> None:
    selected = ["alpha.txt", "nested/beta.bin"]
    assert output.out == "alpha.txt\tverified\nnested/beta.bin\tverified\n"
    assert [entry["client_relpath"] for entry in intake.created] == selected
    assert len(intake.completed) == len(selected)
    assert [entry["path"] for entry in intake.lookup_calls[0]["files"]] == selected
    _assert_selected_gets(server)
    by_path = {body["client_relpath"]: body for body in intake.created}
    assert set(by_path) == set(selected)
    _assert_origin(by_path["alpha.txt"], "alpha.txt", _FILES["alpha.txt"])
    _assert_origin(by_path["nested/beta.bin"], "nested/beta.bin", _FILES["nested/beta.bin"])


def _assert_selected_gets(server: HTTPServer) -> None:
    gets = [path for method, path in server.request_paths if method == "GET"]
    assert gets == ["/dav/data/alpha.txt", "/dav/data/nested/beta.bin"]
    assert not any("rejected.dat" in path for path in gets)


def _assert_lookups(intake: _FakeIntake) -> None:
    expected = {
        "bucket": "research-inputs",
        "files": _expected_lookup(),
        "root_label": _SOURCE_ID,
    }
    assert intake.lookup_calls == [expected, expected]


def _assert_imported_once(
    intake: _FakeIntake, server: HTTPServer, first_output: Any, second_output: Any
) -> None:
    assert len(intake.created) == len(_FILES)
    assert len(intake.parts) == len(_FILES)
    assert len(intake.completed) == len(_FILES)
    _assert_lookups(intake)
    by_path = {body["client_relpath"]: body for body in intake.created}
    assert set(by_path) == set(_FILES)
    for path, content in _FILES.items():
        _assert_origin(by_path[path], path, content)
    expected_second_output = "".join(f"{path}\tpresent_verified\n" for path in _FILES)
    assert second_output.out == expected_second_output
    _assert_credential_stayed_local(server, first_output, second_output, intake.created)


def _expected_lookup() -> list[dict[str, Any]]:
    return [
        {"path": path, "size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
        for path, content in sorted(_FILES.items())
    ]


def _assert_origin(body: dict[str, Any], path: str, content: bytes) -> None:
    digest = hashlib.sha256(content).hexdigest()
    assert body["origin"] == {
        "kind": "webdav",
        "source_id": _SOURCE_ID,
        "lane": "client",
        "remote_path": path,
        "remote_version": f'"{path.rsplit("/", 1)[-1]}-v1"',
        "remote_checksum": f"SHA256:{digest}",
    }
    assert body["sha256_declared"] == digest


def _assert_credential_stayed_local(server: HTTPServer, *outputs: Any) -> None:
    assert all(_PASSWORD not in output.out + output.err for output in outputs[:-1])
    assert all(_PASSWORD not in body.decode(errors="replace") for body in server.request_bodies)
    assert all(_PASSWORD not in line for line in server.log_lines)
    assert _PASSWORD not in json.dumps(outputs[-1])


def test_keyring_password_is_redacted_from_cli_errors(monkeypatch, capsys) -> None:
    monkeypatch.setenv("R4_WEBDAV_USERNAME", _USERNAME)
    for name in sources_pull._PASSWORD_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(sources_pull, "_keyring_password", lambda username: _PASSWORD)

    def fail_pull(*args: Any, credential: tuple[str, str] | None = None, **kwargs: Any) -> None:
        assert credential == (_USERNAME, _PASSWORD)
        raise RuntimeError(f"WebDAV session rejected password {_PASSWORD}")

    monkeypatch.setattr(sources_pull, "pull", fail_pull)

    assert sources_pull.SourcesPullCommand().handle(_args("https://example.test/dav")) == 1
    output = capsys.readouterr()
    assert _PASSWORD not in output.err
    assert "[redacted]" in output.err


def test_lookup_chunks_large_remote_listings() -> None:
    intake = _FakeIntake()
    entries = [{"path": f"file-{index}", "size": 1, "sha256": str(index)} for index in range(1001)]
    intake.verified.add("0")

    verified = sources_pull._verified_paths(
        intake, "bucket", entries, root_label="root", batch_id="batch-large"
    )

    assert verified == {"file-0"}
    assert [len(call["files"]) for call in intake.lookup_calls] == [1000, 1]
    assert [call["batch_id"] for call in intake.lookup_calls] == ["batch-large", "batch-large"]


def test_lookup_mismatched_identity_is_not_skipped(monkeypatch) -> None:
    contents = {
        "path.txt": b"path",
        "size.txt": b"size",
        "digest.txt": b"digest",
        "matching.txt": b"matching",
    }

    class _Source:
        def list(self, _path: str = "") -> list[Any]:
            return [
                sources_pull._RemoteEntry(path, False, len(content), None)
                for path, content in contents.items()
            ]

        def checksum(self, path: str) -> str:
            return f"SHA256:{hashlib.sha256(contents[path]).hexdigest()}"

        def open(self, path: str) -> io.BytesIO:
            return io.BytesIO(contents[path])

    intake = _FakeIntake()
    intake.verified = {hashlib.sha256(content).hexdigest() for content in contents.values()}
    original_lookup = intake.lookup_uploads
    mutations = {
        "path.txt": {"rel_path": "unrequested.txt"},
        "size.txt": {"size": len(contents["size.txt"]) + 1},
        "digest.txt": {"sha256": "0" * 64},
    }

    def lookup(bucket: str, files: list[dict[str, Any]], **kwargs: Any) -> dict[str, Any]:
        response = original_lookup(bucket, files, **kwargs)
        for item in response["items"]:
            item.update(mutations.get(item["rel_path"], {}))
        return response

    intake.lookup_uploads = lookup
    monkeypatch.setattr(sources_pull, "_source_for_pull", lambda *_args: (_Source(), None))

    results = sources_pull.pull(
        "https://example.test/dav",
        "/data",
        source_id=_SOURCE_ID,
        bucket="bucket",
        client=intake,
        credential=("test-user", "test-password"),
        batch_id="batch-identity",
    )

    assert {result["path"]: result["status"] for result in results} == {
        "path.txt": "verified",
        "size.txt": "verified",
        "digest.txt": "verified",
        "matching.txt": "present_verified",
    }
    assert {body["client_relpath"] for body in intake.created} == {
        "path.txt",
        "size.txt",
        "digest.txt",
    }
