<!-- r4-source-sha256: dd6c54ff5824fdab753ecab4b1bf350ff1a02639b7ea1230815a58ce27aeebed -->

# 16. デプロイ概要

本章では、R4 プラットフォームを運用するための前提条件、デプロイモード、サイトプロファイルについて説明します。

## 前提条件

| コンポーネント | バージョン | 目的 |
|-----------|---------|---------|
| Python | ≥ 3.10 | UMRS、Gateway、r4 |
| PostgreSQL | ≥ 15（pgvector 付き） | メタデータ、RAG 埋め込み、永続ジョブ |
| MinIO または S3 | 任意 | ファイルストレージ、モデルアーティファクト |
| コンテナーランタイム | Docker、Podman、または Singularity | Mini-RiVault コンテナー |
| GPU ドライバー | CUDA ≥ 12.0 | vLLM 推論 |
| uv | 最新 | Python パッケージ管理 |

### デプロイモード別の追加要件

| モード | 追加要件 |
|------|------------------------|
| HPC | Slurm、Munge、Singularity/Apptainer、CDI |
| Kubernetes | K8s クラスター、Helm 3、GPU Operator |
| Docker Compose | Docker Compose v2、NVIDIA Container Toolkit |

## デプロイモード

| モード | オーケストレーター | ランタイム | 用途 |
|------|-------------|---------|----------|
| **HPC** | Slurm | Singularity | HPC クラスターでの本番研究 |
| **Kubernetes** | K8s | containerd/Docker | マルチテナント本番環境 |
| **Docker Compose** | Compose | Docker/Podman | ローカル開発およびテスト |
| **スタンドアロン** | Compose（`scheduler.kind: compose`） | Podman/Docker | 1 人の研究者のためにプラットフォーム全体を 1 台のホストで運用（[第 29 章](29-standalone-deployment.md)） |

## コンポーネントアーキテクチャ

```
┌─────────────────────────────────────────────────────┐
│  Login / Frontend Node                              │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────┐  │
│  │ Gateway  │  │  UMRS    │  │  PostgreSQL      │  │
│  │ (NGINX + │  │  Server  │  │  + pgvector      │  │
│  │ Sidecar) │  │          │  │                  │  │
│  └──────────┘  └──────────┘  └──────────────────┘  │
│  ┌──────────┐                                       │
│  │  MinIO   │                                       │
│  └──────────┘                                       │
└─────────────────────────────────────────────────────┘
         │
         │ (Slurm / K8s / Compose)
         ▼
┌─────────────────────────────────────────────────────┐
│  Compute Node(s)                                    │
│  ┌──────────────────────────────────────────────┐   │
│  │         Mini-RiVault (per endpoint)          │   │
│  │  ┌────────┐  ┌─────────┐  ┌──────────────┐  │   │
│  │  │  vLLM  │  │ LiteLLM │  │ MCP Servers  │  │   │
│  │  │ :8000  │  │ :11434  │  │              │  │   │
│  │  └────────┘  └─────────┘  └──────────────┘  │   │
│  │  Pre-staged models (read-only mount)         │   │
│  └──────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

## サイトプロファイル

| プロファイル | クラスター | 説明 |
|---------|---------|-------------|
| `rccs-cloud` | RCCS Cloud | Podman + Slurm を使用する本番 HPC |
| `umrs-front` | RCCS Frontend | デュアルクラスターブリッジ（RCCS + AI4S） |
| `hpbd-atom` | HPBD ATOM | Singularity + Slurm を使用する HPC クラスター |
| `ai4s` | AI4S | AI4S インフラストラクチャ |
| `compose-dev` | ローカル | Docker Compose 開発環境 |
| `k8s-cluster` | 任意の K8s | Kubernetes 本番環境 |

## パッケージレイアウト

| パッケージ | インストール先 | 目的 |
|---------|-----------------|---------|
| `r4` | ユーザーマシン | CLI および SDK |
| `r4-contracts` | ユーザーおよびサーバー | 共有 DTO とバリデーター |
| `umrs` | サーバーのみ | オーケストレーションとデータプレーン |
| `gateway` | サーバーのみ | 認証、ルーティング、ポリシー |
| `mcp-servers` | サーバーのみ | プラットフォーム MCP ツール |

### サーバー側のインストール

```bash
python -m pip install -e ./umrs/protocol -e ./r4-contracts -e ./packages/r4-teamengine-spi \
  -e ./science -e ./r4 -e ./umrs/src
```

（2026-11-14：`umrs/protocol` を最初に指定し、ファーストパーティーの関連パッケージを明示します。umrs-protocol、r4-teamengine-spi、r4-science はいずれのパッケージインデックスにも存在しないため、pip が名前で解決してはいけません。U2.0、ADR-117 D-2。）

### クライアント側のインストール

```bash
pip install r4
# or
./scripts/setup_r4_client.sh
```

## クイックデプロイパス

- **Docker Compose（開発）：** [第 17 章](17-docker-deployment.md)
- **Slurm を使用する HPC：** [第 18 章](18-hpc-deployment.md)
- **Kubernetes：** [第 19 章](19-k8s-deployment.md)
- **スタンドアロン（1 台のホスト、1 人の研究者）：** [第 29 章](29-standalone-deployment.md)

## 環境設定

すべての構成は環境によって制御されます。変数の完全なリファレンスについては、[付録 B — 環境変数](appendix-b-env-vars.md)を参照してください。

## 次のステップ

- [第 17 章 — Docker/Compose デプロイ](17-docker-deployment.md)
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
