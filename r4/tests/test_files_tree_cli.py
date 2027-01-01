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
from unittest.mock import MagicMock, call, patch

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


@pytest.mark.parametrize(
    ("key", "expected_path"),
    [
        ("nested/results/data.bin", "/gw/files/download/nested/results/data.bin"),
        (
            "/nested/results/data.bin?version=1#checksum",
            "/gw/files/download/nested/results/data.bin%3Fversion%3D1%23checksum",
        ),
    ],
    ids=["ordinary-nested-key", "delimiter-bearing-key"],
)
def test_download_quotes_the_object_key(tmp_path, key, expected_path):
    from r4.files import FilesClient

    client = FilesClient()
    response = MagicMock()
    response.is_error = False
    response.iter_bytes.return_value = [b"raw ", b"bytes"]
    destination = tmp_path / "downloaded.bin"
    with (
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        ctx = client_ctx.return_value.__enter__.return_value
        ctx.stream.return_value.__enter__.return_value = response
        result = client.download_file(key, dest=destination, bucket=OUT, transfer="relay")

    assert result is None
    assert destination.read_bytes() == b"raw bytes"
    expected_url = f"{client._config.gateway_url}{expected_path}"
    ctx.stream.assert_called_once_with(
        "GET",
        expected_url,
        params={"bucket": OUT},
        headers={"Accept": "application/octet-stream, application/json"},
    )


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


def test_list_level_rejects_repeated_pagination_token():
    from r4.errors import R4Error

    client, calls = _json_client(
        [
            {"prefixes": ["runs/a/"], "objects": [], "next_token": "t1"},
            {"prefixes": [], "objects": [{"key": "runs/x.csv"}], "next_token": "t1"},
        ]
    )

    with pytest.raises(R4Error, match="repeated pagination token"):
        client.list_level(OUT, "runs/")

    assert [call[2].get("token") for call in calls] == [None, "t1"]


def test_tree_level_rejects_multi_page_token_cycle():
    from r4.errors import R4Error

    client, calls = _json_client(
        [
            {"prefixes": ["runs/a/"], "objects": [], "next_token": "t1"},
            {"prefixes": ["runs/b/"], "objects": [], "next_token": "t2"},
            {"prefixes": ["runs/c/"], "objects": [], "next_token": "t3"},
            {"prefixes": ["runs/d/"], "objects": [], "next_token": "t1"},
        ]
    )

    with pytest.raises(R4Error, match="repeated pagination token"):
        client.list_level(OUT, "runs/")

    assert [call[2].get("token") for call in calls] == [None, "t1", "t2", "t3"]


def test_list_level_with_provenance_asks_for_the_field():
    client, calls = _json_client([{"prefixes": [], "objects": []}])
    client.list_level(OUT, provenance=True)
    assert calls[0][2]["fields"] == "provenance"


@pytest.mark.parametrize(
    ("field", "entry", "message"),
    [
        ("prefixes", 7, "prefixes[0] must be a string"),
        ("objects", "not-an-object", "objects[0] must be an object"),
    ],
)
def test_list_level_rejects_malformed_entries(field, entry, message):
    client, _ = _json_client([{field: [entry]}])

    with pytest.raises(ValueError) as exc_info:
        client.list_level(OUT)

    assert message in str(exc_info.value)


@pytest.mark.parametrize("provenance", ["legacy", [], 7, False])
def test_list_level_rejects_non_object_provenance(provenance):
    client, _ = _json_client([{"objects": [{"key": "runs/wf-1/x.mp4", "provenance": provenance}]}])
    with pytest.raises(ValueError) as exc_info:
        client.list_level(OUT, provenance=True)
    assert str(exc_info.value) == (
        "malformed file listing: objects[0].provenance must be an object or null"
    )


def test_list_level_accepts_absent_null_and_object_provenance():
    objects = [
        {"key": "runs/wf-1/absent.mp4"},
        {"key": "runs/wf-1/null.mp4", "provenance": None},
        {"key": "runs/wf-1/valid.mp4", "provenance": {"sha256_state": "verified"}},
    ]
    client, _ = _json_client([{"objects": objects}])
    assert client.list_level(OUT, provenance=True)["objects"] == objects


def test_metadata_reads_the_raw_key_route_with_the_bucket():
    client, calls = _json_client([{"key": "runs/wf 1/x.mp4", "etag": "e"}])
    assert client.metadata(OUT, "/runs/wf 1/x.mp4")["etag"] == "e"
    assert calls == [("GET", "/gw/files/metadata/runs/wf%201/x.mp4", {"bucket": OUT})]


@pytest.mark.parametrize(
    ("key", "expected_path"),
    [
        (
            "/nested/report?download=1#section",
            "/gw/files/download/nested/report%3Fdownload%3D1%23section",
        ),
        ("nested/report.txt", "/gw/files/download/nested/report.txt"),
    ],
)
def test_download_quotes_object_key_before_building_url(key, expected_path):
    from r4.files import FilesClient

    client = FilesClient()
    response = MagicMock()
    response.content = b"downloaded bytes"
    with (
        patch("r4.files.probe_api_prefix", return_value="/gw"),
        patch.object(client._http, "_client") as client_ctx,
        patch.object(client._http, "build_headers", return_value={}),
        patch("r4.files.raise_for_status"),
        patch("r4.files.raise_if_web_login"),
    ):
        http = client_ctx.return_value.__enter__.return_value
        http.get.return_value = response
        result = client.download_file(key, bucket=OUT, transfer="relay")

    assert result == b"downloaded bytes"
    http.get.assert_called_once()
    args, kwargs = http.get.call_args
    assert args[0].endswith(expected_path)
    assert kwargs["params"] == {"bucket": OUT}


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


_RECURSIVE_LEVELS = {
    "runs/": {
        "prefixes": ["runs/z/", "runs/a/", "runs/a/"],
        "objects": [{"key": "runs/root.txt", "size": 1}],
    },
    "runs/a/": {
        "prefixes": ["runs/a/nested/"],
        "objects": [{"key": "runs/a/child.txt", "size": 2}],
    },
    "runs/a/nested/": {
        "prefixes": [],
        "objects": [{"key": "runs/a/nested/leaf.txt", "size": 3}],
    },
    "runs/z/": {"prefixes": [], "objects": []},
}


def _recursive_level(_bucket, prefix, **_):
    return _RECURSIVE_LEVELS[prefix]


def _use_recursive_levels(mock_cls):
    mock_cls.return_value.list_level.side_effect = _recursive_level


def test_tree_recursive_visits_nested_folders_in_sorted_order_without_duplicates(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "/runs", "--recursive")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        _use_recursive_levels(mock_cls)
        assert cmd_files(args) == 0

    assert mock_cls.return_value.list_level.call_args_list == [
        call(OUT, "runs/", provenance=False),
        call(OUT, "runs/a/", provenance=False),
        call(OUT, "runs/a/nested/", provenance=False),
        call(OUT, "runs/z/", provenance=False),
    ]
    out = capsys.readouterr().out
    headers = [line for line in out.splitlines() if line.startswith(f"{OUT}/")]
    assert headers == [
        f"{OUT}/runs/",
        f"{OUT}/runs/a/",
        f"{OUT}/runs/a/nested/",
        f"{OUT}/runs/z/",
    ]


def test_tree_recursive_human_output_shows_each_levels_contents(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs", "--recursive")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        _use_recursive_levels(mock_cls)
        assert cmd_files(args) == 0

    out = capsys.readouterr().out
    assert "root.txt" in out
    assert "child.txt" in out
    assert "leaf.txt" in out
    assert "  nested/\n" in out


def test_tree_recursive_json_returns_all_levels(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs", "--recursive", "--json")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        _use_recursive_levels(mock_cls)
        assert cmd_files(args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload == {
        "bucket": OUT,
        "levels": [{"prefix": prefix, **level} for prefix, level in _RECURSIVE_LEVELS.items()],
    }


def test_tree_recursive_follows_pages_at_each_nested_level(capsys):
    pages = {
        ("runs/", None): {
            "prefixes": ["runs/empty/", "runs/a/"],
            "objects": [{"key": "runs/root-1.txt", "size": 1}],
            "next_token": "root-next",
        },
        ("runs/", "root-next"): {
            "prefixes": [],
            "objects": [{"key": "runs/root-2.txt", "size": 2}],
        },
        ("runs/a/", None): {
            "prefixes": ["runs/a/nested/"],
            "objects": [{"key": "runs/a/first.txt", "size": 3}],
            "next_token": "a-next",
        },
        ("runs/a/", "a-next"): {
            "prefixes": [],
            "objects": [{"key": "runs/a/second.txt", "size": 4}],
        },
        ("runs/a/nested/", None): {
            "prefixes": [],
            "objects": [
                {
                    "key": "runs/a/nested/leaf.txt",
                    "size": 5,
                    "provenance": {"sha256_state": "verified"},
                }
            ],
        },
        ("runs/empty/", None): {"prefixes": [], "objects": []},
    }
    requests = []

    def response(_method, _path, params):
        requests.append((params["prefix"], params.get("token"), params.get("fields")))
        return pages[(params["prefix"], params.get("token"))]

    client, _ = _json_client([])
    args = _parse(
        "tree", "--bucket", OUT, "--prefix", "runs", "--recursive", "--json", "--provenance"
    )
    with (
        patch.object(client, "_json", side_effect=response),
        patch("r4._cli.files.FilesClient", return_value=client),
    ):
        assert cmd_files(args) == 0

    assert requests == [
        ("runs/", None, "provenance"),
        ("runs/", "root-next", "provenance"),
        ("runs/a/", None, "provenance"),
        ("runs/a/", "a-next", "provenance"),
        ("runs/a/nested/", None, "provenance"),
        ("runs/empty/", None, "provenance"),
    ]
    assert json.loads(capsys.readouterr().out) == {
        "bucket": OUT,
        "levels": [
            {
                "prefix": "runs/",
                "prefixes": ["runs/empty/", "runs/a/"],
                "objects": [
                    {"key": "runs/root-1.txt", "size": 1},
                    {"key": "runs/root-2.txt", "size": 2},
                ],
            },
            {
                "prefix": "runs/a/",
                "prefixes": ["runs/a/nested/"],
                "objects": [
                    {"key": "runs/a/first.txt", "size": 3},
                    {"key": "runs/a/second.txt", "size": 4},
                ],
            },
            {
                "prefix": "runs/a/nested/",
                "prefixes": [],
                "objects": [
                    {
                        "key": "runs/a/nested/leaf.txt",
                        "size": 5,
                        "provenance": {"sha256_state": "verified"},
                    }
                ],
            },
            {"prefix": "runs/empty/", "prefixes": [], "objects": []},
        ],
    }


def test_tree_recursive_guards_duplicate_and_cyclic_prefixes(capsys):
    levels = {
        "runs/": {
            "prefixes": ["runs/a/", "runs/a/", "/runs/a/"],
            "objects": [
                {"key": "runs/root.txt", "size": 1},
                {"key": "runs/object-only/orphan.txt", "size": 4},
            ],
        },
        "runs/a/": {
            "prefixes": ["runs/", "runs/a/", "runs/a/nested", "runs/a/nested/"],
            "objects": [{"key": "runs/a/child.txt", "size": 2}],
        },
        "runs/a/nested/": {
            "prefixes": ["runs/", "runs/a/", "runs/a/nested/"],
            "objects": [{"key": "runs/a/nested/leaf.txt", "size": 3}],
        },
    }

    def list_level(_bucket, prefix, **_kwargs):
        return levels[prefix]

    args = _parse("tree", "--bucket", OUT, "--prefix", "runs", "--recursive")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.side_effect = list_level
        assert cmd_files(args) == 0

    assert mock_cls.return_value.list_level.call_args_list == [
        call(OUT, "runs/", provenance=False),
        call(OUT, "runs/a/", provenance=False),
        call(OUT, "runs/a/nested/", provenance=False),
    ]
    out = capsys.readouterr().out
    assert out.count("root.txt") == 1
    assert out.count("orphan.txt") == 1
    assert out.count("child.txt") == 1
    assert out.count("leaf.txt") == 1


def test_tree_recursive_visits_a_returned_prefix_only_once(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs", "--recursive", "--json")
    client, _ = _json_client([])
    pages = {
        ("runs/", None): {
            "prefixes": ["runs/a/"],
            "objects": [{"key": "runs/root.txt"}],
            "next_token": "root-2",
        },
        ("runs/", "root-2"): {
            "prefixes": ["runs/a/", "runs/b/"],
            "objects": [],
        },
        ("runs/a/", None): {
            "prefixes": ["runs/b/"],
            "objects": [{"key": "runs/a/child.txt"}],
        },
        ("runs/b/", None): {
            "prefixes": [],
            "objects": [{"key": "runs/b/leaf.txt"}],
        },
    }

    def list_page(_method, _path, *, params):
        return pages[(params["prefix"], params.get("token"))]

    with (
        patch.object(client, "_json", side_effect=list_page),
        patch.object(client, "list_level", wraps=client.list_level) as list_level,
        patch("r4._cli.files.FilesClient", return_value=client),
    ):
        assert cmd_files(args) == 0

    assert list_level.call_args_list == [
        call(OUT, "runs/", provenance=False),
        call(OUT, "runs/a/", provenance=False),
        call(OUT, "runs/b/", provenance=False),
    ]
    levels = json.loads(capsys.readouterr().out)["levels"]
    assert [level["prefix"] for level in levels] == ["runs/", "runs/a/", "runs/b/"]
    assert [obj["key"] for level in levels for obj in level["objects"]] == [
        "runs/root.txt",
        "runs/a/child.txt",
        "runs/b/leaf.txt",
    ]


def test_tree_recursive_retains_listing_failure_behavior(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs", "--recursive")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.side_effect = [
            {"prefixes": ["runs/a/"], "objects": []},
            RuntimeError("listing failed"),
        ]
        assert cmd_files(args) == 1
    assert "listing failed" in capsys.readouterr().err


@pytest.mark.parametrize("recursive", [False, True], ids=["one-level", "recursive"])
@pytest.mark.parametrize("json_output", [False, True], ids=["text", "json"])
@pytest.mark.parametrize(
    ("field", "entry", "message"),
    [
        ("prefixes", 7, "prefixes[0] must be a string"),
        ("objects", "not-an-object", "objects[0] must be an object"),
    ],
)
def test_tree_rejects_malformed_listing_entries_before_rendering(
    capsys, recursive, json_output, field, entry, message
):
    argv = ["tree", "--bucket", OUT]
    if recursive:
        argv.append("--recursive")
    if json_output:
        argv.append("--json")
    args = _parse(*argv)
    level = {"prefixes": [], "objects": [], field: [entry]}
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.return_value = level

        assert cmd_files(args) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert message in captured.err
    assert "Traceback" not in captured.err


def test_tree_recursive_validates_all_levels_before_rendering(capsys):
    args = _parse("tree", "--bucket", OUT, "--prefix", "runs", "--recursive")
    with patch("r4._cli.files.FilesClient") as mock_cls:
        mock_cls.return_value.list_level.side_effect = [
            {"prefixes": ["runs/a/"], "objects": [{"key": "runs/root.txt"}]},
            {"prefixes": [], "objects": ["not-an-object"]},
        ]

        assert cmd_files(args) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert "objects[0] must be an object" in captured.err
    assert "Traceback" not in captured.err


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
