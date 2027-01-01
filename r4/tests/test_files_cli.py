"""Regression tests for `r4 files upload/download` CLI verbs.

The files surface is the Phase-2l canonical data transfer path. These
existing client tests pin the relay route explicitly; direct-transfer policy
is covered by ``test_files_transfer_policy.py``.
"""

from __future__ import annotations

import hashlib
from argparse import Namespace
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from r4._cli.files import FilesCommand, cmd_files


@pytest.fixture
def anyio_backend():
    return "asyncio"


# ----------------------------------------------------------------------
# FilesClient smoke (mocked HTTP)
# ----------------------------------------------------------------------


def test_files_client_upload(tmp_path):
    """FilesClient.upload_file posts multipart to /gw/files/upload."""
    from r4.files import FilesClient

    fixture = tmp_path / "clip.mp4"
    fixture.write_bytes(b"fake video bytes")

    client = FilesClient()
    mock_response = MagicMock()
    mock_response.json.return_value = {
        "key": "default/clips/clip.mp4",
        "bucket": "r4-data",
        "uri": "s3://r4-data/default/clips/clip.mp4",
        "size": 16,
    }

    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.post.return_value = mock_response

        # Mock raise_for_status to avoid httpx internals on MagicMock
        with patch("r4.files.raise_for_status"):
            result = client.upload_file(fixture, key="clips/clip.mp4", purpose="video")

    assert result["key"] == "default/clips/clip.mp4"
    ctx.post.assert_called_once()
    assert "/gw/files/upload" in ctx.post.call_args[0][0]


def test_files_client_download_writes_file(tmp_path):
    """FilesClient.download_file streams via GET and writes dest."""
    from r4.files import FilesClient

    client = FilesClient()
    mock_response = MagicMock()
    mock_response.is_error = False
    mock_response.iter_bytes.return_value = [b"raw ", b"bytes"]

    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.stream.return_value.__enter__.return_value = mock_response

        dest = tmp_path / "sub" / "out.bin"
        result = client.download_file(
            "some/key", dest=dest, bucket="r4-data-output", transfer="relay"
        )

    assert result is None
    assert dest.read_bytes() == b"raw bytes"  # streamed to disk, parent created
    assert not (tmp_path / "sub" / "out.bin.part").exists()
    ctx.stream.assert_called_once()
    assert "/gw/files/download/some/key" in ctx.stream.call_args[0][1]


def test_download_file_verifies_expected_sha256(tmp_path):
    """A matching digest preserves the streamed download result."""
    from r4.files import FilesClient

    payload = b"raw bytes"
    client = FilesClient()
    mock_response = MagicMock()
    mock_response.is_error = False
    mock_response.iter_bytes.return_value = [payload[:4], payload[4:]]

    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.stream.return_value.__enter__.return_value = mock_response
        dest = tmp_path / "out.bin"

        result = client.download_file(
            "some/key",
            dest=dest,
            expected_sha256=hashlib.sha256(payload).hexdigest(),
            transfer="relay",
        )

    assert result is None
    assert dest.read_bytes() == payload
    assert not dest.with_name(dest.name + ".part").exists()


def test_download_file_checksum_mismatch_removes_partial_file(tmp_path):
    """A mismatch removes the partial file and preserves an existing destination."""
    from r4.errors import R4Error
    from r4.files import FilesClient

    client = FilesClient()
    mock_response = MagicMock()
    mock_response.is_error = False
    mock_response.iter_bytes.return_value = [b"new ", b"content"]

    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.stream.return_value.__enter__.return_value = mock_response
        dest = tmp_path / "out.bin"
        dest.write_bytes(b"original")

        with pytest.raises(R4Error, match="sha256 mismatch"):
            client.download_file("some/key", dest=dest, expected_sha256="0" * 64, transfer="relay")

    assert dest.read_bytes() == b"original"
    assert not dest.with_name(dest.name + ".part").exists()


# ----------------------------------------------------------------------
# CLI wiring (mocked FilesClient)
# ----------------------------------------------------------------------


def test_cmd_files_upload_success(capsys):
    """cmd_files upload reports success."""
    result_payload = {
        "key": "default/clips/sample.mp4",
        "uri": "s3://r4-data/default/clips/sample.mp4",
        "size": 100,
    }
    with (
        patch("r4._cli.files.FilesClient") as mock_cls,
        patch("pathlib.Path.exists", return_value=True),
        patch("pathlib.Path.is_dir", return_value=False),
        patch("pathlib.Path.stat") as mock_stat,
    ):
        mock_stat.return_value.st_size = 100
        mock_cls.return_value.upload_file.return_value = result_payload

        code = cmd_files(
            Namespace(
                files_command="upload",
                path="sample.mp4",
                key="clips/sample.mp4",
                purpose="video",
                json=False,
            )
        )
    assert code == 0
    out = capsys.readouterr().out
    assert "Uploaded" in out
    assert "clips/sample.mp4" in out


def test_cmd_files_upload_missing_file(capsys):
    """cmd_files upload fails cleanly on missing local file."""
    with patch("pathlib.Path.exists", return_value=False):
        code = cmd_files(
            Namespace(
                files_command="upload",
                path="nope.mp4",
                key=None,
                purpose="general",
                json=False,
            )
        )
    assert code == 1
    err = capsys.readouterr().err
    assert "not found" in err.lower()


def test_cmd_files_download_defaults_to_basename(tmp_path, capsys):
    """cmd_files download defaults output to basename of key."""

    def _write(key, *, dest=None, bucket=None):
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_bytes(b"artifact bytes")

    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.download_file.side_effect = _write
        with patch("pathlib.Path.cwd", return_value=tmp_path):
            # Use chdir so Path(dest) resolves in tmp_path
            import os

            prev = os.getcwd()
            os.chdir(tmp_path)
            try:
                code = cmd_files(
                    Namespace(
                        files_command="download",
                        key="runs/wf-123/outputs/results.csv",
                        output=None,
                        bucket="r4-data-output",
                        json=False,
                    )
                )
            finally:
                os.chdir(prev)

    assert code == 0
    out = capsys.readouterr().out
    assert "results.csv" in out
    assert (tmp_path / "results.csv").read_bytes() == b"artifact bytes"


def test_cmd_files_download_json_mode(capsys):
    """--json emits metadata without writing a file."""
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.download_file.return_value = b"x" * 42
        code = cmd_files(
            Namespace(
                files_command="download",
                key="some/key",
                output=None,
                bucket=None,
                json=True,
            )
        )
    assert code == 0
    out = capsys.readouterr().out
    import json

    data = json.loads(out)
    assert data["size"] == 42
    assert data["key"] == "some/key"


def test_download_cli_forwards_sha256(tmp_path):
    """The single-object CLI forwards its expected digest to FilesClient."""
    digest = hashlib.sha256(b"payload").hexdigest()
    dest = tmp_path / "result.bin"

    def _write(key, *, dest=None, bucket=None, expected_sha256=None):
        assert expected_sha256 == digest
        Path(dest).write_bytes(b"payload")

    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.download_file.side_effect = _write
        code = cmd_files(
            Namespace(
                files_command="download",
                key="results/result.bin",
                output=str(dest),
                bucket="r4-data-output",
                json=False,
                recursive=False,
                sha256=digest,
            )
        )

    assert code == 0
    mock_cls.return_value.download_file.assert_called_once_with(
        "results/result.bin",
        dest=dest,
        bucket="r4-data-output",
        expected_sha256=digest,
    )


def test_cmd_files_unknown_action(capsys):
    """Unknown verb prints usage and exits 2."""
    code = cmd_files(Namespace(files_command="nope"))
    assert code == 2


def test_files_command_handler_is_commandhandler():
    """FilesCommand registers as a CommandHandler subclass."""
    from r4._cli.base import CommandHandler

    assert issubclass(FilesCommand, CommandHandler)
    assert FilesCommand.name == "files"


# ----------------------------------------------------------------------
# ADR-079: owned buckets (create/list), --bucket, list, recursive transfers
# ----------------------------------------------------------------------


def _json_client(responses):
    from r4.files import FilesClient

    client = FilesClient()
    calls = []

    def fake_json(method, path, *, params=None, body=None, timeout=None):
        calls.append((method, path, params, body))
        return responses.pop(0)

    client._json = fake_json  # type: ignore[method-assign]
    return client, calls


def test_create_and_list_buckets_hit_the_gateway_routes():
    client, calls = _json_client(
        [{"bucket": "alice.lab.videos"}, {"buckets": [{"bucket": "alice.lab.videos"}]}]
    )
    assert client.create_bucket("lab", "videos")["bucket"] == "alice.lab.videos"
    assert client.list_buckets() == [{"bucket": "alice.lab.videos"}]
    assert calls[0][:2] == ("POST", "/gw/buckets") and calls[0][3] == {
        "project": "lab",
        "alias": "videos",
    }
    assert calls[1][:2] == ("GET", "/gw/buckets")


def test_lookup_uploads_posts_the_inventory_to_the_gateway_route():
    entries = [
        {"path": "images/a.raw", "size": 3, "sha256": "a" * 64},
        {"path": "images/b.raw", "size": 4, "sha256": "b" * 64},
    ]
    response = {
        "items": [
            {"rel_path": "images/a.raw", "state": "present_verified", **entries[0]},
            {"rel_path": "images/b.raw", "state": "absent", "size": None, "sha256": None},
        ]
    }
    client, calls = _json_client([response])

    assert client.lookup_uploads("alice.lab.inputs", entries, root_label="inputs") == response
    assert calls == [
        (
            "POST",
            "/gw/uploads/lookup",
            None,
            {
                "bucket": "alice.lab.inputs",
                "root_label": "inputs",
                "batch_id": None,
                "items": [
                    {"rel_path": "images/a.raw", "size": 3, "sha256": "a" * 64},
                    {"rel_path": "images/b.raw", "size": 4, "sha256": "b" * 64},
                ],
            },
        )
    ]


def test_lookup_uploads_rejects_invalid_request_before_http():
    client, calls = _json_client([])
    entries = [{"path": "a.raw", "size": 3, "sha256": "a" * 64}]

    with pytest.raises(ValueError, match="root_label"):
        client.lookup_uploads("alice.lab.inputs", entries, root_label="")
    with pytest.raises(ValueError, match="1 and 1000"):
        client.lookup_uploads("alice.lab.inputs", [], root_label="inputs")
    with pytest.raises(ValueError, match="1 and 1000"):
        client.lookup_uploads("alice.lab.inputs", entries * 1001, root_label="inputs")
    assert calls == []


@pytest.mark.parametrize("entry", [None, "a.txt", [], 1])
def test_lookup_uploads_rejects_non_mapping_entries_before_http(entry):
    client, calls = _json_client([])

    with pytest.raises(ValueError, match="entry must be an object"):
        client.lookup_uploads("alice.lab.inputs", [entry])

    assert calls == []


@pytest.mark.parametrize(
    "path",
    ["", "/absolute/file.txt", "../outside.txt", "nested/../../outside.txt"],
    ids=["empty", "absolute", "parent", "nested-parent"],
)
def test_lookup_uploads_rejects_unsafe_paths_before_http(path):
    client, calls = _json_client([])
    entry = {"path": path, "size": 1, "sha256": "a" * 64}

    with pytest.raises(ValueError, match="path"):
        client.lookup_uploads("alice.lab.inputs", [entry])

    assert calls == []


def test_lookup_uploads_rejects_duplicate_paths_before_http():
    client, calls = _json_client([])
    entry = {"path": "same.txt", "size": 1, "sha256": "a" * 64}

    with pytest.raises(ValueError, match="duplicate path"):
        client.lookup_uploads("alice.lab.inputs", [entry, dict(entry)])

    assert calls == []


@pytest.mark.parametrize("size", [-1, 1.5, "1", None, True])
def test_lookup_uploads_rejects_invalid_sizes_before_http(size):
    client, calls = _json_client([])
    entry = {"path": "a.txt", "size": size, "sha256": "a" * 64}

    with pytest.raises(ValueError, match="size"):
        client.lookup_uploads("alice.lab.inputs", [entry])

    assert calls == []


@pytest.mark.parametrize(
    "digest",
    [None, "", "a" * 63, "g" * 64, "A" * 64, "sha256:" + "a" * 64],
    ids=["null", "empty", "short", "non-hex", "uppercase", "prefixed"],
)
def test_lookup_uploads_rejects_invalid_digests_before_http(digest):
    client, calls = _json_client([])
    entry = {"path": "a.txt", "size": 1, "sha256": digest}

    with pytest.raises(ValueError, match="sha256"):
        client.lookup_uploads("alice.lab.inputs", [entry])

    assert calls == []


def test_create_multipart_upload_posts_declared_metadata():
    client, calls = _json_client([{"status": "ok", "manifest": {"manifest_id": "upload-1"}}])
    metadata = {
        "bucket": "alice.lab.inputs",
        "key": "images/a.raw",
        "size": 3,
        "sha256_declared": "a" * 64,
        "client_relpath": "images/a.raw",
        "root_label": "inputs",
        "client_mtime": 1700000000.0,
        "batch_id": "batch-1",
    }

    assert client.create_multipart_upload(metadata)["manifest"]["manifest_id"] == "upload-1"
    assert calls == [("POST", "/gw/uploads/manifests", None, metadata)]


def test_get_received_parts_reads_upload_state_for_resume():
    client, calls = _json_client([{"manifest": {"received_parts": [1, 3]}}])

    assert client.get_received_parts("upload-1") == [1, 3]
    assert calls == [("GET", "/gw/uploads/manifests/upload-1", None, None)]


def test_get_upload_state_preserves_server_resume_metadata():
    state = {"manifest": {"manifest_id": "upload-1", "received_parts": [1]}}
    client, calls = _json_client([state])

    assert client.get_upload_state("upload-1") == state
    assert calls == [("GET", "/gw/uploads/manifests/upload-1", None, None)]


def test_complete_multipart_upload_quotes_id_and_returns_response():
    response = {
        "manifest_id": "upload/one",
        "status": "assembled",
        "server_field": {"retained": True},
    }
    client, calls = _json_client([response])

    assert client.complete_multipart_upload("upload/one") == response
    assert calls == [("POST", "/gw/uploads/manifests/upload%2Fone/complete", None, None)]


def test_abort_multipart_upload_quotes_id_and_returns_response():
    response = {
        "manifest_id": "upload/one",
        "status": "aborted",
        "server_field": {"retained": True},
    }
    client, calls = _json_client([response])

    assert client.abort_multipart_upload("upload/one") == response
    assert calls == [("DELETE", "/gw/uploads/manifests/upload%2Fone", None, None)]


def test_list_upload_manifests_forwards_filters_and_preserves_response():
    response = {
        "manifests": [{"manifest_id": "upload-1", "status": "uploading"}],
        "next_token": "next-page",
        "server_field": "retained",
    }
    client, calls = _json_client([response])

    assert (
        client.list_upload_manifests("alice.lab.inputs", prefix="images/", status="uploading")
        == response
    )
    assert calls == [
        (
            "GET",
            "/gw/uploads/manifests",
            {"bucket": "alice.lab.inputs", "prefix": "images/", "status": "uploading"},
            None,
        )
    ]


def test_list_upload_manifests_omits_unset_filters():
    client, calls = _json_client([{"manifests": []}])

    assert client.list_upload_manifests("alice.lab.inputs") == {"manifests": []}
    assert calls == [("GET", "/gw/uploads/manifests", {"bucket": "alice.lab.inputs"}, None)]


def test_upload_part_streams_body_with_sha256_and_direct_umrs_route():
    from r4.files import FilesClient

    client = FilesClient()
    client._prefix = "/umrs"
    body = iter((b"first ", b"second"))
    response = MagicMock()
    response.json.return_value = {"part_number": 2}

    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.put.return_value = response
        assert client.upload_part("upload-1", 2, body, sha256="b" * 64) == {"part_number": 2}

    url = ctx.put.call_args.args[0]
    assert url.endswith("/umrs/uploads/manifests/upload-1/parts/2")
    assert "/gw/" not in url
    assert ctx.put.call_args.kwargs["content"] is body
    assert ctx.put.call_args.kwargs["headers"]["Content-Type"] == "application/octet-stream"
    assert ctx.put.call_args.kwargs["headers"]["X-Part-SHA256"] == "b" * 64


def test_upload_part_propagates_http_failures():
    import httpx

    from r4.errors import APIError
    from r4.files import FilesClient

    client = FilesClient()
    client._prefix = "/gw"
    response = httpx.Response(
        503,
        request=httpx.Request("PUT", "http://gateway.test/upload"),
        json={"detail": "upstream unavailable"},
    )

    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.put.return_value = response
        with pytest.raises(APIError) as exc_info:
            client.upload_part("upload-1", 1, iter((b"data",)), sha256="c" * 64)

    assert exc_info.value.status_code == 503
    assert "upstream unavailable" in str(exc_info.value)


def test_list_objects_follows_every_page():
    client, calls = _json_client(
        [
            {"objects": [{"key": "a"}], "next_token": "t1"},
            {"objects": [{"key": "b"}], "next_token": None},
        ]
    )
    assert [o["key"] for o in client.list_objects("alice.lab.videos", "runs/")] == ["a", "b"]
    assert calls[1][2] == {"bucket": "alice.lab.videos", "prefix": "runs/", "token": "t1"}


def test_list_objects_rejects_repeated_pagination_token():
    from r4.errors import R4Error

    client, calls = _json_client(
        [
            {"objects": [{"key": "a"}], "next_token": "t1"},
            {"objects": [{"key": "b"}], "next_token": "t1"},
        ]
    )

    with pytest.raises(R4Error, match="repeated pagination token"):
        client.list_objects("alice.lab.videos", "runs/")

    assert [call[2].get("token") for call in calls] == [None, "t1"]


def test_list_all_rejects_multi_page_token_cycle():
    from r4.errors import R4Error

    client, calls = _json_client(
        [
            {"objects": [{"key": "a"}], "next_token": "t1"},
            {"objects": [{"key": "b"}], "next_token": "t2"},
            {"objects": [{"key": "c"}], "next_token": "t1"},
        ]
    )

    with pytest.raises(R4Error, match="repeated pagination token"):
        client.list_objects("alice.lab.videos", "runs/")

    assert [call[2].get("token") for call in calls] == [None, "t1", "t2"]


def test_upload_with_bucket_sends_it_and_a_long_timeout(tmp_path):
    from r4.files import FilesClient

    f = tmp_path / "w.pt"
    f.write_bytes(b"x")
    client = FilesClient()
    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.post.return_value.json.return_value = {"key": "models/w.pt"}
        client.upload_file(f, key="models/w.pt", bucket="alice.lab.videos")
    assert ctx.post.call_args.kwargs["data"] == {
        "purpose": "general",
        "key": "models/w.pt",
        "bucket": "alice.lab.videos",
    }
    assert client_ctx.call_args[0][0] == 7200.0


def test_recursive_upload_keeps_the_folder_layout(tmp_path, capsys):
    root = tmp_path / "clips"
    (root / "cam_A").mkdir(parents=True)
    (root / "cam_A" / "1.mp4").write_bytes(b"1")
    (root / "2.mp4").write_bytes(b"2")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        code = cmd_files(
            Namespace(
                files_command="upload",
                path=str(root),
                key="clips_",
                purpose="general",
                bucket="alice.lab.videos",
                recursive=True,
                json=False,
            )
        )
    assert code == 0
    keys = sorted(c.kwargs["key"] for c in mock_cls.return_value.upload_file.call_args_list)
    assert keys == ["clips_/2.mp4", "clips_/cam_A/1.mp4"]


def test_folder_upload_without_bucket_is_refused(tmp_path):
    (tmp_path / "d").mkdir()
    code = cmd_files(
        Namespace(
            files_command="upload",
            path=str(tmp_path / "d"),
            key=None,
            purpose="general",
            bucket=None,
            recursive=True,
            json=False,
        )
    )
    assert code == 2


def test_recursive_upload_rejects_symlinks_outside_the_selected_root(tmp_path, capsys):
    root = tmp_path / "selected"
    (root / "cam_A").mkdir(parents=True)
    (root / "2.mp4").write_bytes(b"two")
    (root / "cam_A" / "1.mp4").write_bytes(b"one")

    outside_file = tmp_path / "outside.mp4"
    outside_file.write_bytes(b"secret")
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    (outside_dir / "secret.mp4").write_bytes(b"secret")
    (root / "escape.mp4").symlink_to(outside_file)
    (root / "linked").symlink_to(outside_dir, target_is_directory=True)

    with patch("r4._cli.files.FilesClient") as mock_cls:
        code = cmd_files(
            Namespace(
                files_command="upload",
                path=str(root),
                key="clips_",
                purpose="general",
                bucket="alice.lab.videos",
                recursive=True,
                json=False,
            )
        )

    assert code == 1
    calls = mock_cls.return_value.upload_file.call_args_list
    assert sorted(c.kwargs["key"] for c in calls) == ["clips_/2.mp4", "clips_/cam_A/1.mp4"]
    assert all(c.args[0].resolve() != outside_file for c in calls)
    err = capsys.readouterr().err
    assert str(root / "escape.mp4") in err
    assert str(root / "linked") in err
    assert "outside the selected root" in err


def test_recursive_download_mirrors_keys_under_the_prefix(tmp_path):
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_objects.return_value = [
            {"key": "runs/wf-1/agg/results.tsv"},
            {"key": "runs/wf-1/cnn/a.csv"},
        ]
        code = cmd_files(
            Namespace(
                files_command="download",
                key="runs/wf-1/",
                output=str(tmp_path),
                bucket="alice.lab.videos-output",
                recursive=True,
                json=False,
            )
        )
    assert code == 0
    dests = sorted(
        str(c.kwargs["dest"]) for c in mock_cls.return_value.download_file.call_args_list
    )
    assert dests == [str(tmp_path / "agg/results.tsv"), str(tmp_path / "cnn/a.csv")]


def test_recursive_download_rejects_a_symlinked_child_outside_the_destination(tmp_path, capsys):
    dest = tmp_path / "downloads"
    dest.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    escaped = outside / "escape.mp4"
    escaped.write_bytes(b"original")
    (dest / "cam_A").symlink_to(outside, target_is_directory=True)

    def _write(key, *, dest=None, bucket=None):
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_bytes(b"video")

    with patch("r4._cli.files.FilesClient") as mock_cls:
        client = mock_cls.return_value
        client.list_objects.return_value = [
            {"key": "session/cam_A/escape.mp4"},
            {"key": "session/nested/ok.mp4"},
        ]
        client.download_file.side_effect = _write
        code = cmd_files(
            Namespace(
                files_command="download",
                key="session/",
                output=str(dest),
                bucket="alice.lab.videos",
                json=False,
                recursive=True,
            )
        )

    assert code == 1
    assert escaped.read_bytes() == b"original"
    assert (dest / "nested" / "ok.mp4").read_bytes() == b"video"
    client.download_file.assert_called_once_with(
        "session/nested/ok.mp4", dest=dest / "nested" / "ok.mp4", bucket="alice.lab.videos"
    )
    assert "refusing a key that leaves the target folder" in capsys.readouterr().err


def test_bucket_cli_create_and_list(capsys):
    from r4._cli.bucket import cmd_bucket

    with patch("r4._cli.bucket.FilesClient") as mock_cls:
        mock_cls.return_value.create_bucket.return_value = {
            "bucket": "alice.lab.videos",
            "output_bucket": "alice.lab.videos-output",
        }
        assert (
            cmd_bucket(
                Namespace(bucket_command="create", project="lab", alias="videos", json=False)
            )
            == 0
        )
        mock_cls.return_value.list_buckets.return_value = []
        assert cmd_bucket(Namespace(bucket_command="list", json=False)) == 0
    out = capsys.readouterr().out
    assert "alice.lab.videos-output" in out and "r4 bucket create" in out


def test_single_download_streams_to_a_nested_destination(tmp_path, capsys):
    # Regression: `-o videos/cam/x.mp4` failed (no parent folder) and the
    # body was held in memory; the CLI now hands dest to the streaming client.
    dest = tmp_path / "videos" / "session_01_A" / "x.mp4"

    def _write(key, *, dest=None, bucket=None):
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_bytes(b"video")

    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.download_file.side_effect = _write
        code = cmd_files(
            Namespace(
                files_command="download",
                key="session_01_A/x.mp4",
                output=str(dest),
                bucket="alice.lab.v",
                json=False,
                recursive=False,
            )
        )
    assert code == 0 and dest.read_bytes() == b"video"
    call = mock_cls.return_value.download_file.call_args
    assert call.kwargs["dest"] == dest and call.kwargs["bucket"] == "alice.lab.v"
    assert "5 bytes" in capsys.readouterr().out
