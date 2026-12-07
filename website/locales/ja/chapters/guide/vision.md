<!-- r4-source-sha256: 917e1e2564be6601fb9354cd7b19ea63a60d6fb1afa3f593b8b27037f76b42b2 -->

# 10. ビジョン

R4 は、BentoML をバックエンドとするエンドポイントによるビジョンモデル推論をサポートします。これにより、画像セグメンテーション（SAM3）、特徴抽出（MAE）、その他のコンピュータービジョンワークフローが可能になります。

## クイックスタート

```bash
# Register a vision model
r4 model register sam3 \
  --path /shared/models/sam3 \
  --type vision \
  --backend bentoml \
  --service-kind bentoml_vision

# Provision a vision endpoint
r4 endpoint up --model sam3 --backend bentoml --service-kind bentoml_vision --wait

# Submit an inference task
r4 vision submit cell.png --model sam3 --adapter sam3

# Check status
r4 vision status <task-id> --model sam3

# Download results
r4 vision get <task-id> --model sam3 --output result.pkl
```

## Vision コマンド

### 送信

```bash
r4 vision submit <image> \
  --model <name> \
  --adapter <adapter-name> \
  --config KEY=VALUE \
  --config-json '{"param": "value"}' \
  --key <storage-key> \
  --output-bucket <bucket> \
  --endpoint-id <job-id>
```

### ステータス

```bash
r4 vision status <task-id> --model <name>
```

### 結果の取得

```bash
r4 vision get <task-id> --model <name> --output ./result.pkl
```

### キャンセル

```bash
r4 vision cancel <task-id> --model <name>
```

## サポートされているアダプター

| アダプター | モデル | 説明 |
|---------|-------|-------------|
| `sam3` | SAM3 | Segment Anything Model 3 — 画像セグメンテーション |
| `hmae` | H-MAE | Hierarchical Masked Autoencoder — 特徴抽出 |
| カスタム | ユーザー定義 | 任意の BentoML 互換 Vision サービス |

## Vision エンドポイントの設定

Vision エンドポイントでは、vLLM の代わりに BentoML バックエンドを使用します。

```bash
r4 endpoint up --model sam3 \
  --backend bentoml \
  --service-kind bentoml_vision \
  --gpu-count 1
```

### 環境変数

| 変数 | 目的 |
|----------|---------|
| `VISION_REQUIRE_PRESIGNED_URLS=true` | 事前署名付き URL でのアクセスを強制 |
| `TRANSFORMERS_OFFLINE=1` | 推論コンテナーからインターネットへアクセスしない |

## データフロー

1. ユーザーは次で画像を送信：`r4 vision submit`
2. 画像が UMRS S3 ストレージへアップロードされる
3. UMRS が事前署名付き URL を生成
4. BentoML サービスが事前署名付き URL 経由で画像にアクセス
5. 結果が S3 に書き戻される
6. ユーザーは次で結果をダウンロード：`r4 vision get`

> **セキュリティ：** Vision 推論コンテナーはオフラインです。すべてのファイルアクセスには事前署名付き URL を使用します。インターネットへの直接アクセスは許可されません。

## Python SDK

```python
from r4 import Client

client = Client()

# Submit vision task (the response and its nested task are dictionaries)
response = client.vision.submit(
    "cell.png",
    model="sam3",
    adapter="sam3",
    inference_config={"threshold": 0.5},
)
task = response["task"]
task_id = task.get("task_id") or task["id"]

# Check status
status = client.vision.status(task_id, model="sam3")

# Get results
results = client.vision.get(task_id, model="sam3")
```

## 対話型 UI

`r4 vision ui` は、ビジョンモデル用のローカル Gradio 推論 UI を起動します。
ブラウザーからタスクを送信し、結果を確認できます。

```bash
r4 vision ui --model sam3 --adapter sam3  # the default adapter is hmae
```

## 次のステップ

- [第 11 章 — マルチソースルーティング](11-sources.md)
- [第 6 章 — エンドポイント](06-endpoints.md)
