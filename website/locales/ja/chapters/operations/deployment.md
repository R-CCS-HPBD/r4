<!-- r4-source-sha256: b2de19cafd1dd2d36730912dec45d98d846a15ed769dc33909a5fe7435a397f4 -->

# 16. デプロイ概要

本章では、UMRS プラットフォームを運用するための前提条件、デプロイモード、サイトプロファイルについて説明します。

> **2026-12-03 訂正：** 汎用的な Slurm + Singularity デプロイは廃止されました
> （[ADR-061](../adr/061-mini-rivault-sandbox-profiles.md)）。現在の HPC の例では
> Podman サンドボックスを使用します。個別に範囲を限定した AI4S Apptainer レーンと
> SGLang Singularity サービスランナーの直接実行は例外であり、汎用的なデプロイ
> オプションではありません。これらのドキュメント訂正は、新たに本番検証を実施したことを
> 示すものではありません。

## 前提条件

| コンポーネント | バージョン | 目的 |
|-----------|---------|---------|
| Python — リポジトリ全体／サーバー開発 | ≥ 3.11 | ワークスペース全体、UMRS、エッジ、r4 の開発 |
| Python — インストール可能な r4 クライアント | ≥ 3.10 | ユーザー向け CLI と SDK |
| PostgreSQL | ≥ 15（pgvector 付き） | メタデータ、RAG 埋め込み、永続ジョブ |
| オブジェクトストレージ | SeaweedFS またはその他の S3 互換サービス | ファイルストレージとモデルアーティファクト。MinIO アダプターも引き続きサポート |
| コンテナーランタイム | HPC では Podman + Compose、ローカルでは Docker/Podman、K8s では containerd | サンドボックスと mini-RiVault コンテナー |
| GPU ドライバー | 必要な環境では CUDA ≥ 12.0 | vLLM などの GPU 推論 |
| uv | 最新 | Python パッケージ管理 |

### デプロイモード別の追加要件

| モード | 追加要件 |
|------|------------------------|
| HPC | Slurm、Munge、Podman + Compose、CDI。サイト固有の AI4S Apptainer の例外には独自の要件があります |
| Kubernetes | K8s クラスター、範囲を限定した mini-RiVault チャート用の Helm 3、必要に応じて GPU Operator |
| Docker/Podman Compose | Compose v2 と[第 29 章](29-standalone-deployment.md)のスタンドアロン前提条件 |

## デプロイモード

| モード | スケジューラー構成 | ランタイム | 用途 |
|------|-------------------------|---------|----------|
| **フロントエンドからの HPC** | `scheduler.kind: slurm-remote` | アロケーション上の Podman サンドボックス | サイトで宣言された SSH アクセスを介してフロントエンドから Slurm に接続 |
| **Slurm ログインホスト上の HPC** | `scheduler.kind: slurm-podman` | Podman Compose | ログインホストからローカルに Slurm ジョブを投入 |
| **Kubernetes** | `scheduler.kind: k8s` | K8s Jobs/containerd | 個別に構成する Kubernetes アセット。[第 19 章](19-k8s-deployment.md)を参照 |
| **Docker Compose** | `scheduler.kind: compose` | Docker/Podman | ローカル開発およびテスト |
| **スタンドアロン** | `scheduler.kind: compose` | Podman/Docker | 1 人の研究者のためにプラットフォーム全体を 1 台のホストで運用（[第 29 章](29-standalone-deployment.md)） |

オーケストレーター名だけの `slurm` と `SingularityWrapper` は廃止されました。
新しいサイトプロファイルでは使用しないでください。残っている Singularity 系の例外は、
次の 2 つに限定されます。

- **AI4S Apptainer：** 既存の AI4S `runtime.kind: singularity` レーンは、
  Podman への移行が完了するまで、このサイトに限定して維持されます。
- **SGLang Singularity の直接実行：** 個別に管理される SGLang サービスドライバーは、
  指定されたレシピで Singularity を選択できます。これにより、汎用的な
  Slurm + `SingularityWrapper` パスが再有効化されることはありません。

## コンポーネントアーキテクチャ

```
┌─────────────────────────────────────────────────────┐
│  Login / Frontend Node                              │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────┐  │
│  │ NGINX +  │  │  UMRS    │  │  PostgreSQL      │  │
│  │ auth     │  │  Server  │  │  + pgvector      │  │
│  │ sidecar  │  │          │  │                  │  │
│  └──────────┘  └──────────┘  └──────────────────┘  │
│  ┌──────────────────────────────┐                   │
│  │ SeaweedFS / S3 object store  │                   │
│  └──────────────────────────────┘                   │
└─────────────────────────────────────────────────────┘
          │
          │ (Slurm / K8s / Compose)
          ▼
┌─────────────────────────────────────────────────────┐
│  Compute Node(s)                                    │
│  ┌──────────────────────────────────────────────┐   │
│  │         mini-RiVault (per endpoint)          │   │
│  │  ┌────────┐  ┌─────────┐  ┌──────────────┐  │   │
│  │  │  vLLM  │  │ LiteLLM │  │ MCP as       │  │   │
│  │  │        │  │         │  │ configured   │  │   │
│  │  └────────┘  └─────────┘  └──────────────┘  │   │
│  │  Pre-staged models (read-only mount)         │   │
│  └──────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

RAG のインデックス作成と検索は UMRS ナレッジサービスのパスであり、mini-RiVault のエンドポイントサービスではありません。

MinIO はサポート対象の S3 アダプターであり、`mc` ツールもサポート用の手段として残っていますが、
現在の例でデフォルトのオブジェクトストアというわけではありません。

## サイトプロファイル

| プロファイル | クラスター | 説明 |
|---------|---------|-------------|
| `rccs-cloud` | RCCS Cloud | Podman + Slurm を使用する HPC |
| `umrs-front` | RCCS Frontend | マルチクラスターブリッジ（RCCS + AI4S および宣言されたその他のサイト） |
| `hpbd-atom` | HPBD ATOM | サイト固有のプロファイル。2026-12-03 時点では、スケジューラー／ランタイムのサポート整理は別途実施する所有者対応であり、汎用的な Singularity レシピではありません |
| `ai4s` | AI4S | AI4S インフラストラクチャ。範囲を限定した Apptainer の例外を含みます |
| `compose-dev` | ローカル | Docker Compose 開発環境 |
| `k8s-cluster` | 任意の K8s | Kubernetes の実行権限。パッケージ化されたフルスタックデプロイではありません |

## パッケージレイアウト

| パッケージ | インストール先 | 目的 |
|---------|-----------------|---------|
| `r4` | ユーザーマシン | CLI および SDK |
| `r4-contracts` | ユーザーおよびサーバー | 共有 DTO とバリデーター |
| `umrs` | サーバーおよび診断クライアント | オーケストレーションとデータプレーン |
| `gateway` | サーバーのみ | NGINX + auth-sidecar エッジ、ルーティング、ポリシー |
| `mcp-servers` | サーバーのみ | プラットフォーム MCP ツール |

### サーバー側のインストール

チェックアウト全体には Python 3.11 以降を使用してください。

```bash
python -m pip install -e ./umrs/protocol -e ./r4-contracts -e ./packages/r4-teamengine-spi \
  -e ./science -e ./r4 -e ./umrs/src
```

（2026-11-14：`umrs/protocol` を最初に指定し、ファーストパーティーの関連パッケージを明示します。
umrs-protocol、r4-teamengine-spi、r4-science はいずれのパッケージインデックスにも存在しないため、
pip が名前で解決してはいけません。U2.0、ADR-117 D-2。）

### クライアント側のインストール

インストール可能な r4 クライアントは Python 3.10 以降をサポートします。これらのパッケージは
スタンドアロンの `pip install r4` ディストリビューションとして公開されていません。
[第 2 章](02-quickstart.md)の説明に従って、リリースインストーラーまたはローカルクローンを使用してください。例：

```bash
./scripts/setup_r4_client.sh
```

## クイックデプロイパス

- **スタンドアロン／ローカル評価：** `./r4-local up`。詳細は[第 29 章](29-standalone-deployment.md)を参照
- **Docker Compose の境界とレガシーフィクスチャ：** [第 17 章](17-docker-deployment.md)
- **Slurm + Podman を使用する HPC：** [第 18 章](18-hpc-deployment.md)
- **Kubernetes アセットの範囲：** [第 19 章](19-k8s-deployment.md)

## 環境設定

構成は環境によって制御されます。リファレンスについては、
[付録 B — 環境変数](appendix-b-env-vars.md)を参照してください。
シークレットは、コミットされた `site.yaml` ファイルではなく、サイトのシークレット環境に配置してください。

## 次のステップ

- [第 17 章 — Docker/Compose デプロイ](17-docker-deployment.md)
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
