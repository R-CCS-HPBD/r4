"""D-39: keep the portable catalog metadata export documented."""

from pathlib import Path

_MANUAL = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "27-knowledge-management.md"
)


def test_user_manual_documents_catalog_export() -> None:
    chapter = _MANUAL.read_text(encoding="utf-8")
    heading = "### Scientific Catalog metadata export"

    assert heading in chapter
    export = chapter.split(heading, 1)[1].split("\n---", 1)[0]
    text = " ".join(export.split())
    required = (
        "`r4 catalog export <catalog-id>`",
        "By default the JSON document is written to stdout",
        "With `--out FILE`, the same JSON is written to that file instead",
        "nothing is written to stdout",
        "deterministic",
        "`catalog`",
        "`versions`",
        "`access`",
        "`pins`",
        "`pins_note`",
        "`null`",
        "ADR-080",
        "owning project only",
        "metadata-only",
        "does not include graph or vector payloads",
    )
    for fragment in required:
        assert fragment in text

    assert "`--json`" not in text
