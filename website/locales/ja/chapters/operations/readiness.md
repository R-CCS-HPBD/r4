<!-- r4-source-sha256: b0d93592c133adb4caea84377d9fa340972313f3738d086a407bdf2bdd31c0e8 -->

# 本番運用準備ゲート

*制定: 2026-05-15 — 運用継続性フェーズ*
*ステータス: 正準 — オペレーター向けリファレンス · エビデンスへのポインターを 2026-09-17 に更新
（[converge 実行 35175637231](https://github.com/mnagaso/ai4s-platform/actions/runs/35175637231)
が成功。現在、このバナー以降の行には当日の機械検証レシートが記載されています。日付のない
行には依然としてライブ環境／所有者による証明が必要なため、注意して読み進めてください）。*


## 目的

本ドキュメントは、デプロイを本番運用可能と宣言するための
サインオフチェックリストを定義します。各項目には、口頭の表明だけでなく**エビデンス**が必要です。
このチェックリストはプロファイル固有であり、すべての項目がすべてのデプロイ層に該当するわけではありません。

---

## サインオフの役割

| 役割 | 責任 |
|------|---------------|
| **オペレーター** | インフラストラクチャ、ネットワーク、シークレット、バックアップ |
| **セキュリティレビュアー** | 認証、エグレス、分離、監査 |
| **アーキテクチャ所有者** | 境界の整合性、不変条件の遵守 |
| **データスチュワード** | バックアップ、保持、リカバリー |
| **リリースマネージャー** | バージョン、マイグレーション、互換性 |

---

## 共通要件（すべてのプロファイル）

以下の要件は、プロファイルに関係なく、すべてのデプロイに適用されます。

### 1. ID と認証

| # | 要件 | エビデンス |
|---|------------|---------|
| 1.1 | `JWT_SECRET` が強力で一意の値である（開発用デフォルトではない） | ✅ 2026-09-17: すべての gateway-sidecar 環境で `GATEWAY_ALLOW_INSECURE_DEV_AUTH` が**未設定**である（data0 で確認） |
| 1.2 | `GATEWAY_ENVIRONMENT` が `production` に設定されている | ✅ 2026-09-17: sidecar 環境の値が `production` である（data0 のレシート） |
| 1.3 | Gateway sidecar が弱いシークレットを拒否する | sidecar の起動ログに `insecure dev auth` 警告がない |
| 1.4 | 管理者トークンが一意の名前と説明で生成されている | `umrs-server admin token list` の出力 |
| 1.5 | すべての設定ファイルからデフォルト／サンプルの認証情報が削除されている | `python tools/config_drift_validator.py` が成功する |

### 2. インフラストラクチャサービス

| # | 要件 | エビデンス |
|---|------------|---------|
| 2.1 | PostgreSQL に到達可能で、マイグレーションが最新である | ✅ 2026-09-17: `umrs_db` の最大適用番号 = **0097**（0092/93/95/96/97 はすべて 35175637231 の converge で適用済み。`migrations --status` は保留なしを表示） | `umrs-server admin migrate --check` が保留中のマイグレーションなしで終了コード 0 を返す（サブコマンドは 2026-09-13 のリリーストラック wave で追加。同等のコマンド: `python -m umrs.migrations --status`） |
| 2.2 | S3/MinIO に到達可能で書き込み可能である | ✅ 2026-09-17: `127.0.0.1:9000/status` の SeaweedFS → 200（41 時間正常。055 以前の `mc ls` という表現はそのまま対応付けられる。現在、S3 はフリート全体で SeaweedFS） | `mc ls minio/bucket` が成功する。テストアップロードが成功する |
| 2.3 | 計算ノードにコンテナーランタイムがインストールされている | 計算ノードでの `singularity --version` または `podman --version` |
| 2.4 | 設定済みパスにモデルの重みが事前ステージングされている | `ls -la $VLLM_MODEL_PATH` に期待されるモデルファイルが表示される |
| 2.5 | コンテナーから EgressGuard プロキシーに到達可能である | コンテナー内からプロキシー経由で curl をテストする |

### 3. バックアップとリカバリー

| # | 要件 | エビデンス |
|---|------------|---------|
| 3.1 | Postgres のバックアップ手順が設定され、テスト済みである | ✅ 2026-09-17: タイマーが **enabled + active**、最新ログが `status=ok`（TS 2026-09-17T02:43:50Z）で、`pg_dump` が `pg_restore --list` によって検証済み。stdin-drain クラスの問題を検出・修正（1-of-49 の時期は 09-17 に終了）。修復内容は実行ログに記録 | フロントホストでユーザーランドのバックアップタイマーが有効（`systemctl --user list-timers`。2026-09-13 のリリーストラック wave で追加）。`<backup_dir>/backup-log.jsonl` の最終行に、直近の `pg_dump` 実行と `pg_restore --list` チェックの成功が示されている。リストアテストの日付 |
| 3.2 | MinIO/S3 のバックアップまたはミラーが設定されている | ✅ 2026-09-17: `mc mirror` が `r4-data` から 140 オブジェクトを毎日収集。使用イメージは `quay.io/minio/mc:RELEASE.2025-08-13T08-35-41Z` に固定（docker.io の Hub ゲートは匿名アクセスに 401 を返す。ミラーは依然として plain S3） | `<backup_dir>/backup-log.jsonl` 内の同じタイマーの `mc mirror` エントリー。最終ミラーのタイムスタンプ |
| 3.3 | チェックサム付きのモデルマニフェストが存在する | `find /shared/models/ -type f -exec sha256sum {} \;` の出力 |
| 3.4 | 過去 90 日以内に DR リストアをリハーサル済みである | リハーサルの日付、所要時間、結果が文書化されている |
| 3.5 | `site.yaml` とデプロイマニフェストがバージョン管理されている | `git status` がデプロイ設定についてクリーンなツリーを示す |

### 4. セキュリティと分離

| # | 要件 | エビデンス |
|---|------------|---------|
| 4.1 | 推論コンテナーがオフラインで実行される（`TRANSFORMERS_OFFLINE=1`） | コンテナーの環境ダンプに変数が設定されている |
| 4.2 | ランタイムコンテナーに Postgres/MinIO のマスター認証情報が渡されていない | コンテナーの環境ダンプに `UMRS_DB_DSN` も `MINIO_SECRET_KEY` もない |
| 4.3 | 署名付き URL が外部クライアントに公開されていない | コードレビューまたはテストのエビデンス |
| 4.4 | Mini-RiVault 内の `/scratch/` を除くすべてのマウントが読み取り専用である | コンテナーの inspect または Singularity def ファイル |
| 4.5 | エグレス監査が有効で、Postgres に書き込まれている | 🟡 2026-09-17: `egress_requests` テーブルが存在し、`SELECT count(*)` に 0 を返す。テーブルは接続済みだが、**トラフィックのレコードはまだゼロ**（リセット後は想定どおり）。最初のトラフィックレシートが自然に記録されるまで、この行は強調表示を維持する | `SELECT count(*) FROM egress_requests` がゼロ以外を返す |

### 5. 可観測性

| # | 要件 | エビデンス |
|---|------------|---------|
| 5.1 | UMRS の `/health` エンドポイントが、必要なすべての依存関係を含めて応答する | `curl http://umrs:8000/health` の出力 |
| 5.2 | Gateway の readiness プローブが応答する | `curl http://gateway:8000/gw/health` の出力 |
| 5.3 | Prometheus メトリクスが収集されている（可観測性スタックをデプロイしている場合） | Prometheus の targets ページまたは `curl /metrics` |
| 5.4 | 重要な監査イベントが永続的である（クラッシュ時に失われない） | アーキテクチャレビューまたはテストのエビデンス |

### 6. デプロイ検証

| # | 要件 | エビデンス |
|---|------------|---------|
| 6.1 | アーキテクチャバリデーターが成功する | `make arch-health` または個別バリデーターの出力 |
| 6.2 | プロファイルのスモークテストが成功する | プロファイル固有のスモークコマンドの出力（下記参照） |
| 6.3 | ロールバック手順が文書化され、テスト済みである | ロールバック変数 `umrs_front_rollback_to_umrs_sha=<sha>`（2026-09-13 のリリーストラック wave で追加）をそのプロファイルで 1 回実行。手順をプロファイル README の rollback セクションに記録。以前のイメージタグが残存（`podman images localhost/umrs-server`） |
| 6.5 | デプロイ済みレコードが実行内容を特定する | フロントホストの `.deployed.json` に、稼働中スタックの parent + umrs SHA とイメージ ID が記載されている（2026-09-13 のリリーストラック wave で追加）。値がタグ付きコミットと一致する |
| 6.4 | `PLATFORM_CONTRACT.md` のオペレーターチェックリストが完了している | 署名済みチェックリスト |

---

## プロファイル固有の要件

### HPC Full（Slurm + Gateway）

| # | 要件 | エビデンス |
|---|------------|---------|
| H.1 | Slurm パーティションにアクセス可能で、GPU リソースがある | `sinfo -p <partition>` に利用可能なノードが表示される |
| H.2 | Singularity/Podman イメージが計算ノードに事前ステージングされている | 計算ノードでの `ls <image-path>` |
| H.3 | SSH トンネルが確立されている（`UMRS_TUNNEL_MODE=true` の場合） | `ss -tlnp | grep <zmq-port>` |
| H.4 | トンネルモードで ZMQ が localhost のみにバインドする | UMRS の起動ログが `127.0.0.1` へのバインドを確認できる |
| H.5 | 計算ノードで直接 TCP エグレスがブロックされている | `./tests/run_hpc_tests.sh --slurm-egress-smoke` が `SLURM_DIRECT_EGRESS_EXPECTED=blocked` で成功する |
| H.6 | スモークテストが成功する | `./tests/run_hpc_tests.sh --gateway-smoke && ./tests/run_hpc_tests.sh --podman-smoke` |

### HPC Minimal（Slurm、Gateway なし）

| # | 要件 | エビデンス |
|---|------------|---------|
| M.1 | Slurm パーティションにアクセス可能である | `sinfo` の出力 |
| M.2 | コンテナーランタイムが利用可能である | `singularity --version` |
| M.3 | ZMQ トランスポートが機能する | R4 クライアントが ZMQ 経由で接続できる |
| M.4 | スモークテストが成功する | `RIVAULT_ORCHESTRATOR=slurm ./tests/run_hpc_tests.sh --dry-run` |

### Kubernetes

| # | 要件 | エビデンス |
|---|------------|---------|
| K.1 | K8s クラスターにアクセス可能である | `kubectl cluster-info` |
| K.2 | CNI が NetworkPolicy をサポートする（Calico/Cilium） | `kubectl get networkpolicy -A` に強制適用が示される |
| K.3 | モデルの重みと MinIO 用の PVC がプロビジョニングされている | `kubectl get pvc -n rivault` |
| K.4 | スモークテストが成功する | `./tests/run_k8s_tests.sh --test-only` |

### Dev-Server（Compose）

| # | 要件 | エビデンス |
|---|------------|---------|
| D.1 | Docker/Podman Compose が利用可能である | `docker compose version` または `podman-compose version` |
| D.2 | E2E テストスイートが成功する | `python tests/run_e2e_tests.py` の出力 |

---

## 最低限の本番コア

以下のコンポーネントは、すべての本番デプロイで**必須**です:

| コンポーネント | 役割 | オプションか |
|-----------|------|-----------|
| Gateway（NGINX + sidecar） | 認証、ルーティング、監査、ポリシー | 本番では**必須** |
| UMRS | オーケストレーション、永続的な状態、API | **必須** |
| PostgreSQL | 権威あるメタデータ | **必須** |
| S3/MinIO | アーティファクトストレージ | **必須** |
| 1 つの実行権限（Slurm/K8s/Compose） | 計算スケジューリング | **必須**（いずれか 1 つ） |
| 1 つのランタイムラッパー（Singularity/Podman/Docker） | コンテナー実行 | **必須**（いずれか 1 つ） |
| EgressGuard またはサイトファイアウォール | エグレス制御 | 本番では**必須** |

以下は**オプションモジュール**です:

| モジュール | 目的 | 必須となる条件 |
|--------|---------|---------------|
| RAG | ドキュメント検索 | 研究データのインデックス作成が必要な場合 |
| MCP サーバー | ツール統合 | 外部ツールへのアクセスが必要な場合 |
| R4 コンソール（`r4 console`、`r4 tui install` による OpenTUI v3 バイナリー） | 対話型ターミナルチャット | ユーザーの選択 |
| VS Code 拡張機能 | エディター統合 | ユーザーの選択 |
| Agentic Search | マルチホップ推論 | 研究ワークフロー |
| マルチエージェント Teamup | 協調エージェント | 高度な研究 |
| A2L アーティファクト系統（UMRS 内の `umrs.a2l` モジュール、ADR-034） | 来歴追跡 | コンプライアンス要件 |
| 可観測性（Prometheus/Grafana） | 監視 | 推奨されるが、ブロッカーではない |

---

## サインオフテンプレート

```
Deployment Readiness Sign-Off
=============================
Date:           ________________
Profile:        ________________
Deployment:     ________________

Universal Requirements:
  [ ] 1.1 JWT secret    Evidence: ________________
  [ ] 1.2 Environment   Evidence: ________________
  [ ] 1.3 Sidecar       Evidence: ________________
  [ ] 1.4 Admin tokens  Evidence: ________________
  [ ] 1.5 Config drift  Evidence: ________________
  [ ] 2.1 Postgres      Evidence: ________________
  [ ] 2.2 MinIO         Evidence: ________________
  [ ] 2.3 Container RT  Evidence: ________________
  [ ] 2.4 Model weights Evidence: ________________
  [ ] 2.5 EgressGuard   Evidence: ________________
  [ ] 3.1 PG backup     Evidence: ________________
  [ ] 3.2 MinIO backup  Evidence: ________________
  [ ] 3.3 Model manifest Evidence: ________________
  [ ] 3.4 DR rehearsal  Evidence: ________________
  [ ] 3.5 Version ctrl  Evidence: ________________
  [ ] 4.1 Offline inf   Evidence: ________________
  [ ] 4.2 No master creds Evidence: ________________
  [ ] 4.3 No ext presign Evidence: ________________
  [ ] 4.4 RO mounts     Evidence: ________________
  [ ] 4.5 Egress audit  Evidence: ________________
  [ ] 5.1 UMRS health   Evidence: ________________
  [ ] 5.2 GW readiness  Evidence: ________________
  [ ] 5.3 Metrics       Evidence: ________________
  [ ] 5.4 Audit durable Evidence: ________________
  [ ] 6.1 Validators    Evidence: ________________
  [ ] 6.2 Smoke test    Evidence: ________________
  [ ] 6.3 Rollback      Evidence: ________________
  [ ] 6.4 Contract      Evidence: ________________
  [ ] 6.5 Deployed rec  Evidence: ________________

Profile-Specific Requirements:
  [ ] ________________  Evidence: ________________
  [ ] ________________  Evidence: ________________
  [ ] ________________  Evidence: ________________

Signed Off By:
  Operator:             ________________  Date: ______
  Security Reviewer:    ________________  Date: ______
  Architecture Owner:   ________________  Date: ______
  Data Steward:         ________________  Date: ______
  Release Manager:      ________________  Date: ______
```

---

## 関連ドキュメント

| ドキュメント | 関連性 |
|----------|-------------|
| [SYSTEM_AUTHORITY_TRUST_MODEL.md](../security/SYSTEM_AUTHORITY_TRUST_MODEL.md) | セキュリティ不変条件を定義する権限モデル |
| [PLATFORM_CONTRACT.md](../../../PLATFORM_CONTRACT.md) | オペレーター向けの保証サーフェス |
| [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) | バックアップ／リストア手順（項目 3.x） |
| [SECRET_LIFECYCLE.md](SECRET_LIFECYCLE.md) | 認証情報管理（項目 1.x） |
| [AUDIT_AND_INCIDENT_RECONSTRUCTION.md](AUDIT_AND_INCIDENT_RECONSTRUCTION.md) | 監査要件（項目 5.4） |
| [OPERATOR_RUNBOOK.md](OPERATOR_RUNBOOK.md) | 障害復旧手順 |
| [UMRS_DEPLOYMENT_PROFILES.md](../deployment/UMRS_DEPLOYMENT_PROFILES.md) | プロファイルのトポロジーと設定 |
| [ARCHITECTURE_ENFORCEMENT.md](../../architecture/governance/ARCHITECTURE_ENFORCEMENT.md) | バリデーターリファレンス（項目 6.1） |
