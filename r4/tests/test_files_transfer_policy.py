"""ADR-128 D-2: downloads honour the site's transfer policy."""

from __future__ import annotations

import hashlib
import json
import traceback
from argparse import ArgumentParser, Namespace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
import pytest

from r4._cli.files import FilesCommand
from r4.errors import APIError, R4Error
from r4.files import FilesClient

SIGNED_URL = "https://objects.example.test/bucket/key?X-Amz-Signature=secret-signature"


def _client() -> FilesClient:
    client = FilesClient()
    client._config = SimpleNamespace(
        gateway_url="https://gateway.example.test",
        project_id="project",
        timeout=30.0,
        verify_ssl=True,
    )
    return client


def _capability(payload: bytes, *, key: str = "key") -> dict[str, object]:
    return {
        "mode": "direct",
        "method": "GET",
        "url": SIGNED_URL,
        "bucket": "bucket",
        "key": key,
        "ttl_sec": 300,
        "expires_at": "2099-01-01T00:00:00Z",
        "size": len(payload),
        "etag": "etag",
    }


def _response(
    body: bytes,
    *,
    status: int = 200,
    content_type: str = "application/octet-stream",
    headers: dict[str, str] | None = None,
) -> MagicMock:
    response = MagicMock()
    response.status_code = status
    response.is_error = status >= 400
    response.history = []
    response.is_stream_consumed = True
    response.is_closed = True
    response.headers = {"content-type": content_type, **(headers or {})}
    response.content = body
    response.iter_bytes.return_value = iter([body])
    return response


def _direct_http(response: MagicMock) -> MagicMock:
    direct = MagicMock()
    direct.get.return_value = response
    direct.stream.return_value.__enter__.return_value = response
    return direct


def _relay_http(payload: bytes) -> MagicMock:
    response = _response(payload)
    response.is_stream_consumed = False
    response.is_closed = False
    http = MagicMock()
    http.build_headers.return_value = {}
    http._client.return_value.__enter__.return_value.stream.return_value.__enter__.return_value = (
        response
    )
    return http


def _capability_error(status: int, code: str | None) -> APIError:
    body = {"detail": {"code": code, "message": "capability refused"}} if code else {}
    return APIError(
        "capability refused",
        status_code=status,
        response_body=json.dumps(body),
        error_code=code,
    )


def test_download_uses_direct_capability_when_policy_allows_it(tmp_path):
    payload = b"direct bytes\n"
    destination = tmp_path / "nested" / "result.bin"
    client = _client()
    direct = _direct_http(_response(payload))

    with (
        patch.object(client, "_json", return_value=_capability(payload)) as capability,
        patch.object(client, "_http") as relay,
        patch("r4.files._direct_http_client") as client_type,
    ):
        client_type.return_value.__enter__.return_value = direct
        result = client.download_file(
            "key",
            dest=destination,
            bucket="bucket",
            expected_sha256=hashlib.sha256(payload).hexdigest(),
        )

    assert result is None
    assert destination.read_bytes() == payload
    assert not destination.with_name(destination.name + ".part").exists()
    capability.assert_called_once_with(
        "POST", "/gw/files/download-capability", body={"key": "key", "bucket": "bucket"}
    )
    direct.stream.assert_called_once_with("GET", SIGNED_URL)
    relay._client.assert_not_called()
    client_type.assert_called_once_with(timeout=30.0, verify=True)


def test_direct_download_returns_verified_bytes_without_a_destination():
    payload = b"in-memory object"
    client = _client()
    direct = _direct_http(_response(payload))

    with (
        patch.object(client, "_json", return_value=_capability(payload)),
        patch("r4.files._direct_http_client") as client_type,
    ):
        client_type.return_value.__enter__.return_value = direct
        result = client.download_file(
            "key",
            bucket="bucket",
            transfer="direct",
            expected_sha256=hashlib.sha256(payload).hexdigest(),
        )

    assert result == payload
    direct.get.assert_called_once_with(SIGNED_URL)


def test_direct_download_uses_real_httpx_streaming_without_credentials(tmp_path):
    payload = b"real streaming response"
    destination = tmp_path / "result.bin"
    client = _client()
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, content=payload)

    transport = httpx.MockTransport(handler)
    real_client = httpx.Client
    with (
        patch.object(client, "_json", return_value=_capability(payload)),
        patch(
            "r4.files.httpx.Client",
            lambda **kwargs: real_client(transport=transport, **kwargs),
        ),
    ):
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    assert destination.read_bytes() == payload
    assert len(requests) == 1
    assert requests[0].headers.get("authorization") is None


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (409, "files.direct_not_configured"),
        (409, "intake.transfer_mode_not_allowed"),
        (404, None),
    ],
)
def test_auto_falls_back_to_relay_for_capability_policy(tmp_path, status, code):
    payload = b"relay bytes"
    destination = tmp_path / "result.bin"
    client = _client()
    relay = _relay_http(payload)

    with (
        patch.object(client, "_json", side_effect=_capability_error(status, code)),
        patch.object(client, "_http", relay),
        patch("r4.files._direct_http_client") as direct_type,
    ):
        assert client.download_file("key", dest=destination, bucket="bucket") is None

    assert destination.read_bytes() == payload
    direct_type.assert_not_called()
    assert relay._client.return_value.__enter__.return_value.stream.call_args.args[0] == "GET"
    assert relay._client.return_value.__enter__.return_value.stream.call_args.args[1].endswith(
        "/gw/files/download/key"
    )


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (409, "files.direct_not_configured"),
        (409, "intake.transfer_mode_not_allowed"),
        (404, None),
    ],
)
def test_direct_does_not_fall_back_when_capability_is_refused(tmp_path, status, code):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    relay = _relay_http(b"relay bytes")

    with (
        patch.object(client, "_json", side_effect=_capability_error(status, code)),
        patch.object(client, "_http", relay),
        patch("r4.files._direct_http_client") as direct_type,
        pytest.raises(R4Error),
    ):
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    assert destination.read_bytes() == b"original"
    relay._client.assert_not_called()
    direct_type.assert_not_called()


@pytest.mark.parametrize(
    ("status", "code"),
    [(401, None), (403, None), (404, "files.not_found")],
)
def test_auto_does_not_hide_capability_access_refusals(tmp_path, status, code):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    relay = _relay_http(b"relay bytes")

    with (
        patch.object(client, "_json", side_effect=_capability_error(status, code)),
        patch.object(client, "_http", relay),
        pytest.raises(R4Error),
    ):
        client.download_file("key", dest=destination, bucket="bucket")

    assert destination.read_bytes() == b"original"
    relay._client.assert_not_called()


def test_relay_never_asks_for_a_capability(tmp_path):
    payload = b"relay only"
    destination = tmp_path / "result.bin"
    client = _client()
    relay = _relay_http(payload)

    with (
        patch.object(client, "_json") as capability,
        patch.object(client, "_http", relay),
        patch("r4.files._direct_http_client") as direct_type,
    ):
        client.download_file("key", dest=destination, bucket="bucket", transfer="relay")

    assert destination.read_bytes() == payload
    capability.assert_not_called()
    direct_type.assert_not_called()


@pytest.mark.parametrize("transfer", ["", "AUTO", "presigned", None])
def test_invalid_transfer_mode_is_rejected_before_http(transfer):
    client = _client()
    with (
        patch.object(client, "_json") as capability,
        patch.object(client, "_http") as relay,
        pytest.raises(R4Error, match=r"transfer must be 'auto', 'relay', or 'direct'"),
    ):
        client.download_file("key", transfer=transfer)
    capability.assert_not_called()
    relay._client.assert_not_called()


def test_direct_checksum_mismatch_preserves_destination(tmp_path):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    direct = _direct_http(_response(b"new bytes"))

    with (
        patch.object(client, "_json", return_value=_capability(b"new bytes")),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error, match="sha256 mismatch"),
    ):
        client_type.return_value.__enter__.return_value = direct
        client.download_file("key", dest=destination, bucket="bucket", expected_sha256="0" * 64)

    assert destination.read_bytes() == b"original"
    assert not destination.with_name(destination.name + ".part").exists()


@pytest.mark.parametrize("status", [301, 302, 307, 308])
def test_direct_redirect_preserves_destination(tmp_path, status):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    direct = _direct_http(_response(b"redirect", status=status))

    with (
        patch.object(client, "_json", return_value=_capability(b"new bytes")),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error, match="redirect"),
    ):
        client_type.return_value.__enter__.return_value = direct
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    assert destination.read_bytes() == b"original"
    assert not destination.with_name(destination.name + ".part").exists()


def test_direct_login_page_preserves_destination(tmp_path):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    direct = _direct_http(
        _response(b"<!doctype html><title>Sign in</title>", content_type="text/html")
    )

    with (
        patch.object(client, "_json", return_value=_capability(b"new bytes")),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error, match="HTML"),
    ):
        client_type.return_value.__enter__.return_value = direct
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    assert destination.read_bytes() == b"original"
    assert not destination.with_name(destination.name + ".part").exists()


@pytest.mark.parametrize("status", [401, 403, 404, 500])
def test_direct_http_errors_do_not_leak_the_signed_url(tmp_path, status):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    response = _response(SIGNED_URL.encode(), status=status, content_type="text/plain")
    direct = _direct_http(response)

    with (
        patch.object(client, "_json", return_value=_capability(b"new bytes")),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error) as caught,
    ):
        client_type.return_value.__enter__.return_value = direct
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    rendered = "".join(traceback.format_exception(caught.value))
    assert SIGNED_URL not in rendered
    assert "secret-signature" not in rendered
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None
    assert destination.read_bytes() == b"original"


def test_direct_transport_error_does_not_leak_the_signed_url(tmp_path):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    request = httpx.Request("GET", SIGNED_URL)
    direct = MagicMock()
    direct.stream.side_effect = httpx.ConnectError("connection failed", request=request)

    with (
        patch.object(client, "_json", return_value=_capability(b"new bytes")),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error) as caught,
    ):
        client_type.return_value.__enter__.return_value = direct
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    rendered = "".join(traceback.format_exception(caught.value))
    assert SIGNED_URL not in rendered
    assert "secret-signature" not in rendered
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None
    assert destination.read_bytes() == b"original"


def test_malformed_capability_url_does_not_leak_the_signed_url(tmp_path):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    capability = _capability(b"new bytes")
    capability["url"] = (
        "https://objects.example.test:bad/bucket/key?X-Amz-Signature=secret-signature"
    )

    with (
        patch.object(client, "_json", return_value=capability),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error) as caught,
    ):
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    rendered = "".join(traceback.format_exception(caught.value))
    assert "secret-signature" not in rendered
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None
    client_type.assert_not_called()
    assert destination.read_bytes() == b"original"


def test_direct_invalid_url_error_does_not_leak_the_signed_url(tmp_path):
    destination = tmp_path / "result.bin"
    destination.write_bytes(b"original")
    client = _client()
    direct = MagicMock()
    direct.stream.side_effect = httpx.InvalidURL(f"Invalid URL: {SIGNED_URL}")

    with (
        patch.object(client, "_json", return_value=_capability(b"new bytes")),
        patch("r4.files._direct_http_client") as client_type,
        pytest.raises(R4Error) as caught,
    ):
        client_type.return_value.__enter__.return_value = direct
        client.download_file("key", dest=destination, bucket="bucket", transfer="direct")

    rendered = "".join(traceback.format_exception(caught.value))
    assert SIGNED_URL not in rendered
    assert "secret-signature" not in rendered
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None
    assert destination.read_bytes() == b"original"


def test_files_download_parser_defaults_to_auto_and_forwards_transfer(tmp_path):
    root = ArgumentParser()
    sub = root.add_subparsers()
    FilesCommand().register(sub)
    destination = tmp_path / "result.bin"
    parsed = root.parse_args(
        ["files", "download", "key", "--bucket", "bucket", "-o", str(destination)]
    )
    assert parsed.transfer == "auto"

    client = MagicMock()
    client.download_file.side_effect = lambda _key, *, dest, **_kwargs: Path(dest).write_bytes(b"x")
    with patch("r4._cli.files.FilesClient", return_value=client):
        assert FilesCommand().handle(parsed) == 0

    client.download_file.assert_called_once_with(
        "key", dest=destination, bucket="bucket", transfer="auto"
    )


def test_recursive_download_forwards_transfer(tmp_path):
    client = MagicMock()
    client.list_objects.return_value = [{"key": "prefix/one.bin"}]
    client.download_file.side_effect = lambda _key, *, dest, **_kwargs: Path(dest).write_bytes(b"x")
    args = Namespace(
        key="prefix/",
        bucket="bucket",
        recursive=True,
        output=str(tmp_path),
        sha256=None,
        transfer="direct",
    )

    with patch("r4._cli.files.FilesClient", return_value=client):
        assert FilesCommand()._cmd_download_tree(args) == 0
    client.download_file.assert_called_once_with(
        "prefix/one.bin",
        dest=tmp_path / "one.bin",
        bucket="bucket",
        transfer="direct",
    )
