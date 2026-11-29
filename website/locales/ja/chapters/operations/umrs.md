<!-- r4-source-sha256: 4fa5708db516342c4e0eb07694119a5ec56ec25e15620167f9b339b002aca265 -->

# 21. UMRS 運用

UMRS（Unified Model Runtime Service）は、データプレーンおよびオーケストレーションバックエンドです。本章では、オペレーター向けの管理タスクについて説明します。

## UMRS クライアント

CLI の `umrs` は、直接的な診断および運用機能を提供します。

```bash
umrs --help
```

### 接続性

```bash
# Check server readiness
umrs ping --url <umrs-url>

# Server status
umrs status all
```

### ファイル操作

```bash
umrs data upload <file> --url <umrs-url>
umrs data dir-upload <dir> --url <umrs-url>
umrs data download --url <umrs-url>
umrs bucket list --url <umrs-url>
```

### モデルレジストリー

```bash
umrs model list --url <umrs-url>
umrs model register <name> --path <path> --url <umrs-url>
umrs model download <name> --url <umrs-url>
```

### ジョブ操作

```bash
umrs job submit <type> --url <umrs-url>
umrs job status <job-id> --url <umrs-url>
umrs job list --url <umrs-url>
umrs job cancel <job-id> --url <umrs-url>
```

### ワークフロー操作

```bash
umrs upload-workflow <file> --url <umrs-url>
umrs run-workflow <name> --url <umrs-url>
umrs workflow list --url <umrs-url>
```

## 監視

### TUI モニター

ライブのマルチタブダッシュボード：

```bash
umrs monitor --url <umrs-url>
```

タブ：Jobs | Status | Models | Workflows | Connection

### サーバーメンテナンス

```bash
umrs check --url <umrs-url> --admin-token <token>
umrs recompute --url <umrs-url> --admin-token <token>
umrs reload --url <umrs-url> --admin-token <token>
```

## REST API エンドポイント

UMRS は、プラットフォーム統合のために FastAPI サーフェスを公開します。

| エンドポイント | メソッド | 説明 |
|----------|--------|-------------|
| `/umrs/endpoints/provision` | POST | Mini-RiVault エンドポイントのプロビジョニング |
| `/umrs/endpoints/{id}` | GET/DELETE | エンドポイントの検査/解体 |
| `/umrs/mcp/servers` | GET/POST | MCP サーバー管理 |
| `/umrs/mcp/invoke` | POST | MCP ツールの呼び出し |
| `/umrs/components/{chunkers,embedders,rerankers}` | GET | RAG コンポーネントレジストリー（`/umrs/pipelines` CRUD は 2026-10-18 に削除） |
| `/umrs/llm/v1/models` | GET | 利用可能な LLM モデルの一覧表示 |
| `/umrs/llm/v1/chat/completions` | POST | チャット補完 |
| `/umrs/llm/v1/embeddings` | POST | テキスト埋め込み |
| `/umrs/files/` | GET/POST/DELETE | ファイル管理 |
| `/umrs/egress_audit/audit` | GET | エグレス監査ログ |

## 永続ジョブシステム

### ジョブの状態

```
queued → running → completed
                 → failed (→ retry → running)
                 → cancelled
                 → lost (crash recovery)
```

### クラッシュリカバリー

UMRS の再起動時：
1. 実行中だったすべての Attempt に付けられる状態は `LOST`
2. 親ジョブは再キュー登録されます（再試行が残っている場合）
3. 新しい Attempt が最初から作成されます
4. バックエンドのクリーンアップは不要です。分離に依存します

### Job と Attempt の分離

- **Job** = ユーザーの意図（不変の仕様）
- **Attempt** = 1 回の実行試行（再試行時にはジョブごとに複数）
- **Commit Pointer** = どの Attempt の出力が現在のものかを示します
- すべての出力のスコープは `s3://…/jobs/<job_id>/attempt_<n>/…`

## オーケストレーションバックエンド

| バックエンド | ターゲット | ラッパー | 環境 |
|---------|--------|---------|-------------|
| `slurm` | SlurmTarget | SingularityWrapper | HPC |
| `k8s` | K8sTarget | K8sJobWrapper | Kubernetes |
| `compose` | ComposeTarget | DockerWrapper | 開発 |

## デプロイの検証

### サイトプロファイル

```bash
cd umrs/deploy/<site-profile>
set -o allexport && source .env && set +o allexport
export UMRS_SITE_CONFIG="$PWD/site.yaml"

# Run validation
./validate_harness.sh --case text

# Manual LiteLLM check
curl -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
  http://<compute-node>:8001/v1/models
```

### クイック再デプロイ

```bash
cd /path/to/umrs/deploy/<site-profile>
git pull
pip install -e ../../src
./stop.sh && ./start.sh
```

## コンテキストストレージ

UMRS は、会話とメモリーを永続的に保存します。

| テーブル | 目的 |
|-------|---------|
| `conversations` | キャッシュ無効化用のリビジョンを持つメッセージスレッド：`rev` |
| `messages` | 単一ターン：role、content、token_count、seq |
| `conversation_summaries` | 要約・圧縮された古いメッセージ |
| `memory_items` + `memory_vectors` | 長期的に検索可能な事実（pgvector） |

## セキュリティ不変条件

| 不変条件 | ルール |
|-----------|------|
| モデルダウンロードのエグレス | パブリックエグレスを持つジョブのみ。推論はオフライン |
| 実行権限 | ジョブ作成後に変更されることはありません |
| Gateway のファイル取得 | 一元化された監査、サイズ制限の適用、PII 制御 |
| mini-RiVault 内の RAG | すべてのインデックス作成/検索をコンテナー内で実行 |
| mini-RiVault 内の MCP | スタンドアロンの外部 MCP サーバーはありません |

## 永続性とマイグレーション（2026-08 の wave）

環境がデータベースを提供している場合、研究レイヤーのすべての状態、ワークフロー実行、コネクター同期状態は
**Postgres をバックエンド**とします。セマンティクスはストアごとに環境変数で制御され
（`pg|memory|auto`、デフォルトは `auto`。PG を使用するのは
`DB_HOST`/`DATABASE_URL` がある場合で、なければインメモリーです）。全環境変数の一覧については
[付録 B — UMRS ストアバックエンド](appendix-b-env-vars.md#umrs-store-backends-durability-2026-08)
を、モジュールごとの接続性については
[docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)
を参照してください。

**新しいホストでマイグレーションを適用：**

```bash
# From a UMRS container on the cluster (python has psycopg2 inside):
python -m umrs.migrations --db-url postgresql://user:pass@host:5432/umrs_db

# Or status check only:
python -m umrs.migrations --db-url .../umrs_db --status
```

**バックボーン変更後の再ビルドと再デプロイ：** サイトのデプロイツールを使用して UMRS サーバーを
再デプロイし（単一ホストの場合は
[deploy/standalone](../../deploy/standalone/README.md)）、上記のように未適用のマイグレーションを適用して、
いずれかが適用された場合はサーバーを 1 回再起動します。ホストのチェックアウトは読み取り専用として扱い、
その管理はツールに任せてください。R-CCS の各サイトは、
開発リポジトリの converge ワークフローでデプロイされます。その
ランブックは
[.github/instructions/deployment-operations.instructions.md](../../.github/instructions/deployment-operations.instructions.md)にあり、
公開ツリーには含まれません。

**正規アイデンティティのバックフィル（インストールごとに 1 回、2026-09-24）：**
2026-09-24 より前に取り込まれたアーティファクトには
`metadata.canonical_identity` がないため、バンドルのインポートでそれらを同じドキュメントとして
認識できません。新規の取り込みでは自動的にスタンプが付与されます。この機能を含むデプロイの後に、バックフィルを 1 回実行してください。
最初はドライランで実行します。1 つのデータベースと 1 つのバケットを共有するサーバーでは、
いずれか 1 つのサーバーコンテナーから 1 回だけ実行すれば十分です（デプロイユーザーによる
オペレーターの手順）。

```bash
podman exec <umrs-server-container> python -m umrs.knowledge.identity_backfill          # dry-run: counts only
podman exec <umrs-server-container> python -m umrs.knowledge.identity_backfill --apply  # write
# optional: --project-id <project> to limit the run
```

出力は 1 行の JSON です（`scanned`、`stamped`、`unreadable`、
`no_object`、`by_normalization`）。`no_object` は、バイト列なしで発行された行
（レガシーの `rag://` コーパス行、ループの所見）をカウントします。これらは取得を行わずに
スキップされます。実行はアーティファクト ID でページングされ、既存のスタンプが上書きされることは
決してないため、再実行しても安全です。バイト列を読み取れない行や 64 MiB を超える行は、
意図的にスタンプが付かないままになります。エクスポートでは、それらのアイデンティティを
その場で計算します。

**現在稼働している正規の永続ストア：**

| モジュール | テーブル |
|--------|--------|
| scientific_memory | `scientific_memory_entries` |
| evidence | `evidence_items` |
| experiment_registry | `experiments`、`experiment_results` |
| embeddings_api | `sat_embeddings`（pgvector） |
| knowledge_graph_api | `sat_kg_nodes`、`sat_kg_edges` |
| knowledge_model | `sat_knowledge_objects`（+versions+tombstones） |
| tenants | `sat_tenants` |
| hypothesis_lifecycle | `hypotheses`、`hypothesis_history` |
| ナレッジコア | `knowledge_artifacts`（a2l + store）、`knowledge_ir`、`knowledge_nodes`、`knowledge_edges`、`readiness_approvals` |
| ワークフロー実行 | `workflow_executions` |
| コネクター同期 | `connector_sync_state`、`connector_seen_hashes` |

再起動/フェイルオーバーからのリカバリー：各ファクトリーは最初の読み取り時に
Postgres からローカルキャッシュをウォームします（リードスルー）。オペレーターによる
動作上のウォームアップ手順は不要です。

## 次のステップ

- [第 22 章 — デモスイート](22-demos.md)
- [付録 B — 環境変数](appendix-b-env-vars.md)
