<!-- r4-source-sha256: 59ff30fc5fa5e7fe4845331a92a2e14f21d7414167e33e592631f49679e6726a -->

# 8. MCP ツール

MCP（Model Context Protocol）ツールは、ファイルアクセス、データベースクエリ、Web 取得、コード実行などの外部アクションによって、LLM の機能を拡張します。

## 概要

| 用語 | 意味 |
|------|---------|
| **MCP Server** | バックエンドのツールプロバイダー |
| **MCP Tool** | サーバーが公開する個々のアクション |
| **MCP App** | MCP 対応ホスト内にレンダリングされるオプションの UI 拡張 |

## 登録済みおよびオプションの MCP サーバー

インストールされているサーバー名とツール名は、デプロイ環境によって異なります。
フロントエンドのデフォルトブートストラップは、選択した Hatch パッケージを
`default-<package>` として登録します。`hatch-<package>` という名前は、正準の
Hatch パスを通じてパッケージを個別に接続・登録した場合に付けられます。
どちらも、普遍的な `filesystem`／`database`／`webfetch`／`code` のセットでは
ありません。現在のインストール内容は `r4 mcp list --servers` で検出してください。

`r4-mcp` パッケージには、次の**オプション**サーバーも用意されています。
これらには設定が必要で、デプロイ環境のデフォルトではありません。

| サーバー | 機能 | 設定と制限 |
|--------|------------|--------------------------|
| `filesystem` | 設定されたローカルルート配下のファイルを読み取り | パスは `--root` 配下に限定。読み取り専用モードはオプションであり、プロジェクト S3 へのアクセスではありません |
| `database` | PostgreSQL へのクエリ | 読み取り専用モードとパラメーター化クエリ |
| `webfetch` | URL の取得 | ドメイン許可リスト |
| `code` | Python サンドボックス実行 | 設定された分離とリソース制限 |

実行時のセキュリティは登録パスに従います。マウントされたカスタムサーバー、
リモート登録されたサーバー、フロントエンドの Hatch パッケージのすべてが、
1 つの mini-RiVault コンテナー内で実行されるわけではなく、共通の包括的な
EgressGuard ルールを共有するわけでもありません。以下のマウントされた
カスタムマニフェストの要件は、そのパスに固有のものです。

## その他の AI エージェント向け UMRS MCP

`umrs-mcp` は `umrs` 配布物に含まれる、ユーザーごとのネイティブアダプターです。R4 パッケージや別の MCP SDK ランタイムは必要ありません。外部 MCP ホストを設定するときは、そのホストの最新の手順に従ってローカル stdio MCP サーバーとして起動してください。サポートする MCP 機能と設定方法はホストとバージョンによって異なり、すべてのホストとの互換性を保証するものではありません。

### ソースチェックアウトから接続する

プラットフォームのソースチェックアウト（`umrs/` を含むディレクトリ）で、次のように設定します。

```bash
cd umrs
uv pip install -e protocol/ -e "src[client]"
umrs login <per-user-JWT>
umrs-mcp
```

選択した UMRS プロファイルが、個々のユーザーの URL とトークンを保持します。代わりに `UMRS_GATEWAY_URL` と `UMRS_API_KEY` または `UMRS_JWT` を明示的に設定することもできます。トークンをコマンド引数やチェックインするホスト設定ファイルに入れないでください。各 stdio プロセスは 1 人のユーザーと 1 つのゲートウェイ／サイトだけに対応させてください。サイトごとに別々のプロセスを起動し、サイト間のフェイルオーバーは行いません。ゲートウェイ URL は、ループバック環境を除いて HTTPS が必要です。

### 安全な既定値と明示的な昇格

既定の safe プロファイルでは、次の検出・読み取り操作を使用できます。

| 領域 | 操作 |
|------|------------|
| プロジェクトブリーフ | `agent_brief` |
| モデルとエンドポイント | `model_list`、`model_get`、`endpoint_list`、`endpoint_status` |
| ワークフロー | `workflow_list`、`workflow_describe`、`workflow_status`、`workflow_executions`、`workflow_results` |
| 永続ジョブ | `job_list`、`job_status`、`job_receipt`、`job_events` |
| 検索 | `rag_list_documents`、`rag_query` |
| 計画 | `workflow_plan`、`job_plan` — 書き込みを伴わない操作。読み取り可能なプランは、実行の開始や実行許可を意味しません |

昇格操作には、オペレーターによる明示的な opt-in が必要です。`--allow-elevated` を指定して起動するか `UMRS_MCP_MAX_RISK=elevated` を設定すると、ワークフローの実行／キャンセル、ジョブのキャンセル／再試行、エンドポイントの起動／停止、およびその他の既存の昇格操作を使用できます。ユーザーは、対象となる変更を個別に要求する必要があります。昇格はローカルでのツール公開設定であり、認可ではありません。Gateway と UMRS のポリシーが引き続き権威です。既定では安全なツール 33 件、昇格時には 44 件を公開します。`rag_upload` の multipart upload は昇格時にも公開しません。`workflow_upload` は別の ZIP 専用アダプターで、`UMRS_MCP_UPLOAD_ROOTS` 配下に限定されます。

### 保存済み汎用プランの人間専用 CLI

`workflow_commit` と `job_commit` は MCP ツールではありません。以下のコマンドが受け付けるのは `workflow_plan` の結果だけです。スクリプトジョブは、人間が [`r4 job plan` と `r4 job commit`](09-workflows-jobs.md#plan-a-job-script-before-it-runs) で開始します。汎用の plan/commit を使用できる通常のプランでは、`structuredContent` オブジェクト（`workflow_plan` の結果）を、そのまま `PLAN_FILE` に保存します。`ok`／`http_status`／`platform_error_code`／`request_id`／`result` の完全なエンベロープが必要であり、MCP `CallToolResult` ラッパー全体や `result` だけではありません。次に、人間のオペレーターが同じソースチェックアウトで `umrs-mcp workflow commit PLAN_FILE` を実行します。

```bash
umrs-mcp workflow commit PLAN_FILE
```

stdin と stderr はどちらも対話的な TTY である必要があります。オペレーターは完全な signed オブジェクト、digest、plan id、有効期限、エンベロープの request id、未検証の intent/grant メタデータ、全ステップを確認し、`COMMIT <full-digest>` を正確に入力します。`--yes` による回避策はありません。エージェントは、このコマンドの実行、プロンプトへの応答、または `require_plan` のプランだけでの実行を行ってはいけません。

TTY 確認はローカルのプロセス境界にすぎず、**人間の認証やサーバー記録済みの承認ではありません**。`require_plan` と `auto: false` は独立した人間の証明を構成しません。汎用コマンドは、明示的な `requires_intent: false` がないプラン、または null でない `grant_id` を含むプランを拒否します。自分自身のアカウントに基づく intent の実行と grant に基づくすべての委任は、別の信頼された [ADR-112](../adr/112-user-hpc-accounts-gated-delegation.md) フローに限定されます。UMRS のサーバー側の検証と admission のチェックが権威です。

### スキル、制限、R4 との違い

テキストだけの Agent Skills を一覧表示し、エクスポートできます。

```bash
umrs-mcp skills list
umrs-mcp skills export /explicit/destination/skills
```

配布物には `platform`、`workflows`、`knowledge`、`compute` が含まれます。エクスポートは既存のスキルディレクトリを上書きせず、エージェントの設定を自動的には変更しません。制限付きの `workflow_upload` アダプターを除き、汎用のファイル／ナレッジ／RAG アップロード、モデルまたはイメージのステージング、raw ジョブ投入、ホスト型 MCP リスナー、エージェント再開／完了サービス、ホスト型の第三者スキル公開は提供しません。

R4 独自の `r4-mcp platform` は別のアダプターです。R4 固有の残存ツール（エンドポイントのライフサイクル、`workflow_upload`、`workflow_wait`、`workflow_trigger`、`model_get`、`platform_guide`、`platform_health`、外部データソース用の `source_tree` と `source_import`）と、既存の workflow policy、設定、トランスポート、結果の挙動を保持します。共通の `umrs_protocol` manifest/schema/path builder を使用しても、両アダプターの役割や安全動作が同一になるわけではありません。

正確なプランエンベロープと失敗時の意味は[ネイティブクライアントガイド](../../umrs/doc/agent_mcp.md)、設計上の境界は [ADR-124](../adr/124-umrs-external-agent-client.md) を参照してください。

## MCP コマンド

```bash
# List registered MCP servers
r4 mcp list --servers

# List all available tools
r4 mcp list --tools

# List tools from a specific server
r4 mcp list --tools --server filesystem

# Check server health
r4 mcp health <server-id>

# Get server details
r4 mcp info <server-id>
```

## カスタム MCP サーバーの登録

### リモート登録

`r4 mcp register` の実行中、登録側のクライアントは `discover_tools()` を呼び出して
`GET <url>/tools` をリクエストし、検出した定義を登録内容に含めます。その後 UMRS は、
JSON-RPC の `POST <url>/tools/call` でツールを呼び出します。したがってこの URL は、
登録側のクライアントと UMRS の両方から到達可能でなければなりません。一般的な
streamable-HTTP の `/mcp` エンドポイントは、この契約ではありません。標準的な
リモート MCP サーバーは R4/Hatch リモートプロキシでブリッジするか、サポートされる
マウント／Hatch ランタイムを通じて提供してください。

```bash
# Run the proxy somewhere both your client and UMRS can reach:
r4-mcp remote-proxy \
  --name context7 \
  --url https://mcp.context7.com/mcp \
  --port 50800

# Register the path-prefixed proxy URL, not the upstream /mcp URL:
r4 mcp register context7 \
  --url http://<proxy-host>:50800/context7 \
  --description "Up-to-date library documentation (bridged)"
```

`localhost` が使えるのは、登録側のクライアントと UMRS の両方がそのアドレスで
プロキシへ到達できる場合（例えば、3 つすべてが同じホスト上で動作している場合）
だけです。それ以外の場合は、両方から到達できるアドレスを使用してください。
このブリッジは、標準 MCP をアップストリームとの間で相互変換しながら、各
アップストリームの `GET /<name>/tools` と `POST /<name>/tools/call` の動作を公開します。

### マウントベースの登録

エンドポイントをプロビジョニングする際に、カスタム MCP サーバーをマウントします。

```bash
r4 endpoint up --model my-qwen \
  --mount-mcp /home/user/my-mcp-server:/mcp-servers/my-mcp
```

マウントされたサーバーには、`config.json` マニフェストが含まれている必要があります。

```json
{
  "name": "my-custom-mcp",
  "version": "1.0.0",
  "entry_point": "python server.py",
  "capabilities": {
    "tools": ["search_database", "fetch_api"],
    "tool_capabilities": {
      "search_database": ["STANDARD_USER"],
      "fetch_api": ["WRITE_REMOTE"]
    },
    "egress": {
      "domains": ["api.example.com"],
      "protocols": ["https"]
    }
  },
  "sandbox": {
    "network": "egress_guard",
    "filesystem": "read_only",
    "max_memory_mb": 512,
    "max_runtime_sec": 30
  }
}
```

### 登録解除

```bash
r4 mcp unregister <server-id>
```

## Hatchling MCP パッケージ

R4 は [Hatchling](https://github.com/CrackingShells/Hatchling) と統合され、MCP サーバーの開発と共有を効率化します。

### 新しい MCP パッケージの作成

```bash
r4 mcp hatch create my-tool --description "My custom tool"
```

これにより、`@hatch_mcp.tool()` デコレーターパターンを使用する新しい MCP パッケージの雛形が生成されます。

### レジストリからのインストール

```bash
r4 mcp hatch install chem-tools --from registry
```

### パッケージの共有

```bash
# Share within your project via UMRS storage
r4 mcp hatch share my-tool --project team-alpha
```

### 検索、一覧表示、接続、切断

```bash
r4 mcp hatch search chemistry   # Search available packages
r4 mcp hatch registry list      # Inspect configured registries
r4 mcp hatch list
r4 mcp hatch connect my-tool
r4 mcp hatch disconnect my-tool
r4 mcp hatch uninstall my-tool
```

## セキュリティモデル

### 機能宣言

マウントされたカスタム MCP サーバーのマニフェストは、機能を宣言する必要があります。

- `tools`：提供するツール名のリスト
- `tool_capabilities`：ツールごとに必要な権限フラグ
- `egress.domains`：許可リストに登録された外部ドメイン
- `sandbox.network`：必須値は `egress_guard`
- `sandbox.filesystem`：必須値は `read_only`

### 制限

- エントリーポイントでシェル（`sh`、`bash` など）を呼び出してはいけません
- エントリーポイントのスクリプトパスは、マウントされたディレクトリ内になければなりません
- メモリ制限または実行時間制限が 0 または負の値の場合は拒否されます
- 必須項目 `capabilities` の不足や `tools` リストの空指定は、読み込み時の失敗になります

## Python SDK

```python
from r4 import Client

client = Client()

# List servers
servers = client.mcp.list_servers()

# List tools
tools = client.mcp.list_tools()

# Invoke a registered tool by its unqualified name; arguments are keywords
result = client.mcp.invoke("read_file", path="/data/results.json")

# Direct invocation above is supported. The current chat_with_tools() helper is
# incomplete: it forwards an unsupported tools argument to Client.chat() and
# expects a dictionary response. Use R4 console/companion chat for agent-tool
# selection, with exact unqualified tool names such as query and read_file.
```

## 次のステップ

- [第 9 章 — ワークフローとジョブ](09-workflows-jobs.md)
- [第 12 章 — Ask：エージェント、検索、Teamup](12-ask.md)
