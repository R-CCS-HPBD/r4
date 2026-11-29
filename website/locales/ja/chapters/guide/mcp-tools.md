<!-- r4-source-sha256: 0995ec18a3f2d6bdeb74f7368670ae9d25ab58e3dff912b1b857a2ffde68d91a -->

# 8. MCP ツール

MCP（Model Context Protocol）ツールは、ファイルアクセス、データベースクエリ、Web 取得、コード実行などの外部アクションによって、LLM の機能を拡張します。

## 概要

| 用語 | 意味 |
|------|---------|
| **MCP Server** | バックエンドのツールプロバイダー |
| **MCP Tool** | サーバーが公開する個々のアクション |
| **MCP App** | MCP 対応ホスト内にレンダリングされるオプションの UI 拡張 |

## プラットフォーム管理の MCP サーバー

プラットフォーム内で実行される選定済みツールは次のとおりです。

| ツール | 機能 | セキュリティ |
|------|------------|----------|
| `filesystem` | プロジェクト S3 バケット内のファイルを読み取り | プロジェクトスコープ、読み取り専用 |
| `database` | PostgreSQL へのクエリ（読み取り専用） | パラメーター化クエリ |
| `webfetch` | URL の取得 | ドメイン許可リストを強制 |
| `code` | Python サンドボックス実行 | 分離、ネットワークなし、リソース制限 |

> MCP サーバーは Mini-RiVault コンテナー内で実行されます。すべての外部アクセスは EgressGuard を経由します。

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

```bash
r4 mcp register my-tool \
  --url https://my-lab-vm:8080/mcp \
  --description "Lab internal data tool"
```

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

カスタム MCP サーバーは、機能を宣言する必要があります。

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

# Invoke a tool
result = client.mcp.invoke("filesystem", "read_file", {"path": "/data/results.json"})

# Chat with MCP tools available
response = client.mcp.chat_with_tools(
    "Search the database for protein structures",
    tools=["database.query", "filesystem.read_file"],
)
```

## 次のステップ

- [第 9 章 — ワークフローとジョブ](09-workflows-jobs.md)
- [第 12 章 — Ask：エージェント、検索、Teamup](12-ask.md)
