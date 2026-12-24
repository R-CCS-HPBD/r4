"""ADR-128 A1: course and CLI text names UMRS as the compute backbone."""

from r4 import cli
from r4.course import build_course_assets


def _assert_umrs_backbone(text: str) -> None:
    assert "UMRS" in text
    assert "R4 Platform" not in text
    assert "R4 プラットフォーム" not in text


def test_course_kit_names_umrs_platform() -> None:
    assets = build_course_assets(title="Course", title_ja="講義")
    generated_texts = (
        assets.syllabus_en,
        assets.syllabus_ja,
        assets.readme_en,
        assets.readme_ja,
    )

    for text in generated_texts:
        _assert_umrs_backbone(text)

    assert "R4 research loops" in assets.syllabus_en
    assert "R4 の自律リサーチループ" in assets.syllabus_ja
    assert cli.__doc__ is not None
    assert "R4 command-line client" in cli.__doc__
    assert "UMRS" in cli.__doc__
    assert "R4 Platform" not in cli.__doc__
