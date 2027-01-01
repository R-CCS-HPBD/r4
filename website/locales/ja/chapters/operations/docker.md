<!-- r4-source-sha256: 01f2b94494b2ac60e70432a36f36133523b4525837446a1dae03dec3d69e4a65 -->

# 17. Docker/Compose デプロイ

Docker または Podman Compose は、スタンドアロンスタックを通じたローカル開発と評価を
サポートします。本番運用の準備が整っていることを示すものではありません。

## サポート対象のローカルパス：`./r4-local up`

`umrs` サブモジュールを含むクローンから、ワンコマンドのスタンドアロンパスを使用します。

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
./r4-local up
```

これにより `deploy/standalone/standalone.sh quickstart` が実行され、事前確認、モデルと
エンジンの選択、スタックのブートストラップ、クライアント登録、スモークテストが行われます。
スタックには、NGINX + auth-sidecar エッジ、UMRS、PostgreSQL、SeaweedFS、
ローカルモデルサービスが含まれます。スタンドアロンスタックは、ローカルモデルサービスの
エンドポイントを採用（adopt）します。別個の mini-RiVault モデルサンドボックスは
プロビジョニングしません。`model-server` は、自分でデプロイする HPC モデルサーバー向けの
mini-RiVault プロファイルです。16 GB のメモリー下限、OS ごとの要件、プロファイルの選択、
検証履歴、制限事項については[第 29 章](29-standalone-deployment.md)を参照してください。
特に、Linux のワンコマンドパスには日付のある実稼働確認記録があり、GPU オーバーレイと
macOS/WSL2 のワンコマンドパスには、それぞれ明示された検証範囲があります。

便利な後続コマンドは次のとおりです。

```bash
source .venv/bin/activate
R4_SOURCE=standalone r4 chat "hello"
./r4-local status
./r4-local doctor
./r4-local down                         # stop; data kept
```

旧来の手動オペレーターパスは
[deploy/standalone/README.md](../../deploy/standalone/README.md)に記載されています。これを、
リポジトリルートの `.env` ファイルや汎用的なフルスタック E2E Compose
コマンドに置き換えないでください。

## 過去の Compose/E2E/デモに関する注記（2026-12-03）

この章の以前の版では、複数のテスト用フィクスチャとデモ用フィクスチャを汎用デプロイとして
説明していました。その手順は**現在有効ではない**ため、検証されていない成功手順を
新たに作るのではなく、削除しました。

- `docker-compose.e2e.yaml` は E2E フィクスチャであり、汎用的な製品デプロイではありません。
  現在も、削除済みの `a2l/Dockerfile` をビルドし、その NGINX サービスは
  削除済みのスタンドアロン A2L コンテナーに依存しています。A2L は現在、UMRS 内の
  境界を定めたモジュールです。したがって、このフィクスチャは、動作するスタックとして
  提示する前にコードと構成の修復が必要です。
- リポジトリルートには `.env.example` がないため、`cp .env.example .env` は
  このパスの有効なセットアップ手順ではありません。
- `demos/tiers/workstation/start.sh` には、削除済みの Python Gateway を起動する
  フォールバックが残っています。これをサポート対象のフルスタック起動手順として
  説明してはいけません。
- ワークステーション／DGX Spark およびその他の `demos/tiers` 手順は、レビューが必要な
  デモアセットのままです。特に、デモの Compose スタックとセットアップスクリプトには、
  フローティングの `minio:latest` または `minioadmin` のデフォルトが残っています。
  これらは現在のプラットフォームのデフォルトではありません。現在の例では SeaweedFS/S3 を
  使用します。MinIO は引き続きサポート対象の S3 アダプターですが、デフォルトストアではありません。

対応する Compose/K8s/構成の変更は、別のコード／構成所有者の作業区分で扱います。
**このドキュメント更新では、これらのフィクスチャの修復、実行、検証は行っていません。**
既存の意図と実装の詳細については、同じ修復範囲の前提を踏まえて
[tests/E2E_TESTING.md](../../tests/E2E_TESTING.md)、
[demos/README.md](../../demos/README.md)、および各デモの README を参照してください。
それまでのローカルスタックには、上記の過去の手順ではなく `./r4-local up` を使用してください。

## オブジェクトストレージのサポート範囲

SeaweedFS が現在のオブジェクトストアの例です。その他の S3 互換ストアは、ストレージバックエンドを
通じて設定できます。MinIO と `mc` は、そのアダプターを明示的に選択するインストール向けの
サポート手段として残っています。デモフィクスチャ内のフローティングの MinIO イメージや
`minioadmin/minioadmin` は、本番運用で安全なデフォルトではありません。

## 次のステップ

- [第 18 章 — HPC デプロイ](18-hpc-deployment.md)
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
- [第 29 章 — スタンドアロンデプロイ](29-standalone-deployment.md)
