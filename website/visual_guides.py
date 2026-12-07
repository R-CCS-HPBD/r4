"""Small bilingual orientation maps added to selected manual chapters."""

from __future__ import annotations


def step(owner: str, kicker: str, title: str, detail: str, href: str = "") -> str:
    content = (
        f'<span class="doc-step-flow__owner">{kicker}</span>'
        f"<strong>{title}</strong><span>{detail}</span>"
    )
    if href:
        content = f'<a href="{href}">{content}</a>'
    return f'<li data-owner="{owner}">{content}</li>'


def guide(label: str, lede: str, steps: list[str], note: str = "") -> str:
    note_html = f'<p class="visual-guide__note">{note}</p>' if note else ""
    return (
        f'<section class="visual-guide" aria-label="{label}">'
        f'<p class="visual-guide__lede"><strong>{lede}</strong></p>'
        f'<ol class="doc-step-flow" aria-label="{label}">{"".join(steps)}</ol>'
        f"{note_html}</section>"
    )


VISUAL_GUIDES = {
    "start/introduction.html": {
        "en": guide(
            "R4 + UMRS in one view",
            "Work in R4. Run through UMRS. Reuse what your group learns.",
            [
                step("You", "You bring", "Your science", "Materials · tools · compute · goals"),
                step(
                    "R4",
                    "R4 · your workspace",
                    "Ask and supervise",
                    "Chat · agents · workflows · review",
                ),
                step(
                    "UMRS",
                    "UMRS · infrastructure",
                    "Run the heavy work",
                    "Models · jobs · storage on your infrastructure",
                ),
                step(
                    "Catalog",
                    "Scientific Catalog",
                    "Reuse the learning",
                    "Sources · knowledge graph · skills · provenance",
                ),
            ],
        ),
        "ja": guide(
            "R4 + UMRS の全体像",
            "R4 で作業し、UMRS で実行し、研究グループの学びを再利用します。",
            [
                step(
                    "You",
                    "あなたが用意するもの",
                    "研究に必要なもの",
                    "資料 · ツール · 計算資源 · 目標",
                ),
                step(
                    "R4",
                    "R4 · 作業環境",
                    "質問し、監督する",
                    "チャット · エージェント · ワークフロー · レビュー",
                ),
                step(
                    "UMRS",
                    "UMRS · 基盤",
                    "負荷の高い処理を実行",
                    "モデル · ジョブ · ストレージを所属機関内で管理",
                ),
                step(
                    "Catalog",
                    "Scientific Catalog",
                    "学びを再利用",
                    "ソース · 知識グラフ · スキル · 系譜",
                ),
            ],
        ),
    },
    "start/quickstart.html": {
        "en": guide(
            "Quickstart at a glance",
            "Four steps to your first chat.",
            [
                step(
                    "R4",
                    "Install",
                    "Get the R4 client",
                    "One installer for CLI, SDK and console",
                    "#step-1-install-the-client",
                ),
                step(
                    "R4",
                    "Authenticate",
                    "Connect with your token",
                    "Usually <code>r4 login --api-key TOKEN</code>",
                    "#step-2-authenticate",
                ),
                step(
                    "R4",
                    "Verify",
                    "Check the connection",
                    "Run health and model checks before continuing",
                    "#step-3-verify",
                ),
                step(
                    "R4",
                    "Use",
                    "Chat or build knowledge",
                    "Start with one question; add a project when ready",
                    "#step-4-use-the-platform",
                ),
            ],
        ),
        "ja": guide(
            "クイックスタートの全体像",
            "最初のチャットまでの 4 ステップです。",
            [
                step(
                    "R4",
                    "インストール",
                    "R4 クライアントを導入",
                    "CLI、SDK、コンソールを 1 つのインストーラーで導入",
                    "#step-1-install-the-client",
                ),
                step(
                    "R4",
                    "認証",
                    "トークンで接続",
                    "通常は <code>r4 login --api-key TOKEN</code>",
                    "#step-2-authenticate",
                ),
                step(
                    "R4",
                    "確認",
                    "接続をチェック",
                    "続行する前にヘルスチェックとモデルを確認",
                    "#step-3-verify",
                ),
                step(
                    "R4",
                    "利用",
                    "チャットまたは知識の構築",
                    "まず 1 つの質問から始め、必要に応じてプロジェクトを追加",
                    "#step-4-use-the-platform",
                ),
            ],
        ),
    },
    "guide/workflows-jobs.html": {
        "en": guide(
            "Workflow ownership and execution path",
            "Author in R4. Execute through UMRS. Inspect the run in R4.",
            [
                step(
                    "R4",
                    "R4 · define",
                    "Describe the steps",
                    "Entry points, dependencies, inputs and resources",
                ),
                step(
                    "R4",
                    "R4 · submit",
                    "Lint and upload",
                    "Catch definition errors before creating a durable run",
                ),
                step(
                    "UMRS",
                    "UMRS · execute",
                    "Schedule and track",
                    "Sandboxed work, retries and recorded attempts",
                ),
                step(
                    "R4",
                    "R4 · inspect",
                    "Review the outcome",
                    "Status, logs and outputs remain available after disconnect",
                ),
            ],
            "<strong>Workflow versus job:</strong> a workflow is the reusable definition; a durable job tracks each run's attempts and outputs.",
        ),
        "ja": guide(
            "ワークフローの責任分界と実行経路",
            "R4 で定義し、UMRS で実行し、R4 で結果を確認します。",
            [
                step(
                    "R4",
                    "R4 · 定義",
                    "ステップを記述",
                    "エントリーポイント · 依存関係 · 入力 · リソース",
                ),
                step(
                    "R4", "R4 · 登録", "Lint とアップロード", "永続ジョブを作る前に定義の誤りを検出"
                ),
                step(
                    "UMRS",
                    "UMRS · 実行",
                    "スケジュールと追跡",
                    "サンドボックス実行 · リトライ · 試行の記録",
                ),
                step("R4", "R4 · 確認", "結果をレビュー", "切断後も状態 · ログ · 出力を確認"),
            ],
            "<strong>ワークフローとジョブの違い:</strong> ワークフローは再利用可能な定義で、永続ジョブは各実行の試行と出力を追跡します。",
        ),
    },
}


def add_visual_guide(url: str, document: str, language: str) -> str:
    chapter = VISUAL_GUIDES.get(url)
    if not chapter:
        return document
    prefix = "ja-" if language == "ja" else ""
    markup = chapter[language].replace('href="#', f'href="#{prefix}')
    return document.replace("</h1>", f"</h1>{markup}", 1)
