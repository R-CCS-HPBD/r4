<!-- r4-source-sha256: 0d384b98aa301d808953ee7f90e1e98abf86573a8437d8a51d06b57a44711571 -->

# 12. エージェント、検索、チーム

シンプルなチャットを超えた高度な AI インターフェースです。エージェント型ワークフロー
ビルダー、複数ステップの検索、マルチエージェントコラボレーションが含まれます。これらは現在、
**トップレベルコマンド**です（以前の `r4 ask` 統括コマンドは削除されました）。

> **移行に関する注意：** `r4 ask agent`、`r4 ask search`、`r4 ask teamup`、および
> `r4 ask companion` は利用できなくなりました。代わりにそれぞれ `r4 agent`、`r4 search`、
> `r4 team`、`r4`（引数なし）を使用してください。

## エージェント（`r4 agent`）

エージェント型ワークフロービルダーを使用すると、科学者が自然言語で目標を記述すると、
実行可能なワークフローが自動的に構築されます。

### エージェントチャット

タスクの計画を案内する対話型エージェントです。

```bash
r4 agent chat
> I want to analyze protein structure data from PDB files
```

### エージェントの実行

**自然言語による目的**からワークフローを計画して実行します。

```bash
r4 agent run "triage the failing workflow"
r4 agent create "daily sync of the lab S3 bucket"   # build without running
```

### エージェントセッション、ツール、監査

```bash
r4 agent sessions
r4 agent tools [--search rag]
r4 agent scan --file ./notes.md      # Scan content for sensitive data
r4 agent audit                # Your egress audit trail
```

> `r4 agent` は従来の SciWorkflow Agent です。新しいエージェント型の作業と
> `r4 acp` エディターブリッジは、代わりに Research Companion 経由で実行されます。

### 機能

- **自然言語インターフェース** — 目標を記述すると、エージェントがワークフローを構築
- **MCP ツールの検出** — エージェントが適切なツールを自動的に見つけて使用
- **egress の監視** — すべての外部へのデータリクエストにユーザーの承認が必要
- **ワークフローの永続化** — ワークフローの保存、共有、再生

## 検索（`r4 search`）

コードとドキュメントを対象とした、複数ステップの推論検索です。

```bash
# Basic search
r4 search "find endpoint provisioning code"

# Control scope
r4 search "RAG implementation" --scope code_only

# Control depth
r4 search "authentication flow" --depth deep

# Limit steps
r4 search "error handling patterns" --max-steps 5
```

### 検索スコープ

| スコープ | 説明 |
|-------|-------------|
| `code_only` | コードファイルのみを検索 |
| `rag_only` | RAG ドキュメントのみを検索 |
| `web_only` | Web のみを検索 |
| `lab_only` | ラボのデータと RAG のみ（Web なし） |
| `all` | ラボ、Web、コード（デフォルト） |

追加のフラグ：`--project/-p`（RAG のプロジェクト）、`--max-sources N`、
`--no-citations`、`--no-web|--no-rag|--no-code`、`--stream`、`--json`、
`--source NAME`（LLM ステップのエンドポイントソース）。

### 検索の深さ

| 深さ | 説明 |
|-------|-------------|
| `shallow` | 高速なシングルパス検索 |
| `moderate` | コンテキスト展開を伴うマルチパス（デフォルト） |
| `deep` | 深い複数ステップの推論 |

### Web とコードのプロバイダー

Web 検索とコード検索は、ゲートウェイを通じて登録済み MCP ツールを解決します。認識される
ツール名は、`web_search`、`brave_search`、`code_search`、`grep_repo` です。
機能が不足している場合は、結果なしを暗黙に返すのではなく、明示的に報告されます。
プログラムによるコード検索で制限付きのローカル正規表現フォールバックを使用できるのは、
パスが明示的に指定された場合だけです。

## チーム（`r4 team`）

複雑なタスクのためのマルチエージェントコラボレーションです。

### チームの作成

```bash
r4 team create "code-review" \
  --code ./src/ \
  --goal "Review code quality and suggest improvements"
```

### 一覧表示、実行、制御

```bash
r4 team list
r4 team run <session-id> --iterations 5
r4 team status <session-id>
r4 team pause <session-id>
r4 team resume <session-id>
r4 team cancel <session-id>
r4 team logs <session-id>
r4 team report <session-id>
```

### エンジンとハードウェア

```bash
r4 team engines               # List installed team engines
r4 team hardware              # List hardware profiles
r4 team launch code-review --spec spec.yaml   # Spec-driven run; supersedes create+run
```

## 概要

```
r4 agent              # Legacy agentic workflow builder
├── chat              # Interactive agent chat
├── run OBJECTIVE     # Plan+run workflow from natural language
├── create            # Create workflow from description
├── sessions          # List agent sessions
├── tools             # List available tools
├── scan              # Scan content for sensitive data
└── audit             # Egress audit trail

r4 search QUERY       # Multi-step reasoning search

r4 team               # Multi-agent collaboration
├── create / launch   # Create session / spec-driven launch
├── list / status     # List / inspect sessions
├── run               # Execute iterations
├── pause / resume / cancel
├── logs / report
├── crews             # Crews: hpc (a session) or the plan template each runs
└── engines / hardware
```

## チャットによるデモの準備

Companion（ターミナルの `r4` または Webview のチャット）は、プラットフォームに設定された
デモを自然言語で準備できます。

> 「サンプルデモを準備して」／「デモパイプラインをセットアップして」

エージェントは `demo_plan`（解決済みパスを含むチェックリスト）を実行し、
ソース／プロジェクトと実データ／合成データのどちらを使用するかを `ask_user` で確認してから、
`demo_prepare` のステップ — `upload_bundle` → `stage` → `trigger` — を実行し、
最後に `workflow_status`／`workflow_results` でフォローアップします。

デモは、`R4_DEMO_SPECS` で指定された demo-spec JSON ファイルによって設定されます。
デモアセットがリポジトリのチェックアウト外にある場合の環境変数：
`UMRS_PRIVATE_DEMOS`、`R4_DEMO_REPO_ROOT`、およびデモごとの
`<NAME>_BUNDLE_DIR`／`<NAME>_VIDEO_DIR`（デモ名を大文字にし、
英数字以外を `_` に置き換えたもの）。

## プロジェクトステータスの概要

Companion に「プロジェクトステータスを表示して」と依頼するか（ツール `project_status`）、
Console で `/overview <project-id>` を入力すると、プラットフォームの読み取り専用
スナップショットを 1 つ取得できます。内容は、プラットフォームの健全性、
エンドポイント、モデルレジストリ、登録済みワークフローと実行中のジョブ、
MCP サーバーとツール数、ナレッジグラフ、研究ループ／セッション、RAG ドキュメント、
科学カタログです。一部の機能を利用できない場合でも、各セクションは独立して
縮退動作します。引数なしの `/overview` は、代わりに小さな **Context** ペインを開きます。
`/dashboard` または `/status` は、引き続きバックエンドダッシュボードのコマンドです。

## 次のステップ

- [第 13 章 — CLI リファレンス](13-cli-reference.md)
- [第 8 章 — MCP ツール](08-mcp.md)
