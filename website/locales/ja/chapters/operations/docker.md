<!-- r4-source-sha256: 611d200a1098a970c0a5269489fde482c9285ffaac858ac87481156fcc4e8575 -->

# 17. Docker/Compose デプロイ

Docker Compose を使用した、ローカル開発およびテスト向けのデプロイです。

## 前提条件

- Docker Compose v2 または Podman Compose
- NVIDIA Container Toolkit（GPU 推論用）
- 16 GB 以上の RAM（大規模モデルには 32 GB 以上を推奨）
- 推論用に 8 GB 以上の VRAM を搭載した GPU

## クイックスタート

```bash
# 1. Clone the repository
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4

# 2. Setup: download models and configure environment
cd demos/tiers/workstation
./setup.sh

# 3. Start the full stack
./start.sh

# 4. Run the demo suite
cd ../..
./run_all.sh --auto

# 5. Stop all services
cd tiers/workstation
./stop.sh
```

## 起動するもの

| サービス | ポート | 説明 |
|---------|------|-------------|
| Platform Gateway | 8080 | NGINX + 認証サイドカー |
| UMRS | 8001 | オーケストレーション + RAG |
| LiteLLM | 11434 | 内部 OpenAI 互換プロキシー |
| vLLM | 8000 | LLM 推論バックエンド（非公開） |
| MinIO | 9000/9001 | S3 ストレージ |
| PostgreSQL | 5432 | データベース + pgvector |

## 手動セットアップ

### 1. 環境ファイル

環境テンプレートをコピーしてカスタマイズします。

```bash
cp .env.example .env
# Edit .env with your configuration
```

主な変数：

```bash
# Model path (must be pre-staged)
VLLM_MODEL_PATH=/models/Qwen/Qwen2.5-7B-Instruct
VLLM_MAX_MODEL_LEN=4096
VLLM_PORT=8000

# LiteLLM
LITELLM_MASTER_KEY=sk-demo-key
LITELLM_PORT=11434

# Gateway
GENAI_BASE_URL=http://litellm:11434
UMRS_BASE_URL=http://umrs:8000

# MinIO
MINIO_ROOT_USER=minioadmin
MINIO_ROOT_PASSWORD=minioadmin

# PostgreSQL
POSTGRES_PASSWORD=your-password
```

### 2. サービスの起動

```bash
docker compose -f docker-compose.e2e.yaml up -d
```

### 3. クライアントの設定

```bash
r4 auth login --gateway-url http://localhost:8080 --api-key sk-demo-key
r4 health
r4 model list
```

## モデルの準備

モデルはあらかじめファイルシステムにステージングしておく必要があります。

```bash
# Development only — direct HuggingFace download
./scripts/dev-only/model-manager.sh llm Qwen/Qwen2.5-1.5B-Instruct

# Production — use UMRS-controlled staging
r4 model stage Qwen/Qwen2.5-7B-Instruct --name my-qwen
```

## テスト

```bash
# Run E2E test suite
python tests/run_e2e_tests.py

# Run specific tests
python -m pytest tests/ -v
```

## DGX Spark デプロイ

NVIDIA DGX Spark（ARM64 + GB10 GPU）の場合：

```bash
cd demos/tiers/dgx-spark
./setup.sh           # Install dependencies
./start.sh           # Start services
./seed_system_models.sh  # Register models
./demo.sh            # Run demo
./stop.sh            # Stop services
```

大規模モデル（GLM-4.7、Qwen 72B）のサポートについては、[demos/tiers/dgx-spark/README.md](../../demos/tiers/dgx-spark/README.md)を参照してください。

## 次のステップ

- [第 18 章 — HPC デプロイ](18-hpc-deployment.md)
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
