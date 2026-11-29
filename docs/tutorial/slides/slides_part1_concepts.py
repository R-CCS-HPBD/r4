"""Part 1 framing: model, agent loop, harness and retrieval as general ideas."""

from __future__ import annotations

from dataclasses import dataclass

import slides_part1_harness
import slides_part1_model
import slides_part1_overview
from deck_kit import (
    BODY_TOP,
    CONTENT_W,
    INK,
    MARGIN,
    OCEAN,
    TINT,
    TINT_AMBER,
    Deck,
    Style,
    content,
    divider,
    notes,
    rect,
    ring,
    text_box,
)
from pptx.enum.text import MSO_ANCHOR
from pptx.util import Inches

KICK = ("Part 1 · Agentic work", "第 1 部 · エージェンティックワーク")


def part1_divider(deck: Deck) -> None:
    slide = divider(
        deck,
        ("Part 1 · ~2 h", "第 1 部 · 約 2 時間"),
        ("Agentic work", "エージェンティックワーク"),
        (
            "Agentic work = delegate a task, watch the tools, judge the result; then make the "
            "agent better on your domain.",
            "エージェンティックワーク = タスクを任せ、ツールの動きを見て、結果を判断する働き方。"
            "そのうえで、エージェントを自分の分野に強くしていく。",
        ),
        [
            (
                "General concepts: model · context · agent loop · tools · safety · RAG",
                "一般的な概念:モデル・コンテキスト・エージェントループ・ツール・安全性・RAG",
            ),
            (
                "Labs 1.1–1.3: fetch a real earthquake, plot travel times, speed up a solver",
                "Lab 1.1–1.3:地震データの取得・走時曲線・ソルバ(計算プログラム)の高速化",
            ),
            (
                "Labs 1.4–1.5: RAG off/on (stretch: skill, MCP), your solver vs the real event",
                "Lab 1.4–1.5:RAG オフ/オン(発展:スキル・MCP)・自分のソルバと実際の地震",
            ),
        ],
    )
    deck.mark("part1_divider")
    notes(
        slide,
        (
            "First establish implementation-neutral concepts, then use them to read real tool traces in "
            "the labs. For the short lecture, run the hands-on blocks as guided demonstrations.",
            "まず実装に依存しない概念を押さえ、ラボではそれを使って実際のツールトレースを読む。"
            "短時間の講義では、ハンズオン部分をガイド付きデモとして実施する。",
        ),
    )


@dataclass(frozen=True)
class FrameCard:
    """One card in the conceptual stack; ``rings`` shows nesting depth."""

    name: tuple[str, str]
    tag: tuple[str, str]
    body: tuple[str, str]
    question: tuple[str, str]
    rings: int
    fill: object = TINT


FRAME_CARDS = [
    FrameCard(
        ("Model", "モデル"),
        ("generates text", "文章を生成する"),
        (
            "Maps input tokens to a probability distribution over the next token. It does not run "
            "tools or automatically know your project.",
            "入力トークンから、次のトークンの確率分布を作る。ツールを実行したり、プロジェクトを"
            "自動的に知ったりはしない。",
        ),
        (
            "How does it generate, and why can it invent facts?",
            "どう生成するのか? なぜ事実を作り話にできるのか?",
        ),
        1,
    ),
    FrameCard(
        ("Agent loop", "エージェントループ"),
        ("model + decisions + tools", "モデルと判断とツール"),
        (
            "Interpret the request, call the model, execute approved tool calls, add their results "
            "and repeat until an answer or stop condition.",
            "依頼を解釈し、モデルを呼び、許可されたツールを実行して結果を加え、回答か停止条件に"
            "達するまで繰り返す。",
        ),
        (
            "How does generated text become a sequence of actions?",
            "生成された文章は、どう操作の列になるのか?",
        ),
        2,
    ),
    FrameCard(
        ("Harness", "ハーネス"),
        ("the surrounding software", "周囲のソフトウェア"),
        (
            "Builds context, exposes tools, applies policy, manages sessions and records what "
            "happened. The agent loop is part of this software.",
            "コンテキストを組み立て、ツールを公開し、ポリシーを適用し、セッションと実行記録を管理"
            "する。エージェントループもこのソフトウェアの一部。",
        ),
        (
            "What information and authority does each call receive?",
            "各呼び出しには、どの情報と権限が与えられるのか?",
        ),
        3,
        TINT_AMBER,
    ),
    FrameCard(
        ("Retrieval (RAG)", "検索(RAG)"),
        ("evidence supplied on demand", "必要な根拠を都度供給"),
        (
            "Search project documents, select relevant passages and put them into the context so "
            "the model can ground its answer and cite sources.",
            "プロジェクト文書を検索し、関連する箇所をコンテキストに入れて、モデルが根拠に基づき"
            "出典付きで答えられるようにする。",
        ),
        (
            "How does the right passage reach the model at the right time?",
            "必要な箇所を、必要なときにモデルへ届けるには?",
        ),
        0,
    ),
]

_CARD_GAP = Inches(0.3)
_CARD_TOP = BODY_TOP + Inches(0.45)
_CARD_H = Inches(3.65)
_CARD_PAD = Inches(0.2)


def _card_rings(slide, x, depth: int) -> None:
    for r in range(depth):
        ring(slide, x + Inches(0.45), _CARD_TOP + Inches(0.5), Inches(0.1 + 0.07 * r), OCEAN, 2)


def _frame_card(slide, x, w, spec: FrameCard) -> None:
    rect(slide, x, _CARD_TOP, w, _CARD_H, fill=spec.fill, rounded=True)
    _card_rings(slide, x, spec.rings)
    name_x = x + (Inches(0.85) if spec.rings else _CARD_PAD)
    inner_w = w - 2 * _CARD_PAD
    text_box(
        slide,
        name_x,
        _CARD_TOP + Inches(0.28),
        x + w - name_x - Inches(0.1),
        Inches(0.45),
        spec.name,
        Style(20, INK, True),
    )
    text_box(
        slide,
        x + _CARD_PAD,
        _CARD_TOP + Inches(0.92),
        inner_w,
        Inches(0.5),
        spec.tag,
        Style(14, OCEAN, True),
    )
    text_box(
        slide,
        x + _CARD_PAD,
        _CARD_TOP + Inches(1.45),
        inner_w,
        _CARD_H - Inches(2.3),
        spec.body,
        Style(13, INK),
    )
    text_box(
        slide,
        x + _CARD_PAD,
        _CARD_TOP + _CARD_H - Inches(0.82),
        inner_w,
        Inches(0.7),
        spec.question,
        Style(13, OCEAN, italic=True),
        anchor=MSO_ANCHOR.BOTTOM,
    )


def three_things_slide(deck: Deck) -> None:
    slide = content(
        deck,
        (
            "Four pieces: model, agent loop, harness, retrieval",
            "4 つの要素:モデル・ループ・ハーネス・検索",
        ),
        KICK,
        ("0–8 min", "0–8 分"),
    )
    deck.mark("three_things")
    text_box(
        slide,
        MARGIN,
        BODY_TOP - Inches(0.08),
        CONTENT_W,
        Inches(0.35),
        (
            "The nested rings show the main stack: model ⊂ agent loop ⊂ harness. Retrieval is a tool "
            "the harness can offer to that loop.",
            "入れ子の輪は、モデル ⊂ エージェントループ ⊂ ハーネス を表す。検索は、ハーネスが"
            "ループに提供できるツール。",
        ),
        Style(12, OCEAN),
    )
    w = (CONTENT_W - 3 * _CARD_GAP) / 4
    for i, spec in enumerate(FRAME_CARDS):
        _frame_card(slide, MARGIN + i * (w + _CARD_GAP), w, spec)
    text_box(
        slide,
        MARGIN,
        _CARD_TOP + _CARD_H + Inches(0.18),
        CONTENT_W,
        Inches(0.9),
        (
            "**A model is not an agent.** An agent needs a loop and tools; a usable agent also needs "
            "context, safety and evidence. These are general engineering patterns, independent of any "
            "one product or vendor.",
            "**モデルはエージェントそのものではない。**エージェントにはループとツールが必要で、実際に"
            "使うにはコンテキスト・安全性・根拠も必要。これらは特定の製品や事業者に依存しない、一般的な"
            "エンジニアリングのパターン。",
        ),
        Style(14, INK),
    )
    notes(
        slide,
        (
            "4 min. Keep the four roles separate. The model generates; the loop chooses the next operation; "
            "the harness controls information and authority; retrieval adds external evidence. Different "
            "implementations name or package these roles differently, but the responsibilities are stable.",
            "4 分。4 つの役割を分けて説明する。モデルは生成し、ループは次の操作を選び、ハーネスは情報と"
            "権限を制御し、検索は外部の根拠を加える。実装ごとに名前や構成は違っても、責任の分担は共通。",
        ),
    )


def add(deck: Deck, probe: dict, emb: dict) -> None:
    part1_divider(deck)
    three_things_slide(deck)
    slides_part1_overview.add(deck)
    slides_part1_model.add(deck, probe)
    slides_part1_harness.add(deck, probe, emb)
