<!-- r4-source-sha256: 71a1b7761e908fea917e679e3b8ee1bd319ed3c28e5b588b256d70ed2173bd9e -->

# 4. チャットと Companion

R4 は、シンプルなワンショットコマンドから高機能な対話型 TUI まで、会話型 AI のための複数のインターフェースを提供します。

## ワンショットチャット

```bash
# Simple question
r4 chat "What is quantum computing?"

# With streaming output
r4 chat "Count from 1 to 10." --stream

# Specify model
r4 chat "Explain vLLM" --model Qwen/Qwen2.5-7B-Instruct

# With system prompt
r4 chat "Summarize this code" --system "You are a code reviewer"

# Control generation
r4 chat "Write a haiku" --temperature 0.9 --max-tokens 100
```

## 対話型 Console v3

Companion の主要な対話型インターフェースは Console v3 であり、ツール使用とセッション管理を備えています。以前の JavaScript（Ink）TUI は削除されました。

### 起動

```bash
r4 tui install   # once per machine or client update
r4 console

# Equivalent companion entry point
r4 companion
```

インストールされた Console v3 バイナリには Node.js は不要です。Console v3 を利用できない場合、R4 はよりシンプルな Rich REPL にフォールバックできます（`--legacy-tui` を指定すると、このフォールバックが強制されます）。

Console v3 内で `/help` と入力するとコマンドを確認できます。モデルの選択には `/models`、対話モードの変更には `/mode`、ツール承認の調整には `/trust`、終了には `/quit`（または Ctrl+Q を 2 回）を使用します。単なる `exit` はプロンプトとして扱われ、終了コマンドではありません。

### ワンショットモード

```bash
# Run a single prompt and exit without opening the console
r4 -p "Summarize this project"
```

Console v3 の起動パスでは、ルートの `--mode`、`--allow-all-tools`/`--yolo`、`--fs-root`、`--secure`、対話型 `--model` フラグは消費されません。これらの事項はセッション内で設定してください。ヘッドレスランチャーでも、ツール、ファイルシステム、セキュリティのフラグは消費されません。
同様に Console v3 では、`--resume` と `--skill` を `r4 chat --companion`
または `r4 companion` 経由で指定しても破棄されます。セッションの再開と
スキルの有効化は、コンソール内で行ってください。これら 2 つのフラグは、
`--legacy-tui` で明示的に Rich REPL フォールバックを選択した場合にのみ有効です。

### 対話モード

| モード | 説明 | ユースケース |
|------|-------------|----------|
| `chat` | 会話形式の質疑応答 | 一般的な質問、調査 |
| `plan` | 計画立案と推論 | 複雑な複数ステップのタスク |
| `autopilot` | ツール呼び出しの自動実行 | 自動化ワークフロー |

セッション中に `/mode chat`、`/mode plan`、`/mode autopilot` を使用するか、下書きが空の状態で Shift+Tab を押すと、モードを切り替えられます。

### スラッシュコマンド

Companion TUI 内で `/` と入力すると、利用可能なコマンドが表示されます。

| コマンド | エイリアス | 説明 |
|---------|---------|-------------|
| `/help` | `/h`, `/?` | すべてのスラッシュコマンドを表示 |
| `/dashboard` | `/status`, `/refresh` | バックエンドの概要：エンドポイント、ジョブ、MCP、モデル |
| `/endpoint list` | | アクティブなエンドポイントを一覧表示 |
| `/endpoint up` | `/up` | エンドポイントをプロビジョニングまたは再利用 |
| `/endpoint down` | `/down` | エンドポイントを停止 |
| `/mcp list` | | 登録済み MCP サーバーを一覧表示 |
| `/mcp tools` | | 利用可能なすべての MCP ツールを一覧表示 |
| `/rag query` | | インデックス化されたドキュメントを検索 |
| `/rag upload` | | RAG 用にドキュメントをアップロード |
| `/job list` | | 永続ジョブを一覧表示 |
| `/workflow list` | | 登録済みワークフローを一覧表示 |
| `/mode <mode>` | | 対話モードを切り替え |
| `/models` | `/model` | アクティブなモデルを表示または切り替え |
| `/skills` | `/skill` | スキルバンドルを管理 |
| `/usage` | | このセッションのトークン使用量とコスト |
| `/sessions` | `/resume` | セッション管理 |
| `/memory` | `/mem` | 保存済みメモリ：一覧表示、追加、忘却、昇格、オフ／オン |
| `/health` | | 接続状態を確認 |
| `/quit` | `/exit`, `/q` | セッションを保存して終了 |

このほかにも、共有レジストリには研究（`/research`、`/project`、
`/knowledge`）、ガバナンス（`/governance`、`/audit`、`/traces`）、エージェント
（`/agent`、`/team`、`/search`）、ユーティリティコマンドなど、多数のコマンドがあります。
完全な表については、[15. TUI リファレンス](15-tui-reference.md)を参照してください。

### Console の操作

| 操作 | 目的 |
|---------|---------|
| `-p / --prompt TEXT`（ルート CLI） | ワンショットプロンプトを実行して終了。Console v3 は開きません |
| `/models` | アクティブなモデルを表示または切り替え |
| `/effort` | このセッションでのモデルの推論エフォートを表示または設定 |
| `/mode <mode>` | 選択：`chat`、`plan`、または `autopilot` |
| `/trust` | autopilot と、その監査対象となる承認動作を選択 |
| `/tools` | このセッションで利用可能なツールを確認 |
| `/sandbox` | ローカルツールサンドボックスを確認または変更 |

Console v3 でのツールの可用性と承認は、依然としてプロジェクトポリシー、サンドボックスの制限、サーバー側のゲートに従います。使用されていないルートフラグからアクセス権を推測しないでください。

## セッション管理

セッションは会話履歴をローカルに保持します。

```bash
# List sessions
r4 session list

# Resume a session: start Console v3, then enter this command inside it
r4 console
/sessions resume <session-id>

# Show session details
r4 session show <session-id>

# Delete session
r4 session delete <session-id>
```

### Companion セッション

```bash
r4 companion sessions                 # List companion sessions
r4 companion export <session-id>      # Export a session transcript
r4 session show <session-id>          # Show companion session details

# Inside Console v3:
/sessions resume <session-id>
```

Rich REPL フォールバックに限り、`r4 companion --legacy-tui --resume
<session-id>` で起動時にセッションを再開できます。Console v3 では、代わりに
`/sessions resume` を使用します。

## 保存済みメモリ

*2026-11-07 に追加。* エージェントはセッションをまたいで、ユーザーに関する短い非公開メモを保持します。
その内容は、あなたが誰であるか、どのような作業方法を好むか、あなたが行った修正、
現在のプロジェクトに関する作業メモです。各メモは自分のマシン上の小さな 1 つのファイルであり、
サーバー上には保存されません。

- **user** ノートはすべてのプロジェクトに適用されます（`~/.config/r4/memory/user/`）。
- **project** ノートは現在のプロジェクトに適用されます
  （`~/.config/r4/memory/projects/<gateway>--<project>/`。プロジェクト外では、
  リポジトリごとに 1 つのフォルダーとなり、そのワークツリー間で共有されます）。

各ターンでエージェントは、ノートの 1 行インデックス（最大約 6,000
文字）を参照し、必要な場合にのみノート全文を読み込みます。ノートは
古くなっている可能性があるものとして扱われます。

```text
/memory                       list your notes and the lesson count
/memory add <text>            save a project note (--user for all projects,
                              --expires YYYY-MM-DD to let it lapse)
/memory show <name>           one note in full
/memory forget <name>         delete it
/memory lessons               rules the agent took from your corrections;
                              /memory lessons forget <n>, /memory lessons clear
/memory off                   this session neither reads nor saves memory;
                              /memory on turns it back on
/memory path                  where the files are
```

エージェントもノートを保存できます（`memory_write`）。chat モードと plan モードでは、
保存前に確認を求めます。autopilot では、セッションが信頼できないコンテンツ
（Web ページ、ドキュメント、検索結果、MCP 出力）を読み込むとすぐに確認を求めるため、
ページ内に仕込まれたテキストが後のセッションのために自分自身を保存することはできません。
パスワードやトークンに見えるものは一切保存しません。

**メモリはチームのルールや科学のためのものではありません。** リポジトリの全員が
従うべきルールは `R4.md` に記載し（git でレビュー）、ドメインの知見、データ、
結果はプロジェクトのナレッジに保存してください。`/memory promote <name> briefing`
は、レビューとコミットを行えるようノートを `R4.md` に追記します。`/memory promote <name>
knowledge <graph>` はナレッジ提案を提出しますが、何も変更されず、
レビュアーが `r4 knowledge review approve <proposal>` を実行して初めて反映されます。

同じコマンドはシェルでも動作します。`r4 memory list`、`r4 memory add …`（
[13. CLI リファレンス](13-cli-reference.md#memory-r4-memory)を参照）。旧バージョンの
保存ファイル `~/.config/r4/companion/memory.json` にあるノートは、
user ノートへ一度だけコピーされます。

## スキル

スキルは、Companion の動作をカスタマイズするバンドルされた機能です。

```bash
r4 skill list                 # List available skills
r4 skill search "chemistry"   # Search the registry
r4 skill install md-analyzer  # Install a skill
r4 skill info md-analyzer     # Show skill details
r4 skill update               # Update installed skills from sources
r4 skill scan ./my-skill      # Security-scan a skill directory
r4 skill github install org/repo  # Install from any GitHub repository
```

チャットの前に、Console v3 内でスキルを有効化します。

```text
/skills on chemistry
```

## Python SDK

```python
from r4 import Client

client = Client()

# Simple chat
response = client.chat("Hello!")
print(response.content)

# Streaming
for chunk in client.chat("Tell a story", stream=True):
    print(chunk, end="", flush=True)

# With options
response = client.chat(
    "Explain vLLM",
    model="Qwen/Qwen2.5-7B-Instruct",
    temperature=0.7,
    max_tokens=500,
    system="You are a systems expert",
)

# Multi-turn with message dictionaries
response = client.chat(
    messages=[
        {"role": "system", "content": "You are helpful."},
        {"role": "user", "content": "What is R4?"},
    ]
)
print(response.content)
```

## 次のステップ

- [第 5 章 — プロジェクトとモデル](05-projects-models.md)
- [第 7 章 — RAG](07-rag.md)
- [第 15 章 — TUI リファレンス](15-tui-reference.md)：詳細な TUI ドキュメント
