"""ADR-128 A5d: direct intake part capabilities and streaming part PUTs."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import pytest

from r4.errors import APIError, R4Error
from r4.files import FilesClient, intake_part_falls_back_to_relay

SIGNED_URL = "https://objects.example.test/bucket/key?X-Amz-Signature=secret-signature"
URL_QUERY = "X-Amz-Signature=secret-signature"


def _client() -> FilesClient:
    client = FilesClient()
    client._config = SimpleNamespace(
        gateway_url="https://gateway.example.test",
        project_id="project",
        timeout=30.0,
        verify_ssl=True,
    )
    return client


def _capability() -> dict[str, object]:
    return {
        "status": "ok",
        "mode": "direct",
        "method": "PUT",
        "url": SIGNED_URL,
        "headers": {"Content-Length": "5"},
        "manifest_id": "ul-1",
        "part": 2,
        "size_bytes": 5,
        "ttl_sec": 300,
        "expires_at": "2026-12-25T00:05:00Z",
    }


def _error(status: int, code: str | None) -> APIError:
    body = {"error": {"code": code}} if code else {}
    return APIError(
        "request failed",
        status_code=status,
        response_body=json.dumps(body),
        error_code=code,
    )


def test_part_capability_posts_without_a_body():
    client = _client()
    capability = _capability()

    with patch.object(client, "_json", return_value=capability) as request:
        assert client.part_capability("ul-1", 2) == capability

    request.assert_called_once_with(
        "POST", "/gw/uploads/manifests/ul-1/parts/2/capability", body=None
    )


def test_part_capability_posts_only_the_requested_lifetime():
    client = _client()

    with patch.object(client, "_json", return_value=_capability()) as request:
        client.part_capability("ul-1", 2, ttl_sec=60)

    request.assert_called_once_with(
        "POST",
        "/gw/uploads/manifests/ul-1/parts/2/capability",
        body={"ttl_sec": 60},
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        pytest.param("mode", "relay", id="relay-mode"),
        pytest.param("method", "POST", id="wrong-method"),
        pytest.param("manifest_id", "ul-2", id="wrong-manifest"),
        pytest.param("part", 3, id="wrong-part"),
        pytest.param("size_bytes", -1, id="negative-size"),
        pytest.param("size_bytes", True, id="boolean-size"),
        pytest.param("size_bytes", 5.0, id="non-integer-size"),
        pytest.param("headers", ["Content-Length", "5"], id="headers-not-object"),
        pytest.param("headers", {"Content-Length": 5}, id="non-string-header"),
        pytest.param("url", SIGNED_URL.replace("https://", "http://"), id="http-url"),
        pytest.param("url", SIGNED_URL.replace("https://", "https://alice@"), id="url-user"),
        pytest.param("url", SIGNED_URL.replace("https://", "https://:secret@"), id="url-password"),
        pytest.param(
            "url", SIGNED_URL.replace("https://objects.example.test", "https:///"), id="no-host"
        ),
    ],
)
def test_part_capability_refuses_an_invalid_answer_without_exposing_its_url(field, value):
    client = _client()
    capability = _capability()
    capability[field] = value

    with patch.object(client, "_json", return_value=capability):
        with pytest.raises(R4Error) as caught:
            client.part_capability("ul-1", 2)

    assert SIGNED_URL not in str(caught.value)
    if field == "url":
        assert str(value) not in str(caught.value)


@pytest.mark.parametrize("part_number", [0, -1, True])
def test_part_capability_refuses_an_invalid_part_before_requesting(part_number):
    client = _client()

    with patch.object(client, "_json") as request:
        with pytest.raises(ValueError, match="part_number"):
            client.part_capability("ul-1", part_number)

    request.assert_not_called()


def test_put_direct_part_streams_with_only_the_signed_content_length():
    client = _client()
    requests: list[httpx.Request] = []

    def receive(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200)

    direct = httpx.Client(transport=httpx.MockTransport(receive))
    with patch("r4.files._direct_http_client", return_value=direct) as client_factory:
        assert client.put_direct_part(_capability(), iter([b"ab", b"cde"])) is None

    client_factory.assert_called_once_with(timeout=30.0, verify=True)
    assert len(requests) == 1
    request = requests[0]
    assert request.method == "PUT"
    assert request.url == httpx.URL(SIGNED_URL)
    assert request.headers["Content-Length"] == "5"
    forbidden = {"Transfer-Encoding", "Authorization", "X-API-Key", "X-Project-ID", "X-Part-SHA256"}
    assert not forbidden.intersection(request.headers)
    assert request.content == b"abcde"


def _assert_sanitized(error: R4Error) -> None:
    assert SIGNED_URL not in str(error)
    assert URL_QUERY not in str(error)
    assert SIGNED_URL not in repr(error.__cause__)
    assert URL_QUERY not in repr(error.__cause__)
    assert SIGNED_URL not in repr(error.__context__)
    assert URL_QUERY not in repr(error.__context__)


def test_put_direct_part_sanitizes_a_store_refusal():
    client = _client()

    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, text=f"store refused {SIGNED_URL}")

    direct = httpx.Client(transport=httpx.MockTransport(refuse))
    with patch("r4.files._direct_http_client", return_value=direct):
        with pytest.raises(R4Error) as caught:
            client.put_direct_part(_capability(), b"abcde")

    _assert_sanitized(caught.value)


def test_put_direct_part_does_not_follow_a_redirect():
    client = _client()
    requests: list[httpx.Request] = []

    def redirect(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(307, headers={"Location": SIGNED_URL})

    direct = httpx.Client(transport=httpx.MockTransport(redirect))
    with patch("r4.files._direct_http_client", return_value=direct):
        with pytest.raises(R4Error) as caught:
            client.put_direct_part(_capability(), b"abcde")

    assert len(requests) == 1
    _assert_sanitized(caught.value)


def test_put_direct_part_sanitizes_a_connection_error():
    client = _client()

    def disconnect(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot connect to {SIGNED_URL}", request=request)

    direct = httpx.Client(transport=httpx.MockTransport(disconnect))
    with patch("r4.files._direct_http_client", return_value=direct):
        with pytest.raises(R4Error) as caught:
            client.put_direct_part(_capability(), iter([b"ab", b"cde"]))

    _assert_sanitized(caught.value)


@pytest.mark.parametrize(
    ("status", "code", "expected"),
    [
        pytest.param(409, "files.direct_not_configured", True, id="not-configured"),
        pytest.param(409, "intake.transfer_mode_not_allowed", True, id="mode-refused"),
        pytest.param(404, None, True, id="old-server"),
        pytest.param(409, "intake.conflict", False, id="conflict"),
        pytest.param(404, "intake.not_found", False, id="not-found"),
        pytest.param(500, None, False, id="server-error"),
    ],
)
def test_intake_part_falls_back_to_relay(status, code, expected):
    assert intake_part_falls_back_to_relay(_error(status, code)) is expected
