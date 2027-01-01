<!-- r4-source-sha256: 632fe8129e2701563172d18324a90cea0d953353e7f4803213a48aea2ebdc246 -->

# R4 + UMRS — アーキテクチャ

**2026-09-22 時点のステータス。** このファイルには、意図的に区別した 2 つのレイヤーがあります。
**目標アーキテクチャ**（[docs/R4-UMRS-DESIGN.md](docs/R4-UMRS-DESIGN.md) より）と、現在ツリーが行うことの **実装マップ** です。両者が
異なる場合、その差は
[docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md)の番号付き行に記載されています
（`D-nn` と表記）。決定は [docs/adr/](docs/adr/README.md)に記録されています。

---

## 1. 目標アーキテクチャ

4 つの柱があります。R4（科学者が作業する場所）、UMRS（コンピュート、データ、モデルが存在する場所）、Scientific Catalog（エージェントが知っていること）、カスタム MCP サーバー（エージェントが実行できること）です。R4 は、認証・暗号化された一対の転送、すなわち ZeroMQ データプレーンと HTTPS コントロールプレーンを通じて UMRS と通信し、どちらも UMRS で終端します（[ADR-059](docs/adr/059-transport-and-edge-dual-transport-umrs-edge.md)）。高負荷な処理はすべて UMRS の背後で実行されます。（2026-10-18 修正：ここには、2026-09-22 の修正前の設計に従って「1 つのチャネル」と記載されていました。）

```mermaid
flowchart TD
    S[Scientist] --> R4[R4 client<br/>TUI · agent harness · research loop]
    R4 <--> SC[Scientific Catalog<br/>RAG · vector DB · KG · skills]
    R4 <--> MCP[Custom MCP servers<br/>Hatch / Hatchling]
    R4 -- ZeroMQ data plane + HTTPS control plane --> U[UMRS server + edge<br/>front-end]
    U --> JOB[Workflow jobs<br/>scheduler-managed job isolation on Slurm / k8s / Podman]
    U --> AG[Remote agent sessions<br/>optional R4 session add-on<br/>front-end or CPU-only servers]
    U --> S3[(S3 buckets<br/>raw + processed data)]
    U -- raw → vector --> PG[(Postgres + pgvector)]
    PG -. vector DB .-> SC
    U --> MOD[Self-deployed<br/>LLM · Vision · VLM]
    AG <--> SC
    U -.registry.-> MCP
```

| 柱 | 責務（設計） |
|---|---|
| R4 | 単一のエントリーポイントとしての TUI、エージェントハーネス、スキル、コンテキスト制御、マルチエージェントチーム編成、ローカルおよびリモートのセッション制御、プロジェクトおよびワークフロー管理。科学者への確認のために一時停止し、最終的に論文またはプロダクトを作成する、計画 → 実行 → 観測 → カタログ更新のループ。R4 がスケジューラー、バケット、データベースと直接通信することは決してありません。 |
| UMRS | アカウントとクォータ、クライアント・サーバー間転送（ZeroMQ/CurveZMQ/ZAP データプレーン + エッジプロセス経由の HTTPS コントロールプレーン、ADR-059）、Slurm / Kubernetes / Podman 上でのワークフロージョブのスケジューリング、フロントエンドまたは CPU 専用サーバー上でのリモートエージェントセッションのスケジューリング、mini-RiVault サンドボックス内への LLM / Vision / VLM サーバーの自己デプロイ、Postgres + pgvector への生データ → ベクトル変換、プロジェクトごとの S3 ストレージ、MCP レジストリー。UMRS は、起動するすべてのものの親プロセスです。 |
| Scientific Catalog | 領域またはプロジェクトごとの、ポータブルでバージョン管理された 1 つのバンドル。元資料、RAG インデックス + ベクトル、ナレッジグラフ（エンティティ、関係、手順、結果、来歴）、スキル、MCP サーバー定義、メタデータ（領域、貢献者、バージョン、来歴、ライセンス）を含みます。明示的な投入と、ループサイクルからの半自動的な取り込みによって拡張され、インストール環境間でエクスポート／インポートできます。 |
| カスタム MCP サーバー | Hatch で構築・公開し、Hatchling で検出、取得、実行します。バージョン、所有者、必要な配置場所（ローカル / フロントエンド / 信頼されたホスト）とともに UMRS に登録します。ハードウェアに結び付いたサーバーは信頼されたホスト上でのみ実行し、UMRS 経由で到達します。 |
| mini-RiVault | モデルサービング用サンドボックス。自己デプロイしたモデルサーバーを囲む、ファイアウォールで保護された Podman コンテナで、ingress/egress が制御され、マウントされたデータのみにアクセスできます。 |

セキュリティは、1 つのゲートウェイ（UMRS：サーバー + エッジプロセス）、1 つのモデルサービング用サンドボックス（mini-RiVault）、認証された 1 対の転送（ZeroMQ/Curve/ZAP データプレーン + HTTPS コントロールプレーン）、2 つのストア（S3、Postgres + pgvector）として説明できることを意図しています。これは ADR-059 以降の設計の表現です（このファイルでは 2026-10-18 まで「1 つの転送」と記載されていました）。

---

## 2. 実装マップ（2026-09-22）

### 2.1 コンポーネントとコードの所在

| コンポーネント | コード | 設計に対するステータス |
|---|---|---|
| R4 CLI / SDK | `r4/src/r4/` — `client.py`、`_cli/`（約 65 のコマンドグループ）、`config.py`、`_transport_router.py`、`umrs_transport.py`（ZeroMQ）、`curve_session.py` | 実装済み。転送は 2 系統（D-01） |
| Companion エージェント（ハーネス） | `r4/src/r4/companion/` — `agent.py`、`tools.py`、`permissions.py`、`context.py`、`skills.py`、`harness/`、`session*.py`、`knowledge_*_tools.py`、`acp_session.py` | 実装済み（D-26、D-28） |
| コンソール（TUI） | `packages/r4-tui-v3/`（Bun + OpenTUI。ルートは `work`、`tasks`、`knowledge`、`catalog`、`sessions`、`loop`、`research`、`code`、`infrastructure`、`settings`）。companion への JSONL 上のブリッジプロトコル v1 | 主要なサーフェス。他のサーフェスも依然として出荷（D-25） |
| スキル | `r4/src/r4/companion/builtin/`（27 グループ、Agent Skills の `SKILL.md`）、user/project のスキルディレクトリー、`umrs/src/umrs/skills/` + `/umrs/skills` レジストリー | 実装済み。カタログバンドルには未収録（D-27） |
| マルチエージェント | `r4/src/r4/teamup/`（VibeCodeHPC の役割）、`r4/src/r4/teams/` + `packages/r4-teamengine-spi/`（ADR-020）+ `engines/r4-engine-langgraph/`、companion のサブエージェント。宣言型プランエンジン：`r4-contracts/.../team_engine/plan.py`、`r4/src/r4/teams/plan/`、`r4/src/r4/teams/agent_broker.py` | 古い仕組みは依然として断片化（D-29）。単一の接合点（ADR-072）、プランエンジンは実装済みで ADR-092 は Accepted |
| 研究ループ | サーバー：`umrs/src/umrs/knowledge/loop.py`（`research_loop_job` がホスト。`umrs/src/umrs/jobs/research_loop_backend.py`、`knowledge/loop_hosting.py`、ADR-036）。クライアント：`companion/science_loop.py`、`research_loop/orchestrator.py`、`agent/research_director.py` | 断片化。カタログに根拠を置く出力なし（D-32、D-45） |
| リモートセッション（venue） | `umrs/src/umrs/hosts/`（`inline.py`：pod + egress、ADR-098 inline host runtime。2026-11-24、SH-H0）および `umrs/packages/umrs-r4/src/umrs_r4/venues/`（`frontend_service.py`、`frontend_podman.py` = r4 worker spec、`egress_nft.py`）、`umrs_r4/api/companion_venue.py`、`r4/src/r4/venue_worker.py`、`venue_rail.py`。ジョブ種別 `frontend_session`（ADR-046 A2） | 2026-09-21 にリポジトリー側へ実装。フロントエンド venue のみ（D-09、D-48） |
| UMRS サーバーコア | `umrs/src/server_umrs.py`、`umrs/src/umrs/core/`（ZeroMQ `MessageQueue`、CURVE/ZAP）、`umrs/src/umrs/server/http_sidecar.py`（FastAPI ルーターレジストリー）、`umrs/src/umrs/api/`（レーン分類された 26 のファミリー） | 実装済み |
| 永続ジョブ | `umrs/src/umrs/jobs/`（Job/Attempt、スケジューラー、reconciler、`JobType` ごとのバックエンド：インデックス構築、埋め込み、パイプライン、ワークフロー、エンドポイントプロビジョニング、モデルダウンロード、ナレッジの ingest/understand/embed/verify/export/reindex、companion worker、frontend session、研究ループ、vision infer、batch infer、model eval、ゲート付き fine-tune） | 実装済み（ADR-002/004/044/047） |
| オーケストレーション | `umrs/src/umrs/orchestrator/` — `slurm_podman_backend.py`（推奨）、`slurm_backend.py`（Singularity、レガシー）、`kubernetes_backend.py`、`compose_backend.py`、`hybrid/`、`site_config.py` + `site_profiles/` | Podman パスを推奨。Singularity も依然として存在（D-12） |
| mini-RiVault ランタイム | `umrs/src/umrs/mini-rivault-llm/`（`serve-model.yaml` の compose プロファイル `harness` / `vllm` / `vision-bentoml`、`serve-model.slurm`、`venue.sh`、`assert-offline.sh`、`attempt_budget.sh`） | モデルサービング用サンドボックス。名前付きプロファイルのコントラクトなし（D-13） |
| モデル | `umrs/src/umrs/model_registry/`（スコープ system/project/user、バージョン、認定、capability 検出）、`umrs/src/umrs/api/llm.py`（LiteLLM への OpenAI 互換プロキシー）、`umrs/src/umrs/vision_service/`（BentoML。SAM3、MAE、HMAE） | LLM + vision は実装済み。VLM パスは文書化なし（D-10）。単一の推論コントラクトなし（D-11） |
| ナレッジスパイン | `umrs/src/umrs/knowledge/`（ingest、understand、extract、ontology、graph registry、proposals、verify、bundle export/import、planner、loop）、`knowledge_graph/`、`knowledge_model/`、`scientific_memory/`、`embeddings_api/`、`search_api/`、`evidence/`、`experiment_registry/`。マイグレーション 0055–0093 | 部品としては実装済み。カタログオブジェクトなし（D-39） |
| ベクトルストア | Postgres + pgvector：`memory_vectors`（0010、HNSW）、`knowledge_node_embeddings`（0075）、`umrs/src/umrs/inference/embeddings.py` 内の埋め込みジョブ、`jobs/vector_version_store.py` | テキストは実装済み。画像は一部実装。動画は未実装（D-14、D-15） |
| 検索コア（ADR-093） | `umrs/src/umrs/knowledge/retrieval/`（pipeline、dense、lexical + fusion、hydrate、cutoff + calibrate、rerank、expand、graph_lane、profiles）、`GET /umrs/rag/retrieve` + `/umrs/rag/passages/{id}`（`api/rag_retrieve.py`）、マイグレーション 0120/0121。R4：`r4_contracts/retrieval.py`、`context_pack.py`、`models.py`、`r4/src/r4/model_scale.py`、`companion/retrieval_router.py`、`citation_check.py`。評価 `benchmarks/retrieval/` | 実装・測定済み。ADR-093 は Accepted（D-60） |
| データカタログ | `umrs/src/umrs/data_catalog/`、`catalog_objects`（0054）、`/umrs/catalog`。`asset_index/` はコンソールの `/catalog` 用の読み取りモデル | 実装済み（これは Scientific Catalog ではなく*データ*カタログ） |
| ナレッジバンドル | `umrs/src/umrs/knowledge/bundle_export.py` / `bundle_import.py`（`r4-kb` v1.2、HMAC 署名）、`r4/src/r4/knowledge_bundle.py`、ジョブ `KNOWLEDGE_EXPORT` | カタログの部分エクスポート（D-40） |
| MCP | `umrs/src/umrs/mcp/` + `/umrs/mcp/*`。`mcp-servers/`（`r4_mcp` サーバー、6 つのデフォルトパッケージを持つ `hatch-registry/`、stdio アダプター）。`r4/src/r4/integrations/hatchling.py`、`r4/src/r4/mcp.py`。配置／信頼のマイグレーション 0105/0108 | レジストリー、Hatch ツール、配置／信頼の強制は実装済み（D-19/D-24）。残るのは専用の信頼されたホストでの実行とライフサイクルレールのみ（D-21/D-49） |
| アカウントとポリシー | `umrs/src/umrs/admin/user_store.py`（JSON ユーザーファイル）、`umrs/src/umrs/shared/auth.py`、`api/projects.py`（ADR-051）、`companion_trust/`（サーバー側の信頼許可リスト、ADR-035）、`grants/`（ADR-041）、`api/agent_quota.py`、`api/quota_status.py` | 一部実装（D-06） |
| ゲートウェイ（エッジ） | `gateway/nginx/`（ルート `/gw/*`、レート制限、`/gw/files/download/` を UMRS 経由で Range/HEAD 対応にストリーミング）、`gateway/sidecar/main.py`（JWT 検証、監査） | UMRS のエッジプロセス（ADR-059 により D-02 は実装済み）。Python Gateway は削除されたまま（ADR-014） |
| 転送セキュリティ | `umrs/src/umrs/core/zmq_security.py`、`session_curve_provider.py`、`api/zmq_sessions.py`。umrs-front は session-CURVE で動作 | ZAP は実装済み。アイデンティティーは JWT から取得（D-03） |
| Egress 制御 | EgressGuard（`umrs/src/umrs/security/`、`mcp-servers/src/r4_mcp/egress_guard.py`）、system/project/user の階層、`assert-offline.sh`、frontend-venue の `egress-net` + nftables（`venues/egress_nft.py`） | 階層ごとに実装済み。収束のための ADR-040 は未完了 |
| リモートセッション用推論プロキシー | `umrs/src/umrs/infer_proxy/`（認証情報を注入、ソースを封印、ADR-046） | 実装済み |
| 来歴 | `umrs/src/umrs/a2l/`（ADR-034）、`artifact_registry/`、実行マニフェスト（ADR-002 修正）、OTel（`server/otel.py`） | 一部実装（D-52、D-45） |
| オブジェクトストア | `S3_BACKEND` 抽象化（ADR-055）：umrs-front では SeaweedFS、その他では MinIO。ロケーターによるプロジェクトごとの外部ストア（ADR-077、`umrs/src/umrs/shared/storage/project_storage.py`、`r4 project storage`） | フリートの切り替えは一部完了（D-17）。ADR-077 のレグ 2（バインドされたストア上のナレッジプレーン）は未完了 |
| 共有コントラクト | `r4-contracts/src/r4_contracts/`（レシピ、スケジューラー、スキル、MCP、研究、来歴、汚染、ワークフロー、チームエンジン） | 実装済み（ADR-005） |
| バリデーター | `tools/`（24 個の登録済みバリデーター、`tools/enforcement_maturity_scorer.py`）、`scripts/ci-lint-local.sh` | 有効 |

### 2.2 現在の転送と目標の比較

| | 設計 | 現在 |
|---|---|---|
| コントロールプレーン | UMRS のエッジプロセスへの HTTPS（ADR-059） | ゲートウェイ（`/gw/*`）→ UMRS HTTP sidecar への HTTPS。JWT は auth sidecar が検証。ワークフローのカタログ、実行、アップロードの各操作はこのレーンを使用 |
| データプレーン | ZeroMQ + CurveZMQ + ZAP | 直接 TCP。CURVE セッション鍵は `r4 auth login` で発行。umrs-front のポートはサイトごとに異なり、RCCS は 50090 + 50091–50098、AI4S は 50100 + 50101–50108、BDRT は 50110 + 50111–50118、Octopus は 50120 + 50121–50128。通常、クライアントはハードコードされたプロファイルではなく、ログイン時に `/gw/ops/connect-info` からこれらを取得。`r4/src/r4/config.py` で操作をルーティング（`OPERATION_ZMQ_ELIGIBLE`：status、models、jobs、ファイルのアップロード／ダウンロード、埋め込みエクスポート。`OPERATION_GATEWAY_ONLY`：chat、MCP） |
| アイデンティティー | UMRS アカウントが管理する ZAP 鍵 | JWT ログイン（管理者発行または OIDC）→ TTL 付きの session-CURVE 鍵ペア。ユーザーレコード上の長期アカウント鍵（`curve_public_key`、失効）も同じパスで ZAP が受け付ける（D-03 実装済み、umrs `5b4a1263`、`0df7daf9`） |
| バージョニング | バージョン管理された公開プロトコル | 両レーンでプロトコル v1.0（[docs/R4-UMRS-PROTOCOL.md](docs/R4-UMRS-PROTOCOL.md)、`r4_contracts.protocol.PROTOCOL_VERSION`、ZeroMQ ハンドシェイク `READY!:v1.0`）。ブリッジ JSONL v1（D-04 実装済み） |

転送の決定は確定しています。ADR-059（2026-09-22 採択／Accepted）は設計をこの 2 系統の転送に修正し、ギャップ分析では D-01/D-02/D-50 を設計修正によって実装済みとしています。クライアントの新機能は HTTP ファミリーを使用し、新たなデータ移動には ZeroMQ を使用します。隣接する行 D-03（UMRS アカウントからの ZAP 鍵）、D-04（バージョン管理されたプロトコル）、D-05（平文チャネルなし）も実装済みです。ADR-001、ADR-003、ADR-014、ADR-059 を参照してください。（2026-10-18 修正：この段落では D-01/D-02/D-50 を依然として未決定と呼んでいました。上記の「設計」列は両プレーンに ZeroMQ を指定していました。アイデンティティーとバージョニングの「現在」セルは 2026-09-22 の状態を説明していましたが、現在はギャップ行 D-03 と D-04 に従っています。）

### 2.3 現在のサンドボックス

| ワークロード | 現在のサンドボックス | 設計目標 |
|---|---|---|
| GPU ノード上の LLM / vision エンドポイント | Slurm ラッパーが起動する podman-compose スタック。起動時はオフライン。階層ごとの EgressGuard | mini-RiVault の `model-server` プロファイル |
| ワークフロージョブ | 同じスタック（`umrs_job` / `python_exec` / `shell_exec` の各ステップはエンドポイントの attempt 配下で実行） | Slurm / Kubernetes / Podman 上の、スケジューラー管理のジョブ分離 |
| リモートエージェントセッション | フロントエンド上のルートレス Podman、`egress-net`、認証情報を注入するプロキシー。nftables ガードは特権が必要でオプトイン | オプションの R4 セッションアドオン |
| Docling + GLiNER の ingest | デフォルトはウォーム状態の `umrs-docmodels` コンテナー。オプションのワンショット ingest サンドボックスは境界付きフォールバックで、それ以外のプロセス配置は設定に依存 | mini-RiVault `embedding-job` の対象範囲拡大は依然として目標（D-12） |
| テキスト埋め込み | 独立したテキスト埋め込みバックエンド。`UMRS_EMBEDDING_SANDBOX=podman` でワンショットサンドボックスをオプトインし、それ以外は設定された backend/server プロセス内で実行 | mini-RiVault の `embedding-job`（D-12） |
| その他のナレッジ抽出 | 普遍的にはサンドボックス化されず、設定された server/API プロセスのパスに従う | すべてを mini-RiVault の対象とすることは依然として目標（D-12） |
| デフォルト MCP ランタイム | `/opt/umrs/mcp-runtimes` 配下のホスト venv（特権 Ansible の運用周期） | 信頼されたホスト上の `mcp-trusted` プロファイル（D-21） |

### 2.4 永続プレーン

| プレーン | 権威 | 注記 |
|---|---|---|
| Postgres（+ pgvector） | ジョブ、attempt、エンドポイント、モデル、プロジェクト、ナレッジグラフ、ベクトル、データカタログ、セッションジャーナル、信頼、許可、監査、A2L | `umrs/src/umrs/migrations/` 配下のマイグレーション（2026-09-21 時点の最新は 0100） |
| S3 | 生データのアップロード、attempt スコープのジョブ出力、バンドル、RAG ペイロード | 事前署名済み URL はコンピュートノード内部に限定。クライアントは UMRS の files/bucket API を使用し、`s3cfg` はデフォルトでは出力も書き込みもされない。`UMRS_EMIT_S3CFG` と `R4_WRITE_S3CFG` はレガシーなオプトイン専用（D-16） |
| ユーザーレコード | サーバーの `user_files/` 配下の JSON ファイル | ギャップ D-06 |
| クライアントキャッシュ | ワークステーション上の SQLite セッションストア。Postgres にミラーリング | ADR-036 修正 1、ADR-057 |

### 2.5 デプロイメントプロファイル

R-CCS の各サイトは、1 つのリポジトリーを複数デプロイしたもので、すべて `deploy/ansible/bootstrap.sh --profile <name>` を使用します。この Ansible デプロイメントは開発リポジトリーに保持されており、公開ツリーには含まれません（2026-11-07）。公開リポジトリーを使用する場合は、1 台のホストで [deploy/standalone](deploy/standalone/README.md) によりデプロイするか、`umrs/deploy/templates/` の UMRS テンプレートを起点とする独自のサイトツールでデプロイします。R-CCS のプロファイルは次のとおりです。

| プロファイル | ホスト | 注記 |
|---|---|---|
| `umrs-front` | `data0` フロントエンド + RCCS および AI4S クラスター（bdrt、octopus のサブプロファイル） | 同じホスト上に**クラスターごとに 1 つ**の独立した UMRS スタック（ギャップ D-47）。2 つの運用周期による収束（main は sudo なし、Apache TLS とデフォルト MCP ランタイムは特権）。SeaweedFS オブジェクトストア |
| `rccs-cloud` | RCCS ログインノード + Slurm | ログインノード直接接続の単一クラスター |
| `bdrt`、`octopus` | data0 への逆 SSH トンネル背後のサテライトクラスター（ADR-018） | |
| `atom-k8s` | Kind/K3s | Kubernetes の実行権威 |

環境の原則：すべてのデプロイメントは `site.yaml` + `.env` で構成し、コードがポートや鍵をハードコードすることはありません。

---

## 3. 現在強制されている不変条件

以下はツリーで成り立ち、バリデーターまたはテストによって検査されています。未決定の設計事項があるかどうかにかかわらず、引き続き拘束力を持ちます。

| 不変条件 | 強制方法 |
|---|---|
| `r4` が `umrs` を import しない。`gateway` はどちらも import しない。`r4-contracts` は標準ライブラリーのみ。UMRS の基盤モジュール（`core`、`jobs`、`model_registry`、`mcp`、`rag`、`pipeline_sdk`、`orchestrator`、`security`、`shared`）は `umrs.api` や `umrs.server` を決して import しない | `tools/import_boundary_validator.py`、`tools/contracts_fence.py`（ADR-005、ADR-053） |
| ジョブごとに 1 つの `execution_authority` を 1 回だけ選択 | `umrs/tests/test_slurm_orchestration_authority.py`（ADR-004） |
| 推論コンテナはオフラインで起動。モデルの重みは事前配置されるか、`MODEL_DOWNLOAD` ジョブによってのみ取得。（許可リスト付きの）egress を持つのは `MODEL_DOWNLOAD` と `KNOWLEDGE_INGEST` のみ | `assert-offline.sh`、EgressGuard のテスト（ADR-006、ADR-015） |
| 事前署名済み S3 URL が外部クライアントに到達することは決してない | `umrs/tests/test_files_download.py`、`tests/test_gateway_route_characterization.py`（2026-10-18：以前は `gateway/tests/test_security_contracts.py` を引用していたが、`0aac3ec2` で削除済み） |
| エージェント起点のナレッジ変更には、記録されたユーザーの決定が必要。`knowledge_graph_decide` が自動承認することは決してない | `umrs/src/umrs/api/_knowledge_mutation_guard.py`（マイグレーション 0069） |
| すべての `umrs/api` ルーターは sidecar レジストリーによってマウントされるか、存在しないかのいずれか | `umrs/tests/test_surface_characterization.py`（ADR-053） |
| サブモジュールを含むすべてのツリーで、変更されたすべての Python ファイルに lint、複雑度（最大 9）、境界の各ゲートを適用。ベースラインは縮小のみ | `scripts/ci-lint-local.sh`（ADR-052） |
| ホストのチェックアウトは読み取り専用のデプロイ入力。デプロイは Ansible のみ | ADR-019 修正、夜間の収束検査 |

---

## 4. 次に参照する場所

- 決定とそのロールアウトブロック：[docs/adr/README.md](docs/adr/README.md)。
- 設計リセット前に書かれた領域別の詳細（各日付時点の実装）：`docs/architecture/design/`（コンポーネント、セキュリティ、データフロー、API）、`docs/architecture/runtime/`（UMRS ランタイム仕様、トポロジー、通信）、`docs/architecture/boundaries/`。
- オペレーター向けの保証：[PLATFORM_CONTRACT.md](PLATFORM_CONTRACT.md)。
- 作業順序：[ROADMAP.md](ROADMAP.md)。
