"""Part 1 frame, after "model, agent, harness": three ways to run an agent
(who sees your data) and the whole picture of one turn (the harness map).

Review 2026-11-01: the four-pattern table (old slide 24) became three
patterns — B (local app + hosted model) and C (own server + cloud GPU) are
one case for the data: the agent is yours, the model is someone else's — and
moved up next to slide 9; the harness map follows and is reused small on
every background slide (harness_map.mini).
"""

from __future__ import annotations

import harness_map
from deck_kit import (
    ALERT,
    AMBER,
    BODY_TOP,
    CONTENT_W,
    INK,
    LINE,
    MARGIN,
    MUTED,
    OCEAN,
    SCOPE_H,
    TINT,
    TINT_AMBER,
    WHITE,
    Deck,
    Style,
    badge,
    bullets,
    content,
    down_arrow,
    notes,
    rect,
    scope_tag,
    text_box,
)
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches

KICK = ("Part 1 · Agentic work", "第 1 部 · エージェンティックワーク")

# ── Three ways to run an agent ───────────────────────────────────────────────

LOCAL = ("your PC / your site", "自分の PC・サイト")
CLOUD = ("provider's servers", "事業者のサーバ")

# name, regions (top, bottom; None = one region for both), facts
PATTERNS = (
    (
        ("All cloud", "全部クラウド"),
        (CLOUD, None),
        (
            (
                "**Sees your data:** the provider — every prompt and every file you upload",
                "**データが見える相手:**事業者(全プロンプトと、アップロードした全ファイル)",
            ),
            ("**Cost:** subscription", "**費用:**月額"),
            ("**You run:** nothing (a web app)", "**自分で動かすもの:**なし(Web アプリ)"),
        ),
    ),
    (
        ("Hybrid: your agent, a hosted model", "ハイブリッド:エージェントは手元、モデルは外部"),
        (LOCAL, CLOUD),
        (
            (
                "**Sees your data:** the model's provider — every prompt, with the file "
                "excerpts and tool output the agent adds",
                "**データが見える相手:**モデルの事業者(全プロンプトと、エージェントが加えた"
                "ファイルの抜粋やツールの出力)",
            ),
            (
                "**Cost:** per token (API) or per hour (cloud GPU)",
                "**費用:**トークン課金(API)か時間課金(クラウド GPU)",
            ),
            (
                "**You run:** the agent application (locally or on your server)",
                "**自分で動かすもの:**エージェントのアプリケーション(手元または自前サーバ)",
            ),
        ),
    ),
    (
        ("All local — today", "全部ローカル — 今日"),
        (LOCAL, None),
        (
            (
                "**Sees your data:** only you (on a site: its admins)",
                "**データが見える相手:**自分だけ(サイトなら管理者も)",
            ),
            (
                "**Cost:** hardware you own; model size capped by it",
                "**費用:**手持ちの機材(モデルの大きさもこれで決まる)",
            ),
            (
                "**You run:** the model, agent application and any supporting services",
                "**自分で動かすもの:**モデル・エージェントのアプリケーション・必要な周辺サービス",
            ),
        ),
    ),
)

CHECK_ITEMS = [
    ("model route: provider and settings", "モデルの経路:接続先と設定"),
    ("prompt: inspect the assembled context", "入力:組み立てたコンテキストを確認"),
    ("files and index: where are they stored?", "ファイルと索引:どこに保存されるか"),
    ("run record: messages and tool trace", "実行記録:メッセージとツールトレース"),
]

_GAP = Inches(0.3)
_COL_TOP = BODY_TOP + Inches(0.45)
_DIAG_TOP = _COL_TOP + Inches(0.5)
_DIAG_H = Inches(1.75)
_BOX_H = Inches(0.45)


def _region(slide, x, y, w, h, which, label_top=False) -> None:
    fill = TINT if which is LOCAL else TINT_AMBER
    rect(slide, x, y, w, h, fill=fill, rounded=True)
    text_box(
        slide,
        x + Inches(0.1),
        y + (Inches(0.08) if label_top else h - Inches(0.3)),
        w - Inches(0.2),
        Inches(0.26),
        which,
        Style(10, OCEAN if which is LOCAL else MUTED, True),
        align=PP_ALIGN.RIGHT,
    )


def _actor(slide, x, y, w, label) -> None:
    rect(slide, x, y, w, _BOX_H, fill=WHITE, line=LINE, rounded=True)
    text_box(
        slide,
        x,
        y,
        w,
        _BOX_H,
        label,
        Style(13, INK, True),
        align=PP_ALIGN.CENTER,
        anchor=MSO_ANCHOR.MIDDLE,
    )


def _diagram(slide, x, w, regions) -> None:
    top, bottom = regions
    half = (_DIAG_H - Inches(0.1)) // 2
    if bottom is None:
        _region(slide, x, _DIAG_TOP, w, _DIAG_H, top)
    else:
        _region(slide, x, _DIAG_TOP, w, half, top, label_top=True)
        _region(slide, x, _DIAG_TOP + half + Inches(0.1), w, half, bottom)
    bw = int(w * 0.6)
    bx = x + Inches(0.25)
    _actor(slide, bx, _DIAG_TOP + Inches(0.15), bw, ("Agent (harness)", "エージェント(ハーネス)"))
    model_y = _DIAG_TOP + _DIAG_H - _BOX_H - Inches(0.35)
    _actor(slide, bx, model_y, bw, ("Model", "モデル"))
    arrow_y = _DIAG_TOP + Inches(0.15) + _BOX_H + Inches(0.04)
    down_arrow(
        slide,
        bx + bw // 2 - Inches(0.18),
        arrow_y,
        h=model_y - arrow_y - Inches(0.04),
        fill=AMBER if bottom is not None else OCEAN,
    )
    if bottom is not None:
        lx = bx + bw + Inches(0.1)
        text_box(
            slide,
            lx,
            _DIAG_TOP + half - Inches(0.42),
            x + w - lx - Inches(0.1),
            Inches(0.4),
            ("every prompt leaves here ↓", "ここで全プロンプトが外へ ↓"),
            Style(10, ALERT, True),
            align=PP_ALIGN.RIGHT,
            anchor=MSO_ANCHOR.BOTTOM,
        )


def _column(slide, i: int, x, w, pattern) -> None:
    name, regions, facts = pattern
    badge(
        slide, x, _COL_TOP, str(i + 1), fill=AMBER if i == 2 else OCEAN, size=Inches(0.4), font=14
    )
    text_box(
        slide,
        x + Inches(0.5),
        _COL_TOP,
        w - Inches(0.5),
        Inches(0.4),
        name,
        Style(15, INK, True),
        anchor=MSO_ANCHOR.MIDDLE,
    )
    _diagram(slide, x, w, regions)
    bullets(
        slide,
        x,
        _DIAG_TOP + _DIAG_H + Inches(0.12),
        w,
        Inches(1.4),
        list(facts),
        Style(11, INK),
        gap=2,
    )


def _check_row(slide) -> None:
    y = BODY_TOP + Inches(4.25)
    h = Inches(0.95)
    rect(slide, MARGIN, y, CONTENT_W, h, fill=TINT_AMBER, rounded=True)
    text_box(
        slide,
        MARGIN + Inches(0.2),
        y + Inches(0.1),
        Inches(2.4),
        Inches(0.3),
        ("Check it yourself", "自分で確かめる"),
        Style(14, INK, True),
    )
    text_box(
        slide,
        MARGIN + Inches(0.2),
        y + Inches(0.42),
        Inches(2.6),
        Inches(0.5),
        (
            "What is in the context window is what an external model would see.",
            "外部のモデルを使えば、コンテキストに入ったものはすべて事業者に見える。",
        ),
        Style(10, MUTED, italic=True),
    )
    col_w = (CONTENT_W - Inches(3.2)) // 2
    for j in range(2):
        bullets(
            slide,
            MARGIN + Inches(3.0) + j * col_w,
            y + Inches(0.14),
            col_w,
            h - Inches(0.2),
            CHECK_ITEMS[2 * j : 2 * j + 2],
            Style(12, INK),
            gap=2,
        )


PATTERNS_NOTES = (
    "7 min. Compare the three deployment patterns by where the model runs and therefore who can "
    "receive the assembled context. Hybrid includes both a hosted model API and a remotely hosted "
    "GPU. None is universally best: use the check row to make the data boundary, operating cost and "
    "maintenance responsibility explicit before choosing.",
    "7 分。モデルがどこで動くか、したがって組み立てたコンテキストを誰が受け取りうるかで、3 つの配置を"
    "比べる。ハイブリッドには、外部のモデル API とリモートの GPU の両方を含める。常に最適な選択はない。"
    "確認項目を使い、データの境界・費用・運用責任を明示してから選ぶ。",
)


def patterns_slide(deck: Deck) -> None:
    slide = content(
        deck,
        (
            "Three ways to run an agent — who sees your data?",
            "エージェントの 3 つの使い方 — データは誰に見えるか",
        ),
        KICK,
        ("8–15 min", "8–15 分"),
    )
    deck.mark("patterns")
    pill = scope_tag(slide, MARGIN, BODY_TOP - Inches(0.05), "general")
    text_box(
        slide,
        MARGIN + pill.width + Inches(0.15),
        BODY_TOP - Inches(0.05),
        CONTENT_W - pill.width - Inches(0.15),
        SCOPE_H,
        (
            "The question is the same for every harness: where does the model run?",
            "どのハーネスでも同じ問い:モデルはどこで動くか?",
        ),
        Style(12, MUTED),
        anchor=MSO_ANCHOR.MIDDLE,
    )
    w = (CONTENT_W - 2 * _GAP) // 3
    for i, pattern in enumerate(PATTERNS):
        _column(slide, i, MARGIN + i * (w + _GAP), w, pattern)
    _check_row(slide)
    notes(slide, PATTERNS_NOTES)


# ── The whole picture: one turn through the harness ──────────────────────────

TURN_STEPS = [
    (
        "**1** your request joins the context: rules, history, active skills",
        "**1** 依頼文がコンテキストに入る:指示・履歴・有効なスキル",
    ),
    (
        "**2** the context + the tool list go to the model in one request; the model "
        "server turns both into the text the model reads",
        "**2** コンテキストとツール一覧を 1 つのリクエストで送り、モデルサーバがモデルの"
        "読む文章に変える",
    ),
    (
        "**3** the reply is plain text (the answer, done) or a tool call",
        "**3** 返事は普通の文章(回答。終わり)か、ツールの呼び出し",
    ),
    ("**4** the gate decides: run, ask you, or block", "**4** 許可ゲートが判断:実行・確認・拒否"),
    (
        "**5** the selected tool runs locally or on a service — a knowledge search or an MCP "
        "server; its result is added to the context → back to 2",
        "**5** 選ばれたツールを手元またはサービス上で実行(文書検索や MCP サーバを含む)。"
        "結果をコンテキストに足して → 2 に戻る",
    ),
]

OVERVIEW_NOTES = (
    "5 min. Walk one turn through the shared harness diagram. The numbers are conceptual "
    "responsibilities: assemble context, request a model response, distinguish an answer from a tool "
    "proposal, apply policy, execute and return evidence. The same map recurs as a small locator on "
    "the following slides, so implementation details never hide the overall information flow.",
    "5 分。共通のハーネス図で 1 ターンをたどる。番号は概念的な責任を表す。コンテキストを組み立て、"
    "モデルの応答を求め、回答とツールの提案を区別し、ポリシーを適用し、実行して根拠を戻す。"
    "以降のスライドでも同じ図を小さく示し、実装の詳細で情報の流れを見失わないようにする。",
)


def overview_slide(deck: Deck) -> None:
    slide = content(
        deck,
        ("The whole picture: one turn through the harness", "全体像:ハーネスの中の 1 ターン"),
        KICK,
        ("15–20 min", "15–20 分"),
    )
    deck.mark("overview")
    map_w = Inches(9.0)
    h = harness_map.draw_full(slide, MARGIN, BODY_TOP + Inches(0.15), map_w)
    x = MARGIN + map_w + Inches(0.3)
    w = CONTENT_W - map_w - Inches(0.3)
    rect(slide, x, BODY_TOP, w, h + Inches(0.15), fill=TINT, rounded=True)
    text_box(
        slide,
        x + Inches(0.2),
        BODY_TOP + Inches(0.12),
        w - Inches(0.4),
        Inches(0.35),
        ("One turn", "1 ターンの流れ"),
        Style(15, INK, True),
    )
    text_box(
        slide,
        x + Inches(0.2),
        BODY_TOP + Inches(0.55),
        w - Inches(0.4),
        h - Inches(0.5),
        ("\n".join(e for e, _ in TURN_STEPS), "\n".join(j for _, j in TURN_STEPS)),
        Style(12, INK),
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP + h + Inches(0.4),
        CONTENT_W,
        Inches(0.6),
        (
            "Only the model box is AI. Everything amber-backed is ordinary software you can "
            "read, configure and test — the harness. The next slides zoom into one box at a "
            "time; the small map top right shows where you are.",
            "AI なのはモデルの箱だけ。オレンジの背景の部分はすべて、読めて・設定できて・試せる"
            "普通のソフトウェア(ハーネス)。次のスライドから箱を一つずつ拡大する。右上の小さな"
            "図が、今どこを見ているかを示す。",
        ),
        Style(14, INK),
    )
    notes(slide, OVERVIEW_NOTES)


# ── Transitions: the full map again, framed on what comes next ─────────────
# Review 2026-11-05: "indicate again the entire map with framing to explain
# what we will be explaining next" (e.g. between the model and the context).

TRANSITIONS = {
    "harness": (
        ("Next: the harness at work", "次は:ハーネスの働き"),
        [
            (
                "The model: tokens, probabilities, why it guesses, where its knowledge lives",
                "モデル:トークン・確率・推測してしまう理由・知識の在りか",
            )
        ],
        [
            (
                "what is sent to the model every turn (the context window)",
                "毎ターン、モデルに何を送るか(コンテキストウィンドウ)",
            ),
            (
                "how its text becomes an action: tool calls and the loop",
                "モデルの文章が操作になる仕組み:ツール呼び出しとループ",
            ),
            ("keeping the window from overflowing", "ウィンドウをあふれさせない工夫"),
            ("the permission gate: run, ask you, or block", "許可ゲート:実行・確認・拒否"),
        ],
    ),
    "extend": (
        ("Next: extending the agent — skills and MCP", "次は:エージェントを広げる — スキルと MCP"),
        [
            ("The model", "モデル"),
            (
                "The harness at work: context, tool calls, loop, gate",
                "ハーネスの働き:コンテキスト・ツール呼び出し・ループ・許可ゲート",
            ),
        ],
        [
            ("skills: how-to notes loaded only when needed", "スキル:必要なときだけ読み込む手順書"),
            ("MCP: tools that live on other servers", "MCP:別のサーバにあるツール"),
        ],
    ),
    "knowledge": (
        ("Next: knowledge — finding the right page (RAG)", "次は:ナレッジ — 正しい箇所を探す(RAG)"),
        [
            ("The model", "モデル"),
            ("The harness at work", "ハーネスの働き"),
            ("Skills and MCP", "スキルと MCP"),
        ],
        [
            ("why RAG: hand the model your documents", "なぜ RAG か:モデルに自分の文書を渡す"),
            ("embeddings: how search finds similar meaning", "埋め込み:意味の近さで探す仕組み"),
            ("the pipeline, and the [S1] labels", "全体の流れと [S1] のラベル"),
            ("does it help? measured", "効くのか?実測"),
        ],
    ),
}


def transition_slide(deck: Deck, focus: str) -> None:
    title, done, upcoming = TRANSITIONS[focus]
    slide = content(deck, title, KICK)
    map_w = Inches(9.0)
    h = harness_map.draw_full(slide, MARGIN, BODY_TOP + Inches(0.15), map_w, focus=focus)
    x = MARGIN + map_w + Inches(0.3)
    w = CONTENT_W - map_w - Inches(0.3)
    rect(slide, x, BODY_TOP, w, h + Inches(0.15), fill=TINT, rounded=True)
    text_box(
        slide,
        x + Inches(0.2),
        BODY_TOP + Inches(0.12),
        w - Inches(0.4),
        Inches(0.3),
        ("So far", "ここまで"),
        Style(13, MUTED, True),
    )
    y = BODY_TOP + Inches(0.45)
    bullets(
        slide,
        x + Inches(0.2),
        y,
        w - Inches(0.4),
        Inches(0.3) * len(done) + Inches(0.3),
        done,
        Style(11, MUTED),
        gap=2,
    )
    y += Inches(0.32) * len(done) + Inches(0.45)
    text_box(
        slide,
        x + Inches(0.2),
        y,
        w - Inches(0.4),
        Inches(0.3),
        ("Next (red frame)", "次(赤い枠)"),
        Style(14, ALERT, True),
    )
    bullets(
        slide,
        x + Inches(0.2),
        y + Inches(0.36),
        w - Inches(0.4),
        BODY_TOP + h - y - Inches(0.3),
        upcoming,
        Style(12, INK),
        gap=4,
    )
    notes(
        slide,
        (
            "1 min. Review 2026-11-05: show the whole map again at each block boundary, the "
            "next part framed in red, so the audience knows where the talk is going. The "
            "same frame appears small at the top right of each following slide.",
            "1 分。2026-11-05 のレビュー:ブロックの切れ目ごとに全体図をもう一度見せ、次に話す"
            "部分を赤い枠で示す。続くスライドの右上にも、同じ枠が小さく出る。",
        ),
    )


def add(deck: Deck) -> None:
    patterns_slide(deck)
    overview_slide(deck)
