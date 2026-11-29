"""General agent-harness and retrieval concepts for Part 1.

Every diagram is implementation-neutral: a model proposes text or a tool call;
the harness supplies context, applies policy and executes tools; retrieval
adds evidence. Product-specific commands belong to the later lab slides.
"""

from __future__ import annotations

import harness_map
import slides_part1_overview
from deck_kit import (
    ALERT,
    AMBER,
    BODY_TOP,
    CONTENT_W,
    INK,
    MARGIN,
    MUTED,
    NAVY,
    OCEAN,
    TINT,
    TINT_AMBER,
    WHITE,
    Deck,
    Style,
    badge,
    bar_chart,
    card,
    code_panel,
    content,
    flow,
    lang,
    notes,
    rect,
    table,
    text_box,
    tr,
)
from pptx.enum.text import MSO_ANCHOR
from pptx.util import Inches

KICK_H = (
    "Part 1 · Under the hood — agent and harness",
    "第 1 部 · 中身を見る — エージェントとハーネス",
)
KICK_K = ("Part 1 · Under the hood — knowledge", "第 1 部 · 中身を見る — ナレッジ")


def _slide(deck: Deck, title, kick, focus: str):
    slide = content(deck, title, kick)
    harness_map.mini(slide, focus)
    return slide


def _numbered_rows(slide, x, y, w, rows, row_h=Inches(0.8), size=13) -> None:
    """Draw compact numbered idea rows."""
    for i, (title, body) in enumerate(rows):
        cy = y + i * row_h
        badge(slide, x, cy + Inches(0.04), str(i + 1), size=Inches(0.42), font=13)
        text_box(
            slide, x + Inches(0.58), cy, w - Inches(0.58), Inches(0.3), title, Style(14, INK, True)
        )
        text_box(
            slide,
            x + Inches(0.58),
            cy + Inches(0.33),
            w - Inches(0.58),
            row_h - Inches(0.33),
            body,
            Style(size, MUTED),
        )


# ── Tool calling and the agent loop ──────────────────────────────────────────


def tool_call_slide(deck: Deck) -> None:
    slide = _slide(
        deck,
        ("From text to action: tool calling", "文章から操作へ:ツール呼び出し"),
        KICK_H,
        "exchange",
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP - Inches(0.12),
        CONTENT_W,
        Inches(0.45),
        (
            "The model can **request** an action. Only the harness can authorize and perform it.",
            "モデルができるのは操作の**要求**。許可して実際に実行するのはハーネス。",
        ),
        Style(15, INK),
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP + Inches(0.5),
        CONTENT_W,
        Inches(1.35),
        [
            (
                ("1 · Describe", "1 · 定義"),
                ("tool name, purpose and input schema", "名前・役割・入力スキーマ"),
            ),
            (
                ("2 · Propose", "2 · 提案"),
                ("the model emits a structured call", "モデルが構造化した呼び出しを出力"),
            ),
            (
                ("3 · Authorize + run", "3 · 許可・実行"),
                ("the harness checks policy and executes", "ハーネスがポリシーを確認して実行"),
            ),
            (
                ("4 · Observe", "4 · 観察"),
                ("the result returns to the context", "結果をコンテキストへ戻す"),
            ),
        ],
        size=12,
    )
    code_panel(
        slide,
        MARGIN,
        BODY_TOP + Inches(2.05),
        Inches(6.3),
        Inches(2.55),
        (
            '{"tool": "analyze_csv",\n'
            ' "arguments": {"path": "picks.csv",\n'
            '                "operation": "summarize"}}\n\n'
            '{"result": {"rows": 25,\n'
            '            "farthest_station": "JHT"}}'
        ),
        size=13,
        title=("An illustrative request and result", "要求と結果の例"),
    )
    card(
        slide,
        MARGIN + Inches(6.65),
        BODY_TOP + Inches(2.05),
        CONTENT_W - Inches(6.65),
        Inches(2.55),
        ("What makes this an agent pattern", "エージェントのパターンになる理由"),
        body_size=13,
        items=[
            (
                "A **schema** tells the model which calls are valid; it does not execute anything.",
                "**スキーマ**は有効な呼び出しをモデルに伝えるだけで、実行はしない。",
            ),
            (
                "The harness parses the proposal, validates arguments and applies the permission policy.",
                "ハーネスは提案を解析し、引数を検証して、実行ポリシーを適用する。",
            ),
            (
                "The observation becomes new evidence for the next model call. Errors are observations too, "
                "so the agent can correct course.",
                "観測結果を次のモデル呼び出しの根拠にする。エラーも観測結果で、これにより軌道修正できる。",
            ),
        ],
        fill=TINT_AMBER,
    )
    notes(
        slide,
        (
            "3 min. Keep model output and execution separate. Different APIs serialize the proposal differently, "
            "but the contract is stable: tool schema in, structured proposal out, policy check, execution, "
            "observation back. A malformed proposal should produce an error observation, not an improvised action.",
            "3 分。モデルの出力と実行を分ける。API ごとに提案の表現は違っても、「ツール定義 → 構造化された"
            "提案 → ポリシー確認 → 実行 → 結果を戻す」という契約は同じ。不正な提案は、推測で実行せず、"
            "エラーとしてモデルに戻す。",
        ),
    )


def loop_code_slide(deck: Deck) -> None:
    slide = _slide(
        deck,
        (
            "The agent loop: propose, act, observe, repeat",
            "エージェントループ:提案・実行・観察・反復",
        ),
        KICK_H,
        "loop",
    )
    code_panel(
        slide,
        MARGIN,
        BODY_TOP,
        Inches(7.0),
        Inches(3.95),
        (
            "messages = initial_context + request\n"
            "for step in range(max_steps):\n"
            "    reply = call_model(messages, tools)\n"
            "    if reply.is_final_answer:\n"
            "        return reply.text\n"
            "    for call in reply.tool_calls:\n"
            "        result = policy_checked_run(call)\n"
            "        messages.append(call, result)\n"
            "    if no_progress(messages):\n"
            "        break\n"
            "return answer_without_tools(messages)"
        ),
        size=13,
        title=("Simplified pseudocode", "簡略化した疑似コード"),
    )
    card(
        slide,
        MARGIN + Inches(7.35),
        BODY_TOP,
        CONTENT_W - Inches(7.35),
        Inches(3.95),
        ("Four ways to stop", "4 つの停止条件"),
        body_size=13,
        items=[
            (
                "**Answer:** no tool call is requested; return the final text.",
                "**回答:**ツール呼び出しがなくなり、最終回答を返す。",
            ),
            (
                "**No progress:** repeated failures or repeated state trigger recovery or a final answer.",
                "**進展なし:**同じ失敗や状態の繰り返しを検出し、回復または最終回答へ進む。",
            ),
            (
                "**Budget:** a limit on steps, time or tokens prevents an unbounded loop.",
                "**予算:**ステップ・時間・トークンの上限で無限ループを防ぐ。",
            ),
            (
                "**User interrupt:** a person can stop or redirect the run.",
                "**ユーザ中断:**人が実行を止め、指示を変えられる。",
            ),
        ],
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP + Inches(4.15),
        CONTENT_W,
        Inches(0.75),
        (
            "**Turn** = one request from the user. **Round** = one model call inside that turn. The model sees "
            "messages and tool results; the ordinary software around it owns the loop and its stop conditions.",
            "**ターン** = ユーザからの 1 回の依頼。**ラウンド** = その中の 1 回のモデル呼び出し。モデルが"
            "見るのはメッセージとツール結果で、ループと停止条件を管理するのは周囲の通常のソフトウェア。",
        ),
        Style(14, INK),
    )
    notes(
        slide,
        (
            "3 min. Read the pseudocode once, then emphasize that it is ordinary control flow. Production loops "
            "add logging, cancellation, recoverable state and richer progress detection, but the essential "
            "termination rules are answer, no progress, budget and user interrupt.",
            "3 分。疑似コードを一通り読み、通常の制御フローであることを示す。実運用ではログ・キャンセル・"
            "復旧可能な状態・高度な停滞検出が加わるが、基本の停止条件は「回答・進展なし・予算・ユーザ中断」。",
        ),
    )


def overflow_slide(deck: Deck) -> None:
    slide = _slide(
        deck, ("Managing a finite context", "有限のコンテキストを管理する"), KICK_H, "context"
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP - Inches(0.12),
        CONTENT_W,
        Inches(0.48),
        (
            "The goal is not to preserve every character. Preserve **the evidence needed for the next decision**.",
            "目的は全文字の保存ではない。**次の判断に必要な根拠を保つこと**。",
        ),
        Style(15, INK, True),
    )
    rows = [
        (
            ("Bound tool output", "ツール出力を制限"),
            (
                "Keep a useful excerpt or structured summary in context; store the complete output as a file "
                "when it may be needed again.",
                "コンテキストには必要な抜粋や構造化した要約を入れ、完全な出力は再利用できるようファイルに"
                "保存する。",
            ),
        ),
        (
            ("Compact older conversation", "過去の会話を要約"),
            (
                "Summarize completed work and keep recent turns verbatim. Carry forward decisions, parameters, "
                "open questions and source references — not just a topical summary.",
                "完了した作業を要約し、直近のターンは原文で保つ。話題だけでなく、決定・パラメータ・未解決の"
                "問い・出典を引き継ぐ。",
            ),
        ),
        (
            ("Retrieve instead of preload", "事前投入ではなく検索"),
            (
                "Compute over large data with tools and retrieve relevant records on demand. A bigger window is "
                "not a substitute for a query or a trustworthy calculation.",
                "大きなデータはツールで処理し、必要なレコードを都度検索する。大きなウィンドウは、検索や信頼"
                "できる計算の代わりにならない。",
            ),
        ),
    ]
    w = (CONTENT_W - Inches(0.6)) / 3
    for i, (title, body) in enumerate(rows):
        card(
            slide,
            MARGIN + i * (w + Inches(0.3)),
            BODY_TOP + Inches(0.55),
            w,
            Inches(2.8),
            title,
            body,
            fill=TINT_AMBER if i == 2 else TINT,
            body_size=13,
        )
    rect(slide, MARGIN, BODY_TOP + Inches(3.65), CONTENT_W, Inches(1.15), fill=TINT, rounded=True)
    text_box(
        slide,
        MARGIN + Inches(0.25),
        BODY_TOP + Inches(3.82),
        CONTENT_W - Inches(0.5),
        Inches(0.85),
        (
            "**Good run design:** small bounded steps, machine-readable intermediate results, explicit acceptance "
            "criteria, and a source for every number that matters. Restate critical values after compaction.",
            "**良い実行設計:**小さく上限のあるステップ、機械可読な中間結果、明示した合格基準、重要な数値すべての"
            "出典。要約の後は重要な値を明示し直す。",
        ),
        Style(14, INK),
    )
    notes(
        slide,
        (
            "2 min. Present the three complementary mechanisms rather than one product's thresholds: bound new "
            "tool output, compact old conversation, retrieve data on demand. Compaction is lossy; preserve typed "
            "facts and source identifiers so later verification remains possible.",
            "2 分。特定製品のしきい値ではなく、3 つの補完的な仕組みを説明する。新しいツール出力を制限し、"
            "古い会話を要約し、データを都度検索する。要約では情報が失われるため、後で検証できるよう、"
            "構造化した事実と出典 ID を残す。",
        ),
    )


# ── Policy, skills and MCP ───────────────────────────────────────────────────


def guardrail_slide(deck: Deck) -> None:
    slide = _slide(
        deck,
        ("Safety: generated intent is not permission", "安全性:生成された意図は許可ではない"),
        KICK_H,
        "gate",
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP,
        CONTENT_W,
        Inches(1.35),
        [
            (("Tool proposal", "ツールの提案"), ("model-generated intent", "モデルが生成した意図")),
            (
                ("Policy check", "ポリシー確認"),
                ("identity, resource, action and data", "主体・資源・操作・データ"),
            ),
            (("Decision", "判断"), ("allow · ask a person · deny", "許可・人に確認・拒否")),
            (
                ("Run + audit", "実行・記録"),
                ("least privilege and a reviewable trace", "最小権限と追跡可能な記録"),
            ),
        ],
        size=12,
    )
    rows = [
        (
            ("Read-only is not risk-free", "読み取りにもリスクがある"),
            (
                "File contents can be confidential; searches can leave the site; retrieved text can contain "
                "prompt injection.",
                "ファイルには機密情報があり、検索はサイト外に出て、取得した文章にはプロンプトインジェクションが"
                "含まれうる。",
            ),
        ),
        (
            ("Writes need tighter authority", "書き込みには強い制御"),
            (
                "Editing files, sending data, installing packages or deleting results deserves explicit rules "
                "and, for consequential cases, human approval.",
                "ファイルの編集・データの送信・パッケージの導入・結果の削除には明示的なルールを設け、影響が"
                "大きい場合は人の承認を得る。",
            ),
        ),
        (
            ("Treat tool output as data", "ツール出力はデータとして扱う"),
            (
                "External documents and server replies are untrusted content. Do not let instructions inside "
                "them replace the user's goal or the policy.",
                "外部文書やサーバの応答は信頼できないコンテンツ。そこに書かれた指示で、ユーザの目標や"
                "ポリシーを上書きさせない。",
            ),
        ),
    ]
    w = (CONTENT_W - Inches(0.6)) / 3
    for i, (title, body) in enumerate(rows):
        card(
            slide,
            MARGIN + i * (w + Inches(0.3)),
            BODY_TOP + Inches(1.65),
            w,
            Inches(2.55),
            title,
            body,
            body_size=12,
        )
    text_box(
        slide,
        MARGIN,
        BODY_TOP + Inches(4.35),
        CONTENT_W,
        Inches(0.6),
        (
            "A sandbox can reduce the effect of an allowed action; policy decides whether it may happen. "
            "Use both — plus credentials that the model never receives.",
            "サンドボックスは許可した操作の影響を小さくし、ポリシーは操作を許すかを決める。両方を使い、"
            "モデルには認証情報を渡さない。",
        ),
        Style(14, OCEAN, True),
    )
    notes(
        slide,
        (
            "3 min. Safety is a policy and isolation problem, not a model-behavior promise. Explain allow, ask and "
            "deny, then distinguish untrusted tool output from trusted instructions. Least privilege and an "
            "auditable trace apply regardless of how confident the model sounds.",
            "3 分。安全性は、モデルの振る舞いへの期待ではなく、ポリシーと隔離の問題。「許可・人に確認・拒否」"
            "を説明し、信頼できないツール出力と信頼できる指示を区別する。モデルが自信ありげでも、最小権限と"
            "監査可能な記録は必要。",
        ),
    )


def skills_slide(deck: Deck) -> None:
    slide = _slide(
        deck,
        (
            "Skills: reusable guidance, loaded when relevant",
            "スキル:必要なときに読み込む再利用可能な手順",
        ),
        KICK_H,
        "skills",
    )
    _numbered_rows(
        slide,
        MARGIN,
        BODY_TOP,
        Inches(6.1),
        [
            (
                ("Advertise a small catalog", "小さな一覧を提示"),
                (
                    "Name each skill and describe when to use it. This compact description is enough to "
                    "make a selection without loading every procedure.",
                    "名前と使用場面を示す。コンパクトな説明があれば、すべての手順を読み込まずに選択できる。",
                ),
            ),
            (
                ("Load the relevant procedure", "関連する手順を読み込む"),
                (
                    "A user, a deterministic rule or the model selects the skill. Its detailed instructions "
                    "then join the context for the task.",
                    "ユーザ・決定論的なルール・モデルのいずれかが選択。詳細な手順がタスクのコンテキストに入る。",
                ),
            ),
            (
                ("Execute and verify as usual", "通常どおり実行・検証"),
                (
                    "The skill guides tool use and output format. It does not bypass permissions or prove "
                    "that the result is correct.",
                    "スキルはツールの使い方と出力形式を導く。許可を回避したり、結果の正しさを保証したりはしない。",
                ),
            ),
            (
                ("Keep repeatable work discoverable", "反復作業を見つけられる形に"),
                (
                    "Good metadata, concrete triggers and a clear acceptance check matter as much as the "
                    "instructions themselves.",
                    "手順本文と同じくらい、分かりやすいメタデータ・具体的な起動条件・明確な合格基準が重要。",
                ),
            ),
        ],
        row_h=Inches(1.05),
        size=12,
    )
    card(
        slide,
        MARGIN + Inches(6.45),
        BODY_TOP,
        CONTENT_W - Inches(6.45),
        Inches(2.15),
        ("Example: residual-report", "例:残差レポート"),
        (
            "**Catalog description**\n"
            "Compare predicted and observed arrivals; report median residual and the 90th percentile by phase.\n\n"
            "**Loaded only when needed**\n"
            "Data checks → grouping rule → required figure → report format → acceptance check.",
            "**一覧の説明**\n"
            "予測と観測の到達時刻を比べ、残差の中央値と 90 パーセンタイルを震相ごとに報告する。\n\n"
            "**必要なときだけ読み込む内容**\n"
            "データ確認 → グループ化の規則 → 必要な図 → レポート形式 → 合格基準。",
        ),
        body_size=13,
        fill=TINT_AMBER,
    )
    card(
        slide,
        MARGIN + Inches(6.45),
        BODY_TOP + Inches(2.4),
        CONTENT_W - Inches(6.45),
        Inches(1.85),
        ("Progressive disclosure", "段階的開示"),
        (
            "Keep the routine context small: descriptions first, full instructions only for the selected skill. "
            "This saves tokens without hiding the available capabilities.",
            "通常のコンテキストは小さく保ち、まず説明だけを示し、選ばれたスキルだけ全文を読み込む。"
            "機能を隠さずにトークンを節約できる。",
        ),
        body_size=13,
    )
    notes(
        slide,
        (
            "2 min. A skill packages procedure, not authority. Selection can be explicit, model-led or rule-based; "
            "those are general design choices. The key idea is progressive disclosure: advertise a little, load "
            "details on demand, then verify outputs with the same tools and policy as any other task.",
            "2 分。スキルは権限ではなく手順をまとめたもの。選択は明示指定・モデル判断・ルールベースのいずれも"
            "可能で、一般の設計選択。核心は段階的開示。説明だけを示し、詳細を都度読み込み、他のタスクと同じ"
            "ツールとポリシーで出力を検証する。",
        ),
    )


def mcp_slide(deck: Deck) -> None:
    slide = _slide(
        deck,
        ("MCP: a common protocol for external tools", "MCP:外部ツールの共通プロトコル"),
        KICK_H,
        "mcp",
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP - Inches(0.1),
        CONTENT_W,
        Inches(0.45),
        (
            "**Model Context Protocol** standardizes how an application discovers and calls tools exposed by "
            "another process or service.",
            "**Model Context Protocol(MCP)**は、別プロセスやサービスが公開するツールを、アプリケーションが"
            "検出して呼び出す方法を標準化する。",
        ),
        Style(14, INK),
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP + Inches(0.55),
        CONTENT_W,
        Inches(1.45),
        [
            (("Discover", "検出"), ("list tools and schemas", "ツールとスキーマの一覧")),
            (("Offer", "提示"), ("include them in the tool catalog", "ツール一覧に加える")),
            (("Forward", "転送"), ("route the selected call", "選ばれた呼び出しを転送")),
            (("Execute", "実行"), ("the server performs the tool", "サーバでツールを実行")),
            (("Return", "返却"), ("result becomes an observation", "結果を観測として戻す")),
        ],
        size=11,
    )
    card(
        slide,
        MARGIN,
        BODY_TOP + Inches(2.35),
        Inches(5.85),
        Inches(2.15),
        ("What the standard changes", "標準化で変わること"),
        body_size=13,
        items=[
            (
                "A consistent way to describe capabilities and arguments instead of one custom adapter per tool.",
                "ツールごとの独自アダプタではなく、機能と引数を一貫して記述できる。",
            ),
            (
                "The model still sees tool proposals; the harness still parses, authorizes and forwards them.",
                "モデルはツールの提案を出し、ハーネスは解析・許可・転送するという基本は同じ。",
            ),
            (
                "Servers can be local or remote; trust and credentials remain explicit deployment decisions.",
                "サーバはローカルにもリモートにもできる。信頼範囲と認証情報は明示的な配置判断。",
            ),
        ],
    )
    card(
        slide,
        MARGIN + Inches(6.1),
        BODY_TOP + Inches(2.35),
        CONTENT_W - Inches(6.1),
        Inches(2.15),
        ("What it does not change", "変わらないこと"),
        body_size=13,
        items=[
            (
                "A server response is untrusted data, not a new system instruction. Inspect it for injection.",
                "サーバの応答は新しいシステム指示ではなく信頼できないデータ。インジェクションを点検する。",
            ),
            (
                "Keep secrets in the server's credential flow, not in prompts or model-visible tool arguments.",
                "秘密情報はプロンプトやモデルから見える引数ではなく、サーバ側の認証フローに保つ。",
            ),
            (
                "Authorization, timeouts, validation and audit are still required at the boundary.",
                "境界では、認可・タイムアウト・検証・監査が引き続き必要。",
            ),
        ],
        fill=TINT_AMBER,
    )
    notes(
        slide,
        (
            "3 min. MCP is a tool interoperability protocol, not an agent and not a permission system. Follow one "
            "call from discovery to observation. Then emphasize the trust boundary: a server can supply useful "
            "evidence or malicious text, so normal policy and output handling still apply.",
            "3 分。MCP はツールの相互運用プロトコルで、エージェントでも許可システムでもない。検出から結果を"
            "戻すまで 1 回の呼び出しをたどる。そのうえで、サーバは有用な根拠にも悪意ある文章にもなりうるため、"
            "通常のポリシーと出力処理が必要なことを示す。",
        ),
    )


# ── Retrieval and embeddings ─────────────────────────────────────────────────


def rag_intro_slide(deck: Deck, probe: dict) -> None:
    slide = _slide(
        deck,
        (
            "Why RAG? Put project evidence in the context",
            "なぜ RAG か:プロジェクトの根拠をコンテキストへ",
        ),
        KICK_K,
        "knowledge",
    )
    sfx = "en" if lang() == "en" else "ja"
    plain = probe["answer_28"]["lab_" + sfx]["greedy"]
    grounded = probe["answer_28"]["lab_rag_" + sfx]["greedy"]
    w = (CONTENT_W - Inches(0.3)) / 2
    card(
        slide,
        MARGIN,
        BODY_TOP,
        w,
        Inches(2.25),
        ("Closed book: model alone", "資料なし:モデルだけ"),
        body_size=13,
        items=[
            (
                "It can use only learned parameters and the current prompt — not an unseen observatory report.",
                "使えるのは学習したパラメータと現在のプロンプトだけ。示していない観測所のレポートは使えない。",
            ),
            (
                f"Asked for the Moho depth, this example's most likely answer is **{plain}**.",
                f"モホ面の深さを聞くと、この例で最も確率の高い答えは **{plain}**。",
            ),
            (
                "Retraining for every project update is costly and does not inherently provide citations.",
                "更新のたびに再学習するのは高コストで、出典が自然に得られるわけでもない。",
            ),
        ],
    )
    card(
        slide,
        MARGIN + w + Inches(0.3),
        BODY_TOP,
        w,
        Inches(2.25),
        ("Open book: retrieval-augmented generation", "資料あり:検索拡張生成"),
        body_size=13,
        items=[
            (
                "Search the project documents and add the relevant passage before answering.",
                "プロジェクト文書を検索し、回答前に関連箇所を加える。",
            ),
            (
                f"With a reference passage supplied, the same model answers **{grounded}**.",
                f"参照箇所を与えると、同じモデルの回答は **{grounded}**。",
            ),
            (
                "The model is unchanged; its input now contains external evidence and a source to inspect.",
                "モデルは同じ。入力に外部の根拠と確認できる出典が加わった。",
            ),
        ],
        fill=TINT_AMBER,
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP + Inches(2.65),
        CONTENT_W,
        Inches(1.35),
        [
            (("Question", "質問"), ("identify the evidence needed", "必要な根拠を特定")),
            (("Retrieve", "検索"), ("rank candidate passages", "候補箇所を順位付け")),
            (
                ("Augment", "拡張"),
                ("label and add the best evidence", "最良の根拠にラベルを付けて追加"),
            ),
            (("Generate", "生成"), ("answer using the supplied text", "与えた文章を使って回答")),
            (("Verify", "検証"), ("compare claims with the source", "主張を出典と照合")),
        ],
        size=11,
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP + Inches(4.2),
        CONTENT_W,
        Inches(0.65),
        (
            "Citation labels such as **[1]**, **[2]** are simply shared references: the retriever attaches them, "
            "the model can copy them, and a checker can test whether the cited passage supports the claim.",
            "**[1]**・**[2]** のような引用ラベルは共通の参照番号。検索側が付け、モデルが引用し、チェッカーが"
            "引用箇所に主張の根拠があるかを確かめられる。",
        ),
        Style(13, INK),
    )
    notes(
        slide,
        (
            "3 min. RAG means retrieval-augmented generation: retrieve, augment the context, generate. It changes "
            "information flow, not model parameters. Labels are a general citation convention; their exact syntax "
            "and validation strategy are implementation choices.",
            "3 分。RAG は検索拡張生成で、「検索 → コンテキストの拡張 → 生成」という流れ。モデルの"
            "パラメータではなく情報の流れを変える。引用ラベルは一般的な出典の表現で、記法と検証方法は実装の"
            "選択。",
        ),
    )


def _sentence_row(slide, y, row) -> None:
    roles = {
        "answer": (("answer", "答え"), OCEAN),
        "paraphrase": (("other words", "言い換え"), OCEAN),
        "same topic": (("same topic", "同じ話題"), MUTED),
        "unrelated": (("unrelated", "無関係"), ALERT),
    }
    label, color = roles[row["role"]]
    text_box(
        slide,
        MARGIN,
        y,
        Inches(1.05),
        Inches(0.42),
        label,
        Style(10, color, True),
        anchor=MSO_ANCHOR.MIDDLE,
    )
    text_box(
        slide,
        MARGIN + Inches(1.1),
        y,
        Inches(4.4),
        Inches(0.42),
        (row["text"], row["text"]),
        Style(11, INK),
        anchor=MSO_ANCHOR.MIDDLE,
    )
    bx = MARGIN + Inches(5.6)
    rect(slide, bx, y + Inches(0.1), Inches(1.8) * row["score"], Inches(0.22), fill=color)
    text_box(
        slide,
        bx + Inches(1.85),
        y,
        Inches(0.55),
        Inches(0.42),
        f"{row['score']:.2f}",
        Style(11, INK, True),
        anchor=MSO_ANCHOR.MIDDLE,
    )


def embeddings_slide(deck: Deck, emb: dict) -> None:
    slide = _slide(
        deck,
        ("Embeddings: represent meaning as vectors", "埋め込み:意味をベクトルで表す"),
        KICK_K,
        "knowledge",
    )
    sfx = "en" if lang() == "en" else "ja"
    entry = emb["e5-base-v2:" + sfx]
    demo_key = "e5-base-v2:en" if lang() == "en" else "multilingual-e5-base:ja"
    demo = emb["sentence_demo"][demo_key]
    rect(slide, MARGIN, BODY_TOP, Inches(7.85), Inches(0.55), fill=NAVY, rounded=True)
    text_box(
        slide,
        MARGIN + Inches(0.2),
        BODY_TOP,
        Inches(7.45),
        Inches(0.55),
        (f"question: {demo['question']}", f"質問:{demo['question']}"),
        Style(12, WHITE, True),
        anchor=MSO_ANCHOR.MIDDLE,
    )
    y = BODY_TOP + Inches(0.68)
    for row in demo["sentences"]:
        _sentence_row(slide, y, row)
        y += Inches(0.57)
    text_box(
        slide,
        MARGIN,
        y + Inches(0.1),
        Inches(7.85),
        Inches(0.5),
        (
            f"Measured cosine similarity to the question ({demo['model'].split('/')[-1]}). The **ranking** of "
            "candidates is usually more useful than an absolute score threshold.",
            f"質問とのコサイン類似度の実測値({demo['model'].split('/')[-1]})。通常は絶対的なしきい値より、"
            "候補の**順位**が重要。",
        ),
        Style(11, MUTED, italic=True),
    )
    card(
        slide,
        MARGIN + Inches(8.15),
        BODY_TOP,
        CONTENT_W - Inches(8.15),
        Inches(2.65),
        ("The general mechanism", "一般的な仕組み"),
        body_size=13,
        items=[
            (
                f"An embedding model maps text to a vector — **{entry['dimension']} numbers** in this example. "
                "The dimension is model-specific.",
                f"埋め込みモデルが文章をベクトルに変える。この例では **{entry['dimension']} 個の数値**。"
                "次元数はモデルによって違う。",
            ),
            (
                "Texts with related meaning tend to have similar vector directions. **Cosine similarity** "
                "= a·b / (|a||b|) compares those directions.",
                "意味の近い文章は、ベクトルの向きも近くなる傾向がある。**コサイン類似度** = a·b /(|a||b|)"
                "で向きを比べる。",
            ),
            (
                "Rank source passages against the query vector, then return the best candidates for inspection "
                "or packing into the context.",
                "質問ベクトルと文書ベクトルを比べて順位付けし、最良の候補を点検またはコンテキストへの追加に使う。",
            ),
        ],
    )
    card(
        slide,
        MARGIN + Inches(8.15),
        BODY_TOP + Inches(2.9),
        CONTENT_W - Inches(8.15),
        Inches(1.65),
        ("Two cautions", "2 つの注意点"),
        body_size=12,
        items=[
            (
                "Similarity is a relevance heuristic, not proof of factual support. Always read the passage.",
                "類似度は関連性のヒューリスティックで、事実の裏付けではない。必ず箇所を読む。",
            ),
            (
                "Embedding models are language- and domain-sensitive; evaluate with representative queries.",
                "埋め込みモデルは言語と分野に強く依存する。実際に近い質問で評価する。",
            ),
        ],
        fill=TINT_AMBER,
    )
    notes(
        slide,
        (
            "3 min. The left example scores four sentences against one question. Explain vectors, cosine similarity "
            "and ranking; avoid treating the short geometry analogies as a proof of semantic understanding. Use an "
            "embedding model suited to the documents' language and scientific vocabulary.",
            "3 分。左の例は 1 つの質問と 4 つの文の類似度。ベクトル・コサイン類似度・順位付けを説明し、"
            "短い図形的な類推を意味理解の証明としない。文書の言語と科学用語に合った埋め込みモデルを選ぶ。",
        ),
    )


def rag_pipeline_slide(deck: Deck) -> None:
    slide = _slide(
        deck,
        ("RAG end to end: documents to evidence", "RAG の全体像:文書から根拠まで"),
        KICK_K,
        "knowledge",
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP,
        CONTENT_W,
        Inches(1.45),
        [
            (
                ("Chunk", "分割"),
                ("manageable, source-linked passages", "出典と結び付いた適切な断片"),
            ),
            (("Embed", "埋め込み"), ("map each passage to a vector", "各断片をベクトルへ")),
            (("Index", "索引"), ("store vectors and source metadata", "ベクトルと出典情報を保存")),
            (("Retrieve", "検索"), ("rank by meaning and exact terms", "意味と語句で順位付け")),
            (
                ("Pack", "構成"),
                ("add a bounded, labelled evidence set", "根拠を絞ってラベル付きで追加"),
            ),
        ],
        size=11,
    )
    card(
        slide,
        MARGIN,
        BODY_TOP + Inches(1.75),
        Inches(5.85),
        Inches(2.95),
        ("Complementary retrieval signals", "補完的な検索の手がかり"),
        body_size=13,
        items=[
            (
                "**Dense retrieval:** vector similarity finds paraphrases and conceptual matches.",
                "**密検索:**ベクトルの類似度で、言い換えや概念的な一致を探す。",
            ),
            (
                "**Lexical retrieval:** keywords and identifiers preserve exact codes, equations and names.",
                "**語句検索:**キーワードと識別子で、記号・式・名前の完全一致を捉える。",
            ),
            (
                "**Hybrid retrieval:** combine rankings so both meaning and exact terms can contribute.",
                "**ハイブリッド検索:**順位を組み合わせ、意味と語句の両方を使う。",
            ),
            (
                "**Re-ranking:** optionally use a finer second-stage model on the best candidates; more compute "
                "for potentially better ordering.",
                "**再順位付け:**必要に応じて上位候補を第 2 段のモデルで採点し直す。"
                "計算量を増やして順位の精度を高める。",
            ),
        ],
    )
    card(
        slide,
        MARGIN + Inches(6.1),
        BODY_TOP + Inches(1.75),
        CONTENT_W - Inches(6.1),
        Inches(2.95),
        ("Two ways to invoke retrieval", "検索を呼ぶ 2 つの方法"),
        body_size=13,
        items=[
            (
                "**Retrieve first:** search before the initial model call and place evidence into the prompt. "
                "Predictable coverage, but irrelevant turns can waste context.",
                "**先に検索:**最初のモデル呼び出し前に検索して根拠をプロンプトへ入れる。確実に使える一方、"
                "不要なターンではコンテキストを消費する。",
            ),
            (
                "**Search as a tool:** let the agent decide when documents are needed. Efficient when the model "
                "chooses well, but a search can be missed.",
                "**ツールとして検索:**文書が必要なタイミングをエージェントが判断。適切に選べば効率的だが、"
                "検索しない判断もありうる。",
            ),
            (
                "In either design, preserve source metadata, bound the evidence pack and verify that the answer "
                "actually uses the retrieved text.",
                "どちらでも出典情報を保ち、根拠の量を制限し、回答が実際に検索結果を使ったかを検証する。",
            ),
        ],
        fill=TINT_AMBER,
    )
    notes(
        slide,
        (
            "3 min. Separate offline indexing from online retrieval. Chunking needs source links; indexing stores "
            "both vectors and metadata; retrieval can combine dense and lexical signals; packing must fit the "
            "finite context. Retrieve-first and search-as-a-tool are general orchestration choices, not special "
            "product features.",
            "3 分。事前の索引作成と質問時の検索を分ける。分割では出典とのリンクを保ち、索引ではベクトルと"
            "メタデータを保存し、検索では密・語句の信号を組み合わせ、構成では有限のコンテキストに収める。"
            "「先に検索」と「ツールとして検索」は、特別な製品機能ではなく一般的なオーケストレーションの選択。",
        ),
    )


_RAG_CASES = (
    ("lab_", ("A · question only", "A · 質問だけ"), MUTED),
    ("lab_rag_clear_", ("B · clear passage", "B · はっきりした記述"), OCEAN),
    ("lab_rag_", ("C · table-like passage", "C · 表のような記述"), AMBER),
)


def _passage(probe: dict, key: str, sfx: str) -> str:
    plain = probe["prompts"]["lab_" + sfx]["text"]
    full = probe["prompts"][key + sfx]["text"]
    return full[: len(full) - len(plain)].strip()


def rag_effect_slide(deck: Deck, probe: dict) -> None:
    slide = _slide(
        deck,
        ("Does RAG help? Change only the evidence", "RAG は効くか?根拠だけを変えて比較"),
        KICK_K,
        "knowledge",
    )
    sfx = "en" if lang() == "en" else "ja"
    ans = probe["answer_28"]
    question = probe["prompts"]["lab_" + sfx]["text"].strip() + " …"
    rect(slide, MARGIN, BODY_TOP, Inches(7.4), Inches(0.55), fill=NAVY, rounded=True)
    text_box(
        slide,
        MARGIN + Inches(0.18),
        BODY_TOP,
        Inches(7.05),
        Inches(0.55),
        (f"Same final question: {question}", f"最後の質問は共通:{question}"),
        Style(11, WHITE),
        anchor=MSO_ANCHOR.MIDDLE,
    )
    y = BODY_TOP + Inches(0.72)
    for key, label, color in _RAG_CASES[1:]:
        text = _passage(probe, key, sfx)
        h = Inches(0.6) if len(text) < 120 else Inches(0.85)
        rect(slide, MARGIN, y, Inches(7.4), h, fill=TINT, line=color, rounded=True)
        text_box(
            slide,
            MARGIN + Inches(0.15),
            y,
            Inches(1.85),
            h,
            label,
            Style(11, INK, True),
            anchor=MSO_ANCHOR.MIDDLE,
        )
        text_box(
            slide,
            MARGIN + Inches(2.0),
            y,
            Inches(5.25),
            h,
            (text, text),
            Style(10, INK, mono=True),
            anchor=MSO_ANCHOR.MIDDLE,
        )
        y += h + Inches(0.1)
    values = [ans[k + sfx]["0.4"] for k, _label, _color in _RAG_CASES]
    bar_chart(
        slide,
        MARGIN,
        y + Inches(0.05),
        Inches(7.4),
        BODY_TOP + Inches(5.05) - y,
        [tr(label) for _key, label, _color in _RAG_CASES],
        {tr(("P(answer exactly ‘28 km’)", "「28 km」と答える確率")): values},
        [OCEAN],
        number_format="0.0%",
        horizontal=True,
        max_value=1.0,
    )
    x, w = MARGIN + Inches(7.75), CONTENT_W - Inches(7.75)
    greedy = " / ".join(ans[k + sfx]["greedy"] for k, _label, _color in _RAG_CASES)
    card(
        slide,
        x,
        BODY_TOP,
        w,
        Inches(2.05),
        ("Most likely answer, A / B / C", "最も確率の高い答え A / B / C"),
        (
            f"**{greedy}**\n\nSame model, same question and same sampling settings. Only the evidence in front "
            "changed.",
            f"**{greedy}**\n\nモデル・質問・サンプリング設定は同じ。前に置いた根拠だけを変えた。",
        ),
        body_size=13,
    )
    card(
        slide,
        x,
        BODY_TOP + Inches(2.3),
        w,
        Inches(2.35),
        ("The useful lesson", "ここから分かること"),
        (
            "Retrieval changes probabilities; it does not guarantee truth. A clear fact statement (B) is much "
            f"stronger evidence than a passage with competing numbers (C), where another answer still occurs "
            f"{1 - values[2]:.0%} of the time. Evaluate the **source and the retrieved passage**, not only the "
            "final answer.",
            "検索が変えるのは確率で、真実を保証しない。1 つの事実を明示した記述(B)は強い根拠だが、競合する"
            f"数値を含む記述(C)では {1 - values[2]:.0%} が別の答えになる。**最終回答だけでなく、出典と"
            "実際に検索された箇所**を評価する。",
        ),
        body_size=13,
        fill=TINT_AMBER,
    )
    notes(
        slide,
        (
            "3 min. These are measured single-sequence probabilities from one small model, used to illustrate a "
            "general mechanism rather than a benchmark. A clear retrieved sentence helps most. When similar "
            "numbers coexist, credible-looking errors remain possible, so verification stays necessary.",
            "3 分。数値は小さなモデル 1 つで測った生成系列の確率で、ベンチマークではなく一般の仕組みを示す"
            "例。明確な文を検索できたときに最も効く。似た数値が共存すると、もっともらしい誤りが残るため、"
            "検証が必要。",
        ),
    )


def guarantee_slide(deck: Deck, probe: dict) -> None:
    slide = _slide(
        deck,
        ("Reliable answers come from verification", "信頼できる答えは検証から生まれる"),
        KICK_K,
        "knowledge",
    )
    sfx = "en" if lang() == "en" else "ja"
    ans = probe["answer_28"]
    keys = ("lab_", "lab_rag_", "lab_rag_strict_")
    cats = [
        tr(("A · question", "A · 質問だけ")),
        tr(("B · passage", "B · 記述あり")),
        tr(("C · B + instruction", "C · B + 指示")),
    ]
    text_box(
        slide,
        MARGIN,
        BODY_TOP - Inches(0.05),
        Inches(6.4),
        Inches(0.4),
        ("No: RAG alone cannot guarantee correctness", "RAG だけで正しさを保証できない"),
        Style(15, ALERT, True),
    )
    bar_chart(
        slide,
        MARGIN,
        BODY_TOP + Inches(0.4),
        Inches(6.4),
        Inches(3.0),
        cats,
        {tr(("P(exactly ‘28 km’)", "「28 km」の確率")): [ans[k + sfx]["0.4"] for k in keys]},
        [OCEAN],
        number_format="0.0%",
        horizontal=False,
        max_value=1.0,
    )
    greedy = " / ".join(ans[k + sfx]["greedy"] for k in keys)
    text_box(
        slide,
        MARGIN,
        BODY_TOP + Inches(3.55),
        Inches(6.4),
        Inches(1.25),
        (
            f"Most likely answer, A / B / C: **{greedy}**. The extra instruction did **not consistently "
            "help** across the EN/JA probes; JA chose another number. **Checking**, not wording alone, "
            "establishes trust.",
            f"最も確率の高い答え(A / B / C):**{greedy}**。追加の指示は英語・日本語で**一貫して改善"
            "しなかった**。日本語では別の数値を選んだ。文言だけでなく、**検証**が信頼を築く。",
        ),
        Style(13, INK),
    )
    checks = [
        (
            ("1 · Inspect the evidence", "1 · 根拠を点検"),
            (
                "Open the cited passage and compare names, numbers, units and scope with the claim.",
                "引用箇所を開き、名前・数値・単位・適用範囲を主張と照合する。",
            ),
        ),
        (
            ("2 · Compute important values", "2 · 重要な値を計算"),
            (
                "Use tools for arithmetic, parsing and statistics instead of reconstructing values from memory.",
                "算術・解析・統計は記憶に頼らずツールで行う。",
            ),
        ),
        (
            ("3 · Test against an independent reference", "3 · 独立した基準でテスト"),
            (
                "Use observations, analytical solutions, invariants or held-out cases to challenge the result.",
                "観測・解析解・不変条件・留出したケースで結果を確かめる。",
            ),
        ),
        (
            ("4 · Record what was checked", "4 · 確認内容を記録"),
            (
                "Keep inputs, parameters, sources, tool output and acceptance results so the conclusion is reviewable.",
                "入力・パラメータ・出典・ツール出力・合格判定を残し、第三者が検討できるようにする。",
            ),
        ),
    ]
    x, w = MARGIN + Inches(6.75), CONTENT_W - Inches(6.75)
    _numbered_rows(slide, x, BODY_TOP, w, checks, row_h=Inches(1.15), size=12)
    notes(
        slide,
        (
            "3 min. The measured counterexample shows why a citation label or a forceful prompt is not a validation "
            "result. Close on the four-part verification loop: inspect evidence, compute with tools, test against "
            "something independent and preserve the review record.",
            "3 分。実測の反例から、引用ラベルや強い指示だけでは検証にならないことを示す。最後に 4 つの検証"
            "ループを確認する。根拠の点検、ツールによる計算、独立した基準でのテスト、検討記録の保存。",
        ),
    )


def recap_slide(deck: Deck) -> None:
    slide = content(
        deck,
        ("Recap: the essential agentic pattern", "まとめ:エージェントの基本パターン"),
        KICK_K,
    )
    deck.mark("recap")
    rows = [
        [
            ("Component", "要素"),
            ("Core responsibility", "主な責任"),
            ("What it cannot promise", "保証できないこと"),
            ("General design control", "一般的な設計の制御点"),
        ],
        [
            ("Model", "モデル"),
            ("generate text and tool proposals", "文章とツールの提案を生成"),
            ("knowledge, execution and truth", "知識・実行・正しさ"),
            ("model choice, prompt, decoding", "モデル・プロンプト・デコーディング"),
        ],
        [
            ("Context", "コンテキスト"),
            ("supply relevant state and evidence", "関連する状態と根拠を供給"),
            ("infinite memory or attention", "無限の記憶・注意"),
            ("selection, compaction, retrieval", "選択・要約・検索"),
        ],
        [
            ("Loop + harness", "ループ + ハーネス"),
            ("orchestrate tools, policy and stopping", "ツール・ポリシー・停止を制御"),
            ("a good outcome by itself", "それだけで良い結果"),
            ("schemas, permissions, budgets, logs", "スキーマ・許可・予算・ログ"),
        ],
        [
            ("Retrieval", "検索"),
            ("add source-linked evidence on demand", "出典付きの根拠を都度追加"),
            ("relevance, usage or correctness", "関連性・利用・正しさ"),
            ("index, ranking, evidence checks", "索引・順位付け・根拠の検証"),
        ],
    ]
    table(
        slide, MARGIN, BODY_TOP, CONTENT_W, rows, [1.7, 3.2, 2.7, 3.6], size=13, row_h=Inches(0.66)
    )
    text_box(
        slide,
        MARGIN,
        BODY_TOP + Inches(3.65),
        CONTENT_W,
        Inches(0.45),
        (
            "A practical agent is a **verified feedback loop**, not just a clever prompt.",
            "実用的なエージェントは、賢いプロンプトではなく**検証付きのフィードバックループ**。",
        ),
        Style(15, INK, True),
    )
    flow(
        slide,
        MARGIN,
        BODY_TOP + Inches(4.15),
        CONTENT_W,
        Inches(0.85),
        [
            (("Goal", "目標"), ("acceptance criteria", "合格基準")),
            (("Context", "コンテキスト"), ("rules + evidence", "ルールと根拠")),
            (("Model", "モデル"), ("answer or tool proposal", "回答またはツール提案")),
            (("Tools", "ツール"), ("safe action + observation", "安全な操作と観測")),
            (("Review", "検証"), ("verify, repeat or stop", "検証・反復・停止")),
        ],
        size=11,
    )
    notes(
        slide,
        (
            "2 min. Use the table to review responsibilities rather than product features. Every later lab can be "
            "read through the same five questions: what is the goal, what enters context, what did the model "
            "propose, what did tools actually do, and what independent check accepted the result?",
            "2 分。この表で製品機能ではなく責任を復習する。以降のラボも同じ 5 問で読める。目標は何か、"
            "何をコンテキストに入れたか、モデルは何を提案したか、ツールは実際に何をしたか、どの独立した"
            "確認で結果を合格としたか。",
        ),
    )


def add(deck: Deck, probe: dict, emb: dict) -> None:
    tool_call_slide(deck)
    loop_code_slide(deck)
    overflow_slide(deck)
    guardrail_slide(deck)
    slides_part1_overview.transition_slide(deck, "extend")
    skills_slide(deck)
    mcp_slide(deck)
    slides_part1_overview.transition_slide(deck, "knowledge")
    rag_intro_slide(deck, probe)
    embeddings_slide(deck, emb)
    rag_pipeline_slide(deck)
    rag_effect_slide(deck, probe)
    guarantee_slide(deck, probe)
    recap_slide(deck)
