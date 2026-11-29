<!-- r4-source-sha256: 1b81fc48b7f22524bb2764e3b41744893eb1dcbdcefb3d722c8f930c4f023e27 -->

# 18. HPC デプロイ

Slurm と Singularity/Apptainer を使用して、HPC クラスターに R4 をデプロイします。

## アーキテクチャ

HPC デプロイでは、**ハイブリッドアーキテクチャ**を使用します。

- **ログインノード：** Gateway、UMRS サーバー、PostgreSQL、MinIO を実行（Podman コンテナーまたはネイティブサービスとして）
- **計算ノード：** Slurm + Singularity 経由で Mini-RiVault インスタンスを実行

```
┌──────────────── Login Node ────────────────────┐
│  Gateway (Podman)  │  UMRS (native)            │
│  PostgreSQL (Podman) │ MinIO (Podman)           │
└────────────────────┼───────────────────────────┘
                     │ sbatch
    ┌────────────────┼────────────────┐
    ▼                ▼                ▼
┌─────────┐   ┌─────────┐   ┌─────────┐
│ Compute │   │ Compute │   │ Compute │
│  Node 1 │   │  Node 2 │   │  Node 3 │
│ (Mini-  │   │ (Mini-  │   │ (Mini-  │
│ RiVault)│   │ RiVault)│   │ RiVault)│
└─────────┘   └─────────┘   └─────────┘
```

## 前提条件

- GPU パーティションを持つ Slurm クラスター
- Munge 認証
- 計算ノード上の Singularity/Apptainer または Podman
- CDI（Container Device Interface）を備えた GPU ドライバー（CUDA ≥ 12.0）
- ログインノード上の Podman（インフラコンテナー用）
- ログインノードと計算ノード間の共有ファイルシステム

## デプロイツール

R-CCS の各サイトは Ansible（`deploy/ansible`、サイトごとに 1 つの
インベントリー）でデプロイされます。このデプロイは開発リポジトリに保持されており、
公開ツリーには含まれません（2026-11-07）。公開リポジトリでは、次の方法を使用します。

- 1 台のホスト：[deploy/standalone](../../deploy/standalone/README.md)。
- HPC ログインノード：UMRS テンプレート `umrs/deploy/templates/login-node/`
  （[HPC クイックスタート](../r4/admin-guide/hpc-quickstart.md)で手順を説明）
- 複数のクラスターにサービスを提供する 1 台のフロントエンド：UMRS テンプレート
  `umrs/deploy/templates/frontend-multi-hpc/`。

管理対象ホストでは、以下の手順を独自の構成管理でラップしてください。

## 手動デプロイ

### 1. インフラストラクチャのセットアップ

```bash
cd umrs/deploy/<site-profile>

# Initialize infrastructure (PostgreSQL, MinIO)
./init-setup.sh

# Start infrastructure containers
podman-compose up -d
```

### 2. UMRS サーバー

```bash
# Install UMRS in a virtual environment
# umrs-protocol first, from the checkout: it is on no package index (2026-11-14, U2.0)
python -m pip install -e ./umrs/protocol -e ./r4-contracts -e ./umrs/src

# Configure site
cp site.yaml.example site.yaml
vim site.yaml

# Start UMRS server (native, for Slurm CLI access)
umrs-server --site-config site.yaml
```

### 3. Gateway

```bash
# Start Gateway containers
cd gateway/compose
docker-compose -f gateway.yml up -d
```

### 4. ユーザー登録

```bash
# The token embeds this site's public gateway URL (2026-10-03), so the user
# needs only `r4 auth login --api-key TOKEN`:
export UMRS_PUBLIC_GATEWAY_URL="https://gateway.example.org/site"   # your URL

# Add users
umrs-server admin user add alice --project team-alpha --issue-token

# Set Slurm account for per-user accounting
umrs-server admin user set-slurm-account alice my-slurm-account
```

## サイト設定（`site.yaml`）

```yaml
server:
  host: 0.0.0.0
  port: 8000

database:
  url: postgresql://user:pass@localhost:5432/umrs

storage:
  endpoint: http://localhost:9000
  access_key: minioadmin
  secret_key: minioadmin

orchestrator:
  backend: slurm
  slurm:
    partition: gpu
    time: "02:00:00"
    gpus: 1
    cpus: 8

network:
  litellm_port: 11434
  litellm_master_key: ""  # From .env

models:
  base_path: /shared/models
```

## デュアルクラスターデプロイ（フロントエンド）

2 つのクラスターを橋渡しする場合（クラスター A はログインノードスタックを備え、
クラスター B は GPU 計算のみを備える）：

```
Cluster A (login)           front-end            Cluster B (compute)
┌─────────────────┐   ┌─────────────────┐   ┌─────────────────┐
│ Gateway         │   │ Gateway         │   │ Slurm + GPU     │
│ UMRS Server     │◄──│ SSH Tunnel      │──▶│ Mini-RiVault    │
│ PostgreSQL      │   │ Pool Config     │   │                 │
│ MinIO           │   │                 │   │                 │
└─────────────────┘   └─────────────────┘   └─────────────────┘
```

UMRS テンプレート `umrs/deploy/templates/frontend-multi-hpc/` に、このトポロジーが示されています。

## 検証

```bash
# Run the HPC validation harness
./tests/run_hpc_tests.sh

# Or use the site-specific harness
cd umrs/deploy/<site-profile>
./validate_harness.sh --case text
```

## ユーザーごとの Slurm アカウンティング

すべてのエンドポイントプロビジョニングジョブでは、要求元ユーザーの Slurm アカウントを使用します。

```bash
# Admin: Set user's Slurm account
umrs-server admin user set-slurm-account alice project-account

# User must have account configured before provisioning
r4 endpoint up --model my-qwen --wait
```

Gateway は `X-User-ID` を UMRS に転送し、UMRS はそれを `--account=` として sbatch に渡します。

## Singularity コンテナーのビルド

```bash
cd deploy/singularity
singularity build genai-mini-rivault.sif genai-mini-rivault.def
```

## 次のステップ

- [第 19 章 — Kubernetes デプロイ](19-k8s-deployment.md)
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
