<!-- r4-source-sha256: 41d5fe49ad5f348f85bdb96766f9a02e3116f384773767bdc56f236cc6363443 -->

# 19. Kubernetes デプロイ

マルチテナント本番環境向けに、Kubernetes 上に R4 をデプロイします。

## 前提条件

- Kubernetes クラスター（≥ 1.28）
- Helm 3
- NVIDIA GPU Operator（GPU ノード用）
- 永続ボリュームプロビジョナー（モデル、データ用）
- Ingress コントローラー（NGINX 推奨）

## Helm チャート

```bash
cd helm/

# Install the full platform
helm install r4 ./r4-platform \
  --namespace r4-system \
  --create-namespace \
  --values values-production.yaml
```

## コンポーネントのデプロイ

### Gateway

```bash
helm install r4-gateway ./gateway \
  --set gateway.auth.jwtSecret=<secret> \
  --set gateway.upstream.umrs=http://umrs:8000
```

### UMRS

```bash
helm install umrs ./umrs \
  --set database.url=postgresql://... \
  --set storage.endpoint=http://minio:9000 \
  --set orchestrator.backend=k8s
```

### PostgreSQL + pgvector

```bash
helm install postgres bitnami/postgresql \
  --set image.tag=15-pgvector \
  --set primary.persistence.size=50Gi
```

### MinIO

```bash
helm install minio bitnami/minio \
  --set persistence.size=100Gi
```

## Kubernetes オーケストレーター

UMRS が K8s バックエンドを使用する場合、エンドポイントのプロビジョニングでは Slurm ジョブではなく Kubernetes Job が作成されます。

| コンポーネント | Slurm での相当物 | K8s リソース |
|-----------|-----------------|--------------|
| ExecutionTarget | SlurmTarget | K8sTarget |
| RuntimeWrapper | SingularityWrapper | K8sJobWrapper |
| ジョブ追跡 | sbatch/squeue | K8s Job API |

## GPU スケジューリング

```yaml
# Pod spec for Mini-RiVault
resources:
  limits:
    nvidia.com/gpu: 1
  requests:
    nvidia.com/gpu: 1
nodeSelector:
  nvidia.com/gpu.present: "true"
```

## モデルストレージ

モデルは次の方法で提供できます。

- **PVC** — 共有モデルストレージ用の Persistent Volume Claim
- **NFS** — ネットワークファイルシステムのマウント
- **ホストパス** — ノードローカルのモデルディレクトリー

```yaml
volumes:
  - name: models
    persistentVolumeClaim:
      claimName: shared-models
```

## エアギャップ環境のセットアップ

切断された環境の場合：

```bash
# Prepare air-gap bundle on connected machine
python deploy/airgap_bundle.py --output ./bundle/

# Transfer bundle to air-gap cluster
scp -r ./bundle/ admin@cluster:/opt/r4/

# Install on air-gap cluster
./deploy/k8s-worker-airgap-setup.sh
```

## テスト

```bash
# Run K8s tests with Kind
./tests/run_k8s_tests.sh
```

## 次のステップ

- [第 20 章 — ユーザーとアクセス管理](20-user-management.md)
- [第 21 章 — UMRS 運用](21-umrs-operations.md)
