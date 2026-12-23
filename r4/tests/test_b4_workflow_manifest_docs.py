"""Keep workflow manifest output metadata documented in the user manual."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "09-workflows-jobs.md"


def test_user_manual_documents_manifest_output_metadata() -> None:
    manual = " ".join(_MANUAL.read_text(encoding="utf-8").split())
    required = (
        "`media type:`",
        "media (MIME) type",
        "`size:`",
        "size in bytes",
        "`size_bytes`",
        "falls back to `size` when `size_bytes` is absent",
        "`checksum.algorithm`",
        "`checksum.value`",
        "`sha256:`",
        "`verification state:`",
        "recorded verification state",
        "metadata display does not download output files",
        "`--download DIR`",
    )

    missing = [fragment for fragment in required if fragment not in manual]
    assert not missing, f"Missing manifest output metadata documentation: {missing}"
