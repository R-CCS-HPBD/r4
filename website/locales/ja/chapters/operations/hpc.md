<!-- r4-source-sha256: 7c9fd9b417bc2092940c0f98a7475b286c6aae87526862607b431ef6189c61a8 -->

# 18. HPC デプロイ

Slurm と Podman サンドボックスを使用して、HPC クラスターに UMRS をデプロイします。

> **2026-12-03 訂正：** 汎用的な `slurm` オーケストレーターと
> `SingularityWrapper` は
> [ADR-061](../adr/061-mini-rivault-sandbox-profiles.md)により廃止されました。新しい
> デプロイで Podman の代わりに Singularity/Apptainer を使用して開始しないでください。
> この章では構成とサポート範囲を説明するものであり、新たな実環境起動の確認記録ではありません。

## アーキテクチャとスケジューラーの選択

HPC デプロイではハイブリッドアーキテクチャを使用します。

- **フロントエンドまたはログインノード：** NGINX + auth-sidecar エッジ、UMRS、
  PostgreSQL、SeaweedFS/S3 オブジェクトストアを、コンテナーまたはネイティブサービスとして実行します。
- **計算ノード：** Slurm のアロケーション後に、モデル提供ワークロードを mini-RiVault
  モデルサンドボックス内で実行します。
- **アイデンティティー：** 各サイトで `scheduler.hpc_access` を宣言します。Slurm の
  アカウンティングは利用先の帰属を示すものであり、別の Unix ログインへのフォールバックを
  許可するものではありません（[ADR-112](../adr/112-user-hpc-accounts-gated-delegation.md)）。

UMRS を実行するホストに応じてスケジューラーを選択してください。

| UMRS の場所 | `scheduler.kind` | 計算ランタイム |
|---------------|------------------|-----------------|
| サイトの SSH パスを介してクラスターのログインノードに接続する永続フロントエンド | `slurm-remote` | アロケーション上の Podman Compose |
| ローカルの `sbatch`/`squeue` を使用して Slurm ログインホスト上で直接実行する UMRS | `slurm-podman` | アロケーション上の Podman Compose |

最小限の選択部分の例は次のとおりです。

```yaml
scheduler:
  kind: slurm-remote       # use slurm-podman instead on a local Slurm host
  # hpc_access: ...        # complete, site-reviewed ADR-112 block required
runtime:
  kind: podman-compose
```

この抜粋は完全な `site.yaml` ではありません。パーティション、アロケーション、
`hpc_access`、ストレージ、モデルパス、ラッパースクリプト、シークレット、パーティション
プロファイルはサイト固有です。古い `orchestrator.backend: slurm` の例をコピーするのではなく、
以下のテンプレートを使用してください。

## 前提条件

- 必要な GPU パーティションと Munge 認証を備えた Slurm クラスター。
- 関連するログイン／フロントエンドおよび計算ノードでの Podman と Compose のサポート。
- 選択したパーティションで必要な場合は、CDI に対応した GPU ドライバー。
- 事前にステージングしたモデルとサイトのラッパーアセット用の共有ファイルシステム。
- 宣言された ADR-112 アクセスモードと、必要なオペレーター同意。
- SeaweedFS またはその他の S3 互換オブジェクトストア。MinIO はアダプターを通じて
  引き続き利用できますが、このガイドの現在のデフォルトではありません。

## デプロイツールとホスト運用の規律

### 管理対象の R-CCS 開発リポジトリ

R-CCS の管理対象ホストでは、`deploy/ansible` 配下の実際のインベントリーとプレイブックを
使用し、リポジトリのコンバージワークフローで実行します。権限を持つオペレーター向けの
運用手順の正準は
[deployment-operations.instructions.md](../../.github/instructions/deployment-operations.instructions.md)です。
レビュー済みのコミットを `mode=check` でコンバージし、その結果を確認してから初めて、
承認された `mode=apply` を実行します。サービスのライフサイクルは、対話的なホストシェルではなく
Ansible が管理します。

基盤となるローカルプレイブックのエントリーポイントの例は次のとおりです。

```bash
cd deploy/ansible
./bootstrap.sh --profile rccs-cloud --check --diff
./bootstrap.sh --profile rccs-cloud
./bootstrap.sh --profile umrs-front --check --diff
```

これらのコマンドは承認されたデプロイ作業で使用するものであり、ドキュメントを読むセッションから
デプロイを実行することを求めるものではありません。2026-11-07 時点では、Ansible
インベントリーは公開エクスポートではなく開発リポジトリにのみ存在します。

### ソースチェックアウト内のサイトテンプレート

独自の構成管理を組み立てるサイトでは、実際の UMRS テンプレートから開始してください。

- **ローカルの Slurm ログインホスト：**
  [umrs/deploy/templates/login-node/](../../umrs/deploy/templates/login-node/README.md)。
  その `site.yaml` では `slurm-podman` と `podman-compose` を選択します。
- **複数のクラスターにサービスを提供するフロントエンド：**
  [umrs/deploy/templates/frontend-multi-hpc/](../../umrs/deploy/templates/frontend-multi-hpc/README.md)。
  クラスターごとの `site.*.yaml` ファイルで `slurm-remote` と
  `podman-compose` を選択します。

これらのファイルをコピーし、サイト独自のツールを通じて調整してください。それらの `start.sh` と
`stop.sh` は、サイトが所有するテンプレートの初回起動向けであり、コンバージされた本番ホストの
迅速な再デプロイ向けでは**ありません**。使用前に、すべてのプレースホルダーと現在の
サイトポリシーを確認してください。これらのテンプレートには、レガシーな MinIO
インフラストラクチャの表現と例が残っています。今回のドキュメントのみの訂正では、それらの
ソースファイルの標準化を意図的に行っていません。現在の例では SeaweedFS/S3 を選択し、
MinIO は明示的に選択したサポートアダプターとしてのみ扱ってください。

フロントエンドテンプレートの `gateway.nginx.conf` はルーティングアセットであり、それだけで
完全な認証エッジではありません。現在のエッジは **NGINX + auth sidecar** です。
管理対象の Ansible アセット、または同等のレビュー済みサイト構成を使用して設定してください。
`gateway/compose/gateway.yml` は存在せず、Compose のフォールバックによって削除済みの
Python Gateway を復活させてはいけません。

### 変更と再デプロイ

変更をローカルでテストしてコミット、プッシュし、レビュー済みのコミットに対してリポジトリの
コンバージ `check` → `apply` プロセスを実行してください。ホストのチェックアウトは
読み取り専用の入力です。本番ホットパッチの手段として、`git pull`、コミットされていない
ソースの `rsync`、手動編集、`stop.sh && start.sh` を使用しないでください。読み取り専用の
診断は、デプロイとは別の操作です。

## ユーザー登録

サイトの UMRS サーバー構成とデータベースを利用できる場所（通常はサーバーコンテナー）で
管理操作を実行してください。

```bash
# A token embeds the site's public gateway URL when configured.
export UMRS_PUBLIC_GATEWAY_URL="https://gateway.example.org/site"

umrs-server admin user add alice --project team-alpha --issue-token
umrs-server admin user set-slurm-account alice my-slurm-account
```

Slurm アカウントは `--account=` による利用先の帰属を制御します。作業を実行する
ログインを選択するものではありません。プラットフォームレーンはプラットフォーム
アイデンティティーを使用し、ユーザー作業レーンは `scheduler.hpc_access` に従い、
アイデンティティーのフォールバックは行いません。

`user_account` を提供するサイトでユーザー自身の HPC アカウントを使用するには、ADR-112 の
ゲートフローを使用してください。

```bash
r4 hpc add <site>
r4 hpc verify <site> --login <login>
r4 hpc link --project <project> --site <site> --account <allocation>
```

利用可能性、同意、署名、ゲートバージョン、実環境での受け入れ要件については
[第 31 章](31-own-hpc-accounts.md)を参照してください。リポジトリがサポートしていることと、
特定サイトでの登録または初回実行の受け入れが完了していることは同じではありません。

## 範囲を限定した Singularity 系の例外

次の既存の 2 つの例外は、汎用パスの廃止を変更するものではありません。

1. **AI4S Apptainer：** AI4S では、Podman への移行が所有者のインフラ対応として進められる間、
   サイトに限定した `runtime.kind: singularity` のレンダリングパスを維持します。
   これは新しいサイト向けのテンプレートではありません。
2. **SGLang Singularity の直接実行：** 指定された直接 SGLang サービスのレシピ／ドライバーでは、
   独自のランタイム構成で必要な場合に Singularity を選択できます。
   ランナー固有のライフサイクルと検証によって、汎用的な `slurm` +
   `SingularityWrapper` パスが再び利用可能になることはありません。

直接 SGLang の作業には独自の日付付きステータスと未完了の所有者対応があります。
これから、本番運用可能な汎用 Singularity デプロイがあると推定しないでください。

## 検証の範囲

特定サイトの保守対象ハーネスとレビュー済みのランタイム設定を使用し、クライアントの
ヘルス確認はジョブのアロケーションとは別に実施してください。

```bash
r4 health
r4 endpoint list
```

`tests/run_hpc_tests.sh` と古い E2E 資料にはレガシーな Singularity の前提が残っています。
これらをランタイムに中立であると説明したり、この章によって新たに検証されたと説明したり
しないでください。実際の Slurm 環境での検証に成功したという説明には、サイト所有者による
日付のある別個の確認記録が必要です。

## 次のステップ

- [第 19 章 — Kubernetes デプロイ](19-k8s-deployment.md)
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
- [第 31 章 — ユーザー自身の HPC アカウント](31-own-hpc-accounts.md)
