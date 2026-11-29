"""Part 1 model concepts, explained without product-specific implementation.

The token, probability and RAG examples use the measured probe data in
``docs/tutorial/background/``. The mechanism being taught is the same in any
agent harness: text is tokenized, a model scores the next token, and the
harness supplies a finite context for each call.
"""

from __future__ import annotations

import harness_map
import slides_part1_overview
from deck_kit import (
    AMBER,
    BODY_TOP,
    CONTENT_W,
    INK,
    MARGIN,
    MUTED,
    NAVY,
    OCEAN,
    SEAFOAM,
    SLIDE_W,
    TINT,
    TINT_AMBER,
    WHITE,
    Deck,
    Style,
    bar_chart,
    bullets,
    card,
    content,
    flow,
    lang,
    notes,
    rect,
    table,
    text_box,
)
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches

KICK = ("Part 1 · Under the hood — the model", "第 1 部 · 中身を見る — モデル")


def _show(token: str) -> str:
    """Make a token's leading space visible."""
    return token.replace(" ", "␣") if token.strip() else "␣"


def _panel(slide, x, y, w, h, title, body, options=None) -> None:
    options = options or {}
    rect(slide, x, y, w, h, fill=options.get("fill", TINT), rounded=True)
    pad = Inches(0.18)
    size = options.get("size", 13)
    text_box(
        slide, x + pad, y + Inches(0.16), w - 2 * pad, Inches(0.35), title, Style(14, INK, True)
    )
    top = y + Inches(0.55)
    if isinstance(body, list):
        bullets(slide, x + pad, top, w - 2 * pad, h - Inches(0.65), body, Style(size, INK), gap=4)
    else:
        text_box(slide, x + pad, top, w - 2 * pad, h - Inches(0.65), body, Style(size, INK))


def _prompt_bar(slide, text: str, w, size: float = 15) -> None:
    rect(slide, MARGIN, BODY_TOP, w, Inches(0.75), fill=NAVY, rounded=True)
    text_box(
        slide,
        MARGIN + Inches(0.25),
        BODY_TOP + Inches(0.04),
        w - Inches(0.4),
        Inches(0.67),
        f"“{text.strip()} ___”",
        Style(size, WHITE),
        anchor=MSO_ANCHOR.MIDDLE,
    )


def token_row(slide, x, y, w, tokens, fill=TINT, size=14):
    """Draw token chips, wrapping inside width ``w``."""
    cx, cy = x, y
    for tok in tokens:
        label = _show(tok)
        cw = Inches(0.22 + 0.13 * max(len(label), 1))
        if cx + cw > x + w:
            cx, cy = x, cy + Inches(0.5)
        rect(slide, cx, cy, cw, Inches(0.4), fill=fill, line=SEAFOAM, rounded=True)
        text_box(
            slide,
            cx,
            cy + Inches(0.07),
            cw,
            Inches(0.3),
            label,
            Style(size, INK, mono=True),
            align=PP_ALIGN.CENTER,
        )
        cx += cw + Inches(0.08)
    return cy + Inches(0.5)


def _token_demos(slide, probe: dict) -> None:
    y = BODY_TOP
    for demo in probe["token_demo"]:
        unit = "chars" if lang() == "en" else "文字"
        token_unit = "tokens" if lang() == "en" else "トークン"
        text_box(
            slide,
            MARGIN,
            y,
            Inches(8.4),
            Inches(0.35),
            f"“{demo['text']}” — {demo['chars']} {unit} → {len(demo['tokens'])} {token_unit}",
            Style(14, MUTED),
        )
        y = token_row(slide, MARGIN, y + Inches(0.42), Inches(8.4), demo["tokens"]) + Inches(0.12)


def tokens_slide(deck: Deck, probe: dict) -> None:
    slide = content(
        deck,
        ("Text becomes tokens", "文章はトークン(モデルが読む単位)になる"),
        KICK,
        ("20–55 min", "20–55 分"),
        chip_right=SLIDE_W - MARGIN - harness_map.MINI_W - Inches(0.15),
    )
    harness_map.mini(slide, "model")
    _token_demos(slide, probe)
    x, w = MARGIN + Inches(8.8), CONTENT_W - Inches(8.8)
    card(
        slide,
        x,
        BODY_TOP,
        w,
        Inches(4.75),
        ("What to notice", "注目点"),
        body_size=13,
        items=[
            (
                f"A tokenizer splits text into pieces and maps each piece to a number. The "
                f"vocabulary of this example model has **{probe['vocab_size']:,} tokens**.",
                f"トークナイザが文章を小さな単位に分け、それぞれを番号に変換する。この例の"
                f"モデルの語彙は **{probe['vocab_size']:,} トークン**。",
            ),
            (
                "Token boundaries are not word boundaries. Japanese and English can use very "
                "different numbers of tokens per character.",
                "トークンの区切りは単語の区切りとは限らない。日本語と英語では、1 文字あたりの"
                "トークン数が大きく変わることがある。",
            ),
            (
                "**33.5 is four tokens here: 3 · 3 · . · 5.** The model receives text pieces, "
                "not a numeric value. Use a tool for exact arithmetic.",
                "**33.5 はこの例では 3・3・.・5 の 4 トークン。**モデルに渡るのは数値ではなく"
                "文章の断片。正確な計算はツールに任せる。",
            ),
        ],
    )
    notes(
        slide,
        (
            "2 min. Tokens were measured with a Qwen2.5-family tokenizer. The implementation-neutral "
            "point is the pipeline text → tokens → token ids; vocabulary and token boundaries vary by "
            "model. Token counts matter for both context limits and metered APIs.",
            "2 分。トークンは Qwen2.5 系のトークナイザで測定した。ここで押さえる一般原則は「文章 → "
            "トークン → トークン番号」という流れ。語彙や区切り方はモデルによって違う。トークン数は、"
            "コンテキストの上限と従量課金の両方に関係する。",
        ),
    )


def _temperature_chart(slide, entry: dict) -> None:
    cats = [_show(t["token"]) for t in entry["top"]["1.0"][:4]]
    prefix = "T = " if lang() == "en" else "温度 T = "
    series = {}
    for temp in ("0.2", "1.0", "1.5"):
        by_tok = {_show(t["token"]): t["p"] for t in entry["top"][temp]}
        series[prefix + temp] = [by_tok.get(c, 0.0) for c in cats]
    bar_chart(
        slide,
        MARGIN,
        BODY_TOP + Inches(0.9),
        Inches(6.9),
        Inches(3.8),
        cats,
        series,
        [NAVY, OCEAN, AMBER],
        horizontal=False,
        max_value=1.0,
    )


def next_token_slide(deck: Deck, probe: dict) -> None:
    slide = content(
        deck,
        ("Next-token probabilities — and temperature", "次のトークンの確率と温度"),
        KICK,
    )
    harness_map.mini(slide, "model")
    entry = probe["prompts"]["physics_en" if lang() == "en" else "physics_ja"]
    _prompt_bar(slide, entry["text"], Inches(6.9))
    _temperature_chart(slide, entry)
    x, w = MARGIN + Inches(7.2), CONTENT_W - Inches(7.2)
    _panel(
        slide,
        x,
        BODY_TOP,
        w,
        Inches(1.65),
        ("The generation loop", "生成のループ"),
        (
            "Read the tokens so far → assign a probability to every possible next token → select one "
            "→ append it → repeat. Raw scores become probabilities with **softmax**: "
            "p_i = exp(z_i) / Σ_j exp(z_j).",
            "ここまでのトークンを読む → 次の候補すべてに確率を付ける → 1 つ選ぶ → 追加する → "
            "繰り返す。生の点数は **softmax** で確率になる。p_i = exp(z_i) / Σ_j exp(z_j)。",
        ),
        options={"size": 12},
    )
    _panel(
        slide,
        x,
        BODY_TOP + Inches(1.9),
        w,
        Inches(3.35),
        ("Temperature: reshape the distribution", "温度:確率分布の形を変える"),
        [
            (
                "**p_i ∝ exp(z_i / T).** Low T sharpens the distribution; high T flattens it.",
                "**p_i ∝ exp(z_i / T)**。温度が低いと分布は鋭く、高いと平らになる。",
            ),
            (
                "**T = 0:** select the highest-probability token (greedy decoding).",
                "**T = 0:**最も確率の高いトークンを選ぶ(貪欲デコーディング)。",
            ),
            (
                "**T > 0:** sample in proportion to probability, usually after optional top-k or "
                "top-p filtering. The same prompt can then produce different answers.",
                "**T > 0:**必要に応じて top-k・top-p で候補を絞り、確率に比例して無作為に選ぶ。"
                "同じ依頼でも答えが変わりうる。",
            ),
            (
                "Use lower randomness for factual lookup and higher randomness for brainstorming. "
                "Temperature changes variety, **not knowledge**.",
                "事実の照会では無作為性を低く、発想では高くする。温度が変えるのは"
                "多様性で、**知識ではない**。",
            ),
        ],
        options={"fill": TINT_AMBER, "size": 12},
    )
    notes(
        slide,
        (
            "3 min. Bars are measured next-token probabilities on a small local model. Explain the two "
            "separate steps: softmax makes a distribution; decoding chooses a token. Low temperature "
            "improves repeatability but cannot make an unsupported claim true.",
            "3 分。棒は小さなローカルモデルで測った次トークン確率。2 段階を分けて説明する。softmax "
            "が確率分布を作り、デコーディングがトークンを選ぶ。低温で再現性は上がるが、根拠のない"
            "主張が正しくなるわけではない。",
        ),
    )


def _probs(entry: dict, temp: str = "1.0", n: int = 6):
    top = entry["top"][temp][:n]
    return [_show(t["token"]) for t in top], [t["p"] for t in top]


def hallucination_slide(deck: Deck, probe: dict) -> None:
    slide = content(
        deck,
        (
            "When the model does not know, it still picks a token",
            "知らなくても、モデルはトークンを選ぶ",
        ),
        KICK,
    )
    harness_map.mini(slide, "model")
    sfx = "en" if lang() == "en" else "ja"
    entry = probe["prompts"]["lab_" + sfx]
    _prompt_bar(slide, entry["text"], Inches(7.4))
    text_box(
        slide,
        MARGIN,
        BODY_TOP + Inches(0.8),
        Inches(7.4),
        Inches(0.28),
        (
            "Moho = the crust–mantle boundary · measured probabilities at T = 1.0",
            "モホ面 = 地殻とマントルの境界 · T = 1.0 での実測確率",
        ),
        Style(11, MUTED),
    )
    cats, vals = _probs(entry)
    bar_chart(
        slide,
        MARGIN,
        BODY_TOP + Inches(1.1),
        Inches(7.4),
        Inches(3.6),
        cats,
        {"p": vals},
        [AMBER],
        max_value=1.0,
    )
    x, w = MARGIN + Inches(7.8), CONTENT_W - Inches(7.8)
    low = entry["top"]["0.2"][0]
    physics = probe["prompts"]["physics_" + sfx]
    card(
        slide,
        x,
        BODY_TOP,
        w,
        Inches(2.6),
        ("Read the numbers", "数値を読む"),
        body_size=14,
        items=[
            (
                f"Probability is spread over several digits: **{entry['entropy_bits']} bits** of "
                f"uncertainty, compared with {physics['entropy_bits']} for the physics question.",
                f"複数の数字に確率が散らばり、不確かさは **{entry['entropy_bits']} ビット**。"
                f"物理の質問では {physics['entropy_bits']} ビット。",
            ),
            (
                f"At low temperature it still selects “{low['token']}” ({low['p']:.0%}) — fluent, "
                "confident and invented.",
                f"低温でも「{low['token']}」を {low['p']:.0%} で選ぶ。流暢で自信ありげだが、作り話。",
            ),
        ],
    )
    rect(slide, x, BODY_TOP + Inches(2.85), w, Inches(1.7), fill=TINT_AMBER, rounded=True)
    text_box(
        slide,
        x + Inches(0.2),
        BODY_TOP + Inches(3.05),
        w - Inches(0.4),
        Inches(1.4),
        (
            "**A hallucination is ordinary generation without sufficient evidence.** The model has no "
            "built-in boundary between what it knows and what it merely predicts. Fluency is not truth.",
            "**ハルシネーションとは、十分な根拠がないまま通常の生成を行った結果。**モデルには、"
            "知っていることと予測しているだけのことの境界がない。流暢さは正しさではない。",
        ),
        Style(14, INK),
    )
    notes(
        slide,
        (
            "2 min. This observatory fact is absent from general training text, so several digits remain "
            "plausible. The useful response is architectural: supply evidence, use tools, and verify the "
            "result rather than expecting a confidence signal from the model.",
            "2 分。この観測所の事実は一般的な学習文章にはないため、複数の数字が候補として残る。対策は"
            "モデルの自信を当てにすることではなく、根拠を渡し、ツールを使い、結果を検証する構成に"
            "すること。",
        ),
    )


def training_slide(deck: Deck) -> None:
    slide = content(
        deck,
        (
            "Where knowledge lives: training parameters vs the prompt",
            "知識の在りか:学習したパラメータとプロンプト",
        ),
        KICK,
    )
    harness_map.mini(slide, "model")
    card(
        slide,
        MARGIN,
        BODY_TOP,
        Inches(5.6),
        Inches(2.2),
        ("Training (before deployment)", "学習(利用前)"),
        body_size=14,
        items=[
            (
                "learns statistical patterns from training data",
                "学習データから統計的なパターンを学ぶ",
            ),
            ("adjusts model parameters", "モデルのパラメータを調整する"),
            (
                "has a knowledge cutoff and data coverage limits",
                "知識のカットオフと学習データの範囲がある",
            ),
        ],
    )
    card(
        slide,
        MARGIN,
        BODY_TOP + Inches(2.45),
        Inches(5.6),
        Inches(2.3),
        ("Inference (each request)", "推論(リクエストごと)"),
        fill=TINT_AMBER,
        body_size=14,
        items=[
            (
                "uses the trained parameters to generate a response",
                "学習済みパラメータで応答を生成",
            ),
            (
                "does not update those parameters from your chat",
                "会話によってパラメータは更新されない",
            ),
            (
                "new project knowledge must enter through the context or a tool",
                "新しいプロジェクト知識はコンテキストかツールで渡す",
            ),
        ],
    )
    x = MARGIN + Inches(6.0)
    rows = [
        [
            ("Example model", "モデルの例"),
            ("Parameters\n(B = billion)", "パラメータ数\n(B = 10 億)"),
            ("16-bit weights", "16 ビットの重み"),
            ("4-bit weights\n(quantized)", "4 ビットの重み\n(量子化)"),
        ],
        ["llama3.2:3b", "3 B", "≈ 6 GB", "≈ 2 GB"],
        ["qwen2.5:7b", "7 B", "≈ 14 GB", "≈ 4.7 GB"],
        ["qwen2.5:14b", "14 B", "≈ 28 GB", "≈ 9 GB"],
        [
            "qwen3:30b (MoE)",
            ("30 B\n(≈3 B active)", "30 B\n(約 3 B が動作)"),
            "≈ 60 GB",
            "≈ 18.6 GB",
        ],
    ]
    table(
        slide,
        x,
        BODY_TOP + Inches(0.15),
        CONTENT_W - Inches(6.0),
        rows,
        [1.9, 1.8, 1.25, 1.55],
        size=12,
        row_h=Inches(0.55),
    )
    text_box(
        slide,
        x,
        BODY_TOP + Inches(3.1),
        CONTENT_W - Inches(6.0),
        Inches(1.65),
        (
            "Approximate weight memory = parameters × bytes per parameter. **Quantization** stores each "
            "parameter with fewer bits, reducing memory at some quality cost. Runtime also needs memory "
            "for the context. **MoE** (mixture of experts) activates only part of the parameters for "
            "each token.",
            "重みのメモリ量は、およそ「パラメータ数 × 1 個あたりのバイト数」。**量子化**は各パラメータを"
            "少ないビットで保存し、品質を多少犠牲にして容量を減らす。実行時にはコンテキスト用のメモリも"
            "必要。**MoE(混合エキスパート)**は、トークンごとに一部のパラメータだけを使う。",
        ),
        Style(13, MUTED),
    )
    notes(
        slide,
        (
            "3 min. Separate training from inference: ordinary chat does not fine-tune a model. The memory "
            "figures are approximate examples for comparing parameter count and quantization, not deployment "
            "recommendations. The next conceptual step is therefore the context: how external information "
            "reaches a frozen model.",
            "3 分。学習と推論を分ける。通常の会話でモデルがファインチューニングされるわけではない。"
            "メモリ量の数値はパラメータ数と量子化を比べるための概算例で、導入時の推奨値ではない。"
            "固定されたモデルに外部情報を渡す仕組みとして、次にコンテキストを説明する。",
        ),
    )


def context_slide(deck: Deck) -> None:
    slide = content(
        deck,
        (
            "The context window: what the model can use",
            "コンテキストウィンドウ:モデルが使える情報",
        ),
        KICK,
    )
    harness_map.mini(slide, "context")
    text_box(
        slide,
        MARGIN,
        BODY_TOP - Inches(0.1),
        CONTENT_W,
        Inches(0.5),
        (
            "For each model call, the harness assembles input from several sources. The model uses what "
            "is included now — not everything your project contains.",
            "モデルを呼ぶたびに、ハーネスが複数の情報源から入力を組み立てる。モデルが使えるのは、"
            "そのとき入力に入ったもので、プロジェクトの全情報ではない。",
        ),
        Style(14, INK, True),
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP + Inches(0.55),
        CONTENT_W,
        Inches(1.65),
        [
            (("Instructions", "指示"), ("rules and goals", "ルールと目標")),
            (("Tool schemas", "ツール定義"), ("names, roles, arguments", "名前・役割・引数")),
            (("History", "履歴"), ("selected earlier turns", "選ばれた過去のターン")),
            (("Your request", "今回の依頼"), ("plus relevant context", "関連情報を含める")),
            (("Tool results", "ツール結果"), ("evidence added this turn", "このターンで得た根拠")),
        ],
        size=12,
    )
    w = (CONTENT_W - Inches(0.6)) / 3
    cards = [
        (
            ("Stateless by default", "既定では状態を持たない"),
            (
                "The harness must resend or reconstruct relevant state for each call. Server-side "
                "conversation storage may hide this work, but the information still has to reach "
                "the model.",
                "ハーネスが呼び出しごとに必要な状態を送り直すか、再構成する。サーバ側の会話保存で"
                "この処理が見えなくなる場合もあるが、モデルに情報を渡す必要は同じ。",
            ),
        ),
        (
            ("Finite, including the reply", "返答を含めて有限"),
            (
                "Instructions, history, tool definitions, tool results and the response all share a "
                "token budget. Reserve room for the answer; large context does not mean unlimited "
                "attention or recall.",
                "指示・履歴・ツール定義・ツール結果・返答が同じトークン予算を使う。回答の余地も残す。"
                "大きなコンテキストでも、注意や記憶が無限になるわけではない。",
            ),
        ),
        (
            ("Scientific practice", "科学計算での工夫"),
            (
                "Do not paste a whole dataset into the prompt. Summarize with a tool, retrieve only "
                "the needed records, and restate critical parameters and the acceptance check.",
                "データセット全体をプロンプトに貼らない。ツールで要約・計算し、必要なレコードだけを"
                "検索する。重要なパラメータと合格基準は明示し直す。",
            ),
        ),
    ]
    for i, (title, body) in enumerate(cards):
        card(
            slide,
            MARGIN + i * (w + Inches(0.3)),
            BODY_TOP + Inches(2.55),
            w,
            Inches(2.35),
            title,
            body,
            fill=TINT_AMBER if i == 2 else TINT,
            body_size=12,
        )
    notes(
        slide,
        (
            "3 min. The five blocks are conceptual sources, not a mandated wire layout. APIs can place them "
            "in different fields or store history server-side. The two durable facts are finite input capacity "
            "and explicit information flow: if evidence is not supplied, the model cannot use it.",
            "3 分。この 5 つのブロックは概念上の情報源で、通信形式の配置を強制するものではない。API "
            "によって別のフィールドに入れたり、履歴をサーバ側に置いたりできる。重要なのは、入力容量が"
            "有限なことと、渡した根拠しかモデルは使えないこと。",
        ),
    )


def add(deck: Deck, probe: dict) -> None:
    tokens_slide(deck, probe)
    next_token_slide(deck, probe)
    hallucination_slide(deck, probe)
    training_slide(deck)
    slides_part1_overview.transition_slide(deck, "harness")
    context_slide(deck)
