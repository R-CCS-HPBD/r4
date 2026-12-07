#!/usr/bin/env python3
"""Dependency-light release check for the companion function deck."""

import hashlib
import json
import re
import zipfile
from pathlib import Path

from pptx import Presentation

EXPECTED_SLIDES = 130
EXPECTED_IDS = {f"D-{index:02d}" for index in range(1, 81)} | {
    f"F-{index:02d}" for index in range(1, 33)
}
REQUIRED_TEXT = (
    "Function catalogue",
    "R4 + UMRS operate; the Catalog learns",
    "First run: project knowledge to a cited answer",
    "OPENING · CHOOSE BY TASK",
    "OPEN SUGGESTION",
    "IMPLEMENTATION EVIDENCE",
    "Dual encrypted transport",
    "Local SearXNG web search",
    "Catalog rollback and restore",
)


def validate_archive(path: Path) -> None:
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None, "Corrupt PPTX ZIP member"


def validate_normalized_package(path: Path, built_on: str) -> None:
    year, month, day = (int(part) for part in built_on.split("-"))
    with zipfile.ZipFile(path) as archive:
        assert all(
            member.date_time == (year, month, day, 0, 0, 0) for member in archive.infolist()
        ), "ZIP member timestamps must be normalized to the build date"
        core = archive.read("docProps/core.xml").decode("utf-8")
        for field in ("created", "modified"):
            assert (
                f"<dcterms:{field}" in core and f">{built_on}T00:00:00Z</dcterms:{field}>" in core
            )
        presentation = archive.read("ppt/presentation.xml").decode("utf-8")
        sections = re.findall(r'<p14:section name="([^"]*)" id="\{([^\"]+)\}">', presentation)
        for name, identifier in sections:
            expected = hashlib.sha256(name.encode()).hexdigest()[:32]
            expected = f"{expected[:8]}-{expected[8:12]}-{expected[12:16]}-{expected[16:20]}-{expected[20:]}"
            assert identifier == expected, f"Non-deterministic section ID for {name}"


def validate_catalogue(path: Path) -> str:
    catalogue = json.loads(path.read_text(encoding="utf-8"))
    assert catalogue["counts"]["slides"] == EXPECTED_SLIDES
    functions = [function for section in catalogue["sections"] for function in section["functions"]]
    identifiers = [function["id"] for function in functions]
    assert len(identifiers) == len(set(identifiers)), "Duplicate catalogue function IDs"
    assert set(identifiers) == EXPECTED_IDS, (
        "Catalogue does not contain exactly D-01…D-80 + F-01…F-32"
    )
    for function in functions:
        validate_function_record(function)
    return catalogue["builtOn"]


def validate_function_record(function: dict) -> None:
    for field in ("id", "title", "owner", "status", "summary", "surface"):
        assert isinstance(function[field], str), f"{function['id']}: {field} must be text"
    for field in ("now", "next", "flow"):
        assert isinstance(function[field], list), f"{function['id']}: {field} must be a list"
        assert all(isinstance(value, str) for value in function[field]), (
            f"{function['id']}: {field} entries must be text"
        )


def deck_text(presentation: Presentation) -> str:
    return "\n".join(
        shape.text
        for slide in presentation.slides
        for shape in slide.shapes
        if hasattr(shape, "text")
    )


def validate_content(path: Path, catalogue_path: Path) -> None:
    presentation = Presentation(path)
    assert len(presentation.slides) == EXPECTED_SLIDES, (
        f"Expected {EXPECTED_SLIDES} slides, found {len(presentation.slides)}"
    )
    text = deck_text(presentation)
    missing = [value for value in REQUIRED_TEXT if value not in text]
    assert not missing, f"Missing deck content: {missing}"
    missing_ids = sorted(EXPECTED_IDS - set(re.findall(r"\b[DF]-\d{2}\b", text)))
    assert not missing_ids, f"Function IDs missing from the deck: {missing_ids}"
    assert "TODO" not in text, "Unresolved placeholder text"
    assert "Verified against parent" not in text, (
        "Build metadata must not claim fresh status verification"
    )
    assert catalogue_path.exists(), "Missing shared function catalogue"
    validate_provenance_text(text, catalogue_path)


def validate_provenance_text(text: str, catalogue_path: Path) -> None:
    source_tree = json.loads(catalogue_path.read_text(encoding="utf-8"))["sourceTree"]
    assert f"parent {source_tree['parent']}" in text, "PPTX parent provenance is stale"
    assert f"UMRS {source_tree['umrs']}" in text, "PPTX UMRS provenance is stale"


def main() -> None:
    directory = Path(__file__).resolve().parent
    path = directory / "r4-umrs-function-catalogue.pptx"
    catalogue_path = directory.parent / "catalogue.json"
    built_on = validate_catalogue(catalogue_path)
    validate_archive(path)
    validate_normalized_package(path, built_on)
    validate_content(path, catalogue_path)
    print(
        f"Deck validation passed: {EXPECTED_SLIDES} slides, exact 112-ID coverage, "
        "valid ZIP and required content/provenance"
    )


if __name__ == "__main__":
    main()
