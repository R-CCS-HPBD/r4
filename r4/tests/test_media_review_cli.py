"""Offline pins for the ADR-115 D-11 create-only review upload client."""

from __future__ import annotations

from argparse import Namespace
from unittest.mock import MagicMock, patch

import httpx

from r4._cli.media import MediaCommand
from r4.errors import APIError


def test_media_review_uploads_create_only_record(tmp_path, monkeypatch, capsys):
    document = b'{\n  "note": "keep this formatting", "score": 3\n}\n'
    source = tmp_path / "review.json"
    source.write_bytes(document)
    bucket = "research-output"
    key = "reviews/run-1/review.json"
    requests = []

    def upload(request):
        if request.url.path == "/ready":
            return httpx.Response(200, json={"api_prefix": "/gw"})
        requests.append((request, request.read()))
        return httpx.Response(
            200,
            json={
                "bucket": bucket,
                "key": key,
                "uri": f"s3://{bucket}/{key}",
                "size": len(document),
            },
        )

    def request(self, method, url, **kwargs):
        for option in ("auth", "timeout", "follow_redirects"):
            kwargs.pop(option, None)
        return upload(httpx.Request(method, url, **kwargs))

    monkeypatch.setattr(httpx.Client, "request", request)
    parser = MediaCommand().register(_subparsers())
    args = parser.parse_args(["review", str(source), "--bucket", bucket, "--key", key])

    assert args.handler(args) == 0
    assert len(requests) == 1
    request, content = requests[0]
    assert request.url.path == "/gw/files/upload"
    body = content.decode()
    assert 'name="create_only"\r\n\r\ntrue\r\n' in body
    assert f'name="bucket"\r\n\r\n{bucket}\r\n' in body
    assert f'name="key"\r\n\r\n{key}\r\n' in body
    assert document.decode() in body
    assert f"s3://{bucket}/{key}" in capsys.readouterr().out


def test_media_review_conflict_is_an_error_without_retry(tmp_path, monkeypatch, capsys):
    source = tmp_path / "review.json"
    source.write_text('{"note": "unchanged"}')
    client = MagicMock()
    client.upload_file.side_effect = APIError("Review record already exists", status_code=409)
    monkeypatch.setattr("r4.files.FilesClient", lambda: client)
    args = Namespace(
        media_command="review",
        path=source,
        bucket="research-output",
        key="reviews/run-1/review.json",
    )

    assert MediaCommand().handle(args) == 1
    client.upload_file.assert_called_once_with(
        source,
        key="reviews/run-1/review.json",
        bucket="research-output",
        create_only=True,
    )
    assert "already exists" in capsys.readouterr().err


def test_media_review_requires_reviews_key(tmp_path, capsys):
    source = tmp_path / "review.json"
    source.write_text("{}")
    args = Namespace(
        media_command="review",
        path=source,
        bucket="research-output",
        key="other/review.json",
    )

    with patch("r4.files.FilesClient") as files_client:
        assert MediaCommand().handle(args) == 2
    files_client.assert_not_called()
    assert "reviews/" in capsys.readouterr().err


def _subparsers():
    from argparse import ArgumentParser

    return ArgumentParser().add_subparsers()
