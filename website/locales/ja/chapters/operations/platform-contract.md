<!-- r4-source-sha256: 4904eb5493b57d7797f846f7a2f9b9dd01dc14cd9dc36ad37042e606ab95db61 -->

# R4 プラットフォーム契約

> 対象読者: R4 をデプロイする**運用者**、およびそれを利用する**ユーザー**。
> コントリビューター向けのアーキテクチャについては [ARCHITECTURE.md](ARCHITECTURE.md) を参照してください。
> 下り通信（egress）インフラの詳細については [docs/admin/security/EGRESS_INFRASTRUCTURE.md](docs/admin/security/EGRESS_INFRASTRUCTURE.md) を参照してください。

> **2026-09-22（設計リセット）:** この契約は、
> *現在の実装*の保証を記述するものです。目標設計は
> [docs/R4-UMRS-DESIGN.md](docs/R4-UMRS-DESIGN.md) です。両者が異なる点
> （単一の ZeroMQ トランスポート、唯一のゲートウェイとしての UMRS、クライアントから決して到達できないストレージ、
> 機関ごとに1つの UMRS ハブ、すべてに適用される Podman サンドボックス）については、
> [docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md) にギャップ行があります。
> 以下で「Gateway」、「MinIO」、「Singularity/Apptainer」という名前を挙げる行は、
> それぞれ現在のエッジ、front 以外のプロファイルにおける ADR-055 以前のオブジェクトストア、
> レガシーの計算経路を表します。

## 目的

この文書は、R4 プラットフォームが保証すること、サイト設定があって初めて成立すること、
明示的にサポート対象外であることを列挙します。ソースコードを読んだことがない運用者でも、
自分のデプロイでどの不変条件が有効であり、どの不変条件に追加のインフラ作業が必要かを
判断できるようにすることが目的です。

---

## 保証レベル

| レベル | 意味 |
|---|---|
| **無条件** | アプリケーションコードによって強制されます。リリースされたソフトウェアを変更せずに実行するすべてのデプロイで成立します。 |
| **サイト依存** | サイト運用者によるインフラ設定が必要です。アプリケーションはフックを提供しますが、アプリケーション単独では保証を強制できません。 |
| **サポート対象外** | プラットフォームはこの機能を提供せず、提供するとも主張しません。これを前提に構築すると破損します。 |

---

## 不変条件

### 1. 実行権限

| # | 記述 | レベル |
|---|---|---|
| 1.1 | 各ジョブは作成時に選択され、その後決して変更されない、ちょうど1つの `execution_authority`（`slurm` \| `k8s` \| `compose`）を持ちます。 | 無条件 |
| 1.2 | Slurm または Kubernetes にジョブを投入できるのは UMRS のみです。他のコンポーネントは `sbatch` を発行せず、K8s Job リソースも作成しません。 | 無条件 |
| 1.3 | ジョブ出力は試行ごとのスコープを持ちます（`s3://…/jobs/<job_id>/attempt_<n>/…`）。読み取り側から見えるのは、コミットされた試行の出力だけです。 | 無条件 |

### 2. モデルの取り扱い

| # | 記述 | レベル |
|---|---|---|
| 2.1 | モデルはファイルシステムに事前ステージングされるか、明示的な UMRS 永続ジョブを通じてダウンロードされます。mini-RiVault コンテナー内で推論時にモデルがダウンロードされることは決してありません。 | 無条件 |
| 2.2 | モデルダウンロードジョブと `KNOWLEDGE_INGEST` ジョブだけが、管理された下り通信を持つジョブです。どちらもドメイン許可リストを持つ EgressGuard を通過します。ADR-015 を参照してください。 | 無条件 |
| 2.3 | 推論コンテナーは `TRANSFORMERS_OFFLINE=1` を設定し、ネットワークアクセスが試みられた場合は直ちに失敗しなければなりません。 | 無条件 |
| 2.4 | モデル名は固定です（`rivault-gpt-oss-static`）。動的なモデル命名はサポートされません。 | 無条件 |

### 3. ネットワーク下り通信

| # | 記述 | レベル |
|---|---|---|
| 3.1 | mini-RiVault サービスのすべての起動経路で、EgressGuard プロキシーの環境変数（`HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`）が注入されます。 | 無条件 |
| 3.2 | K8s デプロイは、DNS と EgressGuard への下り通信だけを許可する、フェイルクローズの `NetworkPolicy` を強制します。 | 無条件 |
| 3.3 | NGINX フォワードプロキシー（`out-nginx.conf`）は、S3 バケット許可リストにないホストを拒否します。 | 無条件 |
| 3.4 | **計算ノードからの直接の TCP 下り通信は遮断されます。** | **サイト依存** |

> **3.4 に関する運用者の対応:** Slurm サイトでは、アプリケーションはプロキシーの
> 環境変数を注入しますが、**直接の TCP 接続を遮断することはできません**。直接の下り通信を遮断するには、
> 計算ノード上で iptables/nftables ルール、cgroup によるネットワーク封じ込め、または
> ネットワーク名前空間の分離が必要です。設定ガイダンスについては
> [docs/admin/security/EGRESS_INFRASTRUCTURE.md](docs/admin/security/EGRESS_INFRASTRUCTURE.md) を
> 参照してください。これがなければ、コンテナー内のプロセスは外部 IP に直接接続して
> プロキシーを迂回できる可能性があります。

### 4. 認証とルーティング

| # | 記述 | レベル |
|---|---|---|
| 4.1 | すべてのユーザートラフィックは Platform Gateway を通って入ります。ユーザーが vLLM、LiteLLM、UMRS に直接接続することは決してありません。 | 無条件 |
| 4.2 | Gateway はすべてのリクエストで JWT トークンを検証します。無効または期限切れのトークンは 401 で拒否されます。 | 無条件 |
| 4.3 | auth sidecar は、`GATEWAY_ENVIRONMENT` が `development`/`test` でなく、かつ `GATEWAY_HOST` がループバックでない場合に、組み込みの開発用 JWT シークレットを使って起動することを拒否します。 | 無条件 |
| 4.4 | Gateway はステートレスです。すべての再試行は `r4` SDK で行われます。Gateway が内部でリクエストを再試行することは決してありません。 | 無条件 |
| 4.5 | UMRS がユーザー推論のために LiteLLM を呼び出すことは決してありません。エンドポイントのプロビジョニング、準備状態のプローブ、登録だけを行います。 | 無条件 |

### 5. エンドポイントのライフサイクル

| # | 記述 | レベル |
|---|---|---|
| 5.1 | エンドポイントの準備状態は、LiteLLM ポートの `/v1/models` に対する権威あるポーリングによって判定されます。 | 無条件 |
| 5.2 | Janitor は定期的な生存確認を実行します。背後のジョブが終了したエンドポイントは、アクティブレジストリーから除去されます。 | 無条件 |
| 5.3 | エンドポイント一覧 API（`/umrs/endpoints/active`）は、リクエスト時にゴーストエンドポイントを除外します。 | 無条件 |

### 6. データ分離

| # | 記述 | レベル |
|---|---|---|
| 6.1 | ファイルには事前署名済み S3 URL 経由でのみアクセスします。vLLM/LiteLLM が直接のファイルアップロードを受け取ることは決してありません。 | 無条件 |
| 6.2 | 事前署名済み URL が外部クライアントに発行されることは決してありません。これらは、計算ノードが MinIO の認証情報を保持せずに S3 へ到達できるようにするためだけに存在します。 | 無条件 |
| 6.3 | Gateway は事前署名済み URL の取得を実行し、監査、サイズ制限の強制、PII 管理を一元化します。 | 無条件 |
| 6.4 | RAG のインデックス作成と取得は、**サンドボックス化されたコンテナー内**で実行されます（mini-RiVault パターン）。サンドボックスは計算ノード上の推論と同じ場所に配置しても、フロントエンド／ログインノード上の独立したサンドボックス化サービスとして配置してもかまいません。ADR-013 を参照してください。 | 無条件 |
| 6.5 | MCP サーバーは**サンドボックス化されたコンテナー内**で実行されます（mini-RiVault パターン）。RAG と同じデプロイの柔軟性があります。ADR-013 を参照してください。 | 無条件 |

### 7. コンテナーランタイム

| # | 記述 | レベル |
|---|---|---|
| 7.1 | プラットフォームはコンテナーランタイム（`docker` \| `podman` \| `singularity`）を抽象化します。ランタイムの選択は環境によって決まります。 | 無条件 |
| 7.2 | HPC のデフォルトランタイムは Singularity/Apptainer です。Docker は開発専用です。 | 無条件 |
| 7.3 | **Singularity/Apptainer が計算ノードにインストールされ、利用可能である。** | **サイト依存** |

> **7.3 に関する運用者の対応:** UMRS は Slurm ジョブスクリプト内で
> `singularity exec` コマンドを投入します。Singularity が利用できない場合、
> エンドポイントのプロビジョニングは失敗します。運用者は、コンテナーランタイムが
> インストールされ、SIF イメージが事前ステージングされていることを確認しなければなりません。

### 8. ZMQ 接続とトランスポートセキュリティ

| # | 記述 | レベル |
|---|---|---|
| 8.1 | `UMRS_TUNNEL_MODE=true` の場合、UMRS は制御／データ ZMQ ソケットを `127.0.0.1` のみにバインドします。トンネルモードで `0.0.0.0` にバインドすることは禁止されています。 | 無条件 |
| 8.2 | `UMRS_TUNNEL_MODE` は**接続性**の仕組みです。ZMQ ポートがファイアウォールで遮断され、SSH ポートフォワーディングがサーバーへの唯一の利用可能な TCP 経路である HPC クラスターで必要となります。ZMQ ポートがルーティング可能な直接接続デプロイ（k8s、クラウド VPC）では不要です。 | 無条件 |
| 8.3 | **クライアントと UMRS ホストの間で SSH トンネルが確立・維持される。** | **サイト依存** |
| 8.4 | `UMRS_TUNNEL_MODE=true` の場合、HTTP sidecar は `127.0.0.1` にバインドしなければなりません。トンネルモードでは `UMRS_HTTP_HOST` 環境変数はループバックに制限されます。 | 無条件 |
| 8.5 | `UMRS_ZMQ_AUTH_TYPE=curve` の場合、UMRS の ZMQ ソケットは `bind()`/`connect()` の前に ZMTP CURVE キーを使用しなければなりません。明示的な開発専用の allow-any フラグが設定されている場合を除き、サーバーソケットは ZAP（`UMRS_ZMQ_CURVE_CLIENT_KEYS_DIR`）を通じて信頼されたクライアントのキーマテリアルを必要とします。 | 無条件 |
| 8.6 | CURVE 認証は直接 ZMQ トランスポートを強化しますが、Gateway のポリシー、監査、レート制限、UMRS のコマンド認可を置き換えるものではありません。 | 無条件 |
| 8.7 | トンネルモードと CURVE は相補的な役割を果たします。トンネルモードは接続性（バインドアドレス）を解決し、CURVE は暗号認証を解決します。直接接続デプロイでは CURVE を有効にすべきです（`UMRS_ZMQ_AUTH_TYPE=curve`）。HPC の SSH トンネルデプロイでも、多層防御のために CURVE を有効にしてかまいません。 | 助言 |

### 9. ナレッジ取り込みの下り通信

| # | 記述 | レベル |
|---|---|---|
| 9.1 | リモートの場所（`http_url`、`git_repo`）からのナレッジソース取得は、下り通信が有効なクラスの `KNOWLEDGE_INGEST` ジョブ内でのみ実行されます（モデルダウンロードと同じ実行権限）。 | 無条件 |
| 9.2 | ナレッジの下り通信はすべて EgressGuard を通過します。ドメイン許可リスト（site.yaml 内の `knowledge_ingest.allowed_domains`）が許可される送信先を制御します。デフォルトは空で、ナレッジの下り通信はすべて無効です。 | 無条件 |
| 9.3 | クライアント側でリモートナレッジソースを取得することは禁止されています。開発者フラグ `--local-fetch` が唯一の例外であり、明示的な承認が必要です。 | 無条件 |
| 9.4 | ナレッジ取り込みの下り通信は、user_id、source_url、egress_action、content_scan_result、bytes_downloaded とともに監査ログへ記録されます。監査の保持期間は90日です。 | 無条件 |
| 9.5 | ナレッジ取り込みジョブは、設定可能な block_patterns（PII、SQL、認証情報）に対してコンテンツスキャンを実行します。一致したコンテンツはステージング前に遮断されます。 | サイト依存 |

---

## 明示的にサポート対象外のもの

以下はプラットフォームによって提供**されない**ものであり、
提供されていると想定してはいけません。

| 項目 | 理由 |
|---|---|
| 内部コンポーネント間の SSL/TLS | 内部トラフィックは HTTP のみです。TLS の終端は（存在する場合）イングレス境界で行われます。プロファイルごとの平文境界は、以下の §「プロファイルごとのチャネル境界」に記載されています。平文は単一ホストのループバック／compose ネットワーク内に限定され、ホスト境界を越えるものは暗号化される（HTTPS または SSH）か、拒否されます。 |
| 推論コンテナーからのインターネットアクセス | 不変条件 2.3 および 3.1 に違反します。KNOWLEDGE_INGEST ジョブと MODEL_DOWNLOAD ジョブは、EgressGuard 経由の下り通信だけを持ちます（ADR-015）。 |
| 動的なモデル命名 | 不変条件 2.4 に違反します。 |
| vLLM への直接ファイルアップロード | 不変条件 6.1 に違反します。 |
| Langfuse 統合 | 統合されていません。可観測性には OpenTelemetry を使用します。 |
| 単一の mini-RiVault 内でのマルチテナント GPU 共有 | 各 mini-RiVault は、割り当てられた GPU を排他的に所有します。 |

### プロファイルごとのチャネル境界（D-05、2026-09-23）

「平文チャネルがない」という設計規則は、平文 HTTP を単一ホストの
ネットワーク基盤内に限定し、ホスト境界を越えるものをすべて暗号化または拒否することにより、
**デプロイプロファイルごと**に遵守されます。これが記録上の正準境界であり、
2026-09-23 のクリーン converge 後に umrs-front でライブ検証されました。

**umrs-front（単一ハブホスト）** — サーバー側の全コンポーネントが1つの
ホストを共有します。平文 HTTP は、そのホストから決して出ないネットワーク基盤上にのみ現れます。

| チャネル | ネットワーク基盤 | 境界区分 |
|---|---|---|
| クライアント／ブラウザー → Apache | `https://…:443` | **暗号化（TLS）** — 唯一の外部入口 |
| Apache → gateway nginx（50080-5008x） | ホストのループバック（`127.0.0.1`） | 単一ホストのループバック |
| Gateway nginx → auth sidecar → umrs-server | コンテナーの compose ネットワーク（1ホスト） | 単一ホストのネットワーク基盤 |
| umrs-server → postgres / seaweedfs | `127.0.0.1` に公開されたポート（1ホスト） | 単一ホストのループバック |
| r4 クライアント ↔ umrs-server のデータプレーン | ZeroMQ。セッションモードで CURVE 暗号化（`umrs_front_zmq_auth_type: session`） | **暗号化（CURVE）** |
| umrs-front → クラスターのログインノード | SSH（ControlMaster、鍵認証） | **暗号化（SSH）** |
| Venue ワーカーのサンドボックス → gateway | ホストの gateway へのセッショントークン HTTPS（ADR-046 レール） | **暗号化（TLS）** |

**公開規則（2026-11-07）:** 443 の Apache TLS が唯一の外部入口です。front ホスト上の
他のすべてのリスナーは、ループバックにバインドされるか、ホストファイアウォールでフィルターされます。
意図された唯一の例外は、クライアントが直接接続する CURVE 暗号化 ZeroMQ の範囲です。
gateway nginx のリスナーは `127.0.0.1` にバインドされ
（`umrs_front_gateway_loopback_only: true`）、ブラウザーのセッション Cookie は `Secure` です。

**クラスターのログインノード（ネイティブサーバー）** — ネイティブの `umrs-server` は
ZMQ を `localhost` にバインドします（クライアントツールは同じログインノード上にあり、
ワークステーションからの到達は、WAN を越える raw ZMQ ではなく gateway の HTTPS エッジ経由です）。
このプロファイルにはホスト間のデータベース／オブジェクトストアトラフィックは存在しません。
postgres/seaweedfs は gateway 経由で到達する front ホストのサービスです。

**Venue ワーカーのサンドボックス** — 下り通信は許可リストで保護され（EgressGuard）、
レールは暗号化された gateway 経路を通ります。サンドボックス自身の Pod ネットワーク内の
平文 HTTP がホスト境界を越えることは決してありません。

サポート対象外のものは引き続きサポート対象外です。内部コンポーネントを TLS なしで
単一ホストのネットワーク基盤**外**へ移すデプロイは、設定上の選択ではなく契約違反です。

### 7. A2L 保存領域（ADR-034）

独立した A2L サービス、その Ansible ロール、機能フラグは 2026-09-11 に
削除されました。A2L は UMRS 内部の限定モジュール `umrs.a2l` です
（`umrs/src/umrs/a2l/`、ルートは `umrs/src/umrs/api/a2l.py` で `/umrs/a2l` 配下）。

| # | 記述 | レベル |
|---|---|---|
| 7.1 | A2L レコード（アーティファクト ID、系譜エッジ、注釈、運用者の決定）の権威は、`umrs.a2l` が所有する UMRS Postgres です。2つ目のストアは存在しません。 | 無条件 |
| 7.2 | クライアントは、gateway 背後の UMRS ルート（`/gw/…` → `/umrs/a2l/*`）を通じてのみ A2L に到達します。設定すべき独立した A2L のホスト、ポート、URL はありません。 | 無条件 |
| 7.3 | `.kb` v1.x エクスポートは、UMRS の artifact_ids と A2L 識別子を対応付ける `a2l_refs` セクションを保持します。後方互換です。 | 無条件 |
| 7.4 | A2L レコードは保存される*追加情報*であり、`job_id` / `attempt_id` をキーとします。Job/Attempt の状態を複製することは決してありません。読み取りモデルはクエリー時に結合します（コピーではなく結合）。 | 無条件 |

### 違反

| 違反 | 詳細 |
|---|---|
| ジョブ／試行のステータス、タイムスタンプ、ペイロードを A2L テーブルへコピーすること | 不変条件 7.4（コピーではなく結合）に違反します。 |
| 独立した A2L サービス URL を設定またはハードコードすること | 不変条件 7.2 に違反します。そのサービスはもはや存在しません。 |

デプロイを本番運用可能と宣言する前に、
[docs/admin/operations/PRODUCTION_READINESS_GATE.md](docs/admin/operations/PRODUCTION_READINESS_GATE.md) の
チェックリストを検証してください。以下の簡略リストは最低限を網羅しています。

- [ ] `JWT_SECRET` が強固で一意の値に設定されている（開発用デフォルトではない）。
- [ ] `GATEWAY_ENVIRONMENT` が `production` に設定されている。
- [ ] モデルの重みが設定された `VLLM_MODEL_PATH` に事前ステージングされている。
- [ ] コンテナーランタイム（Singularity/Podman/Docker）が計算ノードにインストールされている。
- [ ] 計算ノードから S3/MinIO に到達できる。
- [ ] PostgreSQL に到達でき、マイグレーションが適用されている。
- [ ] （Slurm サイト）計算ノードからの直接の TCP 下り通信が遮断または監査されている。
- [ ] （K8s サイト）CNI が NetworkPolicy の強制をサポートしている（Calico/Cilium）。
- [ ] コンテナーから EgressGuard プロキシーポート（デフォルト 8888）に到達できる。

---

## 関連文書

| 文書 | 目的 |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術アーキテクチャと制御プレーンの不変条件。 |
| [docs/admin/security/SYSTEM_AUTHORITY_TRUST_MODEL.md](docs/admin/security/SYSTEM_AUTHORITY_TRUST_MODEL.md) | 権限モデル、信頼境界、セキュリティ不変条件。 |
| [docs/admin/operations/PRODUCTION_READINESS_GATE.md](docs/admin/operations/PRODUCTION_READINESS_GATE.md) | 証拠要件を含む完全な承認チェックリスト。 |
| [docs/admin/operations/SECRET_LIFECYCLE.md](docs/admin/operations/SECRET_LIFECYCLE.md) | 認証情報の管理、ローテーション、失効。 |
| [docs/admin/operations/DISASTER_RECOVERY.md](docs/admin/operations/DISASTER_RECOVERY.md) | バックアップ手順、RTO/RPO 目標、復旧ランブック。 |
| [docs/admin/operations/OPERATOR_RUNBOOK.md](docs/admin/operations/OPERATOR_RUNBOOK.md) | 障害の検出、診断、修復。 |
| [docs/admin/operations/AUDIT_AND_INCIDENT_RECONSTRUCTION.md](docs/admin/operations/AUDIT_AND_INCIDENT_RECONSTRUCTION.md) | 監査分類とインシデントの時系列再構築。 |
| [docs/admin/security/EGRESS_INFRASTRUCTURE.md](docs/admin/security/EGRESS_INFRASTRUCTURE.md) | サイトレベルの下り通信封じ込め要件。 |
| [docs/architecture/boundaries/GATEWAY_SIDECAR_BOUNDARY.md](docs/architecture/boundaries/GATEWAY_SIDECAR_BOUNDARY.md) | 認証／ポリシー強制の境界。 |
| [docs/architecture/boundaries/WORKFLOW_TOOL_REGISTRY.md](docs/architecture/boundaries/WORKFLOW_TOOL_REGISTRY.md) | ワークフローステップのテンプレートとルーティング。 |
| [TESTING.md](TESTING.md) | テストインフラと検証コマンド。 |
