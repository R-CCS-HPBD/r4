"""Offline tests for ``r4 intake tree`` and read-only upload status (ADR-115 D-10)."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import threading
import time
from argparse import ArgumentParser, Namespace
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, Mock, call, patch

import pytest

from r4._cli import intake
from r4._cli.intake import IntakeCommand
from r4._cli.intake_push import push_entry
from r4.errors import APIError


def _parse(*argv: str) -> Namespace:
    parser = ArgumentParser()
    IntakeCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["intake", *argv])


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _canonical_bytes(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")


def test_tree_recursively_lists_regular_files_in_stable_order(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "z").mkdir(parents=True)
    (root / "a").mkdir()
    first_content = b"first\x00bytes"
    (root / "z" / "last.bin").write_bytes(b"last")
    (root / "a" / "first.txt").write_bytes(first_content)
    (root / "empty").write_bytes(b"")
    (root / "a" / "directory").mkdir()

    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "not-an-input.txt").write_text("outside", encoding="utf-8")
    (root / "linked-file").symlink_to(outside / "not-an-input.txt")
    (root / "linked-directory").symlink_to(outside, target_is_directory=True)

    args = _parse("tree", str(root))
    assert args.intake_command == "tree"
    assert IntakeCommand().handle(args) == 0

    lines = capsys.readouterr().out.splitlines()
    assert [line.split("\t", 1)[0] for line in lines] == [
        "a/first.txt",
        "empty",
        "z/last.bin",
    ]
    assert lines[0] == f"a/first.txt\t11\t{_digest(first_content)}"
    assert lines[1] == f"empty\t0\t{_digest(b'')}"
    assert lines[2] == f"z/last.bin\t4\t{_digest(b'last')}"


def test_manifest_is_canonical_stable_and_filtered(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "z.txt").write_bytes(b"z")
    (root / "a.txt").write_bytes(b"a")
    (root / "ignored.txt").write_bytes(b"ignored")
    (root / "ignored.bin").write_bytes(b"binary")
    manifest_path = tmp_path / "selection.json"
    argv = (
        "tree",
        str(root),
        "--select",
        "a.txt",
        "--select",
        "z.txt",
        "--ext",
        ".txt",
        "--manifest",
        str(manifest_path),
    )

    assert IntakeCommand().handle(_parse(*argv)) == 0
    first_bytes = manifest_path.read_bytes()
    files = [
        {"path": "a.txt", "size": 1, "sha256": _digest(b"a")},
        {"path": "z.txt", "size": 1, "sha256": _digest(b"z")},
    ]
    expected = {
        "schema_version": 1,
        "files": files,
        "selection_digest": "sha256:" + _digest(_canonical_bytes(files)),
    }
    assert first_bytes == _canonical_bytes(expected)
    assert json.loads(first_bytes) == expected
    assert capsys.readouterr().out == (f"a.txt\t1\t{_digest(b'a')}\nz.txt\t1\t{_digest(b'z')}\n")

    assert IntakeCommand().handle(_parse(*argv)) == 0
    assert manifest_path.read_bytes() == first_bytes
    capsys.readouterr()


def test_manifest_write_failure_preserves_destination_and_removes_temporary(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.txt").write_bytes(b"new")
    manifest_path = tmp_path / "selection.json"
    original = b'{"previous":true}\n'
    manifest_path.write_bytes(original)
    real_write = os.write

    def fail_after_partial_write(fd: int, data: Any) -> int:
        real_write(fd, data[:1])
        raise OSError("simulated manifest write failure")

    with patch("r4._cli.intake.os.write", new=fail_after_partial_write):
        code = IntakeCommand().handle(_parse("tree", str(root), "--manifest", str(manifest_path)))

    captured = capsys.readouterr()
    assert code == 1
    assert captured.out == ""
    assert "simulated manifest write failure" in captured.err
    assert manifest_path.read_bytes() == original
    assert list(tmp_path.glob(".selection.json-*.tmp")) == []


def test_manifest_digest_changes_with_selected_content(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.txt").write_bytes(b"before")
    manifest_path = tmp_path / "selection.json"
    argv = ("tree", str(root), "--manifest", str(manifest_path))

    assert IntakeCommand().handle(_parse(*argv)) == 0
    first_bytes = manifest_path.read_bytes()
    first = json.loads(first_bytes)
    capsys.readouterr()

    (root / "input.txt").write_bytes(b"after")
    assert IntakeCommand().handle(_parse(*argv)) == 0
    changed = json.loads(manifest_path.read_bytes())
    assert changed["selection_digest"] != first["selection_digest"]
    assert changed["files"][0]["sha256"] == _digest(b"after")
    assert manifest_path.read_bytes() != first_bytes


def test_in_root_manifest_is_excluded_from_repeated_inventories(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "a.txt").write_bytes(b"a")
    (root / "inventory.json.bak").write_bytes(b"keep")
    manifest_path = root / "inventory.json"
    argv = ("tree", str(root), "--json", "--manifest", str(manifest_path))

    assert IntakeCommand().handle(_parse(*argv)) == 0
    first_output = json.loads(capsys.readouterr().out)
    first_manifest = manifest_path.read_bytes()

    assert IntakeCommand().handle(_parse(*argv)) == 0
    second_output = json.loads(capsys.readouterr().out)

    assert second_output == first_output
    assert [entry["path"] for entry in second_output["files"]] == [
        "a.txt",
        "inventory.json.bak",
    ]
    assert manifest_path.read_bytes() == first_manifest


def test_in_root_manifest_with_parent_components_is_excluded(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "a.txt").write_bytes(b"a")
    manifest_path = root / "nested" / ".." / "inventory.json"
    argv = ("tree", str(root), "--json", "--manifest", str(manifest_path))

    assert IntakeCommand().handle(_parse(*argv)) == 0
    first_output = json.loads(capsys.readouterr().out)

    assert IntakeCommand().handle(_parse(*argv)) == 0
    second_output = json.loads(capsys.readouterr().out)

    assert second_output == first_output
    assert [entry["path"] for entry in second_output["files"]] == ["a.txt"]


def test_manifest_write_errors_are_clean(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.txt").write_bytes(b"input")
    manifest_path = tmp_path / "manifest"
    manifest_path.mkdir()

    assert IntakeCommand().handle(_parse("tree", str(root), "--manifest", str(manifest_path))) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "cannot write manifest" in captured.err
    assert str(manifest_path) in captured.err


def test_manifest_symlink_is_rejected_before_inventory(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    source = root / "input.txt"
    original = b"original input bytes\n"
    source.write_bytes(original)
    manifest_path = tmp_path / "selection.json"
    manifest_path.symlink_to(source)

    with patch("r4._cli.intake._inventory", wraps=intake._inventory) as inventory:
        result = IntakeCommand().handle(_parse("tree", str(root), "--manifest", str(manifest_path)))

    assert result == 1
    inventory.assert_not_called()
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "manifest destination must not be a symbolic link" in captured.err
    assert str(manifest_path) in captured.err
    assert "Traceback" not in captured.err
    assert source.read_bytes() == original
    assert manifest_path.is_symlink()
    assert manifest_path.readlink() == source


def _write_selection_manifest(
    path: Path,
    files: Any,
    *,
    schema_version: Any = 1,
    digest: Any = ...,
) -> Path:
    if digest is ...:
        digest = "sha256:" + _digest(_canonical_bytes(files))
    manifest = {
        "schema_version": schema_version,
        "files": files,
        "selection_digest": digest,
    }
    path.write_bytes(_canonical_bytes(manifest))
    return path


def _valid_manifest_files() -> list[dict[str, Any]]:
    return [
        {"path": "a.txt", "size": 1, "sha256": _digest(b"a")},
        {"path": "nested/b.bin", "size": 2, "sha256": _digest(b"bb")},
    ]


def test_load_selection_manifest_round_trips_tree_output_without_gateway(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "a.txt").write_bytes(b"a")
    (root / "nested" / "b.bin").write_bytes(b"bb")
    manifest_path = tmp_path / "selection.json"
    args = _parse("tree", str(root), "--manifest", str(manifest_path))

    assert IntakeCommand().handle(args) == 0
    capsys.readouterr()
    with patch("r4._cli.intake.FilesClient") as client_cls:
        assert intake.load_selection_manifest(manifest_path) == _valid_manifest_files()
    client_cls.assert_not_called()


def test_load_selection_manifest_accepts_an_empty_selection(tmp_path: Path) -> None:
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [])

    assert intake.load_selection_manifest(str(manifest_path)) == []


@pytest.mark.parametrize(
    ("contents", "message"),
    [
        (b"not json", "UTF-8 JSON"),
        (b"\xff", "UTF-8 JSON"),
        (b"[]", "root must be a JSON object"),
        (b"null", "root must be a JSON object"),
    ],
    ids=["syntax", "encoding", "array-root", "null-root"],
)
def test_load_selection_manifest_rejects_malformed_documents(
    tmp_path: Path, contents: bytes, message: str
) -> None:
    manifest_path = tmp_path / "selection.json"
    manifest_path.write_bytes(contents)

    with pytest.raises(ValueError, match=message):
        intake.load_selection_manifest(manifest_path)


def test_load_selection_manifest_wraps_read_errors(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="cannot read selection manifest"):
        intake.load_selection_manifest(tmp_path / "missing.json")


@pytest.mark.parametrize("version", [0, 2, "1", True, None])
def test_load_selection_manifest_rejects_unsupported_schema_versions(
    tmp_path: Path, version: Any
) -> None:
    manifest_path = _write_selection_manifest(
        tmp_path / "selection.json", _valid_manifest_files(), schema_version=version
    )

    with pytest.raises(ValueError, match="schema_version must be the integer 1"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize("files", [None, {}, "files", 1])
def test_load_selection_manifest_rejects_non_array_files(tmp_path: Path, files: Any) -> None:
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", files)

    with pytest.raises(ValueError, match="files must be an array"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize("entry", [None, "a.txt", [], 1])
def test_load_selection_manifest_rejects_non_object_file_entries(
    tmp_path: Path, entry: Any
) -> None:
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [entry])

    with pytest.raises(ValueError, match="file entries must be JSON objects"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize("path", [None, 1, True, []])
def test_load_selection_manifest_rejects_non_string_paths(tmp_path: Path, path: Any) -> None:
    entry = {"path": path, "size": 1, "sha256": _digest(b"a")}
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [entry])

    with pytest.raises(ValueError, match="file path must be a string"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize(
    ("path", "message"),
    [
        ("/absolute/file.txt", "must be relative"),
        ("../outside.txt", "parent traversal"),
        ("nested/../../outside.txt", "parent traversal"),
        ("nested\\outside.txt", "relative POSIX path"),
        ("", "relative POSIX path"),
        ("nested//file.txt", "not canonical"),
        ("./file.txt", "not canonical"),
        ("nested/./file.txt", "not canonical"),
        ("nested/", "not canonical"),
        ("bad\x00path", "relative POSIX path"),
    ],
    ids=[
        "absolute",
        "parent",
        "nested-parent",
        "backslash",
        "empty",
        "empty-component",
        "current-component",
        "nested-current-component",
        "trailing-slash",
        "nul",
    ],
)
def test_load_selection_manifest_rejects_unsafe_or_noncanonical_paths(
    tmp_path: Path, path: str, message: str
) -> None:
    entry = {"path": path, "size": 1, "sha256": _digest(b"a")}
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [entry])

    with pytest.raises(ValueError, match=message):
        intake.load_selection_manifest(manifest_path)


def test_load_selection_manifest_rejects_duplicate_paths(tmp_path: Path) -> None:
    entry = _valid_manifest_files()[0]
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [entry, dict(entry)])

    with pytest.raises(ValueError, match="duplicate path"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize("size", [-1, 1.5, "1", True, None])
def test_load_selection_manifest_rejects_invalid_sizes(tmp_path: Path, size: Any) -> None:
    entry = {"path": "a.txt", "size": size, "sha256": _digest(b"a")}
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [entry])

    with pytest.raises(ValueError, match="size must be a non-negative integer"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize(
    "sha256",
    [None, 1, True, "", "0" * 63, "0" * 65, "g" * 64, "A" * 64, "sha256:" + "0" * 64],
    ids=[
        "missing",
        "integer",
        "boolean",
        "empty",
        "short",
        "long",
        "non-hex",
        "uppercase",
        "prefixed",
    ],
)
def test_load_selection_manifest_rejects_invalid_file_sha256(tmp_path: Path, sha256: Any) -> None:
    entry = {"path": "a.txt", "size": 1, "sha256": sha256}
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [entry])

    with pytest.raises(ValueError, match="sha256 must be 64 lowercase hex characters"):
        intake.load_selection_manifest(manifest_path)


def test_load_selection_manifest_rejects_a_missing_selection_digest(tmp_path: Path) -> None:
    manifest_path = tmp_path / "selection.json"
    manifest_path.write_bytes(
        _canonical_bytes({"schema_version": 1, "files": _valid_manifest_files()})
    )

    with pytest.raises(ValueError, match="selection_digest must be a string"):
        intake.load_selection_manifest(manifest_path)


@pytest.mark.parametrize(
    "digest",
    [None, 1, True, "", "sha256:", "sha256:" + "0" * 63, "sha256:" + "A" * 64, "md5:" + "0" * 64],
    ids=["null", "integer", "boolean", "empty", "no-hex", "short", "uppercase", "algorithm"],
)
def test_load_selection_manifest_rejects_malformed_selection_digests(
    tmp_path: Path, digest: Any
) -> None:
    manifest_path = _write_selection_manifest(
        tmp_path / "selection.json", _valid_manifest_files(), digest=digest
    )

    with pytest.raises(ValueError, match="selection_digest must be"):
        intake.load_selection_manifest(manifest_path)


def test_load_selection_manifest_rejects_a_digest_mismatch(tmp_path: Path) -> None:
    manifest_path = _write_selection_manifest(
        tmp_path / "selection.json", _valid_manifest_files(), digest="sha256:" + "0" * 64
    )

    with pytest.raises(ValueError, match="selection_digest does not match"):
        intake.load_selection_manifest(manifest_path)


def test_json_contains_root_and_complete_file_entries(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "movie.mp4").write_bytes(b"movie")

    assert IntakeCommand().handle(_parse("tree", str(root), "--json")) == 0
    payload = json.loads(capsys.readouterr().out)

    assert payload == {
        "root": str(root),
        "files": [{"path": "movie.mp4", "size": 5, "sha256": _digest(b"movie")}],
    }


def test_extension_filter_is_case_insensitive_and_preserves_paths(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "Movie.MP4").write_bytes(b"upper")
    (root / "nested" / "clip.mp4").write_bytes(b"lower")
    (root / "nested" / "notes.txt").write_bytes(b"notes")
    (root / "mp4").write_bytes(b"no suffix")

    assert IntakeCommand().handle(_parse("tree", str(root), "--json", "--ext", ".mP4")) == 0
    payload = json.loads(capsys.readouterr().out)

    assert [entry["path"] for entry in payload["files"]] == [
        "Movie.MP4",
        "nested/clip.mp4",
    ]

    assert IntakeCommand().handle(_parse("tree", str(root), "--json", "--ext", "mp4")) == 0
    assert [entry["path"] for entry in json.loads(capsys.readouterr().out)["files"]] == [
        "Movie.MP4",
        "nested/clip.mp4",
    ]


def test_tree_accepts_repeated_extension_filters(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "clip.mov").write_bytes(b"video")
    (root / "photo.jpg").write_bytes(b"still")
    (root / "notes.txt").write_bytes(b"notes")
    argv = ("tree", str(root), "--ext", ".mov", "--ext", ".jpg")

    with patch.object(intake, "_inventory", wraps=intake._inventory) as scan:
        assert IntakeCommand().handle(_parse(*argv)) == 0
    assert scan.call_args.args[1] == [".mov", ".jpg"]
    assert capsys.readouterr().out == (
        f"clip.mov\t5\t{_digest(b'video')}\nphoto.jpg\t5\t{_digest(b'still')}\n"
    )

    with patch.object(intake, "_inventory", wraps=intake._inventory) as scan:
        assert IntakeCommand().handle(_parse(*argv, "--json")) == 0
    assert scan.call_args.args[1] == [".mov", ".jpg"]
    payload = json.loads(capsys.readouterr().out)
    assert [entry["path"] for entry in payload["files"]] == ["clip.mov", "photo.jpg"]


def test_empty_directory_succeeds_with_an_empty_json_result(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "empty"
    root.mkdir()

    assert IntakeCommand().handle(_parse("tree", str(root), "--json")) == 0
    assert json.loads(capsys.readouterr().out) == {"root": str(root), "files": []}


@pytest.mark.parametrize("kind", ["missing", "file"])
def test_invalid_roots_return_a_clear_nonzero_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], kind: str
) -> None:
    root = tmp_path / kind
    if kind == "file":
        root.write_text("not a directory", encoding="utf-8")

    assert IntakeCommand().handle(_parse("tree", str(root))) != 0
    error = capsys.readouterr().err
    assert str(root) in error
    assert "does not exist" in error if kind == "missing" else "not a directory" in error


def test_unreadable_file_returns_a_clear_nonzero_error(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    blocked = root / "blocked.bin"
    blocked.write_bytes(b"blocked")
    original_open = os.open

    def deny_blocked_file(path: str | os.PathLike[str], *args: Any, **kwargs: Any) -> Any:
        if Path(path) == blocked:
            raise PermissionError(13, "Permission denied", str(path))
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(intake.os, "open", deny_blocked_file)
    assert IntakeCommand().handle(_parse("tree", str(root))) != 0
    error = capsys.readouterr().err
    assert str(blocked) in error
    assert "Permission denied" in error


def test_describe_file_rejects_symlink_swap_before_reading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    selected = root / "selected.txt"
    selected.write_bytes(b"selected")
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"outside")
    original_predicate = intake._is_regular_file
    swapped = False

    def replace_after_lstat(path: Path) -> bool:
        nonlocal swapped
        regular = original_predicate(path)
        if path == selected and not swapped:
            selected.unlink()
            selected.symlink_to(outside)
            swapped = True
        return regular

    monkeypatch.setattr(intake, "_is_regular_file", replace_after_lstat)

    with pytest.raises((OSError, ValueError)):
        list(intake._inventory(root, None))
    assert swapped


def test_non_regular_files_and_symlinked_roots_are_not_intake_items(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "kept.txt").write_bytes(b"kept")
    if hasattr(os, "mkfifo"):
        os.mkfifo(root / "named-pipe")

    assert IntakeCommand().handle(_parse("tree", str(root), "--json")) == 0
    assert [entry["path"] for entry in json.loads(capsys.readouterr().out)["files"]] == ["kept.txt"]

    linked_root = tmp_path / "linked-root"
    linked_root.symlink_to(root, target_is_directory=True)
    assert IntakeCommand().handle(_parse("tree", str(linked_root))) != 0
    assert "symbolic link" in capsys.readouterr().err


def test_tree_selects_sorted_deduplicated_union_without_hashing_unselected_files(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "inputs"
    (root / "dir").mkdir(parents=True)
    (root / "other").mkdir()
    (root / "dir" / "b.txt").write_bytes(b"bee")
    (root / "dir" / "a.txt").write_bytes(b"ay")
    (root / "other" / "c.bin").write_bytes(b"see")
    (root / "unselected.txt").write_bytes(b"do not hash")
    hashed: list[str] = []
    original_describe = intake._describe_file

    def record_describe(path: Path, relative_path: str) -> dict[str, Any]:
        hashed.append(relative_path)
        return original_describe(path, relative_path)

    monkeypatch.setattr(intake, "_describe_file", record_describe)
    args = _parse(
        "tree",
        str(root),
        "--select",
        "other/c.bin",
        "--select",
        "dir",
        "--select",
        "dir/a.txt",
        "--json",
    )

    assert IntakeCommand().handle(args) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload == {
        "root": str(root),
        "files": [
            {"path": "dir/a.txt", "size": 2, "sha256": _digest(b"ay")},
            {"path": "dir/b.txt", "size": 3, "sha256": _digest(b"bee")},
            {"path": "other/c.bin", "size": 3, "sha256": _digest(b"see")},
        ],
    }
    assert hashed == ["dir/a.txt", "dir/b.txt", "other/c.bin"]


def test_selected_directory_composes_with_extension_filter(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "selected").mkdir(parents=True)
    (root / "selected" / "keep.TXT").write_bytes(b"keep")
    (root / "selected" / "drop.bin").write_bytes(b"drop")
    (root / "outside.txt").write_bytes(b"outside")

    args = _parse("tree", str(root), "--select", "selected", "--ext", "txt", "--json")
    assert IntakeCommand().handle(args) == 0
    assert json.loads(capsys.readouterr().out)["files"] == [
        {"path": "selected/keep.TXT", "size": 4, "sha256": _digest(b"keep")}
    ]


def test_tree_without_bucket_never_creates_a_files_client(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "local.txt").write_bytes(b"local")

    with patch("r4._cli.intake.FilesClient") as client_cls:
        assert IntakeCommand().handle(_parse("tree", str(root))) == 0

    client_cls.assert_not_called()
    assert capsys.readouterr().out == f"local.txt\t5\t{_digest(b'local')}\n"


@pytest.mark.parametrize("as_json", [False, True], ids=["text", "json"])
def test_tree_bucket_lookup_annotates_every_selected_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], as_json: bool
) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "a.txt").write_bytes(b"a")
    (root / "nested" / "b.bin").write_bytes(b"bb")
    entries = [
        {"path": "a.txt", "size": 1, "sha256": _digest(b"a")},
        {"path": "nested/b.bin", "size": 2, "sha256": _digest(b"bb")},
    ]
    response = {
        "items": [
            {"rel_path": "nested/b.bin", "state": "absent", "size": None, "sha256": None},
            {"rel_path": "a.txt", "state": "present_verified", **entries[0]},
        ]
    }
    argv = ["tree", str(root), "--bucket", "alice.lab.inputs"]
    if as_json:
        argv.append("--json")

    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.lookup_uploads.return_value = response
        assert IntakeCommand().handle(_parse(*argv)) == 0

    client_cls.return_value.lookup_uploads.assert_called_once_with(
        "alice.lab.inputs", entries, root_label="inputs"
    )
    output = capsys.readouterr().out
    if as_json:
        assert json.loads(output) == {
            "root": str(root),
            "files": [
                {**entries[0], "state": "present_verified"},
                {**entries[1], "state": "absent"},
            ],
        }
    else:
        assert output.splitlines() == [
            f"a.txt\t1\t{_digest(b'a')}\tpresent_verified",
            f"nested/b.bin\t2\t{_digest(b'bb')}\tabsent",
        ]


def test_tree_bucket_accepts_present_changed_server_metadata(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.txt").write_bytes(b"local")
    entry = {"path": "input.txt", "size": 5, "sha256": _digest(b"local")}
    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.lookup_uploads.return_value = {
            "items": [
                {
                    "rel_path": "input.txt",
                    "state": "present_changed",
                    "size": 8,
                    "sha256": _digest(b"server!!"),
                }
            ]
        }
        code = IntakeCommand().handle(
            _parse("tree", str(root), "--bucket", "alice.lab.inputs", "--json")
        )

    assert code == 0
    assert json.loads(capsys.readouterr().out)["files"] == [{**entry, "state": "present_changed"}]


def test_tree_bucket_empty_inventory_skips_lookup(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()

    with patch("r4._cli.intake.FilesClient") as client_cls:
        code = IntakeCommand().handle(
            _parse("tree", str(root), "--bucket", "alice.lab.inputs", "--json")
        )

    assert code == 0
    assert json.loads(capsys.readouterr().out)["files"] == []
    client_cls.assert_not_called()


def test_lookup_entries_chunks_large_inventories() -> None:
    entries = [
        {"path": f"file-{index}.txt", "size": index, "sha256": _digest(str(index).encode())}
        for index in range(1001)
    ]

    def response_for(bucket, files, *, root_label):
        return {
            "items": [
                {"rel_path": entry["path"], "state": "absent", "size": None, "sha256": None}
                for entry in files
            ]
        }

    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.lookup_uploads.side_effect = response_for
        annotated = intake._lookup_entries("alice.lab.inputs", entries, root_label="inputs")

    calls = client_cls.return_value.lookup_uploads.call_args_list
    assert [len(call.args[1]) for call in calls] == [1000, 1]
    assert len(annotated) == 1001
    assert all(item["state"] == "absent" for item in annotated)


def test_tree_lookup_forwards_batch_identity(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    entries = [
        {"path": f"file-{index}.txt", "size": index, "sha256": _digest(str(index).encode())}
        for index in range(1001)
    ]

    def response_for(bucket, files, *, root_label, batch_id=None):
        return {
            "items": [
                {"rel_path": entry["path"], "state": "absent", "size": None, "sha256": None}
                for entry in files
            ]
        }

    with (
        patch("r4._cli.intake._inventory", return_value=iter(entries)),
        patch("r4._cli.intake.FilesClient") as client_cls,
    ):
        client_cls.return_value.lookup_uploads.side_effect = response_for
        code = IntakeCommand().handle(
            _parse("tree", str(root), "--bucket", "alice.lab.inputs", "--batch", "batch-7")
        )

    assert code == 0
    batched_calls = client_cls.return_value.lookup_uploads.call_args_list
    assert [len(call.args[1]) for call in batched_calls] == [1000, 1]
    assert all(call.kwargs["batch_id"] == "batch-7" for call in batched_calls)
    capsys.readouterr()

    with (
        patch("r4._cli.intake._inventory", return_value=iter(entries[:1])),
        patch("r4._cli.intake.FilesClient") as client_cls,
    ):
        client_cls.return_value.lookup_uploads.side_effect = response_for
        code = IntakeCommand().handle(_parse("tree", str(root), "--bucket", "alice.lab.inputs"))

    assert code == 0
    unbatched_calls = client_cls.return_value.lookup_uploads.call_args_list
    assert unbatched_calls == [call("alice.lab.inputs", entries[:1], root_label="inputs")]


@pytest.mark.parametrize(
    ("response", "message"),
    [
        ({}, "items"),
        ({"items": []}, "expected 1"),
        (
            {
                "items": [
                    {
                        "rel_path": "input.txt",
                        "size": 99,
                        "sha256": _digest(b"local"),
                        "state": "present_verified",
                    }
                ]
            },
            "size mismatch",
        ),
    ],
    ids=["missing-list", "missing-file", "mismatched-file"],
)
def test_tree_bucket_lookup_rejects_incomplete_or_mismatched_responses(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    response: dict[str, Any],
    message: str,
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.txt").write_bytes(b"local")

    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.lookup_uploads.return_value = response
        code = IntakeCommand().handle(
            _parse("tree", str(root), "--bucket", "alice.lab.inputs", "--json")
        )

    captured = capsys.readouterr()
    assert code != 0
    assert captured.out == ""
    assert "upload lookup failed" in captured.err
    assert message in captured.err
    assert "Traceback" not in captured.err


def test_tree_bucket_lookup_failure_is_a_clean_cli_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.txt").write_bytes(b"local")

    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.lookup_uploads.side_effect = RuntimeError("route unavailable")
        code = IntakeCommand().handle(_parse("tree", str(root), "--bucket", "alice.lab.inputs"))

    captured = capsys.readouterr()
    assert code != 0
    assert captured.out == ""
    assert "upload lookup failed: route unavailable" in captured.err
    assert "Traceback" not in captured.err


def test_selected_file_composes_with_extension_filter(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "keep.TXT").write_bytes(b"keep")
    (root / "drop.bin").write_bytes(b"drop")

    args = _parse(
        "tree", str(root), "--select", "keep.TXT", "--select", "drop.bin", "--ext", ".txt"
    )
    assert IntakeCommand().handle(args) == 0
    assert capsys.readouterr().out.splitlines() == [f"keep.TXT\t4\t{_digest(b'keep')}"]


@pytest.mark.parametrize(
    ("selected", "message"),
    [
        ("/absolute/path", "absolute"),
        ("../outside.txt", "parent"),
        ("dir/../../outside.txt", "parent"),
        ("missing.txt", "does not exist"),
    ],
)
def test_tree_rejects_invalid_selection_paths(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], selected: str, message: str
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()

    assert IntakeCommand().handle(_parse("tree", str(root), "--select", selected)) != 0
    captured = capsys.readouterr()
    assert captured.out == ""
    assert selected in captured.err
    assert message in captured.err


def test_tree_rejects_selected_symlink_and_fifo(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "target.txt").write_bytes(b"target")
    (root / "link.txt").symlink_to("target.txt")
    os.mkfifo(root / "pipe")

    for selected, message in (("link.txt", "symbolic link"), ("pipe", "not a regular file")):
        assert IntakeCommand().handle(_parse("tree", str(root), "--select", selected)) != 0
        captured = capsys.readouterr()
        assert captured.out == ""
        assert selected in captured.err
        assert message in captured.err


def test_top_level_help_and_registry_dispatch_are_offline(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "input.dat").write_bytes(b"local")

    help_result = subprocess.run(
        [sys.executable, "-B", "-m", "r4", "--help"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert help_result.returncode == 0, help_result.stderr
    assert "\n    intake " in help_result.stdout

    result = subprocess.run(
        [sys.executable, "-B", "-m", "r4", "intake", "tree", str(root), "--json"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert json.loads(result.stdout)["files"] == [
        {"path": "input.dat", "size": 5, "sha256": _digest(b"local")}
    ]


def test_status_json_prints_the_decoded_server_response(
    capsys: pytest.CaptureFixture[str],
) -> None:
    response = {
        "manifest": {
            "manifest_id": "upload-1",
            "status": "uploading",
            "expected_parts": 3,
            "received_parts": [1, 3],
        }
    }

    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.get_upload_state.return_value = response
        code = IntakeCommand().handle(_parse("status", "upload-1", "--json"))

    captured = capsys.readouterr()
    assert code == 0
    assert json.loads(captured.out) == response
    assert captured.err == ""
    client_cls.return_value.get_upload_state.assert_called_once_with("upload-1")


def test_status_human_output_summarizes_server_state(
    capsys: pytest.CaptureFixture[str],
) -> None:
    response = {
        "manifest": {
            "manifest_id": "upload-1",
            "status": "uploading",
            "received_parts": [1, 3],
        }
    }

    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.get_upload_state.return_value = response
        code = IntakeCommand().handle(_parse("status", "upload-1"))

    captured = capsys.readouterr()
    assert code == 0
    assert captured.out == "Upload: upload-1\nState: uploading\nReceived parts: 1, 3\n"
    assert captured.err == ""
    client_cls.return_value.get_upload_state.assert_called_once_with("upload-1")


def test_status_human_output_does_not_invent_absent_fields(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.get_upload_state.return_value = {"manifest": {}}
        code = IntakeCommand().handle(_parse("status", "upload-1"))

    captured = capsys.readouterr()
    assert code == 0
    assert captured.out == "Upload: upload-1\n"
    assert "State:" not in captured.out
    assert "Received parts:" not in captured.out


def test_status_client_failure_is_a_clean_cli_error(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with patch("r4._cli.intake.FilesClient") as client_cls:
        client_cls.return_value.get_upload_state.side_effect = RuntimeError("gateway unavailable")
        code = IntakeCommand().handle(_parse("status", "upload-1", "--json"))

    captured = capsys.readouterr()
    assert code == 1
    assert captured.out == ""
    assert captured.err == "Error: gateway unavailable\n"
    assert "Traceback" not in captured.err
    client_cls.return_value.get_upload_state.assert_called_once_with("upload-1")


def test_status_requires_an_upload_id(capsys: pytest.CaptureFixture[str]) -> None:
    with patch("r4._cli.intake.FilesClient") as client_cls:
        with pytest.raises(SystemExit) as exc_info:
            _parse("status")

    assert exc_info.value.code == 2
    assert "usage:" in capsys.readouterr().err
    client_cls.assert_not_called()


class _FakeUploadClient:
    def __init__(
        self,
        *,
        received: list[int] | None = None,
        create_response: dict[str, Any] | None = None,
    ) -> None:
        self.received = list(received or [])
        self.create_response = create_response
        self.created: list[dict[str, Any]] = []
        self.state_requests: list[str] = []
        self.parts: list[tuple[str, int, bytes, str]] = []
        self.part_chunks: list[list[bytes]] = []
        self.completed: list[str] = []

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        self.created.append(dict(metadata))
        if self.create_response is not None:
            return self.create_response
        return {"status": "ok", "manifest": {"manifest_id": "upload-1", **metadata}}

    def get_received_parts(self, upload_id: str) -> list[int]:
        self.state_requests.append(upload_id)
        return list(self.received)

    def upload_part(
        self, upload_id: str, part_number: int, body: Any, *, sha256: str
    ) -> dict[str, Any]:
        chunks = [body] if isinstance(body, bytes) else list(body)
        content = b"".join(chunks)
        self.part_chunks.append(chunks)
        self.parts.append((upload_id, part_number, content, sha256))
        self.received.append(part_number)
        return {"part_number": part_number}

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.completed.append(upload_id)
        return {"status": "ok", "manifest": {"manifest_id": upload_id, "status": "assembled"}}


class _ReadRecordingStream:
    def __init__(self, path: Path) -> None:
        self._stream = path.open("rb")
        self.read_sizes: list[int] = []

    def read(self, size: int = -1) -> bytes:
        self.read_sizes.append(size)
        return self._stream.read(size)

    def seek(self, offset: int) -> int:
        return self._stream.seek(offset)

    def __enter__(self) -> _ReadRecordingStream:
        return self

    def __exit__(self, *args: Any) -> None:
        self._stream.close()


def _collected_entry(root: Path) -> dict[str, Any]:
    return next(iter(intake._inventory(root, extension=None)))


def test_push_entry_streams_hashes_and_completes_a_multipart_upload(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "nested" / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    client = _FakeUploadClient()

    result = push_entry(client, root, entry, "bucket", root_label="inputs", part_size=4)

    assert result["manifest"]["status"] == "assembled"
    assert client.created == [
        {
            "bucket": "bucket",
            "key": "intake/local/inputs/nested/data.bin",
            "size": 10,
            "sha256_declared": _digest(b"abcdefghij"),
            "client_relpath": "nested/data.bin",
            "root_label": "inputs",
            "client_mtime": (root / "nested" / "data.bin").lstat().st_mtime,
        }
    ]
    assert [(number, content) for _, number, content, _ in client.parts] == [
        (1, b"abcd"),
        (2, b"efgh"),
        (3, b"ij"),
    ]
    assert [sha256 for _, _, _, sha256 in client.parts] == [
        _digest(b"abcd"),
        _digest(b"efgh"),
        _digest(b"ij"),
    ]
    assert client.state_requests == ["upload-1"]
    assert client.completed == ["upload-1"]


def test_cli_push_polls_verifying_until_verified(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)

    class VerifyingClient(_FakeUploadClient):
        def __init__(self) -> None:
            super().__init__()
            self.verdicts = iter(["verifying", "verified"])

        def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
            self.completed.append(upload_id)
            return {
                "status": "verifying",
                "manifest": {"manifest_id": upload_id, "status": "verifying"},
            }

        def get_upload_state(self, upload_id: str) -> dict[str, Any]:
            self.state_requests.append(upload_id)
            return {"manifest": {"manifest_id": upload_id, "status": next(self.verdicts)}}

    client = VerifyingClient()
    clock = SimpleNamespace(monotonic=time.monotonic, sleep=Mock())
    with patch("r4._cli.intake.time", clock):
        # A thread left by another test may sleep meanwhile; it must not be counted.
        other = threading.Thread(target=lambda: time.sleep(0))
        other.start()
        other.join()
        status, failed = intake._push_one(client, root, entry, "bucket", "inputs", None, {})

    assert (status, failed) == ("verified", False)
    assert client.state_requests == ["upload-1", "upload-1", "upload-1"]
    clock.sleep.assert_called_once()


def test_cli_push_verification_timeout_is_bounded(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    now = 0.0

    class PermanentlyVerifyingClient(_FakeUploadClient):
        def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
            self.completed.append(upload_id)
            return {
                "status": "verifying",
                "manifest": {"manifest_id": upload_id, "status": "verifying"},
            }

        def get_upload_state(self, upload_id: str) -> dict[str, Any]:
            nonlocal now
            self.state_requests.append(upload_id)
            now += 16.0
            return {"manifest": {"manifest_id": upload_id, "status": "verifying"}}

    client = PermanentlyVerifyingClient()
    clock = SimpleNamespace(monotonic=lambda: now, sleep=Mock())
    with patch("r4._cli.intake.time", clock):
        status, failed = intake._push_one(client, root, entry, "bucket", "inputs", None, {})

    assert failed is True
    assert status == "failed: verification did not finish before the polling limit"
    assert client.state_requests == ["upload-1", "upload-1", "upload-1"]
    clock.sleep.assert_called_once_with(intake._VERIFY_POLL_INTERVAL_SECONDS)


def test_cli_push_reports_checksum_failure_without_a_traceback(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)

    class FailedClient(_FakeUploadClient):
        def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
            return {
                "status": "verifying",
                "manifest": {"manifest_id": upload_id, "status": "verifying"},
            }

        def get_upload_state(self, upload_id: str) -> dict[str, Any]:
            return {"manifest": {"manifest_id": upload_id, "status": "mismatch"}}

    status, failed = intake._push_one(FailedClient(), root, entry, "bucket", "inputs", None, {})

    assert failed is True
    assert status == "failed: server returned mismatch"


def test_cli_push_formats_typed_intake_conflicts(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    client = _FakeUploadClient()
    error = APIError(
        "another manifest owns this target",
        status_code=409,
        error_code="intake.conflict",
    )

    with patch.object(client, "create_multipart_upload", side_effect=error):
        status, failed = intake._push_one(client, root, entry, "bucket", "inputs", None, {})

    assert failed is True
    assert "intake.conflict" in status
    assert "another manifest owns this target" in status
    assert "Traceback" not in status


def test_push_entry_bounds_part_reads_and_replays_exact_chunks(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    path = root / "data.bin"
    path.write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    client = _FakeUploadClient()
    stream = _ReadRecordingStream(path)

    with (
        patch("r4._cli.intake_push._open_regular", return_value=stream),
        patch("r4._cli.intake_push._READ_CHUNK_BYTES", 2),
    ):
        push_entry(client, root, entry, "bucket", part_size=4)

    assert stream.read_sizes
    assert max(stream.read_sizes) <= 2
    assert client.part_chunks == [[b"ab", b"cd"], [b"ef", b"gh"], [b"ij"]]
    assert [(number, content) for _, number, content, _ in client.parts] == [
        (1, b"abcd"),
        (2, b"efgh"),
        (3, b"ij"),
    ]
    assert [sha256 for _, _, _, sha256 in client.parts] == [
        _digest(b"abcd"),
        _digest(b"efgh"),
        _digest(b"ij"),
    ]


def test_push_entry_resume_uploads_only_parts_missing_from_the_server(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    manifest = {
        "manifest_id": "resume-1",
        "bucket": "bucket",
        "key": "intake/local/inputs/data.bin",
        "size": 10,
        "sha256_declared": entry["sha256"],
        "received_parts": [1, 3],
    }
    client = _FakeUploadClient(received=[1, 3])

    push_entry(client, root, entry, "bucket", resume_manifest=manifest, part_size=4)

    assert client.created == []
    assert [(number, content) for _, number, content, _ in client.parts] == [(2, b"efgh")]
    assert client.state_requests == ["resume-1"]
    assert client.completed == ["resume-1"]


def test_push_entry_short_read_does_not_complete_the_upload(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcde")
    entry = _collected_entry(root)
    client = _FakeUploadClient()

    with patch("r4._cli.intake_push._open_regular", return_value=BytesIO(b"abc")):
        with pytest.raises(ValueError, match="local file changed while reading"):
            push_entry(client, root, entry, "bucket", part_size=4)

    assert client.parts == []
    assert client.completed == []


def test_push_entry_growth_during_replay_does_not_complete_the_upload(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    path = root / "data.bin"
    path.write_bytes(b"abcd")
    entry = _collected_entry(root)
    client = _FakeUploadClient()
    upload_part = client.upload_part

    def grow_then_upload(
        upload_id: str, part_number: int, body: Any, *, sha256: str
    ) -> dict[str, Any]:
        with path.open("ab") as stream:
            stream.write(b"e")
        return upload_part(upload_id, part_number, body, sha256=sha256)

    with (
        patch.object(client, "upload_part", side_effect=grow_then_upload),
        pytest.raises(ValueError, match="local file changed while reading"),
    ):
        push_entry(client, root, entry, "bucket", part_size=4)

    assert client.parts == []
    assert client.completed == []


def test_push_entry_already_present_sends_no_parts_and_does_not_complete(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"already there")
    entry = _collected_entry(root)
    response = {"status": "already_present", "manifest": {"manifest_id": "existing-1"}}
    client = _FakeUploadClient(create_response=response)

    assert push_entry(client, root, entry, "bucket") is response
    assert client.state_requests == []
    assert client.parts == []
    assert client.completed == []


@pytest.mark.parametrize("field", ["bucket", "key", "size", "sha256_declared"])
def test_push_entry_rejects_a_mismatched_resume_before_any_part(tmp_path: Path, field: str) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    manifest = {
        "manifest_id": "resume-1",
        "bucket": "bucket",
        "key": "intake/local/inputs/data.bin",
        "size": 10,
        "sha256_declared": entry["sha256"],
    }
    manifest[field] = "different" if field != "size" else 9
    client = _FakeUploadClient(received=[1])

    with pytest.raises(ValueError, match=field):
        push_entry(client, root, entry, "bucket", resume_manifest=manifest, part_size=4)

    assert client.created == []
    assert client.state_requests == []
    assert client.parts == []
    assert client.completed == []


class _PushCLIClient(_FakeUploadClient):
    def __init__(
        self,
        *,
        states: dict[str, str] | None = None,
        manifests: list[dict[str, Any]] | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        self.states = states or {}
        self.manifests = manifests or []
        self.lookup_calls: list[tuple[str, list[dict[str, Any]], str]] = []
        self.list_calls: list[tuple[str, str, str]] = []

    def lookup_uploads(
        self,
        bucket: str,
        files: list[dict[str, Any]],
        *,
        root_label: str,
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        self.lookup_calls.append((bucket, list(files), root_label))
        return {
            "items": [
                {
                    "rel_path": entry["path"],
                    "state": self.states.get(entry["path"], "absent"),
                    "size": entry["size"],
                    "sha256": entry["sha256"],
                }
                for entry in files
            ]
        }

    def list_upload_manifests(self, bucket: str, *, prefix: str, status: str) -> dict[str, Any]:
        self.list_calls.append((bucket, prefix, status))
        return {"manifests": list(self.manifests)}


def test_push_parser_wires_directory_bucket_repeatable_select_and_batch() -> None:
    args = _parse(
        "push",
        "inputs",
        "--bucket",
        "alice.lab.inputs",
        "--select",
        "a.txt",
        "--select",
        "nested",
        "--batch",
        "batch-7",
    )

    assert args.intake_command == "push"
    assert args.directory == "inputs"
    assert args.bucket == "alice.lab.inputs"
    assert args.select == ["a.txt", "nested"]
    assert args.batch == "batch-7"


def test_push_selects_only_requested_files_and_passes_batch_metadata(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "keep.txt").write_bytes(b"keep")
    (root / "nested" / "keep.bin").write_bytes(b"nested")
    (root / "drop.txt").write_bytes(b"drop")
    client = _PushCLIClient()

    with (
        patch("r4._cli.intake.FilesClient", return_value=client),
        patch(
            "r4._cli.intake.push_entry",
            return_value={"status": "ok", "manifest": {"status": "assembled"}},
        ) as upload,
    ):
        code = IntakeCommand().handle(
            _parse(
                "push",
                str(root),
                "--bucket",
                "bucket",
                "--select",
                "keep.txt",
                "--select",
                "nested",
                "--batch",
                "batch-7",
            )
        )

    assert code == 0
    assert [call.args[2]["path"] for call in upload.call_args_list] == [
        "keep.txt",
        "nested/keep.bin",
    ]
    assert all(call.kwargs["batch_id"] == "batch-7" for call in upload.call_args_list)
    assert all(call.kwargs["root_label"] == "inputs" for call in upload.call_args_list)
    _assert_push_lookup_selected(client)
    assert capsys.readouterr().out.splitlines() == [
        "keep.txt\tassembled",
        "nested/keep.bin\tassembled",
    ]


def _assert_push_lookup_selected(client: _PushCLIClient) -> None:
    assert client.lookup_calls[0][0] == "bucket"
    assert [entry["path"] for entry in client.lookup_calls[0][1]] == [
        "keep.txt",
        "nested/keep.bin",
    ]


def test_push_ext_filters_selected_files(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "keep.txt").write_bytes(b"keep")
    (root / "nested" / "keep.csv").write_bytes(b"nested")
    (root / "nested" / "drop.bin").write_bytes(b"drop")
    (root / "drop.json").write_bytes(b"{}")
    cases = [
        (["--ext", "txt", "--ext", ".csv"], ["keep.txt", "nested/keep.csv"]),
        ([], ["drop.json", "keep.txt", "nested/drop.bin", "nested/keep.csv"]),
    ]

    for ext_args, expected in cases:
        client = _PushCLIClient()
        with (
            patch("r4._cli.intake.FilesClient", return_value=client),
            patch(
                "r4._cli.intake.push_entry",
                return_value={"status": "ok", "manifest": {"status": "assembled"}},
            ) as upload,
        ):
            code = IntakeCommand().handle(
                _parse("push", str(root), "--bucket", "bucket", *ext_args)
            )

        assert code == 0
        assert [call.args[2]["path"] for call in upload.call_args_list] == expected
        assert [entry["path"] for entry in client.lookup_calls[0][1]] == expected


def test_push_scopes_verified_lookup_to_the_requested_batch(tmp_path: Path) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"new batch")
    client = _PushCLIClient()

    def lookup_uploads(
        bucket: str,
        files: list[dict[str, Any]],
        *,
        root_label: str,
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        state = "present_verified" if batch_id is None else "absent"
        return {
            "items": [
                {
                    "rel_path": item["path"],
                    "state": state,
                    "size": item["size"] if state == "present_verified" else None,
                    "sha256": item["sha256"] if state == "present_verified" else None,
                }
                for item in files
            ]
        }

    with (
        patch("r4._cli.intake.FilesClient", return_value=client),
        patch.object(client, "lookup_uploads", side_effect=lookup_uploads) as lookup,
    ):
        code = IntakeCommand().handle(
            _parse(
                "push",
                str(root),
                "--bucket",
                "bucket",
                "--batch",
                "batch-new",
                "--transfer",
                "relay",
            )
        )

    assert code == 0
    assert lookup.call_args.kwargs["batch_id"] == "batch-new"
    assert client.created[0]["batch_id"] == "batch-new"
    assert client.completed == ["upload-1"]


def test_push_skips_verified_files_and_empty_selection_does_not_mutate_manifests(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "empty").mkdir(parents=True)
    (root / "verified.txt").write_bytes(b"verified")
    (root / "new.txt").write_bytes(b"new")
    client = _PushCLIClient(states={"verified.txt": "present_verified"})

    with patch("r4._cli.intake.FilesClient", return_value=client):
        assert (
            IntakeCommand().handle(
                _parse("push", str(root), "--bucket", "bucket", "--transfer", "relay")
            )
            == 0
        )

    assert [entry["client_relpath"] for entry in client.created] == ["new.txt"]
    assert capsys.readouterr().out.splitlines() == [
        "new.txt\tassembled",
        "verified.txt\tpresent_verified",
    ]

    empty_client = MagicMock()
    with patch("r4._cli.intake.FilesClient", return_value=empty_client):
        assert (
            IntakeCommand().handle(
                _parse("push", str(root), "--bucket", "bucket", "--select", "empty")
            )
            == 0
        )
    empty_client.lookup_uploads.assert_not_called()
    empty_client.list_upload_manifests.assert_not_called()
    empty_client.create_multipart_upload.assert_not_called()


def test_push_reuses_exact_open_manifest_and_creates_for_a_mismatch(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root, exact = _push_resume_fixture(tmp_path)
    client = _PushCLIClient(manifests=[exact], received=[1])

    with patch("r4._cli.intake.FilesClient", return_value=client):
        assert (
            IntakeCommand().handle(
                _parse("push", str(root), "--bucket", "bucket", "--transfer", "relay")
            )
            == 0
        )

    assert client.created == []
    assert client.state_requests == ["resume-1"]
    assert client.parts == []
    assert client.completed == ["resume-1"]
    assert capsys.readouterr().out == "data.bin\tassembled\n"

    _assert_mismatched_manifest_creates_a_new_upload(root, exact)


def _assert_mismatched_manifest_creates_a_new_upload(root: Path, exact: dict[str, Any]) -> None:
    mismatched = dict(exact, manifest_id="old-1", sha256_declared=_digest(b"different"))
    new_client = _PushCLIClient(manifests=[mismatched])
    with patch("r4._cli.intake.FilesClient", return_value=new_client):
        assert (
            IntakeCommand().handle(
                _parse("push", str(root), "--bucket", "bucket", "--transfer", "relay")
            )
            == 0
        )
    assert len(new_client.created) == 1
    assert new_client.state_requests == ["upload-1"]
    assert new_client.completed == ["upload-1"]


def test_push_does_not_resume_manifest_from_another_batch(tmp_path: Path) -> None:
    root, exact = _push_resume_fixture(tmp_path)
    old_manifest = {**exact, "batch_id": "batch-old"}
    client = _PushCLIClient(manifests=[old_manifest])

    with patch("r4._cli.intake.FilesClient", return_value=client):
        code = IntakeCommand().handle(
            _parse(
                "push",
                str(root),
                "--bucket",
                "bucket",
                "--batch",
                "batch-new",
                "--transfer",
                "relay",
            )
        )

    assert code == 0
    assert client.state_requests == ["upload-1"]
    assert client.created == [
        {
            "bucket": "bucket",
            "key": "intake/local/inputs/data.bin",
            "size": exact["size"],
            "sha256_declared": exact["sha256_declared"],
            "client_relpath": "data.bin",
            "root_label": "inputs",
            "client_mtime": (root / "data.bin").lstat().st_mtime,
            "batch_id": "batch-new",
        }
    ]
    assert client.parts == [("upload-1", 1, b"abcdefghij", _digest(b"abcdefghij"))]
    assert client.completed == ["upload-1"]


def test_push_without_batch_does_not_resume_batched_manifest(tmp_path: Path) -> None:
    root, exact = _push_resume_fixture(tmp_path)
    old_manifest = {**exact, "batch_id": "old-batch"}
    client = _PushCLIClient(manifests=[old_manifest])

    with patch("r4._cli.intake.FilesClient", return_value=client):
        code = IntakeCommand().handle(
            _parse("push", str(root), "--bucket", "bucket", "--transfer", "relay")
        )

    assert code == 0
    assert client.state_requests == ["upload-1"]
    assert client.created == [
        {
            "bucket": "bucket",
            "key": "intake/local/inputs/data.bin",
            "size": exact["size"],
            "sha256_declared": exact["sha256_declared"],
            "client_relpath": "data.bin",
            "root_label": "inputs",
            "client_mtime": (root / "data.bin").lstat().st_mtime,
        }
    ]
    assert client.parts == [("upload-1", 1, b"abcdefghij", _digest(b"abcdefghij"))]
    assert client.completed == ["upload-1"]


def _push_resume_fixture(tmp_path: Path) -> tuple[Path, dict[str, Any]]:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"abcdefghij")
    entry = _collected_entry(root)
    return root, {
        "manifest_id": "resume-1",
        "bucket": "bucket",
        "key": "intake/local/inputs/data.bin",
        "size": entry["size"],
        "sha256_declared": entry["sha256"],
        "client_relpath": "data.bin",
        "root_label": "inputs",
        "status": "uploading",
    }


def test_push_command_resumes_interrupted_batch_and_finishes_verified(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root, open_manifest = _push_resume_fixture(tmp_path)
    client = _PushCLIClient(create_response={"status": "ok", "manifest": open_manifest})

    def push_with_small_parts(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return push_entry(*args, part_size=4, **kwargs)

    def run_push() -> int:
        with (
            patch("r4._cli.intake.FilesClient", return_value=client),
            patch("r4._cli.intake.push_entry", side_effect=push_with_small_parts),
        ):
            return IntakeCommand().handle(
                _parse(
                    "push",
                    str(root),
                    "--bucket",
                    "bucket",
                    "--json",
                    "--transfer",
                    "relay",
                )
            )

    upload_part = client.upload_part

    def interrupt_after_first_part(*args: Any, **kwargs: Any) -> dict[str, Any]:
        if client.parts:
            raise RuntimeError("interrupted after an accepted part")
        return upload_part(*args, **kwargs)

    with patch.object(client, "upload_part", side_effect=interrupt_after_first_part):
        assert run_push() == 1
    interrupted = json.loads(capsys.readouterr().out)
    assert (
        interrupted["files"],
        len(client.created),
        client.parts,
        client.received,
        client.state_requests,
        client.completed,
    ) == (
        [{"path": "data.bin", "status": "failed: interrupted after an accepted part"}],
        1,
        [("resume-1", 1, b"abcd", _digest(b"abcd"))],
        [1],
        ["resume-1"],
        [],
    )

    client.manifests = [open_manifest]
    assert run_push() == 0
    resumed = json.loads(capsys.readouterr().out)
    assert (
        resumed["files"],
        len(client.created),
        client.state_requests,
        [(upload_id, number, content) for upload_id, number, content, _ in client.parts],
        client.received,
        client.completed,
    ) == (
        [{"path": "data.bin", "status": "assembled"}],
        1,
        ["resume-1", "resume-1"],
        [("resume-1", 1, b"abcd"), ("resume-1", 2, b"efgh"), ("resume-1", 3, b"ij")],
        [1, 2, 3],
        ["resume-1"],
    )

    client.states = {"data.bin": "present_verified"}
    assert run_push() == 0
    verified = json.loads(capsys.readouterr().out)
    assert (
        verified["files"],
        len(client.created),
        client.state_requests,
        len(client.parts),
        client.completed,
    ) == (
        [{"path": "data.bin", "status": "present_verified"}],
        1,
        ["resume-1", "resume-1"],
        3,
        ["resume-1"],
    )


def test_push_create_already_present_moves_no_bytes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "data.bin").write_bytes(b"already there")
    client = _PushCLIClient(
        create_response={"status": "already_present", "manifest": {"manifest_id": "existing"}}
    )

    with patch("r4._cli.intake.FilesClient", return_value=client):
        assert (
            IntakeCommand().handle(
                _parse("push", str(root), "--bucket", "bucket", "--transfer", "relay")
            )
            == 0
        )

    assert client.parts == []
    assert client.state_requests == []
    assert client.completed == []
    assert capsys.readouterr().out == "data.bin\talready_present\n"


def test_push_reports_failures_and_returns_nonzero_without_stopping_other_files(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "a.txt").write_bytes(b"a")
    (root / "b.txt").write_bytes(b"b")
    client = _PushCLIClient()

    with (
        patch("r4._cli.intake.FilesClient", return_value=client),
        patch(
            "r4._cli.intake.push_entry",
            side_effect=[RuntimeError("upload exploded"), {"manifest": {"status": "assembled"}}],
        ) as upload,
    ):
        code = IntakeCommand().handle(_parse("push", str(root), "--bucket", "bucket"))

    assert code == 1
    assert upload.call_count == 2
    captured = capsys.readouterr()
    assert "a.txt\tfailed: upload exploded" in captured.err
    assert "b.txt\tassembled" in captured.out
    assert "a.txt\tassembled" not in captured.out


def test_push_uploads_verified_selection_manifest(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    (root / "nested").mkdir(parents=True)
    (root / "a.txt").write_bytes(b"a")
    (root / "nested" / "b.bin").write_bytes(b"nested")
    (root / "not-selected.txt").write_bytes(b"do not upload")
    manifest_path = tmp_path / "selection.json"
    assert (
        IntakeCommand().handle(
            _parse(
                "tree",
                str(root),
                "--select",
                "a.txt",
                "--select",
                "nested/b.bin",
                "--manifest",
                str(manifest_path),
            )
        )
        == 0
    )
    capsys.readouterr()
    selected = json.loads(manifest_path.read_text(encoding="utf-8"))["files"]
    client = _PushCLIClient()

    with (
        patch("r4._cli.intake.FilesClient", return_value=client) as client_cls,
        patch(
            "r4._cli.intake.push_entry",
            return_value={"status": "ok", "manifest": {"status": "assembled"}},
        ) as upload,
    ):
        code = IntakeCommand().handle(
            _parse(
                "push",
                "--manifest",
                str(manifest_path),
                "--root",
                str(root),
                "--bucket",
                "bucket",
                "--batch-id",
                "batch-7",
                "--json",
            )
        )

    assert code == 0
    client_cls.assert_called_once_with()
    _assert_manifest_push_calls(upload, client, root, selected)
    assert [entry["path"] for entry in client.lookup_calls[0][1]] == [
        "a.txt",
        "nested/b.bin",
    ]
    assert json.loads(capsys.readouterr().out) == {
        "root": str(root),
        "files": [
            {"path": "a.txt", "status": "assembled"},
            {"path": "nested/b.bin", "status": "assembled"},
        ],
    }


def _assert_manifest_push_calls(
    upload: Any, client: Any, root: Path, selected: list[dict[str, Any]]
) -> None:
    assert upload.call_args_list == [
        call(
            client,
            root,
            entry,
            "bucket",
            root_label="inputs",
            batch_id="batch-7",
            resume_manifest=None,
            transfer="auto",
        )
        for entry in selected
    ]


def test_push_rejects_a_tampered_manifest_before_creating_a_client(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "a.txt").write_bytes(b"a")
    manifest_path = _write_selection_manifest(
        tmp_path / "selection.json",
        [{"path": "a.txt", "size": 1, "sha256": _digest(b"a")}],
        digest="sha256:" + "0" * 64,
    )

    with patch("r4._cli.intake.FilesClient") as client_cls:
        code = IntakeCommand().handle(
            _parse(
                "push",
                "--manifest",
                str(manifest_path),
                "--root",
                str(root),
                "--bucket",
                "bucket",
            )
        )

    assert code == 1
    client_cls.assert_not_called()
    assert "selection_digest does not match" in capsys.readouterr().err


def test_push_rejects_a_manifest_whose_local_file_changed_before_creating_a_client(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    source = root / "a.txt"
    source.write_bytes(b"a")
    manifest_path = _write_selection_manifest(
        tmp_path / "selection.json",
        [{"path": "a.txt", "size": 1, "sha256": _digest(b"a")}],
    )
    source.write_bytes(b"b")

    with patch("r4._cli.intake.FilesClient") as client_cls:
        code = IntakeCommand().handle(
            _parse(
                "push",
                "--manifest",
                str(manifest_path),
                "--root",
                str(root),
                "--bucket",
                "bucket",
            )
        )

    assert code == 1
    client_cls.assert_not_called()
    assert "local file content changed since inventory" in capsys.readouterr().err


def test_push_manifest_and_positional_directory_are_mutually_exclusive(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    manifest_path = _write_selection_manifest(tmp_path / "selection.json", [])

    with pytest.raises(SystemExit) as exc_info:
        _parse(
            "push",
            str(root),
            "--manifest",
            str(manifest_path),
            "--root",
            str(root),
            "--bucket",
            "bucket",
        )

    assert exc_info.value.code == 2
    assert "not allowed with argument" in capsys.readouterr().err
