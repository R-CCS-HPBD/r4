<!-- r4-source-sha256: 88d1b083c54973741f6ebb1cf5a951a074b4c0d4dda5894a84982b47ad73227b -->

# 用語集 — 正規用語

> **目的:** すべてのドキュメントで、1 つの用語に 1 つの意味を対応付けます。
> **最終更新:** 2026-09-22（[設計](../../R4-UMRS-DESIGN.md)に基づいて書き直し。コードで今も使用されている実装側の用語は維持しています）。
> 依然として決定待ちの命名事項（R4 と UMRS の展開形）は、ギャップ行 D-53 です。

## 設計用語

| 用語 | 本プロジェクトにおける意味 | 現在のツリーでの状態 |
|------|-------------------------|-------------------|
| **R4** | 研究者向けのレイヤー。コンソール（TUI）、エージェントハーネス、スキル、コンテキスト制御、マルチエージェントチーム、ローカル／リモートセッション制御、プロジェクトおよびワークフロー管理、自律的研究ループを含みます。 | `r4/`、`packages/r4-tui-v3/`。以前のキャッチフレーズ「___ are for ___」はレガシーです。 |
| **UMRS** | インフラストラクチャのバックボーン。アカウント、セキュアな転送、ワークフロージョブおよびエージェントセッションのスケジューリング、自己デプロイ型モデル、サンドボックス化、ストレージ、MCP レジストリーを担います。 | `umrs/` サブモジュール。その README では「Unified Multimodal Retrieval System」と展開されています。 |
| **Scientific Catalog** | ある領域またはプロジェクトの知識をまとめた、ポータブルでバージョン管理されたバンドル。資料、RAG／ベクトルインデックス、ナレッジグラフ、スキル、MCP 定義、メタデータ（領域、貢献者、バージョン、来歴、ライセンス）を含みます。 | オブジェクトは 2026-09-22 から存在します（`/umrs/scientific-catalogs`、`r4 catalog`）。ループとの接続とバンドル v2 は未完了です（ギャップ D-39、Partial＝一部実装。「まだ単一オブジェクトではない」から 2026-10-18 に修正）。その内容は、ナレッジスパイン、`.kb` バンドル、スキルおよび MCP の各レジストリーに存在します。後述の **data catalog** と混同しないでください。 |
| **Knowledge graph (KG)** | カタログ内で、エンティティ、関係、手順、結果、来歴を構造化して保持するストア。ループと会話から、提案を通じて半自動的に拡張されます。 | Postgres テーブル `knowledge_nodes` / `knowledge_edges`（`graph_id` を持つ）、レジストリー `knowledge_graphs`（マイグレーション 0069）、オントロジーレジストリー（0091）、提案（0069）。 |
| **RAG / vector DB** | 埋め込まれた資料を対象とする検索拡張生成。モデルのコンテキストに関連箇所を供給します。 | Postgres + pgvector（`knowledge_node_embeddings`、`memory_vectors`）、`umrs/src/umrs/api/rag_service.py` の検索ファサード。 |
| **Skill** | 標準的なタスクを正しく実行するためにエージェントが読み込む、再利用可能でバージョン管理された手順。カタログの一部です。 | Agent Skills の `SKILL.md` ディレクトリー（builtin、user、project）+ UMRS スキルレジストリー。 |
| **MCP / custom MCP server** | Model Context Protocol。カスタムサーバーは、研究グループ固有のツールをラップし、エージェントから呼び出せるようにします。 | `umrs/src/umrs/mcp/` レジストリー、`mcp-servers/`、`r4/src/r4/mcp.py`。 |
| **Hatch / Hatchling** | Hatch：MCP サーバーを構築・公開するためのフレームワーク（パッケージ形式は `hatch.json` + `server.py`）。Hatchling：それらを検出し、取得して実行するランタイム。 | `r4 mcp hatch …`、`r4/src/r4/integrations/hatchling.py`、`mcp-servers/hatch-registry/`。 |
| **mini-RiVault** | UMRS のモデルサービング用サンドボックス。モデルサーバーが動作する、ファイアウォールで保護された Podman コンテナです（ADR-128 D-1）。ジョブやエージェントセッションに対する普遍的な分離境界ではありません。識別子形式：`mini-rivault`（パス、環境変数 `RIVAULT_*`）。 | モデルサービング用コンピュート：Slurm 配下の podman-compose スタック（`umrs/src/umrs/mini-rivault-llm/`）。ギャップ D-12 は、その他のワークロードの分離を追跡しており、依然として Partial です。 |
| **Sandbox profile** | 宣言された egress 許可リストとマウントを持つ、名前付きの実行サンドボックスプロファイル（gpu-job、cpu-agent、model-server、embedding-job、mcp-trusted）。mini-RiVault に該当するのはモデルサービングの場合だけです。 | まだコントラクトにはなっていません（ギャップ D-13）。現在は compose プロファイル + テナント階層 + EgressGuard です。 |
| **Autonomous research / engineering loop** | R4 による、計画 → 実行 → 観測 → カタログ更新のサイクル。科学者への確認のために一時停止し、最終的に論文またはプロダクトを作成します。 | サーバーホスト型エンジン `umrs/src/umrs/knowledge/loop.py` がジョブ種別 `research_loop_job` として動作します（ADR-036）。クライアント側のトラッカーも依然として存在します（ギャップ D-32）。 |
| **Multi-agent team-up** | R4 が 1 つのタスクのために編成する、複数の役割特化型エージェント（計画者、実験者、分析者、レビュアー）。 | Team Engine SPI（ADR-020）が接合点です。複数の古い仕組みが併存しています（ギャップ D-29）。 |
| **Context control** | モデルのコンテキストに入れる内容に関する R4 の管理。検索、履歴、プロジェクト状態、トークン予算を対象とします。 | `r4/src/r4/companion/context.py`、`context_budget.py`。 |
| **Remote agent session** | UMRS がフロントエンド（または CPU 専用サーバー）上にスケジュールする R4 エージェントセッション。コンソールからアタッチできます。 | 「frontend venue」、ジョブ種別 `frontend_session`（ADR-046）。 |
| **Venue** | エージェントセッションまたはループを実行する場所。現在は `frontend` または `cluster:<name>`。`cpu:<host>` と trusted host は設計目標です。 | `umrs/src/umrs/venues/`、`research_loop_job.venue`。 |
| **Workflow** | R4 で定義され、UMRS によってクラスター上で実行される、複数ステップから成るスケジュール可能な作業単位。 | Workflow スキーマ 2.0.0（`umrs/src/umrs/workflow/models.py`）、`r4 workflow`。 |
| **Job / Attempt / Commit pointer** | Job = 不変の実行意図。Attempt = 1 回の実行試行。commit pointer = どの Attempt の出力が現在のものかを示すポインター。 | `umrs/src/umrs/jobs/`（ADR-002）。 |
| **Execution authority** | ジョブが存続期間中ずっと結び付けられる単一のスケジューラー。`slurm`、`k8s`、または `compose`（単一ホストの Podman/Docker）。 | ADR-004。 |
| **ZeroMQ / CurveZMQ / ZAP** | メッセージングライブラリー、その Curve25519 暗号化、およびその認証プロトコル。2 系統の転送のうちデータプレーンを担います。HTTPS/JWT はコントロールプレーンで、両レーンとも UMRS で終端します（ADR-059）。 | `umrs/src/umrs/core/`（`MessageQueue`、`zmq_security`、`session_curve_provider`）。ADR-059 により D-01 は実装済みです。 |
| **Gateway (edge)** | UMRS のエッジプロセス。NGINX + auth sidecar で構成され、`/gw/*` のルーティング、JWT 検証、レート制限を行います。通常のダウンロードは `/gw/files/download/` で UMRS を通じてストリーミングされ、Range/HEAD に対応します。Python Gateway は削除されたままです（ADR-014）。 | `gateway/`。ADR-059 により D-02 は実装済みであり、将来が未定のコンポーネントではありません。 |
| **S3 buckets** | プロジェクト単位でアドレス指定され、UMRS を通じてのみ書き込まれる、生データおよび処理済みデータ用のオブジェクトストレージ。 | umrs-front では SeaweedFS（ADR-055）、その他では MinIO。クライアントは UMRS の files/bucket API を使用し、`s3cfg` はデフォルトでは出力も書き込みもされません。`UMRS_EMIT_S3CFG` と `R4_WRITE_S3CFG` はレガシーなオプトイン専用です。 |
| **Postgres + pgvector** | リレーショナルストアおよびベクトルインデックス。ジョブ、プロジェクト、ナレッジグラフ、ベクトル、セッション、信頼、許可、監査を保持します。 | `umrs/src/umrs/migrations/`（0001–0100）。 |
| **Front-end server** | UMRS サーバーが実行され、リモートセッションが配置される、クラスターのログイン／ゲートウェイホスト。 | `data0`（プロファイル `umrs-front`）、RCCS ログインノード（`rccs-cloud`）。 |
| **Trusted dedicated server** | ロボット、測定器、または制限されたシステムに結び付けられた MCP サーバーの実行を許可されたホスト。 | 設計目標です（ギャップ D-49）。 |
| **Catalog export / bundle** | 別のインストール環境へインポートするための、自己完結型で署名済みのカタログアーカイブ。 | `r4-kb` v1.2（`umrs/src/umrs/knowledge/bundle_export.py`）。完全なカタログバンドルはギャップ D-40 です。 |
| **Proposal (knowledge)** | エージェントが科学者に承認を求める、ステージングされたグラフ拡張。決定だけが変更を許可します。 | `knowledge_graph_propose` / `knowledge_graph_decide`、マイグレーション 0069。 |
| **Maturity stage** | Bootstrapped → Learning → Competent → Autonomous。ループが質問する頻度と、自律的に処理を進める度合いを表します。 | まだモデル化されていません（ギャップ D-33）。 |

## 現在も使用されている実装側の用語

| 用語 | 意味 | 所在 |
|------|---------|-------|
| **Data catalog** | プロジェクトごとに、アップロードされたオブジェクトを要約、タグ、モダリティーとともに索引化したもの（`catalog_objects`）。コンソールの `/catalog` アセットインデックスがこれを読み取ります。Scientific Catalog ではありません。 | `umrs/src/umrs/data_catalog/`、`/umrs/catalog`、ADR-011 |
| **Knowledge spine (RC1)** | UMRS が所有するナレッジモジュール群。scientific memory、knowledge model、graph API、experiment registry、evidence、search、embeddings を含みます。 | `umrs/src/umrs/{scientific_memory,knowledge_model,knowledge_graph_api,experiment_registry,evidence,search_api,embeddings_api}` |
| **Companion** | コンソールおよび REPL の背後で動く R4 エージェントプロセス（ハーネス + セッション）。 | `r4/src/r4/companion/` |
| **Bridge (protocol v1)** | コンソールと companion の間の JSONL JSON-RPC。 | `packages/r4-tui-v3/src/bridge/`、`r4/src/r4/companion/ui/` |
| **ACP** | エディターが `r4 acp` にアタッチできるようにする Agent Client Protocol アダプター。 | `r4/src/r4/acp.py`（ADR-042） |
| **EgressGuard** | 外部通信を行ってよいサンドボックス向けに、許可リスト、スキャン、監査を備えた、デフォルト拒否のアウトバウンドプロキシー。 | `umrs/src/umrs/security/`、`mcp-servers/src/r4_mcp/egress_guard.py`（ADR-015、ADR-040） |
| **Tier (system / project / user)** | プロビジョニングされたエンドポイントの所有権および egress の区分。 | `umrs/src/umrs/tenants/`（実験的）、エンドポイントのプロビジョニング |
| **A2L** | ジョブ／attempt をキーとして、アーティファクト識別子、系譜エッジ、注釈、決定を保全するドメイン。 | `umrs/src/umrs/a2l/`（ADR-034） |
| **companion_trust** | オートパイロット向けの、サーバー側でスコープごとに管理する信頼許可リスト。 | `umrs/src/umrs/companion_trust/`（ADR-035） |
| **Asset grant** | カタログアセットの、バージョン固定によるプロジェクト横断的な読み取り共有。 | `umrs/src/umrs/grants/`（ADR-041） |
| **Inference proxy** | リモートセッションのために、UMRS 信頼ゾーン内で認証情報を注入するプロキシー。 | `umrs/src/umrs/infer_proxy/`（ADR-046） |
| **LiteLLM / vLLM / BentoML** | モデルサービング用サンドボックスである mini-RiVault 内の、OpenAI 互換ルーティングレイヤー、テキスト推論エンジン、ビジョンサービングフレームワーク。 | `umrs/src/umrs/mini-rivault-llm/`、`umrs/src/umrs/vision_service/` |
| **site.yaml + .env** | デプロイメントごとのサイト設定とシークレット。何もハードコードされていません。 | `umrs/deploy/*/site.yaml`、ADR-008 |
| **genai / rivault-\*** | 設定内に今も残るレガシーなデプロイメント名およびユニット名。 | 識別子のみ |
| **Wave** | メンテナーが指示し、台帳に記録される、1 つのエージェント作業単位。 | `docs/development/wave-ledger.md`、CONSTITUTION §9 |
