<!-- r4-source-sha256: 211122c6cc082145368c0635f43678594c810202d862ea700ba5b2867b7bcf26 -->

# 21. UMRS 運用

UMRS（Unified Model Runtime Service）は、データプレーンおよびオーケストレーションバックエンドです。本章では、オペレーター向けの管理タスクについて説明します。

## UMRS クライアント

CLI の `umrs` は、直接的な診断および運用機能を提供します。設定済みの接続は、ルートレベルの
`--profile` オプションで選択します（または、アクションの前に configured/server 接続フラグを
使用します）。現在の CLI には `--url` オプションはありません。

```bash
umrs --help
umrs --profile <profile> info
```

### 接続性

```bash
# Check server readiness
umrs --profile <profile> ping

# Server status
umrs --profile <profile> status all
```

### ファイル操作

```bash
umrs --profile <profile> data upload <file> <bucket-alias>
umrs --profile <profile> data dir-upload <dir> <bucket-alias>
umrs --profile <profile> data download <bucket-alias> <local-path>
umrs --profile <profile> bucket list
```

### モデルレジストリー

```bash
umrs --profile <profile> model list
umrs --profile <profile> model register <name> <path>
umrs --profile <profile> model download <huggingface-repo-id>
```

### ジョブ操作

```bash
umrs --profile <profile> job submit <type>
umrs --profile <profile> job status <job-id>
umrs --profile <profile> job list
umrs --profile <profile> job cancel <job-id>
```

### ワークフロー操作

```bash
# Upload a directory containing workflow.json and its step scripts
umrs --profile <profile> workflow upload <dir>
umrs --profile <profile> workflow run <name>
umrs --profile <profile> workflow list
```

## 監視

### TUI モニター

ライブのマルチタブダッシュボード：

```bash
umrs --profile <profile> monitor
```

タブ：Jobs | Status | Models | Workflows | Connection

### サーバーメンテナンス

```bash
umrs --profile <profile> --admin-token "$UMRS_ADMIN_TOKEN" check
umrs --profile <profile> --admin-token "$UMRS_ADMIN_TOKEN" recompute
umrs --profile <profile> --admin-token "$UMRS_ADMIN_TOKEN" reload
```

## REST API エンドポイント

UMRS は、プラットフォーム統合のために FastAPI サーフェスを公開します。

| エンドポイント | メソッド | 説明 |
|----------|--------|-------------|
| `/umrs/endpoints/provision` | POST | mini-RiVault モデルサンドボックス内でのエンドポイントのプロビジョニング |
| `/umrs/endpoints/{id}` | GET/DELETE | エンドポイントの検査／停止 |
| `/umrs/mcp/servers` | GET/POST | MCP サーバー管理 |
| `/umrs/mcp/invoke` | POST | MCP ツールの呼び出し（`/call` のエイリアス） |
| `/umrs/mcp/call` | POST | MCP ツールの呼び出し（`/invoke` と同じハンドラー） |
| `/umrs/components/{chunkers,embedders,rerankers}` | GET | RAG コンポーネントレジストリー（`/umrs/pipelines` CRUD は 2026-10-18 に削除） |
| `/umrs/llm/v1/models` | GET | 利用可能な LLM モデルの一覧表示 |
| `/umrs/llm/v1/chat/completions` | POST | チャット補完 |
| `/umrs/llm/v1/embeddings` | POST | テキスト埋め込み |
| `/umrs/files/upload` | POST | ファイルのアップロード |
| `/umrs/files/download/{path}` | GET/HEAD | ファイルのダウンロード／ストリーミング |
| `/umrs/files/list` | GET | ファイルの一覧表示 |
| `/umrs/files/{file_id}` | DELETE | ファイルの削除 |
| `/umrs/egress/audit` | GET | エグレス監査ログ |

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

| バックエンド／ワークフローレーン | ターゲット | ランタイム | 環境 |
|-------------------------|--------|---------|-------------|
| `slurm` | SlurmTarget／アロケーション | `slurm-remote` または `slurm-podman` 経由の Podman | HPC |
| `k8s` | K8sTarget | K8sJobWrapper | Kubernetes |
| `compose` | ComposeTarget | Docker/Podman Compose | スタンドアロンおよび開発 |

ワークフローの `slurm` レーンは、廃止された `SingularityWrapper` ではなく、サイトの Podman
スケジューラーにマッピングされます。オーケストレーターバックエンド名だけの `slurm` も
ADR-061 により廃止されています。フロントエンドでは `scheduler.kind: slurm-remote`、
ローカルの Slurm ホストでは `slurm-podman` を明示的に設定してください。AI4S Apptainer と
直接 SGLang Singularity は、それぞれ範囲を限定した例外として残っていますが、いずれも
汎用的な Slurm + Singularity バックエンドを復活させるものではありません。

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

### 変更と再デプロイ

変更をローカルでテストしてコミット、プッシュし、リポジトリのコンバージワークフローを
使用してください。レビュー済みのコミットに対して `mode=check` を実行して結果を確認し、
その後にのみ、承認された `mode=apply` を実行します。コンバージはサイトの Ansible
プレイブックを使用し、サービスの再起動、マイグレーション、準備状態の確認を管理します。
単一ホストのデプロイでは、代わりに [deploy/standalone](../../deploy/standalone/README.md)
またはサイト独自の構成管理を使用してください。

コンバージされたホストのチェックアウトは読み取り専用の入力です。そこで `git pull` を
実行したり、コミットされていないソースを手動コピーしたり、迅速な本番再デプロイの手段として
`stop.sh && start.sh` を使用したりしないでください。読み取り専用の診断であっても、この
境界は変わりません。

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
| 管理されたエグレス | `MODEL_DOWNLOAD` と `KNOWLEDGE_INGEST` が、パブリックエグレスを管理対象とするジョブクラスです。通常の推論はオフラインです |
| 実行権限 | ジョブ作成後に変更されることはありません |
| ユーザーファイル転送 | UMRS のストリーム転送と適切な内部の事前署名済み計算パスは、それぞれの認可とサイズ確認を実施します。削除されたサイドカーの事前署名／X-Accel チェーンは現在の構成ではありません |
| RAG の配置 | インデックス作成と埋め込みは UMRS ナレッジアダプターが所有します。検索は UMRS 検索コアで実行されます。テキスト埋め込みには、デフォルトでは UMRS プロセスを、サイトがオプトインした場合は埋め込みジョブのサンドボックスを使用します |
| MCP の配置 | マウント／ローカル／フロントエンドの Hatch とリモートサーバーが存在します。デフォルトはホストプロセスの場合があるため、サンドボックス化はルート固有です |

## 永続性とマイグレーション（2026-08 の wave）

環境がデータベースを提供している場合、研究レイヤーのすべての状態、ワークフロー実行、コネクター同期状態は
**Postgres をバックエンド**とします。セマンティクスはストアごとに環境変数で制御され
（`pg|memory|auto`、デフォルトは `auto`。PG を使用するのは
`DB_HOST`/`DATABASE_URL` がある場合で、なければインメモリーです）。全環境変数の一覧については
[付録 B — UMRS ストアバックエンド](appendix-b-env-vars.md#umrs-store-backends-durability-2026-08)
を、モジュールごとの接続性については
[docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)
を参照してください。

**新規または明示的に管理対象外のホストでマイグレーションを適用：**

```bash
# From a UMRS container on the cluster (python has psycopg2 inside):
python -m umrs.migrations --db-url postgresql://user:pass@host:5432/umrs_db

# Or status check only:
python -m umrs.migrations --db-url .../umrs_db --status
```

**バックボーン変更後の再ビルドと再デプロイ：** R-CCS の converge 管理対象サイトでは、
レビュー済みの変更をコミット／プッシュし、`check` を実行してから `apply` を使用します。
コンバージがマイグレーション、サービスの再起動、準備状態の確認を管理します。これらの手順を
後で手動で**繰り返さないでください**。新規または明示的に管理対象外のホストでは、
[deploy/standalone](../../deploy/standalone/README.md) またはそのサイト独自の構成管理を
使用してください。必要な場合に未適用のマイグレーションを適用し、ツール主導の再起動を
実行できるのは、そのパスだけです。ホストのチェックアウトは、読み取り専用のデプロイ入力の
ままです。管理対象サイトのランブックは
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
| ナレッジグラフ（正準） | `knowledge_nodes`、`knowledge_edges` — マイグレーション 0089 で廃止された `sat_kg` 互換テーブルを削除 |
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
