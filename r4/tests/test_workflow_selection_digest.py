"""Regression tests for ADR-115 S4 frozen selection manifest digests."""

from __future__ import annotations

import pytest

from r4.workflow_selection import validate_selection

_VALID_DIGEST = "sha256:" + "0123456789abcdef" * 4


def test_selection_digest_accepts_valid_sha256_unchanged() -> None:
    selection = {"param": "videos", "form": "refs", "selection_digest": _VALID_DIGEST}
    original = selection.copy()

    assert validate_selection(selection) is None
    assert selection == original


@pytest.mark.parametrize(
    "selection",
    [
        {"param": "videos", "form": "refs"},
        {"param": "videos", "form": "refs", "mode": "one_run"},
        {
            "param": "videos",
            "form": "refs",
            "mode": "chunked",
            "chunk_items": 2,
            "max_concurrent_children": 2,
        },
    ],
    ids=["basic", "one-run", "chunked"],
)
def test_selection_digest_remains_optional(selection: dict[str, object]) -> None:
    assert validate_selection(selection) is None


@pytest.mark.parametrize(
    "extension",
    [".mp4", ".MP4", ".tar.gz"],
    ids=["lowercase", "mixed-case", "compound"],
)
def test_selection_accept_accepts_extension_tokens(extension: str) -> None:
    selection = {"param": "videos", "form": "refs", "accept": [extension]}
    original = selection.copy()

    assert validate_selection(selection) is None
    assert selection == original


@pytest.mark.parametrize(
    "extension",
    [
        ".mp4/other",
        ".mp4\\other",
        ".mp4 other",
        ".mp4\tother",
        ".mp4\nother",
        ".mp4\rother",
    ],
    ids=["slash", "backslash", "space", "tab", "newline", "carriage-return"],
)
def test_selection_accept_rejects_non_extension_values(extension: str) -> None:
    selection = {"param": "videos", "form": "refs", "accept": [extension]}

    with pytest.raises(ValueError, match=r"selection\.accept must be a list of extensions"):
        validate_selection(selection)


@pytest.mark.parametrize(
    "selection_digest",
    [
        None,
        42,
        b"sha256:" + b"a" * 64,
        "a" * 64,
        "sha512:" + "a" * 64,
        "SHA256:" + "a" * 64,
        "sha256:" + "a" * 63,
        "sha256:" + "a" * 65,
        "sha256:" + "A" * 64,
        "sha256:" + "g" * 64,
        "sha256:" + "a" * 64 + "\n",
    ],
    ids=[
        "none",
        "integer",
        "bytes",
        "missing-prefix",
        "wrong-prefix",
        "uppercase-prefix",
        "too-short",
        "too-long",
        "uppercase-hex",
        "non-hex",
        "trailing-newline",
    ],
)
def test_selection_digest_rejects_non_sha256_values(selection_digest: object) -> None:
    selection = {"param": "videos", "form": "refs", "selection_digest": selection_digest}

    with pytest.raises(ValueError, match=r"selection\.selection_digest must be sha256"):
        validate_selection(selection)
