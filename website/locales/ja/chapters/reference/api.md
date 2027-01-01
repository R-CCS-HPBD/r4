<!-- r4-source-sha256: 25243693b11452b247d6beae75ffacd0aa994be273f152ebc66876547cfb97a8 -->

# 設計：API

> **2026-09-22 更新（設計リセット）**。現在のファミリーとプロトコルの修正は 2026-12-03 まで反映済み。§2–§3 は 2026-10-18 に修正
> （ハードニング H-10.1 のフォローアップ：`pipelines` と `verification` のファミリー、
> ならびに `/gw/pipelines` ロケーションは削除され、`buckets` と
> `scientific-catalogs` が `v1beta` の行から抜けていた）
> **対象読者：** 開発者、アーキテクト、コントリビューター
> **ステータス：** 正準 API リファレンス — 現在存在する公開面。
> 上記の日付時点で、`umrs/src/umrs/api/*.py`（ルータープレフィックス）、
> `umrs/src/umrs/server/http_sidecar.py`（マウントされているもの）、
> `umrs/src/umrs/shared/lanes.py`（レーン）、および
> `gateway/nginx/conf.d/server.conf`（エッジルートテーブル）と照合して検証済み。
> 設計目標は、ZeroMQ 上の単一のバージョン管理された公開
> R4–UMRS プロトコルである（
> [R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)のギャップ行
> D-01、D-04）。コマンドレベルの詳細：[CLI リファレンス](../../user-manual/13-cli-reference.md)、
> [SDK リファレンス](../../user-manual/14-sdk-reference.md)。

---

## 1. 現在の公開面

| 公開面 | プロトコル | エントリー | 認証 |
|---|---|---|---|
| エッジ | HTTPS + JWT | `/gw/<family>/*`（NGINX + auth-sidecar エッジ上。umrs-front では前面に Apache 443） | `auth_request /auth/validate` をすべてのルートで適用 |
| UMRS HTTP サイドカー | HTTP（内部） | `/umrs/<family>/*`、3 レーンにわたる 45 ファミリー | `X-User-ID` + `X-Verified-*` と HMAC（strict モード） |
| UMRS ZeroMQ | 文字列コマンド、`session` モードの CURVE + ZAP | 制御ソケット + ユーザーごとのデータソケット | コマンド内の JWT。session-CURVE キー |
| ブリッジ | JSONL JSON-RPC、プロトコル v1 | コンソール ↔ コンパニオン、ローカル | なし（ローカルプロセス） |
| ACP | JSON-RPC（独自語彙） | `r4 acp`（エディター向け） | ローカル（ADR-042） |
| ワーカーレール | HTTP、リーストークン | `/umrs/companion/sessions/{sid}/rail/*` | `_rail_identity.py` |
| 推論プロキシ | HTTP(S)、セッショントークン | フロントエンドベニュー → プロバイダー | リース + 封印されたソース（ADR-046） |
| mini-RiVault 内部 | HTTP | LiteLLM `/v1/*`、vLLM、BentoML vision | LiteLLM サービスキー |
| RAG | HTTPS | UMRS ナレッジサービス：`/gw/rag/retrieve`、`/gw/rag/query`、`/gw/rag/upload`、`/gw/rag/upload-url` | JWT |

---

## 2. エッジルートテーブル（`gateway/nginx/conf.d/server.conf`）

すべての `/gw/<family>/` ブロックは `/umrs/<family>/` にリライトして、
検証済みアイデンティティヘッダーを転送する。レートゾーンは `llm_limit`（10 r/s）、
`upload_limit`（5 r/s）、`general_limit`（50 r/s）で、これらは `gateway/nginx/nginx.conf`に定義されている。
これに加え、`health_backend`（5 r/s、バースト 10）を `/health/backend` 専用に
追加し（2026-10-30）、`status_badge_limit`（5 r/s、バースト 20、ゲートウェイごとに
1 バケット）を`/status/models.json` 専用に追加した（2026-11-07）。`health_backend` は
2026-11-07 以降、ゲートウェイごとに2 つのバケットを維持する。"edge"（Apache
を経由するリクエスト。Apache は常に`X-Forwarded-For` を追加する）と "direct"（
`127.0.0.1:<port>` に対する converge のプローブ）であり、これにより公開側からのフラッドによってデプロイ判定が失敗することを防ぐ。

| エッジロケーション | ターゲット / 動作 |
|---|---|
| `/health` | ゲートウェイ自身の疎通確認。静的な 200 を返し、バックエンドには問い合わせない（コンテナー HEALTHCHECK、k8s liveness、converge のゲートウェイ起動待機） |
| `/health/backend` | バックエンドを認識するプローブ。このゲートウェイの UMRS が `/health` に応答した場合のみ 200（タイムアウト 2 秒）、それ以外は固定の 503。バックエンドの本文は中継しない。レート制限あり（`health_backend`、バーストを超えると JSON の 429）。「プラットフォームはサービス提供中か」のプローブで使用されるもの：`scripts/e2e-canary.sh`、converge の "Platform serving" タスク、デモスイートのプリフライト |
| `/status/models.json` | 公開サービスモデルバッジ（shields.io エンドポイント JSON、[ADR-106 修正 2026-11-07](../../adr/106-amendment-2026-11-07-public-service-badge.md)）。匿名、GET/HEAD のみ。クライアントのヘッダー、本文、クエリー文字列は転送しない。→ `/umrs/status/service-badge`。1 つの固定キーによる 30 秒のマイクロキャッシュ。UMRS のエラーは固定応答に置き換える（5xx → 赤の `down`、429 → 灰の `rate limited`、その他の 4xx → 灰の `unknown`） |
| `/health/ready` | auth sidecar 自身の `/health` |
| `/ready` | 集約された準備状態。UMRS `/readiness`（必須ストア）が 200 を返した場合のみ 200。経由先はサイドカーの `/ready-aggregate` |
| `/saml/`、`/auth/cli-callback`、`/auth/web-login`（`/start` と `/callback` を含む、ADR-137） | ログインフロー（`auth_request` なし） |
| `/gw/llm/` | `/umrs/llm/` — OpenAI 互換プロキシ、SSE、読み取りタイムアウト 600 秒 |
| `/gw/chat/` | `/umrs/chat/` — Assistant Service（ADR-012） |
| `/gw/companion/` | `/umrs/companion/` — セッション、ターン、承認、信頼、ベニュー |
| `/gw/rag/`、`/gw/components/` | RAG プロキシ、コンポーネントレジストリ |
| `/gw/mcp/`、`/gw/skills`、`/gw/endpoints`、`/gw/jobs`、`/gw/models`、`/gw/workflows` | 対応する UMRS ファミリー |
| `/gw/artifacts`、`/gw/provenance`、`/gw/a2l/`、`/gw/traces`、`/gw/usage`、`/gw/assets`、`/gw/catalog/`、`/gw/vision/`、`/gw/batch/` | カタログ、系譜、使用量、ビジョンの各ファミリー |
| `/gw/knowledge/`、`/gw/knowledge/ingest/`（→ `/umrs/k2/`。`/gw/knowledge/k2` は 308 リダイレクト）、`/gw/research/`、`/gw/loops/` | ナレッジ、研究セッション、ループ |
| `/gw/loopjob/`、`/gw/loopjob/approvals/`、`/gw/loopjob/workflows/` | クラスターホスト型ループレーン。署名済み `X-Verified-HMAC`、JWT なし |
| `/gw/grants/`、`/gw/projects/`、`/gw/circles/`、`/gw/quota/`、`/gw/sites/`（呼び出し元から見たこのサイト自身のビュー、マルチ HPC S2、2026-10-24）、`/gw/user-sources/`、`/gw/secrets/` | ポリシーおよびアイデンティティの各ファミリー |
| `/gw/scopes`, `/gw/scopes/` | 作業レベルのスコープトークン発行／失効（ADR-108 D-3） |
| `/gw/ops/ping`、`/gw/ops/connect-info`、`/gw/ops/` | クライアント検出（connect-info は `s3cfg` も返す、D-16） |
| `/gw/zmq/`、`/umrs/zmq/`（raw パススルー） | session-CURVE ブートストラップ。次のマーク付き：`X-API-Lane: internal`、`Deprecation: true` |
| `/gw/files/upload` | `/umrs/files/upload`、`client_max_body_size 0` |
| `/gw/files/download/` | `/umrs/files/download/`、UMRS がストリーミング。`GET`/`HEAD`、1 つの `Range` → 206、満たせない場合 → 416、`If-Range`、メディア許可リスト向けの `?disposition=inline`（ADR-115 D-1）。署名付き URL は決して公開しない。2026-11-13：この行には以前 `/internal/s3/` X-Accel と記載されていたが、2026-08-26 以降は存在しない。`/gw/stream/` と `/internal/s3/` は削除済み |
| `/gw/web/dashboard/`、`/gw/egress/` | Web ダッシュボード、エグレス監査シンク |
| `/gw/v1/(endpoints|models|llm)`、`/gw/v1beta/(knowledge|k2|loops|research)` | レーンプレフィックス付きエイリアス。裸の `/gw/v1/`、`/gw/v1beta/` は 404 を返す |

公開 README は、その shields を `/status/models.json` にリンクしていない（ADR-106
D-7、2026-11-10）。`service-status` ランナーはこの応答を非公開で検証し、
#796 のアドレスを含まないパブリッシャーを通じて `status/<site>-models.json` を公開する。
オーバーレイと公開 STATUS.md は、これらの固定ドキュメントだけを使用する。

`tests/test_gateway_route_characterization.py` は、文書化されたプローブを除くすべての`/gw/*`
 ロケーションが認証されること、およびリライトがそのターゲットと一致することを表明する。
さらに（2026-11-07）、認証なしでアップストリームに到達する `/gw` 以外のすべてのロケーションを
固定する（`ANONYMOUS_UPSTREAM_LOCATIONS`）。

*2026-10-30（issue #634）：ヘルス関係の行は以前、「エッジの疎通確認。サイドカー経由の集約された
準備状態」という 1 行であり、`/health/ready` は集約されたものではない（サイドカー自身の疎通確認である）。
2026-10-28 には、4 つすべての公開
`/<cluster>/health` が 200 を返していた一方、3 つの `umrs-server-<cluster>`
コンテナーが Created 状態にとどまっていた。これは `/health` が nginx の静的応答であるためである。
`/health/backend` を追加したのであり、`/health` にバックエンドへの問い合わせをさせるのではない。`/health`
 は nginx コンテナーの疎通確認シグナル（HEALTHCHECK、k8s の
`livenessProbe`、converge のゲートウェイ起動待機）であり、
バックエンドを追跡する疎通確認プローブでは、バックエンドが停止するたびに正常なゲートウェイを
再起動してしまう。`/ready` はすでに UMRS `/readiness` に問い合わせるが、auth
sidecar の背後にある（バックエンドだけでなくサイドカーが停止していても失敗する）ため、
サイドカーの準備状態の本文を中継する。`/health/backend` はバックエンド自身の疎通確認だけを問い合わせ、
固定 JSON で応答するため、匿名の公開 URL
がバックエンドのコンポーネント概要やサイト機能を公開することはない。テスト：
`gateway/tests/test_nginx_config.py::test_health_backend_probes_umrs_and_fails_closed`、
`gateway/tests/test_nginx_audit_runtime.py::test_health_backend_*`（podman）、
`tests/test_umrs_front_backend_probe.py`、
`tests/test_converge_workflow_contract.py::test_canary_*backend*`。*

---

## 3. レーン別 UMRS ファミリー（`umrs/src/umrs/shared/lanes.py`）

`FAMILY_LANES` は **45 ファミリー**を 3 つのレーンに分類します。

| レーン | ファミリー（プレフィックス `/umrs/…`） |
|---|---|
| `v1-stable`（7） | `endpoints`、`models`、`llm`、`jobs`、`workflows`、`files`、`status` |
| `v1beta`（32） | `knowledge`、`k2`、`loops`、`research`、`grants`、`user-sources`、`projects`、`buckets`、`quota`、`sites`、`scopes`、`circles`、`scientific-catalogs`、`mcp`、`rag`、`uploads`、`companion`、`chat`、`catalog`、`artifacts`、`assets`、`provenance`、`traces`、`evidence`、`experiment-registry`、`scientific-memory`、`reflective-memory`、`vision`、`a2l`、`components`、`usage`、`web` |
| `internal`（6） | `ops`、`secrets`、`skills`、`zmq`、`egress`、`admin` |
| 休眠 | `context` — ルーターは存在するが、マウントされていない（ADR-056） |

`admin` は意図的に内部レーンに属しています。`/gw/admin` エッジルートは存在しません。

`umrs/tests/test_surface_characterization.py` は、提供されるファミリーにレーンがない場合、
または宣言されたファミリーが何も提供しない場合に失敗する。複数のファミリーは、
複数のルーターモジュールによって提供される（`knowledge` は `knowledge.py`、
`knowledge_graphs.py`、`knowledge_proposals.py`、`knowledge_query.py`、
`knowledge_upload.py`、`knowledge_lineage.py`、`knowledge_attrition.py`、
`bundle_restore.py`、`knowledge/events_sse.py`。`companion` は
`companion.py`、`companion_sessions.py`、`companion_chat_approvals.py`、
`companion_venue.py`。`components` は
`pipelines.py`）。

---

## 4. 選択されたルート（検証済み）

| ファミリー | ルート |
|---|---|
| `/umrs/llm` | `POST /v1/chat/completions`、`POST /v1/completions`、`GET /v1/models`、`POST /v1/embeddings` |
| `/umrs/chat` | `POST /v1/chat/completions`、`GET /v1/models`、`GET /manifest` |
| `/umrs/endpoints` | `GET /active`、`POST /provision`、`GET /{job_id}`、`GET /{job_id}/status`、`POST /{job_id}/refresh`、`POST /{job_id}/deprovision`、`PUT /{job_id}/upgrade`、`GET /{job_id}/location`、`GET /{job_id}/metrics`、`GET /stats`、`GET /health` |
| `/umrs/models` | `GET`、`POST`、`GET /{model_id}`、`PATCH /{model_id}`、`DELETE /{model_id}`、`POST /{model_id}/detect`、`GET /{model_id}/path`、`GET /system`、`GET|PATCH /{model_name}/policy` |
| `/umrs/jobs` | `POST`（冪等キー、重複時は 409）、`GET /{job_id}`、`GET /{job_id}/manifest[s]`、`POST /{job_id}/cancel`、`POST /{job_id}/retry`、`POST /{job_id}/reproduce`、`POST /{job_id}/attempts/{attempt_id}/credentials[/sts]`、`POST /{job_id}/attempts/{attempt_id}/presign`、`GET /stats` |
| `/umrs/workflows` | `GET`、`POST`（アップロード）、`GET|DELETE /{workflow_name}`、`POST /{workflow_name}/trigger`、`GET /{workflow_name}/triggers`、`PUT|GET|DELETE /run-definitions[/{name}]`、`POST /run-definitions/{name}/trigger`、`GET /executions/{id}[/results]`、`POST /executions/{id}/cancel`、`POST /executions/{id}/steps/{step}/approve` |
| `/umrs/files` | `POST /upload`、`POST /presign`、`POST /presign/batch`、`GET /{file_id}/metadata`、`DELETE /{file_id}`、`GET /download/{path}`、`GET /exists`、`GET /download-status` |
| `/umrs/uploads` | `POST /manifests`、`GET /manifests/{id}`、`POST /manifests/{id}/parts/{n}`、`POST /manifests/{id}/complete` |
| `/umrs/knowledge` | `POST /upload`（202、`knowledge_ingest` を投入）、`POST /query`、`GET /search`、`POST /external/search`、`GET /objects[/{id}]`、`GET /graph`、`GET /graph-pg`、`GET /graph/{id}/neighbors`、`POST /correction`、`GET /readiness`、`GET /dashboard`。グラフ：`GET|POST /graphs`、`GET|PATCH /graphs/{graph_id}`、`GET /graphs/{graph_id}/content`。提案：`POST|GET /graphs/{graph_id}/proposals`、`GET /proposals/{id}`、`POST /proposals/{id}/decision` |
| `/umrs/k2` | 永続ナレッジジョブ（取り込み、検証）、アーティファクト一覧、lint |
| `/umrs/companion` | `GET|POST /workers`、`POST /chat`、`GET /turns/{attempt_id}[/events]`、`GET /approvals/pending`、`POST /approvals/{id}/decision`、`GET|POST /trust`、`POST /trust/check`、`DELETE /trust/{tool}`、`POST /sessions/{sid}/archive`。セッション：`GET|POST /sessions/{sid}/snapshot`、`/turns`、`/queue`、`/turns/{turn_id}`。ベニュー：`POST /sessions/{sid}/venue/start`、`GET /sessions/{sid}/venue`、`POST /sessions/{sid}/venue/stop`、レール `GET|POST /sessions/{sid}/rail/snapshot`、`POST …/rail/queue/claim`、`POST …/rail/queue/ack`（ADR-057 D-8。`…/rail/queue/pop` は従来のエイリアス）、`POST …/rail/heartbeat`、`POST …/rail/approvals`、`GET …/rail/approvals/{id}` |
| `/umrs/loops` | `POST`、`GET /{loop_id}`、`GET|POST /{loop_id}/iterations`、`GET /{loop_id}/snapshot`、`PUT /{loop_id}/state`、`POST /{loop_id}/stop|pause|resume` |
| `/umrs/mcp` | `GET|POST /servers`、`GET|DELETE /servers/{id_or_name}`、`GET /tools`、`GET /tools/lookup`、`GET /health`、`POST /call`（エイリアス `/invoke`） |
| `/umrs/catalog` | `GET /search`、`GET /read`、`GET /stats` |
| `/umrs/rag` | `POST /query`、`POST /upload`、`GET /documents[/{id}]`、`DELETE /documents/{id}`、`GET /stats` |
| `/umrs/projects` | `POST`（冪等な ensure）、`GET`、`GET|PATCH /{project_id}` |
| `/umrs/skills` | `GET`、`GET /search`、`POST`、`GET|DELETE /{id_or_name}` |
| `/umrs/zmq` | `GET /server-key`、`POST|GET|DELETE /session[/{session_id}]`、`POST /session/{session_id}/refresh` |

FastAPI `/docs` と `/redoc` は、`GATEWAY_ENVIRONMENT`
 が development または test の場合にのみ提供される。

---

## 5. アイデンティティと規約

- **ヘッダー。** サイドカーは `X-User-ID`、`X-Project-ID`、
  `X-Verified-Project-ID`、`X-Verified-Is-Admin`、`X-Verified-Workflow-Author`、
  `X-Verified-Project-Memberships` を設定し、`X-Verified-HMAC`
  として署名する（`r4-contracts/src/r4_contracts/handshake_hmac.py`）。UMRS の strict モードは、
  有効な署名がある場合にのみ `X-Verified-*` を尊重する
  （`umrs/src/umrs/api/_verified_headers.py`）。クライアントがこれらを設定することは決してない。
- **エージェントマーカー。** コンパニオンのナレッジ書き込みは `x-r4-actor: agent` と
  `x-r4-session-id` を持つ。エージェント（ツール、ループ、チーム計画、アシスタントのシェル内の
  `r4`。`r4/src/r4/actor.py`）がジョブまたはワークフロー実行を開始するリクエストも、
  人が承認した場合を含めてすべて同様である。承認は実行を許可するものであり、
  作成者はエージェントのままである。プラットフォーム MCP サーバーはすべてのリクエストに
  マーカーを付ける。エージェントからのグラフ変更には承認済みの提案が必要である
  （`umrs/src/umrs/api/_knowledge_mutation_guard.py`）。
- **相関。** `X-Request-ID` は NGINX から、`X-Correlation-ID` は SDK から付与される
  （`umrs/src/umrs/server/correlation.py`）。
- **エラー。** 構造化エラー本文は `error_id` と `message` を持ち、オプションで
  `request_id`、`details`、`suggestion` を持つ（`umrs/src/umrs/api/error_responses.py`）。
  `x-platform-error-code` ヘッダーを追加するのは型付きプラットフォームエラーだけであり
  （`typed_errors.py`）、そのヘッダーを持たないプレーンな `HTTPException` がヘッダーを獲得することはない。
  RFC 7807 problem+json はオプトインの投影である（`problem_json.py`、`UMRS_PROBLEM_JSON`）。
- **冪等性。** `POST /umrs/jobs` は `idempotency_key` を受け付け、重複時に 409 を返す
  （`umrs/src/umrs/api/jobs.py`）。
- **ストリーミング。** チャット補完はエンドツーエンドで SSE としてストリーミングされる（エッジでは `proxy_buffering
  off`）。ナレッジイベントは `/umrs/knowledge` の SSE である
  （`umrs/src/umrs/knowledge/events_sse.py`）。
- **スコープ。** すべての場所で1つの文法：`system`、`project:<id>`、
  `circle:<project>/<id>`、`user:<id>`、`session:<id>`
  （`group:<id>` は解析されるが、誰も許可しない。置き換え済み、ADR-086）
  （`umrs/src/umrs/shared/scope_grammar.py`）。

---

## 6. ZeroMQ 文字列コマンド契約

契約は [umrs/doc/zmq_api_contract.md](../../../umrs/doc/zmq_api_contract.md)で
定義され、`umrs/src/umrs/core/MessageQueue.py`（サーバー）と
`r4/src/r4/umrs_transport.py`（クライアント）によって実装されている。

- 制御チャネル `DEALER → ROUTER`。メッセージ形式 `CMD:client_id:payload`。
- コマンド：`HAND_CHECK` / レガシーの `READY?` → `READY!:v1.0`（1.0 より前のサーバーからの
  裸の `READY!` も引き続き受け入れ）。`CREATE_DATA_QUEUE:<user>` →
  `tcp://<host>:<port>`（ユーザーごとの `PUSH → PULL` データソケット）。
  `FILE:<user>:<count>` と `OBJECT:<user>:<count>` → `ACKNOWLEDGE` |
  `NO_DATA_QUEUE`。`STATUS`、`RECOMPUTE` / `UPDATE` / `CHECK` / `RELOAD`、
  `WAIT_OUTPUT`、`EXPORT_EMBEDDINGS`（行はインラインで返され、クライアントが
  データベースに直接アクセスすることはない）。
- ポート：`UMRS_CONTROL_PORT`（デフォルト 5555）と `UMRS_DATA_PORT_RANGE`。
  umrs-front ではクラスタースタックごとに1つの範囲（rccs 50090 / 50091–50098、
  ai4s 50100 / 50101–50108、bdrt 50110 / 50111–50118、octopus 50120 /
  50121–50128）。
- セキュリティー：`UMRS_ZMQ_AUTH_TYPE = none | curve | session`。`session`
  モードでは、ZAP オーセンティケーターが `SessionCredentialsProvider`
  に問い合わせる。このプロバイダーは `POST /umrs/zmq/session` によって設定される。
- ルーティング：`r4/src/r4/config.py` が操作ごとに決定する
  （`OPERATION_ZMQ_ELIGIBLE`：`status`、`model_list`、`model_register`、
  `model_download`、`job_list`、`job_submit`、`job_cancel`、
  `workflow_list`、`workflow_run`、`workflow_upload`、`export_embeddings`、
  `file_upload`、`file_download`。`OPERATION_GATEWAY_ONLY`：`chat`、
  `chat_completion`、`mcp_list_tools`、`mcp_call_tool`、
  `mcp_register_server`）。`R4_TRANSPORT_MODE = gateway | direct | auto`
  と、`r4/src/r4/_transport_router.py` の HTTP フォールバックを使用する。

ZeroMQ ハンドシェイクはバージョン管理されており、両側に契約テストがあります
（`tests/test_protocol_v1.py`）。このプロトコルバージョンはファミリーごとの HTTP ルート形式とは別です。
後者にはそれぞれ独立したバージョンフィールドはありません。

---

## 7. ブリッジプロトコル v1 と ACP

- コンソールは、コンパニオンのブリッジサーバーと JSONL JSON-RPC で通信する。
  両側とも `BRIDGE_PROTOCOL_VERSION = 1`
  を固定しており（`packages/r4-tui-v3/src/bridge/jsonl-client.ts`、
  `r4/src/r4/companion/ui/bridge_server.py`）、不一致は名前付きエラーとなる。
  再接続では保留中のリクエストが失敗し、
  変更を伴うコマンドが再生されることは決してない。
- エディターは `r4 acp`（`r4/src/r4/acp.py`）を通じて接続する。これは、
  その旨が明示された独自の JSON-RPC 語彙である（ADR-042）。

---

## 8. クライアント SDK と CLI（検証済みの形式）

```python
from r4 import Client

client = Client()
client.chat("Hello")                       # or client.chat_stream(...)
client.provision_endpoint(model="…")
client.jobs, client.workflows, client.data, client.rag, client.mcp, client.vision, client.knowledge
```

```bash
r4 console                                  # primary surface
r4 project create / import / verify / loop  # projects and ingestion
r4 endpoint up --model <name> ; r4 model list
r4 workflow …  ; r4 job status <id>
r4 mcp list | register | info | health
r4 mcp hatch create | install | search | connect | list | share
r4 venue …  ; r4 auth login
```

サブクライアントは `r4/src/r4/client.py` のプロパティであり、
コマンドモジュールは`r4/src/r4/_cli/` 以下にある。

---

## 9. 設計目標

設計（提案 5）では、R4 と UMRS が個別に進化でき、他のクライアント（Web UI、
ノートブック）も可能になるよう、R4–UMRS メッセージスキーマを公開され
バージョン管理された API として扱います。ADR-059 は 2 つのレーンを確定し（D-01/D-02）、
プロトコル v1.0 はその両方を対象とします（[R4-UMRS-PROTOCOL.md](../../R4-UMRS-PROTOCOL.md)。
D-04 は実装済み）。ZeroMQ ハンドシェイクは `READY!:v1.0` を運び、レガシーの裸の `READY!` を受け入れ、
コンパニオンブリッジはプロトコルバージョン 1 を固定しています。

このプロトコルのバージョン管理をルートローカルのバージョン管理と混同してはいけません。
個々の HTTP ファミリーのルート形式には、それぞれ独自のバージョンフィールドはありません。
新しいクライアント機能は HTTP ファミリーを使用し、新しいデータ移動は ZeroMQ を使用します。
これは上記のとおりです。

---

## 関連ドキュメント

| ドキュメント | 目的 |
|---|---|
| [CLI リファレンス](../../user-manual/13-cli-reference.md) | 完全な CLI コマンドリファレンス |
| [SDK リファレンス](../../user-manual/14-sdk-reference.md) | Python SDK リファレンス |
| [zmq_api_contract.md](../../../umrs/doc/zmq_api_contract.md) | ZeroMQ 契約（UMRS サブモジュール） |
| [gateway README](../../../gateway/README.md) | エッジ |
| [architecture.md](architecture.md) | 目標アーキテクチャと実装マップ |
| [security.md](security.md) | レイヤーごとのアイデンティティと強制 |
| [dataflow.md](dataflow.md) | これらのルートを使用するフロー |
| [TRANSPORT_PARITY_MATRIX.md](../runtime/TRANSPORT_PARITY_MATRIX.md) | HTTP と ZeroMQ の同等性（リセット前のドラフト） |
