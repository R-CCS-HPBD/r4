<!-- r4-source-sha256: 31af0b003ddb2612edae7af502914cd60f5a9f014650f9de4f6da055134c01c3 -->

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
1 つの Mini-RiVault コンテナー内で実行されるわけではなく、共通の包括的な
EgressGuard ルールを共有するわけでもありません。以下のマウントされた
カスタムマニフェストの要件は、そのパスに固有のものです。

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
