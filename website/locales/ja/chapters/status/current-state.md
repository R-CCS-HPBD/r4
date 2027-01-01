<!-- r4-source-sha256: e316cc09ea0a48c2f38baf0933133d951e17232a299432de50b5ecc5a3b6c056 -->

# R4 + UMRS プラットフォーム — 現在稼働しているもの

**2026-09-22 時点のステータス**（親 `91996611` / umrs `0aa92cde`、リリース系 `0.2.0rc1` と照合して事実確認済み） · 対象範囲: 実装 — 何が稼働し、コードがどこにあり、どのようにデプロイ・テストされ、現在のキューがどうなっているか。*目標*は [R4-UMRS-DESIGN.md](R4-UMRS-DESIGN.md)、両者の距離は [R4-UMRS-GAP-ANALYSIS-2026-09-22.md](R4-UMRS-GAP-ANALYSIS-2026-09-22.md)（`D-nn` として引用される行）です。各セクションの末尾に、正準文書と ADR へのポインターを示します。**2026-12-03 の対象別ロールアップ:** 選択した古い記述を、現在のツリー、最新の ADR ロールアウト、リポジトリ内のサイトプロファイルと照合して整合させました。これは日付のある実装スナップショットのままであり、現在の本番インベントリーの権威ある情報源ではありません。

---

## 1. ひとことで言うと

現場の科学者のための AI プラットフォームです。**R4** はオプションのエージェントクライアント
（コンソール、エージェントハーネス、スキル、セッション、プロジェクト、研究ループ）です。
そのセッションコンポーネントはオプションの R4 セッションアドオンですが、まだ分離されていません。
**UMRS** はクラスターフロントエンド上の基盤（アカウント、セキュアな転送、Slurm /
Kubernetes / Podman での永続ジョブとスケジューリング、**mini-RiVault モデルサンドボックス**内の
自己デプロイ型モデル、S3 + Postgres/pgvector ストレージ、MCP レジストリー）です。**Scientific Catalog** は、
両者が構築・利用するナレッジバンドルです。すべてが機関内で実行されます。現在、カタログは
単一のオブジェクトではなく、その構成要素（ナレッジスパイン、ベクトル、データカタログ、
スキルと MCP のレジストリー、署名付き `.kb` バンドル）として存在します（D-39）。
UMRS がナレッジサービスを所有し、R4 はオプションのエージェント／セッション層です。

## 2. 現在のマップ

```mermaid
flowchart LR
    subgraph WS[Scientist's workstation]
        CON[r4 console · CLI · SDK · VS Code · Jupyter]
        COMP[companion agent<br/>harness · skills · sessions]
        LMCP[local MCP servers<br/>Hatch packages]
    end
    CON --> COMP
    COMP -->|HTTPS + JWT /gw/*| GW[NGINX + auth sidecar]
    COMP -->|ZeroMQ direct TCP<br/>CURVE session keys| UMRS
    GW -->|HTTP| UMRS[UMRS server<br/>front-end]
    UMRS --> PG[(Postgres + pgvector)]
    UMRS --> S3[(S3: SeaweedFS 4.47)]
    UMRS -->|sbatch| SLURM[Slurm]
    UMRS --> K8S[Kubernetes]
    UMRS --> FV[frontend venue<br/>rootless Podman sandbox<br/>remote agent session]
    SLURM --> MRV[mini-RiVault on a GPU node<br/>podman-compose: vLLM + LiteLLM + NGINX + BentoML vision<br/>offline at boot · EgressGuard]
    K8S --> MRV
    MRV -->|presigned / STS| S3
    FV -->|credential-injecting proxy| PROV[LLM endpoint or provider]
    UMRS -.registry.-> LMCP
```

読み方: コンソールはワークステーション上のコンパニオンと通信します。コンパニオンは、
エッジ経由の HTTPS（制御プレーン）と ZeroMQ（ファイル、ジョブ、モデル、ワークフロー）で
UMRS に到達します。UMRS は、自身が起動するすべてのジョブ、モデルサーバー、リモートセッションの
親です。

**現在のトランスポート**（D-01）: チャット、MCP、およびすべてのナレッジ／セッション／カタログ／
プロジェクト系では、エッジ経由の HTTPS が必須です。ZeroMQ（umrs-front では制御 50110 +
データ 50111–50118、直接 TCP、SSH トンネルなし）は、クライアントのトランスポートモードが
許す場合（`r4/src/r4/config.py`）、ファイル、ジョブ、モデル、ワークフロー、埋め込みエクスポートを
伝送します。CURVE セッションキーは、JWT から `r4 auth login` で発行されます。
umrs-front は ZeroMQ 認証を `session` モードで実行します。ADR-001、ADR-003、ADR-014、ADR-018。

**3つの永続プレーン**

| プレーン | 権限を持つ対象 | 所在 |
|---|---|---|
| Postgres（+ pgvector） | ジョブ、試行、エンドポイント、モデル、プロジェクト、ナレッジグラフ + ベクトル、データカタログ、セッションジャーナル、信頼、許可、監査、A2L | `umrs/src/umrs/migrations/`（0001 から始まる番号付き。最大の番号のファイルが最新） |
| S3 | raw アップロード、試行ごとの出力、バンドル、RAG ペイロード | `S3_BACKEND` 抽象化（ADR-055）: 現在サポートされるプロファイルは SeaweedFS 4.47 をデプロイし、umrs-front では 2026-09-14 から使用しています。MinIO はサポートアダプター／レガシー互換パスであり、他のプロファイルのサーバーではありません（D-17）。2026-10-01 から、プロジェクトはロケーターによって独自のオブジェクトストア / Postgres を結び付けられます（ADR-077。files API、ワークフロー実行、アーティファクトがこれに従う。rccs login1 のテストペア、`umrs/deploy/extdb/`）。事前署名済み URL は計算内部でのみ使用。ユーザーごとの `s3cfg` の配布は縮小中です（D-16）。ADR-128 D-2（実装は未完了）は、UMRS 経由のリレーを引き続き利用可能とし、直接転送を、S3 の一般的なバイパスではなくサイトポリシーによる選択肢として定義します。UMRS は、ストアの認証情報を渡さずに、オブジェクトへの直接アクセスを認可します。直接転送はオブジェクト単位にスコープされ、サイトポリシーによってのみ有効になります。 |
| ユーザーレコード | 役割、Slurm アカウント、プロジェクト、クォータ | ベニュースコープのレーンが配線されている場合は Postgres 優先で読み取り、オフラインのブートストラップ／リカバリー／フォールバック用に `user_files/` 配下の JSON を保持。書き込みは JSON と Postgres に二重書き込みします（D-06、migration 0110/0113） |

## 3. 構成要素 — 目的 · 仕組み · コード · 本番 · ギャップ

### 3.1 R4 コンソールと CLI（ユーザープレーン）

- **目的**: 研究者が常時使う画面。`r4 console` が主たる画面で（OpenTUI v3 バイナリー。
  ルート `work`、`tasks`、`knowledge`、`catalog`、`sessions`、`loop`、`research`、`code`、
  `infrastructure`、`settings`）、CLI（`r4/src/r4/_cli/`、約65グループ）がスクリプト用の画面です。
  VS Code 拡張、Web コンソール、Jupyter magic は副次的なものです（D-25）。
- **仕組み**: `r4 console` は、セットアップ済みチェックアウト由来の `r4` である場合
  （`make install`。2026-09-25 以降）、そのチェックアウトの Bun ソースを実行し、それ以外では
  コンパイル済みバイナリー（`r4 tui install`、sha256 検証済み）を実行します。
  Python コンパニオンへは JSONL によるブリッジプロトコル v1 で接続し、エディタークライアントは
  `r4 acp` 経由でアタッチします（ADR-042）。
- **コード**: `packages/r4-tui-v3/`、`r4/src/r4/_cli/`、`r4/src/r4/client.py` + サブクライアント
  （`rag`、`data`、`mcp`、`job`、`models`、`workflows`、`vision`）。
- **本番**: GitHub リリース（`v0.2.0-rc1`、8アセット）にプラットフォーム別バイナリーがあります。

リンク: [console README](../packages/r4-tui-v3/README.md) · [コンソールリファレンス](r4/TUI_REFERENCE.md) · [CLI リファレンス](user-manual/13-cli-reference.md) · [core-flows UI 計画](development/r4-tui-core-flows-ui-plan-2026-09-15.md)

### 3.2 コンパニオンエージェント、スキル、コンテキスト、セッション

- **目的**: 設計におけるエージェントハーネス（D-26、D-28）: ツール呼び出し、計画、実行、
  エラー回復、サブエージェント、権限の段階、環境プローブ、フィードフォワードガイド、
  品質センサー、ステアリング。
- **スキル**: すべての場所で Agent Skills の `SKILL.md` 形式を採用。
  `r4/src/r4/companion/builtin/` に27の組み込みグループ（research、research_loop、teamup、hpc、
  umrs、workflow_ops、model_management、vision、paper-writing skills など）、
  ユーザースキルは `~/.config/r4/…/skills/` 配下、プロジェクトスキルは `.r4/skills/` 配下。
  UMRS スキルレジストリー（`/umrs/skills`）もあります。カタログバンドルにはまだ含まれず、
  スキルごとのテストもありません（D-27）。
- **コンテキスト**: アクティブモデルからトークン予算を導出し、80 % で圧縮し、
  グラフ選択（`knowledge_selection.py`）によるカタログ取得と、取得書き込みゲート
  （`open` / `pinned` / `disabled`）を行います。
- **セッション**: ワークステーションの SQLite ストアを Postgres にミラーリング
  （`companion_session_snapshots`、migration 0080）。アーカイブは信頼の失効を連鎖実行します（0079）。
  チャットターンの同一性と `fork(from_turn)` は ADR-057（Proposed）であり、2つの権威が残っています
  （レビュー F2、D-30）。
- **認可の段階**（2026-11-09、ADR-104 amendment 3）: モードは `chat|plan → auto_safe` と
  `autopilot → trust` として導出されます。chat/plan は読み取り専用ツールを自動実行し、
  その他の呼び出しでは確認します。autopilot は、監査注記を付けて、ローカルの削除以外の
  すべての権限プロンプト、taint プロンプト、任意の組織ポリシープロンプトに自動応答しますが、
  認識されたユーザーファイルの削除／worktree 削除の前には確認します。明示的な拒否と
  バックエンド／サンドボックスの認可は維持されます。`knowledge_graph_decide` が人間の承認を
  作り出すことは決してなく、変更が正当かどうかは UMRS の actor/proposal 規則が依然として決定します。
- **コード**: `r4/src/r4/companion/`（`agent.py`、`tools.py`、`permissions.py`、`context.py`、
  `context_budget.py`、`skills.py`、`session*.py`、`harness/`、`knowledge_tools.py`、
  `knowledge_graph_tools.py`、`knowledge_write_gate.py`）、`umrs/src/umrs/companion_trust/`。

リンク: [companion 規則](../.github/instructions/companion.instructions.md) · ADR-028 · ADR-035 · ADR-037 · ADR-039 · ADR-050 · ADR-057

### 3.3 リモートエージェントセッション（frontend venue）と推論プロキシー

- **目的**: 設計におけるリモートエージェントセッション（D-09）。フロントエンド上の CPU-only
  サンドボックスで同じコンパニオンを実行し、コンソールからアタッチでき、ユーザー JWT や
  プロバイダーキーを保持しません。
- **仕組み**（ADR-046 Amendment 2、2026-09-21 にリポジトリ側へ実装）:
  `POST /umrs/companion/sessions/{sid}/venue/start` が永続的な `frontend_session` ジョブを投入します。
  ワーカー（`r4 venue worker`）は `egress-net` 上の rootless Podman サンドボックスで実行され、
  D-7 分離セルフテストに合格し、lease-token レールを通じて所有者のミラーリングされたスナップショットを
  取得し、キューに入ったターンを実行し、部分的なテキストをハートビートで通知し、ツール承認を
  永続的な T4 インテントとして発行して所有者が任意のクライアントから回答できるようにします。
  レールは、発行されたアイデンティティを使って `workflows` と `jobs` のファミリーだけを
  再ディスパッチします（`RAIL_GW_FAMILIES`、D-42）。プロバイダー呼び出しは、認証情報を注入する
  推論プロキシー（`umrs/src/umrs/infer_proxy/`）を通じて外部へ出ます。プロキシーはリクエストごとに
  封止されたソースを開封します。
- **コード**: `umrs/src/umrs/venues/`、`umrs/src/umrs/api/companion_venue.py`、
  `umrs/src/umrs/jobs/frontend_session_backend.py`、`r4/src/r4/venue_worker.py`、`venue_rail.py`、
  `venue.py`。TUI ピッカー／ウォッチャー。Ansible `frontend-venue*.yaml`（キーペア、`egress-net`、
  ピン留めイメージ、`umrs-infer`）。
- **本番**: ライブの各段階（タグ `frontend_venue` を指定した converge、最初のセッション開始レシート）は
  所有者側で行われます。nftables の下り通信ガードは特権操作かつオプトインです
  （rootless にはホストフィルターがありません）。ワーカーベニューは `POST /{sid}/venue/pause|resume` を
  公開し、一時停止中もサンドボックスを稼働させたままにします。チャットセッションの一時停止は、
  引き続き意図的にサポートされません（ADR-065）。Venue は `frontend` と `cluster:<name>` です。
  CPU-only venue や trusted-host venue はありません（D-48、D-49）。

リンク: [リモートセッション TUI wave](development/remote-session-tui-wave-2026-09-21.md) · [認証情報／下り通信計画](development/remote-session-credential-egress-plan-2026-09-09.md) · ADR-046 · ADR-051

### 3.4 研究ループ、チーム、プロジェクト、ワークフロー

- **ループ（D-32）**: サーバーホスト型エンジン `umrs/src/umrs/knowledge/loop.py`
  （目標 → 計画 → 取得 → 仮説 → 実験 → 分析 → 発見 → メモリー）は、`research_loop_job` 種別で
  ホストされます（ADR-036。ループごとに1ジョブ、attempt = 1回のホスト型実行、LOST → 再キューで
  保存済み反復から再開）。発見は出所情報付きのナレッジアーティファクトとして発行されます。
  クラスター venue の経路（`cluster:<site>` → Slurm → `cluster_loop_entry.py`、状態は
  `/gw/loopjob/*` HMAC レーンで返送）は、2026-09-10 にライブ検証されました。クライアント側の
  トラッカーも残っています（`companion/science_loop.py`、`research_loop/orchestrator.py`、
  `agent/research_director.py`）。出力はループ状態から生成される Markdown レポートであり、
  カタログを根拠とする論文ではありません（D-45）。ADR-066 の ask ポリシーには、実動作する
  トリガークラスと成熟度段階のプリセットがあります（D-33）。ADR-067 は、プロジェクトごとの
  壁時計時間の上限と測定された GPU 時間の上限を反復の境界で適用し、管理者へ永続的に通知します（D-36）。
- **チーム（D-29）**: Team Engine SPI（`packages/r4-teamengine-spi/`、ADR-072 を通じて
  採用された ADR-020）が唯一の決定シームです。ネイティブエンジンは、設計の
  planner/experimenter/analyst/reviewer ロールを既存の teamup ランタイムへ変換します。
  LangGraph は外部アダプターであり、コンパニオンのサブエージェントはターン内の委任です。
  したがって、これらは競合する4つのチーム機構ではなく、単一スタックの各層です。
- **プロジェクト（D-31）**: `r4 project create / switch / import / init / verify / readiness / plan / status / loop / export`
  （`ingest` / `understand` は非推奨エイリアスとして残存）。所有者の帰属を持つ永続的な
  セルフサービスプロジェクトです（ADR-051、`umrs/src/umrs/api/projects.py`）。
- **ワークフロー（D-08）**: R4 が作成し（`r4 workflow`、`workflow_lint.py`、
  `workflow_graph.py`）、UMRS が登録・実行します（`umrs/src/umrs/workflow/`、`pipeline_sdk/`、
  ジョブ種別 `WORKFLOW_RUN`、スキーマ 2.0.0、`manual_gate` を含む7種類のステップ。ADR-021）。
  決して混同してはいけない3つのスパインがあります。UMRS ワークフロー、研究ループ、
  コンソールのローカル「Research DAG」デモルートです。

リンク: ADR-009（Proposed） · ADR-016 · ADR-020 · ADR-021 · ADR-036 · [ユーザーマニュアル第26章](user-manual/26-autonomous-research.md)

### 3.5 UMRS サーバー、永続ジョブ、オーケストレーション（基盤）

- **目的**: UMRS は、自身が起動するすべてのものの親であり、永続状態の権威です
  （D-12 プロセスモデル）。
- **仕組み**: `server_umrs.py` は `site.yaml` + `.env` から起動し、ZeroMQ の
  `MessageQueue`（制御 + ユーザーごとのデータソケット。有効時は CURVE/ZAP）と、FastAPI HTTP sidecar を
  起動します。sidecar の明示的なルーターレジストリーは、レーン分類された45の API ファミリー
  （現在の `FAMILY_LANES` レジストリーで stable 7、beta 32、internal 6）をマウントします
  （`umrs/src/umrs/server/http_sidecar.py`。ADR-053。`/umrs/context` が
  唯一指名された休眠ファミリー、ADR-056）。ジョブは、コミットポインター、ジョブごとに1つの
  アクティブ試行、再起動時の LOST + 再キュー、試行ごとの実行マニフェスト、executor を基盤とする
  再現を備える Job/Attempt セマンティクスに従います（ADR-002 + amendment）。ジョブ種別:
  インデックス構築、埋め込みバッチ、パイプライン実行、ワークフロー実行、エンドポイントの
  プロビジョニング／アップグレード、モデルダウンロード、データ取り込み、ナレッジの
  ingest/understand/embed/verify/export/reindex、コンパニオンワーカー、フロントエンドセッション、
  研究ループ、vision infer、batch infer、モデル評価、fine-tune（ADR-044、ADR-047）。
  **2026-11-20 に実行境界を明確化:** 登録されている `embedding_batch`、`pipeline_run`、`fine_tune` の
  名前はすべて `_UNDISPATCHABLE_JOB_TYPES` に含まれています。永続ディスパッチバックエンドが
  存在しないため、公開投入は拒否されます。これらは独立した実行選択肢ではありません。
- **オーケストレーション**: ジョブごとに1つの `execution_authority`（ADR-004）。Slurm 経路は、
  `slurm_podman_backend.py` がサイトの `serve-model.slurm` ラッパーを投入し、そのラッパーがノード上で
  podman-compose プロファイル（`harness`、`vllm`、`vision-bentoml`）を実行します。
  `slurm_backend.py`（Singularity）はレガシーですが存在します（D-12）。`kubernetes_backend.py`、
  `compose_backend.py`（単一ホスト開発）、ハイブリッドコンポーザー、
  `orchestrator/site_profiles/` 配下のサイトプロファイルもあります（ADR-045 の venue 可搬性:
  ジョブ専用の podman 設定、プライベートネットワークプール、終了ジョブの GC、
  共有ファイルシステムへのイメージステージング）。
- **アカウントとポリシー**: ユーザーレコードは、レーンが配線されている場合に Postgres
  優先で読み取り、JSON をブートストラップ／リカバリー／フォールバックに使用して二重書き込みします。
  `umrs-server admin` は、オフライン JSON ブートストラップ／リカバリー契約を保持します
  （登録、トークン、Slurm アカウントの結び付け）。ADR-112 D-1/D-2 は ADR-069 の Slurm
  部分を、宣言された personal/service アクセスモードと個人アロケーションの帰属で置き換えました。
  S3/k8s のマッピングは変更ありません。ユーザーごとのエージェント CPU プロセス上限、ディスク上限
  （ADR-051）。アセットとソースの許可（ADR-041）、コンパニオンの信頼（ADR-035）。
  プロジェクトごとの壁時計時間と測定された GPU 時間の予算が存在します（ADR-067、D-36）。
- **コード**: `umrs/src/server_umrs.py`、
  `umrs/src/umrs/{core,server,api,jobs,orchestrator,admin,shared,grants,companion_trust,scheduler,slurm}`。
- **本番**: プロファイルごとに podman compose 経由のコンテナー。umrs-front では
  **クラスターごとに独立したサーバー**を実行します（D-47）。

リンク: ADR-002 · ADR-004 · ADR-007 · ADR-008 · ADR-043 · ADR-044 · ADR-045 · ADR-047 · ADR-048 · ADR-053 · ADR-056 · [ランタイム仕様](architecture/runtime/UMRS_CORE_RUNTIME_SPEC.md)

### 3.6 mini-RiVault — GPU ノード上のモデル

- **目的**: 設計における自己デプロイ型 LLM / Vision / VLM サーバー（D-10）。
  エンドポイントごとに、EgressGuard を備えたモデルサービング用サンドボックスを1つ持ちます。
  共有の常駐デーモンではありません。
- **仕組み**: `ENDPOINT_PROVISION` ジョブが（Slurm/K8s/Compose で）割り当てを行い、ラッパーが
  compose スタック（vLLM + LiteLLM + NGINX + CoreDNS。SAM3 / MAE / HMAE には BentoML vision サービス）を
  起動します。準備状態は `/v1/models` に対する明示的なプローブで確認し、モデルは事前ステージングされ、
  コンテナーは起動時にオフラインであることを表明します。層は `system`（ウォーム、下り通信なし） /
  `project` / `user`（オンデマンド、EgressGuard 許可リスト）です。UMRS は `/umrs/llm/v1/*` を
  エンドポイントの LiteLLM にプロキシーし、エイリアスの書き換えと使用量の計上を行います
  （`umrs/src/umrs/api/llm.py`）。Vision 対応の LLM アーキテクチャーはモデルレジストリーで検出され、
  vLLM で提供されます。文書化された VLM エンドポイントクラスはまだなく（D-10）、LLM / vision /
  埋め込みをまたぐ単一の推論契約もありません（D-11）。
- **モデルサンドボックスの外部**: ナレッジ検索／RAG は **UMRS ナレッジサービス**が提供し（セクション 3.7）、
  エージェントセッションはオプションの **R4 セッションアドオン**が提供します。どちらも mini-RiVault の
  コンポーネントではありません。前述の S3/Postgres ストレージ境界は変わらず、クライアントが S3、Postgres、
  vLLM、LiteLLM に直接到達することはありません。
- **モデル**: レジストリーのスコープ（system/project/user）、バージョン、能力検出、保護された
  モデルステージングが存在します（`umrs/src/umrs/model_registry/`）。変換は仕様のみで、
  実行バックエンドはありません。認定スキーマとプロビジョニング時の検索は存在しますが、通常の
  認定書き込み側がありません。本番では現在、認定行がない場合に warn モードを使用します。
  ステージングには、下り通信を許可リストで制御した `MODEL_DOWNLOAD` 永続ジョブだけを使用します。
  ユーザー画面には `r4 model stage / list` と `r4 endpoint up / down / list` があります。
- **コード**: `umrs/src/umrs/mini-rivault-llm/`、`umrs/src/umrs/orchestrator/`、
  `umrs/src/umrs/vision_service/`、`umrs/src/umrs/model_registry/`、
  `umrs/src/umrs/api/{llm,endpoints,models,vision}.py`。
- **本番**: RCCS および AI4S ノードで Slurm + podman-compose。bdrt（dgx-spark）は netavark を使い、
  ノードごとに1つの mini-RiVault（静的ホストポート）、ベンダー同梱の podman-compose を使います。
  ホットモデルには専用ビルドがあります。

リンク: ADR-006 · ADR-015 · ADR-045 · [mini-RiVault ランタイム README](../umrs/src/umrs/mini-rivault-llm/README.md) · [HPC デプロイ規則](../.github/instructions/hpc-deployment.instructions.md)

### 3.7 ナレッジスパイン、ベクトル、データカタログ、バンドル（カタログの構成要素）

- **取り込み（D-38）**: `r4 project import` → `POST /umrs/knowledge/upload` が、バイト列を S3 の
  `knowledge-uploads/<project>/…` にステージングし、`KNOWLEDGE_INGEST` →
  `KNOWLEDGE_UNDERSTAND`（IR へ解析: 文書、コード、ノートブック、OCR）→ `KNOWLEDGE_EMBED`
  （チャンク → `knowledge_node_embeddings`）→ `KNOWLEDGE_VERIFY`（検証器レジストリー →
  信頼度レポート、readiness ゲート）を投入します。リモートソース（`http_url`、`git_repo`）の取得は、
  下り通信が管理された取り込みジョブ内でのみ行われます（ADR-015）。
  `umrs/src/umrs/knowledge_graph/` でエンティティ／関係を抽出し、オントロジーはレジストリーテーブルと
  閉包推論を持つ型付き契約として扱います（ADR-049。migration 0091）。
- **グラフ**: `knowledge_nodes` / `knowledge_edges` は `graph_id` でスコープされ、
  `knowledge_graphs` レジストリーが所有権、ライフサイクル（アーカイブ。削除はしない）、
  オントロジー結び付けを管理します。proposals テーブルもあります（migration 0069）。
  エージェントによる変更は、記録されたユーザー決定を要求するサーバー側ガードを通過します。
  `knowledge_build_from_context` は、取得ゲートの下でセッション履歴からナレッジを構築します
  （ADR-050）。可視性層 `project | system | ambient` が、rag / graph / embeddings / catalog の
  各レーンの読み取りを制御します（migration 0092/0093）。proposed/established の2階層、撤回、
  スキルへの昇格は存在しません（D-35）。
- **ベクトル（D-14、D-15）**: Postgres + pgvector — `memory_vectors`（HNSW、cosine）と
  `knowledge_node_embeddings`。バッチ埋め込みは `umrs/src/umrs/inference/embeddings.py`
  （sentence-transformers。トモグラフィーと vision には MAE/HMAE/ResNet）。
  クエリー時の embedder は `api/rag_service.py`（デフォルト `all-MiniLM-L6-v2`）。
  `vector_version_store` は生成モデルと再埋め込みジョブを追跡します。ハイブリッド検索
  （ベクトル + BM25、RRF）、cross-encoder による再順位付けを行います。動画はモダリティ検出のみです。
- **データカタログ**: `catalog_objects`（Postgres、migration 0054）には要約、タグ、モダリティ、
  抽出テキスト参照があり、全文検索を備えます。`/umrs/catalog/{search,read,stats}`。
  コンソール向けには `asset_index/` 読み取りモデルがあり、`/catalog` に提供されます。
  A2L 系譜（`umrs/src/umrs/a2l/`、ADR-034）もあります。これは Scientific Catalog ではなく、
  *データ*カタログです（D-39）。
- **バンドル（D-40）**: `KNOWLEDGE_EXPORT` ジョブ → `r4-kb` v1.2（アーティファクト、IR 文書、
  ノード、エッジ、埋め込み、カタログ行、A2L リンク。SHA-256 マニフェストハッシュ + HMAC 署名）。
  整合性検証とプロジェクトの再ターゲット付きでインポートできます。受け入れバージョンは 1.0–1.2 です。
  生のソース資料は、owner/admin、licence、機密データの確認、秘匿化の各ゲートの下で、
  エクスポートごとに明示的にオプトインすることでサポートされます（ADR-032 補遺）。
  ナレッジのみのエクスポートがデフォルトのままです。カタログメンバー／バージョンの完全な往復と
  スキル／MCP 定義の完全な往復は未解決です。contributors と licence は、ベストエフォートの
  カタログメタデータとして扱われます（D-39、D-40）。
- **コード**: `umrs/src/umrs/knowledge/`、`knowledge_graph/`、`knowledge_model/`、
  `scientific_memory/`、`embeddings_api/`、`search_api/`、`evidence/`、`experiment_registry/`、
  `data_catalog/`、`asset_index/`、`a2l/`、`api/knowledge*.py`、`api/catalog*.py`、`api/rag*.py`、
  `api/bundle_restore.py`。クライアント: `r4/src/r4/knowledge*.py`、`knowledge_bundle.py`、
  `knowledge_explorer/`。

リンク: ADR-011 · ADR-013 · ADR-017 · ADR-024 · ADR-026 · ADR-027 · ADR-031 · ADR-032 · ADR-041 · ADR-049 · ADR-050 · [ユーザーマニュアル第27–28章](user-manual/27-knowledge-management.md)

### 3.8 MCP サーバー、Hatch レジストリー、EgressGuard

- **レジストリー（D-19）**: `umrs/src/umrs/mcp/` ストア + `/umrs/mcp/*`
  （登録、一覧、ツール、検索、呼び出し、ヘルス。サーバー URL の SSRF ガード）。
  二重登録は `hatch-*` 名へ収束しました（ADR-029）。companion-only ツールは companion スコープのままです
  （ADR-030）。placement や trust-class のフィールドはありません（D-21、D-24）。
- **Hatch / Hatchling（D-20）**: `r4 mcp hatch search / install / connect / create / share`。
  パッケージは、`hatch.json` + `server.py` を含み、`create_server()` を公開するディレクトリです。
  R4 の hatch ランタイムブリッジは、各パッケージの起動、再起動、タイムアウト、監査を行います。
  デフォルトレジストリーは `mcp-servers/hatch-registry/` で、6つのパッケージ —
  `platform-tools`、`rag-search`、`knowledge-tools`（プラットフォームへのループバック HTTP）、
  `rikyu-hpc`、`rikyu-docs`、`fugaku`（ベンダーサーバーを囲む stdio アダプター。
  特権ツールは登録時にフィルター。ADR-022、ADR-023 の強化契約 C1–C10）— があります。
  umrs-front のデフォルトランタイムは `/opt/umrs/mcp-runtimes` 配下に存在します
  （特権 Ansible の運用周期）。
- **プラットフォーム MCP サーバー**: `mcp-servers/src/r4_mcp/servers/` — filesystem、database、
  webfetch、code、platform、rag-proxy、vision。stdio と SSE トランスポート。ツールごとの機能フラグ。
- **EgressGuard**: デフォルト拒否の外向きプロキシー。下り通信が可能な唯一のクラス
  （`MODEL_DOWNLOAD`、`KNOWLEDGE_INGEST`、project/user 層エンドポイント、MCP 下り通信）に対して、
  ドメイン許可リスト、コンテンツスキャン、監査を提供します。Slurm ノードでのサイトレベルの
  TCP 遮断は運用者次第です（PLATFORM_CONTRACT 3.4）。強制ポイントの収束は ADR-040（Proposed）です。
- **コード**: `umrs/src/umrs/mcp/`、`umrs/src/umrs/api/mcp*.py`、`mcp-servers/`、
  `r4/src/r4/integrations/hatchling.py`、`r4/src/r4/mcp.py`、`umrs/src/umrs/security/`。

リンク: ADR-015 · ADR-022 · ADR-023 · ADR-029 · ADR-030 · ADR-040 · [mcp-servers README](../mcp-servers/README.md) · [hatch-registry README](../mcp-servers/hatch-registry/README.md)

### 3.9 エッジ（NGINX + auth sidecar）

- **現在の目的**: HTTP トラフィックの単一の外部入口。`auth_request` を使って JWT
  （管理者発行の HS256 または OIDC RS256）を検証し、ルートクラスごとにレート制限し、
  `/gw/*` を UMRS のファミリーにプロキシーし、Range/HEAD による UMRS ダウンロードを
  ストリーミングし（ADR-115 S1 によりサイドカーの事前署名／X-Accel チェーンは削除）、
  ログイン時に ZeroMQ セッション認証情報を発行し、Postgres に監査記録を書き込みます。
  規則上ステートレスです。
- **設計上の位置付け（2026-09-22、ADR-059 で決定）**: NGINX + auth-sidecar プロセスは
  **UMRS のエッジプロセスです**。UMRS の下で HTTPS コントロールプレーンと ZeroMQ
  データプレーンのトランスポートが共存します。D-01、D-02、D-50 は、この設計修正により
  **実装済み**であり、将来のエッジ決定ではありません。エッジは引き続き必須であり、
  バイパスされることは決してありません。
- **コード**: `gateway/nginx/`（ルートテーブル `conf.d/server.conf`）、`gateway/sidecar/main.py`。
  umrs-front のポート 443 では Apache HTTPS リバースプロキシー（特権運用周期）。

リンク: ADR-003 · ADR-014 · ADR-059 · [gateway README](../gateway/README.md) · [エッジ ↔ sidecar 境界](architecture/boundaries/GATEWAY_SIDECAR_BOUNDARY.md)

## 4. デプロイ

規則: 管理対象ホストにはすべて Ansible を使い、場当たり的な SSH は使用しません。
ホストのチェックアウトは読み取り専用のデプロイ入力です（ADR-019 amendment。夜間 converge check は
ドリフト時に issue を作成）。コマンドの正準情報: [deployment-operations.instructions.md](../.github/instructions/deployment-operations.instructions.md)。
`deploy/ansible/bootstrap.sh` のプロファイル: `generic`、`rccs-cloud`、`bdrt`、`octopus`、
`atom-k8s`、`umrs-front`（+ クラスターごとの `umrs-front-{rccs,ai4s,bdrt,octopus}`）。
サイト設定を含むデプロイルートは `umrs/deploy/` 配下です。*（2026-11-07:
Ansible プロファイルと converge ワークフローは開発リポジトリに属します。公開リポジトリには、
`deploy/standalone/` のスタンドアロンスタックが同梱されています。[第29章](user-manual/29-standalone-deployment.md)を参照。）*

| プロファイル | 内容 | 注記 |
|---|---|---|
| `umrs-front`（data0） | マルチクラスターのフロントエンド: クラスターごとに独立した UMRS スタック（RCCS + AI4S が稼働中。bdrt + octopus は定義済み）。それぞれ独自のエッジポート、Postgres、オブジェクトストアを持つ | 2つの運用周期による converge — main（sudo なし、`rescued=0` で終了必須）が特権アーティファクトを検査し、別の特権実行が Apache TLS とデフォルト MCP ランタイムを所有。umrs-front のオブジェクトストアは SeaweedFS 4.47（2026-09-14 から使用）。frontend venue タグ `frontend_venue`。ロールバック変数、日次の userland バックアップ、`.deployed.json` レコード。クライアントは直接 TCP の ZeroMQ 50110–50118 を使い、SSH トンネルは使わない |
| `rccs-cloud` | login-direct の単一クラスター: ログインノード上の UMRS、ローカルの Slurm | 復旧ランブックは `docs/admin/operations/` にある |
| `bdrt` | ログインノードから data0 へのリバース SSH トンネルの背後にある dgx-spark クラスター（ADR-018） | netavark、ベンダー同梱の podman-compose、ノードごとに1つの mini-RiVault |
| `octopus`、`hpbd-atom` | 衛星プロファイル | 同じコンポーネントセット |
| `atom-k8s` | Kubernetes プロファイル（Kind/K3s） | `k8s` 実行権限 |
| `n8n/` | エッジルートを呼び出す任意のワークフロー自動化ブリッジ | コアのデプロイグラフには含まれない |

環境の原則: すべてのデプロイは `site.yaml` + `.env` です。規模の変更はコードではなく設定で行います。

## 5. テストとガバナンス

- **バリデーター**: `tools/enforcement_maturity_scorer.py` に24個が登録され、スコアカードは
  `A:24 B:0 C:0 D:0`、390テスト（2026-09-22 実行）。import 境界、contracts fence、DTO 等価性、
  スキーマバージョントラッカー、古い名前、設定ドリフト、例外ガバナンス、トレーサビリティ、
  ADR リンク、文書健全性ゲート、複雑度と lint のベースライン（ラチェット、ADR-052）、
  import 衛生（ADR-053）、画面の特性化を含みます。
- **ローカルゲート**: `bash scripts/ci-lint-local.sh` — シークレットスキャン → ruff lint + format → 複雑度（最大9、xenon、lizard、shellcheck）→ 境界バリデーター → コンポーネントごとの pytest。`--umrs-changed` は、ポインター間のサブモジュール差分を実行します。`ALL CHECKS PASSED` と表示されなければなりません（[developer.md §3](onboarding/developer.md#3-first-green-gate)）。
- **GitHub CI**: セルフホストランナー上の `ci.yaml`。夜間 E2E、compose E2E、デモ CI、
  コンテナービルド、TUI バイナリー。`converge-umrs-front.yaml`（`workflow_dispatch` の check/apply +
  夜間 no-op check）。*（2026-12-05、ADR-107 O-3: converge、Ops Watch、Service Status、e2e-demo-ci、
  ベンチのワークフローはプライベートな `mnagaso/r4-ops` へ移りました。このリポジトリにはコードの CI が残ります。）* *（2026-11-07: これは開発リポジトリの CI を記述しています。
  公開リポジトリでは `.github/workflows/ci.yaml` だけを GitHub ホストランナー上で実行します。）*
- **スイートの規模（最後に記録された実行）**: r4 3,332（2026-09-21）、umrs 5,142 と既存の
  環境由来の赤1件（`test_connection_profiles`。ホストの `s3_url` が
  `~/.config/umrs/connections/` にある場合）（2026-09-21）、bun console 1,044（2026-09-21）、
  リポジトリルート belt 1,299 pass / 207 skipped（2026-09-15。E2E レーンは
  `R4_RUN_E2E=1` でオプトイン、ADR-054）、gateway sidecar 30、r4-contracts 179、
  mcp-servers 202（2026-09-13）。ルートインベントリー 362。
- **Codacy**: 編集したすべてのファイルを分析します。
- **文書**: living-documentation ポリシー。文書健全性ゲートは `docs/adr/` 配下で厳格、
  その他ではラチェット方式です。

## 6. 最近の変更

（2026-11-07: このセクションは以前、2026-09-22 の作業キューを保持していましたが、現在は日付付きの
変更だけを列挙します。未完了の作業は[ギャップ分析](R4-UMRS-GAP-ANALYSIS-2026-09-22.md)の
ギャップ行で追跡されます。）

- 2026-10-02: **rccs GB10 ステップレーンが開き、研究者がセルフサービスで提供可能に**
  （ADR-074 R3–R5。ADR-079）。プロジェクト独自の CNN 動画パイプラインが、許可リストに登録された
  プロジェクトイメージを使ってレーン上で実行されます。研究者は管理操作なしで、
  `r4 bucket create` → `r4 files upload --bucket` → `r4 workflow upload|trigger` →
  `r4 workflow results` / `r4 files download --recursive` を実行できます。
- 2026-10-01: **プロジェクトごとの外部ストレージ**（ADR-077）: プロジェクトはロケーターによって
  独自の S3 / Postgres を結び付けます（`r4 project storage`）。デプロイルートの例は
  `umrs/deploy/extdb/` にあります。
- 2026-09-22: **設計リセット**: [R4-UMRS-DESIGN.md](R4-UMRS-DESIGN.md) を採用し、
  それとの距離を[ギャップ分析](R4-UMRS-GAP-ANALYSIS-2026-09-22.md)で示しました。
  ADR-059…063 と命名決定により phase 0（トランスポートとエッジ、トポロジー、
  サンドボックスプロファイル、モデルの局所性、命名）が完了しました。
- 2026-09-21: **コンソールからのリモート（frontend-venue）セッション**（ADR-046 Amendment 2）。
- 2026-09-15: `v0.2.0-rc1` にタグ付け。構造強化（ADR-052/053/054/056）。
- 2026-09-14: umrs-front で SeaweedFS が MinIO を置き換え（ADR-055）。

## 7. 用語集

[architecture/design/glossary.md](architecture/design/glossary.md) を参照してください
（2026-09-22 書き換え。設計用語とそれに対応する実装を記載）。

---

*更新規則*: アーキテクチャの各 wave で再生成します。編集時に、ツリーとの照合と、
件数を記載したコマンドの実行によって事実を再検証します。問題があれば、同じ wave で文書を修正します。
