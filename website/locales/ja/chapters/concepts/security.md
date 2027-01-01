<!-- r4-source-sha256: abce446386d0f32539fc7f5e03791ffbc031b7d46de3731cd7a88b9da115d707 -->

# 設計：セキュリティ

> **2026-09-22 更新（設計リセット）**
> **対象読者:** 開発者、アーキテクト、セキュリティレビュアー
> **ステータス:** 正規セキュリティモデル — §1 が設計上のモデルです
> （[R4-UMRS-DESIGN.md](../../R4-UMRS-DESIGN.md)の「データフローとセキュリティモデル」）。§3 では、レイヤーごとに、現在それを何が強制しているか（ファイルパスは上記の日付に検証済み）、およびどのギャップ行で設計に及んでいないかを述べます
> （[R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)）。
> オペレーター向けの不変条件：[PLATFORM_CONTRACT.md](../../../PLATFORM_CONTRACT.md)。
> 拘束力のある規則：[CONSTITUTION.md §2](../../../CONSTITUTION.md)。

---

## 1. 設計上のセキュリティモデル

デフォルトでは、データは科学者側から UMRS が制御するストレージへ、次にサンドボックス化されたコンピュート環境へと、一方向に移動します。結果はストレージに書き戻され、カタログに要約されます。認証なしに境界を越えるものはなく、サンドボックス外で実行されるものもありません。

| レイヤー | 仕組み | 保証 |
|---|---|---|
| 転送 | ZeroMQ/CurveZMQ/ZAP データプレーンと HTTPS/JWT コントロールプレーン。どちらも UMRS とその NGINX + auth-sidecar エッジで終端（ADR-059） | すべてのクライアント・サーバー間メッセージの機密性と完全性 |
| 認証 | ユーザー／セッションごとの鍵を使用する ZAP と、UMRS のエッジでの JWT 検証 | 登録済みのユーザーとホストだけが接続でき、すべてのメッセージを発信者に帰属させられる |
| 実行分離 | サンドボックス化されたジョブとセッション。mini-RiVault はモデルサンドボックス | ジョブからはマウントされたデータと許可されたエンドポイントだけが見え、横方向への移動はできない |
| ストレージアクセス | S3 と Postgres には UMRS と UMRS が起動したサンドボックスからのみ、プロジェクトをスコープとして到達可能 | データがクライアントやクラスター全体に直接公開されることはない |
| モデルの地域性 | 機関内に自己デプロイされた LLM / Vision / VLM | 推論のために研究データがサイト外へ出ることはない |
| ツールアクセス | ハードウェア用 MCP サーバーは信頼されたホスト上で実行され、UMRS を通じて到達する | エージェントはゲートウェイを迂回して測定器にアクセスできない |
| 共有 | カタログのエクスポートは、メタデータを伴う明示的なバンドル | 来歴とライセンスを付与した上で、意図的に知識を共有する |

意図するところは、1 つのゲートウェイ（UMRS サーバーとその NGINX + auth-sidecar エッジ）、ワークフロージョブ、エージェントセッション、モデルサービングのそれぞれに対する明示的なサンドボックスタイプ、認証された 1 対の転送（ZeroMQ / Curve / ZAP データと HTTPS / JWT コントロール）、2 つのストア（S3、Postgres + pgvector）です。ワークフロージョブとエージェントセッションにはそれぞれ専用のサンドボックスがあり、mini-RiVault はモデルサンドボックスのみを指します。モデル実行は mini-RiVault に属し、MCP サーバーは信頼区分ごとの専用サンドボックス内で動作します。

---

## 2. 現在の境界

```mermaid
flowchart TB
    subgraph WS[Scientist's workstation]
        R4[r4 console + companion]
    end
    subgraph FE[Front-end host]
        AP[Apache :443 TLS<br/>umrs-front only]
        EDGE[NGINX + auth-sidecar edge<br/>auth_request · rate limits · audit]
        UMRS[UMRS server<br/>HTTP sidecar + ZeroMQ]
        PG[(Postgres + pgvector)]
        S3[(S3)]
        FV[frontend venue<br/>rootless Podman · egress-net]
        IP[inference proxy<br/>sealed provider keys]
    end
    subgraph HPC[Compute nodes]
        MRV[mini-RiVault<br/>podman-compose · offline at boot · EgressGuard]
    end
    R4 -- HTTPS + JWT --> AP --> EDGE -- HTTP --> UMRS
    R4 -- ZeroMQ CURVE · ZAP --> UMRS
    UMRS --> PG
    UMRS --> S3
    UMRS -- sbatch --> MRV
    MRV -- presigned / STS --> S3
    UMRS --> FV -- only via --> IP
```

現在の信頼ゾーンは、ワークステーション（信頼されないクライアント）、エッジ（JWT 境界）、UMRS プロセス（認可と永続状態）、サンドボックス（コンピュートノード上の mini-RiVault、フロントエンド上の frontend venue）、ストアです。ADR-059 は NGINX + auth-sidecar エッジを UMRS の一部と定めるため、エッジとサーバーが一体となって 1 つの信頼されたゲートウェイを構成します（D-01/D-02 は実装済み）。Python Gateway は削除されたままです（ADR-014）。

---

## 3. レイヤーごとの現状：現在それを強制しているもの

### 3.1 転送

| 現在 | 所在 | ギャップ |
|---|---|---|
| 外部 HTTPS は umrs-front のポート 443 上の Apache で終端し、NGINX にプロキシーされる | `deploy/ansible/roles/front_end/tasks/apache-gateway-proxy.yaml` | D-05（その他のプロファイルでは NGINX が直接終端） |
| エッジ → UMRS、および UMRS → mini-RiVault は、内部ネットワーク上の平文 HTTP | `gateway/nginx/conf.d/server.conf`（`proxy_pass http://umrs`）、`umrs/src/umrs/api/llm.py` | D-05 |
| ZeroMQ は直接 TCP のデータプレーン。`UMRS_ZMQ_AUTH_TYPE` が `curve` または `session` の場合は CURVE で暗号化され、鍵マテリアルがなければサーバーソケットはバインドを拒否。HTTPS/JWT はコントロールプレーンで、どちらも UMRS とそのエッジで終端 | `umrs/src/umrs/core/MessageQueue.py`、`core/zmq_security.py`、`gateway/sidecar/main.py` | ADR-059 により D-01/D-50 は実装済み |
| ブリッジ（コンソール ↔ companion）はローカルの JSONL であり、ネットワークは使用しない | `packages/r4-tui-v3/src/bridge/jsonl-client.ts` | — |

mini-RiVault はモデルサンドボックスの名称です。この命名によって、ジョブやエージェントセッションに求められる分離が緩和されることはありません。

`umrs-front` では、サイトごとの ZeroMQ コントロールポートとデータポートは、RCCS が
50090 + 50091–50098、AI4S が 50100 + 50101–50108、BDRT が 50110 + 50111–50118、
Octopus が 50120 + 50121–50128 です。通常、クライアントはこれらをハードコードせず、
`/gw/ops/connect-info` を `r4 login` 時に通じて取得します。

### 3.2 認証とアイデンティティー

| 現在 | 所在 | ギャップ |
|---|---|---|
| JWT（管理者発行の HS256、または JWKS 経由の OIDC RS256。SAML SP フロー）は、すべての `/gw/*` ルートで sidecar が NGINX の `auth_request` を通じて検証する。開発用シークレットは、ループバック上で `GATEWAY_ALLOW_INSECURE_DEV_AUTH` が有効な場合を除き拒否される。NGINX + auth-sidecar は UMRS のエッジプロセス | `gateway/sidecar/main.py`（`validate_jwt`、`validate_auth_config`）、`gateway/sidecar/saml_sp.py`、`gateway/nginx/conf.d/server.conf` | ADR-059 により D-02 は実装済み |
| Sidecar は `X-User-ID`、`X-Project-ID`、`X-Verified-Project-ID`、`X-Verified-Is-Admin`、`X-Verified-Workflow-Author`、`X-Verified-Project-Memberships` を転送し、`X-Verified-HMAC` として署名する。UMRS の strict モードは、`X-Verified-*` を有効な署名（`UMRS_HANDSHAKE_HMAC_SECRET`）がある場合にのみ尊重する | `gateway/sidecar/main.py`、`umrs/src/umrs/api/_verified_headers.py`、`r4-contracts/src/r4_contracts/handshake_hmac.py` | — |
| Session-CURVE：`r4 auth login` が ephemeral 鍵ペアを生成し、JWT からコピーした許可とともに `POST /umrs/zmq/session` で登録する。ZAP オーセンティケーターは共有の `SessionCredentialsProvider` を参照する。umrs-front は `session` モードで動作する | `r4/src/r4/curve_session.py`、`umrs/src/umrs/api/zmq_sessions.py`、`umrs/src/umrs/core/session_curve_provider.py`、`deploy/ansible/inventory/umrs-front/group_vars/umrs_front.yaml` | D-03（UMRS の鍵権威ではなく、JWT からのアイデンティティー） |
| ZeroMQ コマンドにも JWT が含まれる。サーバーはクライアントごとの認証コンテキストを構築する | `umrs/src/umrs/shared/auth.py`、`core/MessageQueue.py` | — |
| クラスターでホストされるループは、`/gw/loopjob/*` 経由で、JWT の代わりに事前署名済みの `X-Verified-HMAC` を用いて UMRS に到達する | `gateway/nginx/conf.d/server.conf`（`/gw/loopjob/`） | — |
| リモートセッションワーカーは rail への認証にリーストークンを使用し、JWT は決して使用しない | `umrs/src/umrs/api/_rail_identity.py`、`api/companion_venue.py` | — |
| アカウント：JSON レコード（ロール、Slurm アカウント、プロジェクト、クォータ）。永続的なプロジェクトと circle は Postgres に保持 | `umrs/src/umrs/admin/user_store.py`、`api/projects.py`、`api/circles.py` | D-06 |
| エージェントの権限（2026-11-09、ADR-104 修正 3）：オートパイロットは、汚染および任意のサーバーポリシーのプロンプトを含め、削除以外のすべてのローカル権限プロンプトに監査注記付きで自動応答する。ただし、認識されたユーザーファイルの削除／ワークツリー削除は確認を求める。明示的な拒否とバックエンド／サンドボックスの認可は、引き続き権威として優先される | `umrs/src/umrs/companion_trust/`、`shared/scope_grammar.py`、`r4/src/r4/companion/permissions.py`、`companion/taint.py`、`r4-contracts/src/r4_contracts/taint.py`（ADR-035、ADR-039、ADR-104） | — |
| エージェント起点のナレッジ変更には、対象グラフに対して承認済みの提案が必要（`x-r4-actor: agent`）。`knowledge_graph_decide` が自動承認することは決してない | `umrs/src/umrs/api/_knowledge_mutation_guard.py`、マイグレーション 0069、`r4/src/r4/companion/knowledge_graph_tools.py` | — |

### 3.3 実行分離

| 現在 | 所在 | ギャップ |
|---|---|---|
| コンピュート用 mini-RiVault：Slurm 配下の podman-compose スタック。`TRANSFORMERS_OFFLINE=1`、`HF_HUB_OFFLINE=1`、プロキシー変数なし、任意のライブプローブを起動前に検査 | `umrs/src/umrs/mini-rivault-llm/assert-offline.sh`、`serve-model.slurm`、`serve-model.yaml`（ADR-006） | D-12（Singularity パスが依然として `orchestrator/slurm_backend.py` に存在） |
| ジョブ専用の podman 設定、専用ネットワークプール、終了ジョブの GC | `umrs/src/umrs/mini-rivault-llm/venue.sh`（ADR-045） | — |
| EgressGuard：完全一致ホストの許可リストを備えた、デフォルト拒否のフォワードプロキシー。プライベートレンジは常に拒否し、決定ごとに監査行を 1 つ記録する。外部通信が許可されるのは、`model_download` および `knowledge_ingest` ジョブと、project/user 階層のエンドポイントのみ | `mcp-servers/src/r4_mcp/egress_guard.py`、`umrs/src/umrs/knowledge/egress_fetch.py`、`orchestrator/site_config.py`（`egress_proxy_*`）、`orchestrator/deployment_spec.py`（階層）、`api/endpoints.py`（system 階層は管理者のみ）（ADR-015、ADR-040） | D-13（名前付きプロファイルのコントラクトなし） |
| Slurm コンピュートノードからの直接 TCP egress はサイト依存 | [PLATFORM_CONTRACT.md](../../../PLATFORM_CONTRACT.md) 3.4、[EGRESS_INFRASTRUCTURE.md](../../admin/security/EGRESS_INFRASTRUCTURE.md) | — |
| Frontend venue：`egress-net` 上のルートレス Podman ワーカー、デュアルホームの egress pod、起動時の分離セルフテスト（直接 egress と外部 DNS は失敗しなければならない）。ホストの nftables ガードは特権が必要で、オプトイン | `umrs/src/umrs/hosts/inline.py`（ADR-098 inline host runtime。r4 worker spec は `umrs_r4/venues/frontend_podman.py`。2026-11-24、SH-H0）、`umrs_r4/venues/egress_nft.py`、`r4/src/r4/venue_worker.py`、`deploy/ansible/roles/front_end/tasks/frontend-venue-privileged.yaml`（ADR-046） | D-12（ルートレスにはホストフィルターがない） |
| カスタム MCP サーバー：マニフェストで `sandbox.network = egress_guard`、`filesystem = read_only`、正のメモリー制限および実行時間制限を宣言しなければならない。読み込み時にハードフェイル | `mcp-servers/src/r4_mcp/runners/custom_mcp.py`（ADR-023） | D-24 |
| Docling + GLiNER による understand ステージの解析／事前タグ付けは、デフォルトで制限されたウォーム状態の `umrs-docmodels` コンテナーを使用。境界付きローカルフォールバックではオプションのワンショット ingest サンドボックスを利用できるが、これはすべての抽出ステージがサンドボックス化されている証拠ではない | `umrs/src/umrs/knowledge/docmodels_server.py`、`knowledge/doc_parse.py`、`knowledge/pretag.py`、`deploy/standalone/compose.yaml`（ADR-116 修正） | D-12（残りの抽出範囲） |
| テキスト埋め込みは独立したバックエンドを使用。`UMRS_EMBEDDING_SANDBOX=podman` でワンショット埋め込みサンドボックスをオプトインし、それ以外は設定された backend/server プロセス内で実行 | `umrs/src/umrs/inference/embeddings.py`、`umrs/src/umrs/knowledge/embed_sandbox.py` | D-12 |
| 普遍的にはサンドボックス化されていないもの：その他のナレッジ抽出、デフォルト MCP ランタイム（ホスト venv）、UMRS サーバー自体 | `umrs/src/umrs/jobs/knowledge_adapters.py`、`deploy/ansible/roles/front_end/tasks/frontend-default-mcp-deps.yaml` | D-12、D-21 |

### 3.4 ストレージアクセス

| 現在 | 所在 | ギャップ |
|---|---|---|
| 事前署名済み S3 URL は、UMRS がコンピュート専用に発行。通常のユーザーダウンロードは `/gw/files/download/` で UMRS を通じてストリーミングされ、**Range と HEAD** に対応。削除された `/internal/s3/` X-Accel + sidecar `/validate-download` の事前署名チェーンはダウンロード経路ではなく、`/internal/files/` は個別に保護された別の内部ロケーション。監査はクエリー文字列を決して記録しない | `umrs/src/umrs/api/files.py`、`umrs/src/umrs/api/_ranged_download.py`、`gateway/nginx/conf.d/server.conf`（`/gw/files/download/`）、`gateway/tests/test_nginx_audit_runtime.py` | — |
| Attempt スコープの認証情報レコード（`jobs/<job_id>/attempt_<n>/` プレフィックス、短い TTL）と、attempt ごとの STS `AssumeRole`。プレフィックス一致のインラインポリシーを使用し、フェイルクローズ | `umrs/src/umrs/jobs/attempt_credentials.py`、`jobs/sts_federation.py`、`api/jobs.py`（`…/attempts/{attempt_id}/credentials[/sts]`）（ADR-043、ADR-055） | — |
| `s3cfg` はデフォルトでは connect-info から出力されず、R4 クライアントによって書き込まれることもない。通常のファイル／バケット操作は UMRS 経由。`UMRS_EMIT_S3CFG=1` と `R4_WRITE_S3CFG=1` は、移行期間のみの独立したレガシーオプトイン | `umrs/src/umrs/api/ops.py`、`r4/src/r4/_cli/login.py`（`_write_s3cfg_from_connect_info`） | D-16（レガシーの縮小。拡張はしない） |
| Postgres に到達するのは UMRS のみ。`EXPORT_EMBEDDINGS` はサーバー経由で行を返し、クライアントが直接接続することはない | `umrs/doc/zmq_api_contract.md`、`umrs/src/umrs/shared/pg.py` | — |
| ナレッジの読み取りは、可視性階層（`project | system | ambient`）と asset/source の許可によって制限される | `umrs/src/umrs/knowledge/access_scope.py`、マイグレーション 0092/0093、`umrs/src/umrs/grants/`（ADR-041、ADR-050） | — |
| オブジェクトストアバックエンド：現在のデプロイメントプロファイルでは SeaweedFS。MinIO は互換性／サポート用アダプターとしてのみ残存 | `umrs/src/umrs/shared/storage/s3.py`（`S3_BACKEND`） | D-17（バインドされたナレッジプレーンの作業が残存） |

### 3.5 モデルの地域性

| 現在 | 所在 | ギャップ |
|---|---|---|
| 推論コンテナは起動時にオフライン。モデルの重みは事前配置されるか、`model_download` ジョブによってのみ取得される | `assert-offline.sh`、`umrs/src/umrs/jobs/model_download.py`（ADR-006） | — |
| リモートセッションが認証情報を注入する推論プロキシーを通じてパブリックプロバイダーへルーティングできるのは、`non_sensitive` プロジェクトの場合のみ。リクエストごとのリースとデータ区分の検査、プロバイダー種別ごとのパスポリシー、封印された鍵の開封、認証情報の除去、リダイレクトの非追従を行い、ワーカーが鍵を見ることは決してない。機密プロジェクトはパブリックプロバイダーを拒否し、サイトの許可リストに登録された機関プロバイダーは引き続き利用可能 | `umrs/src/umrs/infer_proxy/app.py`、`security/seal.py`、`security/sealed_sources.py`（マイグレーション 0086）、`api/user_sources.py`、`shared/project_data_class.py`（ADR-046、ADR-062） | D-51 |
| ローカルの companion がユーザー自身の鍵でパブリックプロバイダーを直接呼び出せるのは、`non_sensitive` プロジェクトの場合のみ。機密プロジェクトはループバック、プラットフォーム／自己デプロイ、またはサイトの許可リストに登録された機関ルートに限定 | `r4/src/r4/providers/`、`r4/src/r4/client.py`、`r4/src/r4/source_locality.py` | D-37、D-51 |

### 3.6 ツールアクセス

| 現在 | 所在 | ギャップ |
|---|---|---|
| MCP サーバー URL は登録時と呼び出し時に SSRF 検査される（ループバック、RFC 1918、リンクローカル、クラウドメタデータをブロック。`MCP_URL_ALLOWLIST` による上書き可） | `umrs/src/umrs/api/mcp.py` | — |
| ツールごとの capability フラグ。危険なツールは登録時に除外。ハードニングコントラクト C1–C10 | `mcp-servers/hatch-registry/packages/*/hatch.json`（`capabilities.tool_capabilities`）、`mcp-servers/src/r4_mcp/security.py`（ADR-022、ADR-023） | D-24（語彙と呼び出し時の強制は存在。残るのは信頼されたホストでの実行／ライフサイクルのみ） |
| Hatch パッケージは R4 ブリッジを通じてローカルで実行される。フロントエンド上のデフォルトランタイムはホスト venv | `r4/src/r4/integrations/hatch_runtime.py`、`deploy/ansible/roles/front_end/tasks/frontend-default-mcp-deps.yaml` | D-21（信頼されたホスト venue がなく、D-49） |

### 3.7 共有

| 現在 | 所在 | ギャップ |
|---|---|---|
| `r4-kb` v1.2 バンドル：SHA-256 マニフェストハッシュ、HMAC 署名、埋め込みモデルの固定。インポート時に完全性を検証し、プロジェクトを再設定する | `umrs/src/umrs/knowledge/bundle_export.py`、`bundle_import.py`（ADR-013、ADR-032） | D-40（貢献者／ライセンスなし）、D-46（リダクション、レジストリーなし） |

---

## 4. 監査とシークレット

| イベント | 書き込み主体 | 保存先 |
|---|---|---|
| 認証されたエッジリクエストと JWT 検証結果（ルート、ステータス、検証された ID） | auth sidecar | Postgres の `gateway_audit_log`（`gateway/sidecar/main.py`） |
| Egress の決定 | EgressGuard、`/umrs/egress/audit` シンク | サンドボックス内の `egress-audit.jsonl`、`egress_requests`（マイグレーション 0005） |
| 推論プロキシーのリクエスト（本文、ヘッダー、トークンを含まない） | `umrs/src/umrs/infer_proxy/app.py` | broker の監査テーブル |
| ジョブおよび attempt の遷移、マニフェスト、認証情報の発行 | UMRS jobs | Postgres（`umrs/src/umrs/jobs/`） |
| ナレッジの提案と決定、A2L の系譜 | UMRS knowledge / A2L | マイグレーション 0069 のテーブル、`umrs/src/umrs/a2l/` |
| Companion のツール呼び出しと hatch の呼び出し | `r4/src/r4/companion/event_log.py`、hatch runtime ブリッジ | ワークステーションのセッションストア |

シークレットはすべて環境から供給されます（`site.yaml` + `.env`。git には決して保存しない。ADR-008）：
エッジの JWT シークレットまたは JWKS URL と `UMRS_HANDSHAKE_HMAC_SECRET`（sidecar ↔ UMRS）、ZeroMQ サーバーの CURVE 鍵（`GET /umrs/zmq/server-key` が公開鍵側を公開）、UMRS が保持する S3 認証情報（attempt には代わりに STS 認証情報を発行）、Postgres のパスワード、`umrs/src/umrs/api/llm.py` によって注入される LiteLLM サービス鍵、および秘密鍵側が推論プロキシー内にのみ存在する、封印されたプロバイダー鍵です。ライフサイクルとローテーション：
[SECRET_LIFECYCLE.md](../../admin/operations/SECRET_LIFECYCLE.md)を参照してください。

---

## 5. テストとバリデーターによって強制される不変条件

| 不変条件 | 強制方法 |
|---|---|
| 推論コンテナは起動時にオフライン。外部への egress を持つのは `model_download` と `knowledge_ingest` のみ（許可リストあり） | `assert-offline.sh`、EgressGuard のテスト、`tools/contracts_fence.py` |
| 事前署名済み URL が外部クライアントや監査ログに到達することは決してない | `gateway/tests/test_nginx_audit_runtime.py`、`gateway/tests/test_nginx_config.py` |
| 文書化されたプローブを除き、すべての `/gw/*` ルートが認証を行う | `tests/test_gateway_route_characterization.py` |
| エッジはステートレス。sidecar は dev/test 以外で開発用シークレットを拒否する | `gateway/sidecar/main.py`（`validate_auth_config`）、CONSTITUTION §2 |
| `X-Verified-*` は strict モードで有効な HMAC がある場合にのみ信頼される | `umrs/src/umrs/api/_verified_headers.py` |
| ZeroMQ の `session` / `curve` ソケットは、鍵マテリアルがなければフェイルクローズする | `umrs/src/umrs/core/zmq_security.py` |
| エージェントによるナレッジ変更には、記録されたユーザーの決定が必要 | `umrs/src/umrs/api/_knowledge_mutation_guard.py` |
| リモートセッションワーカーが JWT やプロバイダー鍵を保持することは決してない | `r4/src/r4/venue_worker.py`、`umrs/src/umrs/infer_proxy/` |
| ストレージ認証情報をクライアントへ渡す新たな経路は存在しない | CONSTITUTION §2（D-16 は縮小する一方で、拡大しない） |
| パッケージ境界（`r4` ∤ `umrs`、edge はどちらも import しない、contracts は標準ライブラリーのみ） | `tools/import_boundary_validator.py`、`tools/contracts_fence.py` |

---

## 関連ドキュメント

| ドキュメント | 目的 |
|---|---|
| [SYSTEM_AUTHORITY_TRUST_MODEL.md](../../admin/security/SYSTEM_AUTHORITY_TRUST_MODEL.md) | 権威モデル |
| [UNTRUSTED_INPUT_SECURITY.md](../../admin/security/UNTRUSTED_INPUT_SECURITY.md) | 入力検証とサニタイズ |
| [EGRESS_INFRASTRUCTURE.md](../../admin/security/EGRESS_INFRASTRUCTURE.md) | サイトレベルの egress 封じ込め |
| [SECRET_LIFECYCLE.md](../../admin/operations/SECRET_LIFECYCLE.md) | 認証情報の管理 |
| [AUDIT_AND_INCIDENT_RECONSTRUCTION.md](../../admin/operations/AUDIT_AND_INCIDENT_RECONSTRUCTION.md) | 監査とフォレンジック |
| [GATEWAY_SIDECAR_BOUNDARY.md](../boundaries/GATEWAY_SIDECAR_BOUNDARY.md) | エッジ ↔ UMRS sidecar のコントラクト（リセット前） |
| [PLATFORM_CONTRACT.md](../../../PLATFORM_CONTRACT.md) | オペレーター向けの不変条件 |
| [architecture.md](architecture.md) | 目標アーキテクチャと実装マップ |
| [dataflow.md](dataflow.md) | これらの境界をデータが越える場所 |
