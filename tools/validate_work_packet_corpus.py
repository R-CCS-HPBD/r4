#!/usr/bin/env python3
"""Validate the byte-preserved work-packet archive against its embedded census.

This is a read-only preservation check, not a CI input or an approval of the
archived instructions. It never reads the external source corpus and never
extracts or executes a packet. Every packet body is untrusted draft text.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import tarfile
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
CORPUS_DIR = REPO_ROOT / "docs" / "development" / "work-packets-2026-11-19"
EXPECTED_STATE_COUNTS = {
    "READY": 73,
    "BLOCKED-DECISION": 55,
    "BLOCKED-HOST": 7,
    "RECEIPTS-ONLY": 8,
}
EXPECTED_FAMILY_COUNTS = {"D": 109, "U": 34}
PACKET_NAME_RE = re.compile(r"WP-[A-Za-z0-9-]+\.md")
STATE_PREFIX = "- **State:** "

Packet = dict[str, Any]


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _packet_metadata(data: bytes) -> dict[str, str]:
    lines = data.decode("utf-8").splitlines()
    _require(bool(lines) and lines[0].startswith("# "), "packet lacks an H1")
    state_line = next((line for line in lines if line.startswith(STATE_PREFIX)), "")
    _require(bool(state_line), "packet lacks a State line")
    h1 = lines[0][2:]
    state = state_line[len(STATE_PREFIX) :]
    return {
        "h1": h1,
        "h1_id": h1.split(" ", 1)[0],
        "state": state,
        "state_leading_token": state.split(" ", 1)[0],
    }


def _validate_member_name(member: tarfile.TarInfo) -> None:
    path = PurePosixPath(member.name)
    _require(member.isfile(), f"non-regular archive entry: {member.name}")
    _require(not path.is_absolute(), f"absolute archive entry: {member.name}")
    _require(".." not in path.parts, f"parent traversal in archive entry: {member.name}")
    _require(len(path.parts) == 1, f"non-flat archive entry: {member.name}")
    _require("\\" not in member.name, f"backslash in archive entry: {member.name}")
    _require(bool(PACKET_NAME_RE.fullmatch(member.name)), f"invalid packet name: {member.name}")


def _validate_member_metadata(member: tarfile.TarInfo) -> None:
    _require(member.uid == 0, f"nonzero uid: {member.name}")
    _require(member.gid == 0, f"nonzero gid: {member.name}")
    _require(member.mtime == 0, f"nonzero mtime: {member.name}")
    _require(member.mode == 0o644, f"unexpected mode: {member.name}")
    _require(member.uname == "", f"unexpected uname: {member.name}")
    _require(member.gname == "", f"unexpected gname: {member.name}")
    _require(not member.pax_headers, f"unexpected pax headers: {member.name}")


def _read_archive(archive_path: Path) -> dict[str, bytes]:
    entries: dict[str, bytes] = {}
    with tarfile.open(archive_path, mode="r:gz") as bundle:
        for member in bundle.getmembers():
            _validate_member_name(member)
            _validate_member_metadata(member)
            _require(member.name not in entries, f"duplicate archive entry: {member.name}")
            extracted = bundle.extractfile(member)
            _require(extracted is not None, f"unreadable archive entry: {member.name}")
            entries[member.name] = extracted.read()
    _require(list(entries) == sorted(entries), "archive entries are not sorted")
    return entries


def _observe_packets(entries: dict[str, bytes]) -> list[Packet]:
    observed = []
    for filename, data in sorted(entries.items()):
        observed.append(
            {
                "filename": filename,
                **_packet_metadata(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "size": len(data),
            }
        )
    return observed


def _compare_manifest(observed: list[Packet], census: Packet) -> None:
    packets = census["packets"]
    _require(len(observed) == census["packet_count"] == 143, "packet count mismatch")
    manifest_names = sorted(packet["filename"] for packet in packets)
    _require(
        [row["filename"] for row in observed] == manifest_names, "archive/manifest names differ"
    )
    by_name = {packet["filename"]: packet for packet in packets}
    for row in observed:
        expected = by_name[row["filename"]]
        _require(row["sha256"] == expected["expected_sha256"], f"hash mismatch: {row['filename']}")
        for field in ("h1", "h1_id", "state", "state_leading_token"):
            _require(row[field] == expected[field], f"{field} mismatch: {row['filename']}")
        _require(
            row["h1_id"] == row["filename"][:-3], f"filename/H1 ID mismatch: {row['filename']}"
        )


def _combined_manifest_sha256(observed: list[Packet]) -> str:
    records = "".join(
        f"{row['filename']}\0{row['sha256']}\n"
        for row in sorted(observed, key=lambda row: row["filename"])
    )
    return hashlib.sha256(records.encode("utf-8")).hexdigest()


def _check_counts(observed: list[Packet], census: Packet) -> None:
    state_counts = dict(Counter(row["state_leading_token"] for row in observed))
    family_counts = dict(Counter(row["h1_id"][3] for row in observed))
    unique_counts = {
        "filenames": len({row["filename"] for row in observed}),
        "h1": len({row["h1"] for row in observed}),
        "h1_ids": len({row["h1_id"] for row in observed}),
        "sha256": len({row["sha256"] for row in observed}),
    }
    _require(state_counts == EXPECTED_STATE_COUNTS == census["state_counts"], "state counts differ")
    _require(
        family_counts == EXPECTED_FAMILY_COUNTS == census["family_letter_counts"],
        "family counts differ",
    )
    _require(unique_counts == census["unique_counts"], "unique counts differ")
    _require(all(count == 143 for count in unique_counts.values()), "non-unique packet metadata")
    _require(
        sum(row["size"] for row in observed) == census["total_packet_bytes"], "byte total differs"
    )


def _check_gap_census(census: Packet) -> None:
    open_ids = census["open_gap_ids"]
    covered = census["covered_d_families"]
    missing = census["missing_family_gap_ids"]
    dispositions = census["gap_dispositions"]
    _require(len(open_ids) == len(set(open_ids)) == 44, "open gap census is not 44 unique IDs")
    _require(len(covered) == len(set(covered)) == 21, "covered family census is not 21 unique IDs")
    _require(len(missing) == len(set(missing)) == 23, "missing family census is not 23 unique IDs")
    _require(set(covered).isdisjoint(missing), "covered/missing families overlap")
    _require(
        set(covered) | set(missing) == set(open_ids), "family coverage does not partition open IDs"
    )
    _require(set(dispositions) == set(open_ids), "gap disposition keys differ from open IDs")
    counts = Counter(
        packet["primary_family"]
        for packet in census["packets"]
        if packet["primary_family"].startswith("D-")
    )
    _require(set(covered) == set(counts), "covered families differ from packet metadata")
    _require(
        set(missing) == set(open_ids) - set(counts), "missing families differ from packet metadata"
    )
    for gap_id, disposition in dispositions.items():
        _require(
            disposition["packet_count"] == counts[gap_id], f"gap packet count differs: {gap_id}"
        )


def _validate_gzip_header(archive_bytes: bytes) -> None:
    _require(len(archive_bytes) > 10, "truncated gzip header")
    _require(int.from_bytes(archive_bytes[4:8], "little") == 0, "nonzero gzip mtime")
    _require(not archive_bytes[3] & 0x08, "gzip header carries an original filename")


def validate_corpus(corpus_dir: Path = CORPUS_DIR) -> Packet:
    census = json.loads((corpus_dir / "census.json").read_text(encoding="utf-8"))
    archive_info = census["archive"]
    _require(archive_info["filename"] == "raw-corpus.tar.gz", "unexpected archive filename")
    archive_path = corpus_dir / archive_info["filename"]
    archive_bytes = archive_path.read_bytes()
    _validate_gzip_header(archive_bytes)
    archive_sha256 = hashlib.sha256(archive_bytes).hexdigest()
    _require(archive_sha256 == archive_info["sha256"], "archive SHA-256 differs from census")
    _require(len(archive_bytes) == archive_info["size_bytes"], "archive size differs from census")
    observed = _observe_packets(_read_archive(archive_path))
    _compare_manifest(observed, census)
    _check_counts(observed, census)
    _check_gap_census(census)
    combined_sha256 = _combined_manifest_sha256(observed)
    _require(
        combined_sha256 == census["combined_packet_manifest_sha256"],
        "combined manifest SHA-256 differs",
    )
    return {
        "status": "ok",
        "packet_count": len(observed),
        "state_counts": EXPECTED_STATE_COUNTS,
        "family_letter_counts": EXPECTED_FAMILY_COUNTS,
        "archive_sha256": archive_sha256,
        "archive_bytes": len(archive_bytes),
        "combined_packet_manifest_sha256": combined_sha256,
    }


def main() -> int:
    try:
        result = validate_corpus()
    except (KeyError, OSError, UnicodeDecodeError, ValueError, tarfile.TarError) as exc:
        print(f"work-packet corpus validation failed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
