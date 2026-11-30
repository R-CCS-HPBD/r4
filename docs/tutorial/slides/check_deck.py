"""Integration checks for the tutorial deck (run after every merge of slide lanes).

    python check_deck.py [--slides 55] [--no-pptx]

1. Code-panel comments: every ``# comment`` written in a slides_*.py string
   has a Japanese entry in code_comments_ja.COMMENTS, and every entry is used
   (same rule as deck_kit._localize_line: ``#`` at column 0 or after a space).
2. deck_kit._ja_punct on fixed samples, including the cases it must leave
   alone (times, URLs, doi:, ``run(ctx)``, English), and mono runs untouched.
3. kii_story_data.isochron_radius_km within 0.5 km of 26.9 / 69.8 / 124.1 /
   203.1 km.
4. Code anchors in speaker notes (2026-11-23): no ``file.py:123`` line
   numbers (they drift); every ``file.py::symbol`` anchor names a tracked
   file that defines that symbol (skipped where the file is not checked out,
   e.g. umrs without its submodule).
5. Slide count of both built decks (skipped with --no-pptx).
6. Concept slides 9–31 carry general implementations only: no R4/UMRS
   references outside the shared footer, with the essential topics retained
   (also skipped with --no-pptx).

Exit status 1 when any check fails.
"""

from __future__ import annotations

import argparse
import ast
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
_CJK = re.compile("[　-ヿ㐀-䶿一-鿿＀-￯]")

PUNCT_SAMPLES = [
    ("題材:紀伊水道の地震", "題材：紀伊水道の地震"),
    ("出典:docs/R4-UMRS-DESIGN.md", "出典：docs/R4-UMRS-DESIGN.md"),
    ("**目的**: 走時を比べる", "**目的**：走時を比べる"),
    ("読み取り (pick) は計測値", "読み取り（pick）は計測値"),
    ("**用語** (term)", "**用語**（term）"),
    ("KRSO-1D v2 (地域モデル)", "KRSO-1D v2（地域モデル）"),
    ("(see run(ctx) を参照)", "（see run(ctx) を参照）"),
    ("何を確かめますか?", "何を確かめますか？"),
    ("12:30 に開始", "12:30 に開始"),
    ("https://www.isc.ac.uk を参照", "https://www.isc.ac.uk を参照"),
    ("出典:https://www.isc.ac.uk", "出典：https://www.isc.ac.uk"),
    ("doi:10.7289/V5C8276M の地形", "doi:10.7289/V5C8276M の地形"),
    ("International Seismological Centre (2026) のデータ", None),
    ("run(ctx) を呼ぶ", None),
    ("Note: (a) is it?", None),
    # colon / question mark right after a closing parenthesis (fixed 2026-10-29)
    ("モード切替(TUI 上):Shift+Tab", "モード切替（TUI 上）：Shift+Tab"),
    ("書き込み(~/.ssh など)?", "書き込み（~/.ssh など）？"),
    ("日本:(x)", "日本：（x）"),
]
ISOCHRON_EXPECT = {5.0: 26.9, 12.0: 69.8, 20.0: 124.1, 30.0: 203.1}


def _comment_of(line: str) -> str | None:
    if "#" not in line:
        return None
    cut = line.index("#")
    if cut and not line[cut - 1].isspace():
        return None
    return line[cut:]


def _string_constants(path: Path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            yield node.value


def written_comments() -> set[str]:
    """Every English ``# comment`` line inside slides_*.py string constants."""
    found = set()
    for path in sorted(HERE.glob("slides_*.py")):
        for text in _string_constants(path):
            lines = (_comment_of(line) for line in text.split("\n"))
            found.update(c for c in lines if c and not _CJK.search(c) and c != "#")
    return found


def check_comments() -> list[str]:
    from code_comments_ja import COMMENTS

    written = written_comments()
    missing = sorted(written - COMMENTS.keys())
    unused = sorted(COMMENTS.keys() - written)
    return [f"comment without JA entry: {c!r}" for c in missing] + [
        f"COMMENTS key never used: {c!r}" for c in unused
    ]


def check_minimal_install() -> list[str]:
    """Slide 7 keeps every installation choice inline with ``up``."""
    import slides_opening

    body = slides_opening.ENV_CHECK[0]
    required = (
        "STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1",
        "  STANDALONE_MINIMAL=1 ./r4-local up --model llama3.2:3b",
        "# 10+2+1.13+5 GB: stack/chat/multilingual/labs; public image, no login",
    )
    errors = [f"minimal installation missing: {text!r}" for text in required if text not in body]
    if "export STANDALONE_" in body:
        errors.append("minimal installation uses a separate export")
    return errors


def check_punct() -> list[str]:
    import deck_kit

    errors = []
    for text, want in PUNCT_SAMPLES:
        got = deck_kit._ja_punct(text)
        if got != (text if want is None else want):
            errors.append(f"_ja_punct({text!r}) = {got!r}, want {want or text!r}")
    return errors + _check_mono_untouched(deck_kit)


def _check_mono_untouched(deck_kit) -> list[str]:
    deck_kit.set_lang("ja")
    try:
        deck = deck_kit.Deck(("f", "f"))
        slide = deck.blank()
        text = "a: 日本 (x)"
        box = deck_kit.text_box(slide, 0, 0, 100, 100, text, deck_kit.Style(mono=True))
        got = box.text_frame.paragraphs[0].runs[0].text
    finally:
        deck_kit.set_lang("en")
    return [] if got == text else [f"mono run changed: {got!r}"]


def check_isochrons() -> list[str]:
    import kii_story_data

    errors = []
    for t_s, want in ISOCHRON_EXPECT.items():
        got = kii_story_data.isochron_radius_km(t_s)
        if abs(got - want) > 0.5:
            errors.append(f"isochron {t_s} s: {got:.1f} km, want {want} ± 0.5")
    return errors


REPO = HERE.parents[2]
_CODE_EXT = r"(?:py|sh|env|ts|tsx|yaml|yml|conf|md)"
_LINE_REF = re.compile(r"[\w./-]+\." + _CODE_EXT + r":\d")
_ANCHOR = re.compile(r"([\w./-]+\." + _CODE_EXT + r")::(\w[\w.]*(?:(?:, |、)(?![\w.]*/)\w[\w.]*)*)")


def _tracked_files() -> list[str]:
    try:
        out = subprocess.run(
            ["git", "-C", str(REPO), "ls-files", "--recurse-submodules"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return []
    return out.splitlines()


def _anchor_candidates(path: str, tracked: list[str]) -> list[Path]:
    if (REPO / path).is_file():
        return [REPO / path]
    return [REPO / f for f in tracked if f.endswith("/" + path) and (REPO / f).is_file()]


def _defines(text: str, symbol: str) -> bool:
    for part in symbol.split("."):
        name = re.escape(part)
        pattern = (
            rf"(def|class|function|const|let)\s+{name}\b|^\s*(#\s*)?{name}\s*[:=(]"
            rf"|^\s*{name}\(\)\s*\{{|[\"']{name}[\"']"
        )
        if not re.search(pattern, text, re.M):
            return False
    return True


def _anchor_errors(path: str, symbols: str, tracked: list[str]) -> list[str]:
    files = _anchor_candidates(path, tracked)
    if not files:
        return [] if path.startswith("umrs") or not tracked else [f"anchor file not found: {path}"]
    texts = [f.read_text(encoding="utf-8", errors="replace") for f in files]
    names = _anchor_names(symbols)
    return [f"{path}::{s} not defined" for s in names if not any(_defines(t, s) for t in texts)]


_SYMBOL_LIKE = re.compile(r"_?[A-Za-z]\w*[_.]\w+|[a-z]+[A-Z]\w*|[A-Z][a-z]+[A-Z]\w*")


def _anchor_names(symbols: str) -> list[str]:
    """The first name, then each following one while it still looks like code
    (an anchor list ends where the prose resumes: 'a, b, optional ...')."""
    first, *rest = re.split(r", |、", symbols)
    names = [first]
    for name in rest:
        if not _SYMBOL_LIKE.fullmatch(name) or re.search(r"\." + _CODE_EXT + "$", name):
            break
        names.append(name)
    return names


def check_code_anchors() -> list[str]:
    tracked = _tracked_files()
    errors, seen = [], set()
    for path in sorted(HERE.glob("slides_*.py")):
        for text in _string_constants(path):
            errors += [
                f"{path.name}: line-number ref {m.group(0)!r}" for m in _LINE_REF.finditer(text)
            ]
            seen.update(_ANCHOR.findall(text))
    for file_path, symbols in sorted(seen):
        errors += _anchor_errors(file_path, symbols, tracked)
    return errors


def check_slides(expect: int) -> list[str]:
    from pptx import Presentation

    errors = []
    for code in ("en", "ja"):
        path = HERE / f"tutorial-r4-umrs.{code}.pptx"
        count = len(Presentation(str(path)).slides) if path.exists() else -1
        if count != expect:
            errors.append(f"{path.name}: {count} slides, want {expect}")
    return errors


def _slide_text(slide, slide_height: int) -> str:
    """Concept-slide content and notes, excluding the shared deck footer."""
    from pptx.util import Inches

    chunks = []
    for shape in slide.shapes:
        if shape.top >= slide_height - Inches(0.6):
            continue
        if getattr(shape, "has_text_frame", False):
            chunks.append(shape.text)
        if getattr(shape, "has_table", False):
            chunks.extend(cell.text for row in shape.table.rows for cell in row.cells)
    chunks.append(slide.notes_slide.notes_text_frame.text)
    return "\n".join(chunks)


def _specific_markers(text: str) -> list[str]:
    return [marker for marker in ("R4", "r4/", "UMRS") if marker in text]


def _missing_essentials(text: str) -> list[str]:
    essentials = ("token", "context", "tool", "loop", "permission", "skill", "mcp", "rag")
    return [word for word in essentials if word not in text]


def check_general_concepts() -> list[str]:
    """Slides 9–31 teach transferable concepts, not R4/UMRS implementation."""
    from pptx import Presentation

    errors = []
    english = []
    for code in ("en", "ja"):
        path = HERE / f"tutorial-r4-umrs.{code}.pptx"
        prs = Presentation(str(path))
        for number, slide in enumerate(prs.slides, start=1):
            if not 9 <= number <= 31:
                continue
            text = _slide_text(slide, prs.slide_height)
            specific = _specific_markers(text)
            if specific:
                errors.append(f"{path.name} slide {number}: implementation-specific {specific}")
            if code == "en":
                english.append(text.lower())
    missing = _missing_essentials("\n".join(english))
    if missing:
        errors.append(f"English concept block is missing essentials: {missing}")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Tutorial deck integration checks")
    parser.add_argument("--slides", type=int, default=55)
    parser.add_argument("--no-pptx", action="store_true")
    args = parser.parse_args()
    sys.path.insert(0, str(HERE))
    checks = [
        check_comments,
        check_minimal_install,
        check_punct,
        check_isochrons,
        check_code_anchors,
    ]
    if not args.no_pptx:
        checks.extend((lambda: check_slides(args.slides), check_general_concepts))
    errors = [err for check in checks for err in check()]
    for err in errors:
        print("FAIL", err)
    print("ALL DECK CHECKS PASSED" if not errors else f"{len(errors)} deck check(s) failed")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
