"""ADR-115 D-4 (slice MB-S2b): ``r4 files tree`` and ``r4 files stat``.

``tree`` shows one folder level of a bucket the caller owns or is shared
(``/gw/files/list?delimiter=/``, every page), ``--provenance`` adds each
object's server SHA-256 state; ``stat`` reads one raw key's metadata and
provenance through ``/gw/files/metadata/``. The edge half of the slice (the
nginx location and its authz canaries) is pinned here too, since the CLI is
its first client. HOME is the suite's scratch HOME (conftest).
"""

from __future__ import annotations

import json
from argparse import ArgumentParser
from pathlib import Path
from unittest.mock import patch

import pytest

from r4._cli.files import FilesCommand, cmd_files

REPO = Path(__file__).resolve().parents[2]
OUT = "alice.lab.videos-output"


def _parse(*argv: str):
    parser = ArgumentParser()
    FilesCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["files", *argv])


def _json_client(responses: list[dict]):
    from r4.files import FilesClient

    client = FilesClient()
    calls: list[tuple] = []

    def fake_json(method, path, *, params=None, body=None, timeout=None):
        calls.append((method, path, dict(params or {})))
        return responses.pop(0)

    client._json = fake_json  # type: ignore[method-assign]
    return client, calls


# ── client ──────────────────────────────────────────────────────────────────


def test_list_level_asks_for_one_level_and_follows_every_page():
    client, calls = _json_client(
        [
            {"prefixes": ["runs/a/"], "objects": [], "next_token": "t1"},
            {"prefixes": [], "objects": [{"key": "runs/x.csv"}], "next_token": None},
        ]
    )
    level = client.list_level(OUT, "runs/")
    assert level == {"prefixes": ["runs/a/"], "objects": [{"key": "runs/x.csv"}]}
    assert calls[0] == (
        "GET",
        "/gw/files/list",
        {"bucket": OUT, "prefix": "runs/", "delimiter": "/"},
    )
    assert calls[1][2]["token"] == "t1"


def test_list_level_with_provenance_asks_for_the_field():
    client, calls = _json_client([{"prefixes": [], "objects": []}])
    client.list_level(OUT, provenance=True)
    assert calls[0][2]["fields"] == "provenance"


def test_metadata_reads_the_raw_key_route_with_the_bucket():
    client, calls = _json_client([{"key": "runs/wf 1/x.mp4", "etag": "e"}])
    assert client.metadata(OUT, "/runs/wf 1/x.mp4")["etag"] == "e"
    assert calls == [("GET", "/gw/files/metadata/runs/wf%201/x.mp4", {"bucket": OUT})]


# ── CLI ─────────────────────────────────────────────────────────────────────

_LEVEL = {
    "prefixes": ["runs/wf-1/"],
    "objects": [
        {
            "key": "runs/summary.csv",
            "size": 12,
            "provenance": {"source_kind": "step_output", "sha256_state": "verified"},
        },
        {"key": "runs/old.bin", "size": 3, "provenance": {"source_kind": "legacy"}},
    ],
}


def test_tree_parses_and_prints_folders_then_objects(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs/", "--provenance")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.return_value = _LEVEL
        assert cmd_files(args) == 0
    mock_cls.return_value.list_level.assert_called_once_with(OUT, "runs/", provenance=True)
    out = capsys.readouterr().out.splitlines()
    assert out[0] == f"{OUT}/runs/"
    assert out[1].strip() == "wf-1/"
    assert out[2].split() == ["summary.csv", "12", "verified"]
    assert out[3].split() == ["old.bin", "3", "legacy"]
    assert out[-1] == "1 folder(s), 2 object(s)"


def test_tree_opens_a_folder_named_without_its_trailing_slash(capsys):
    """``--prefix runs`` is the folder ``runs/``: with ``delimiter=/`` the
    bare prefix would list one useless folder entry (``runs/`` shown as
    ``/``) instead of the folder's contents (review MB-S2b, 2026-11-27)."""
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.return_value = _LEVEL
        assert cmd_files(args) == 0
    mock_cls.return_value.list_level.assert_called_once_with(OUT, "runs/", provenance=False)
    out = capsys.readouterr().out.splitlines()
    assert out[0] == f"{OUT}/runs/"
    assert out[1].strip() == "wf-1/"


def test_tree_json_emits_the_level(capsys):
    args = _parse("tree", "--bucket", OUT, "--json")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.return_value = _LEVEL
        assert cmd_files(args) == 0
    assert json.loads(capsys.readouterr().out) == _LEVEL


def test_tree_reports_a_refusal(capsys):
    args = _parse("tree", "--bucket", "someone.else.bucket")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.side_effect = RuntimeError("403 bucket_denied")
        assert cmd_files(args) == 1
    assert "403 bucket_denied" in capsys.readouterr().err


def test_tree_needs_a_bucket():
    with pytest.raises(SystemExit):
        _parse("tree")


def test_stat_prints_the_server_hash_and_state(capsys):
    args = _parse("stat", "runs/wf-1/x.mp4", "--bucket", OUT)
    meta = {
        "bucket": OUT,
        "key": "runs/wf-1/x.mp4",
        "size": 4,
        "content_type": "video/mp4",
        "etag": "e1",
        "provenance": {
            "sha256": "ab" * 32,
            "sha256_state": "verified",
            "source_kind": "step_output",
        },
    }
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.metadata.return_value = meta
        assert cmd_files(args) == 0
    mock_cls.return_value.metadata.assert_called_once_with(OUT, "runs/wf-1/x.mp4")
    out = capsys.readouterr().out
    assert f"s3://{OUT}/runs/wf-1/x.mp4" in out
    assert f"{'ab' * 32} (verified)" in out and "step_output" in out


# ── the edge half: nginx route and canaries ────────────────────────────────


def _location(conf: str, name: str) -> str:
    start = conf.index(f"location {name} {{")
    return conf[start : conf.index("\n    }\n", start)]


def test_the_edge_routes_raw_key_metadata_behind_auth():
    conf = (REPO / "gateway/nginx/conf.d/server.conf").read_text()
    block = _location(conf, "/gw/files/metadata/")
    assert "auth_request /auth/validate;" in block
    assert "rewrite ^/gw/files/metadata/(.*)$ /umrs/files/metadata/$1 break;" in block
    assert "proxy_set_header X-Verified-HMAC $auth_verified_hmac;" in block
    assert "limit_except GET" in block


def test_the_new_routes_have_authz_canaries():
    import yaml

    probes = yaml.safe_load((REPO / "tools/authz_canaries.yaml").read_text())["probes"]
    by_id = {p["id"]: p for p in probes}
    assert by_id["files-metadata-raw-key"]["path"].startswith("/gw/files/metadata/")
    assert by_id["files-metadata-non-member"]["authenticated"] is True
    assert "delimiter=/" in by_id["files-tree-non-member"]["path"]
    assert by_id["workflow-outputs"]["path"].endswith("/outputs")
    assert all(by_id[i]["expect_denied"] for i in by_id if i.startswith(("files-", "workflow-o")))
