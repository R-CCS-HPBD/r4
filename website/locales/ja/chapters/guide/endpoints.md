<!-- r4-source-sha256: 75b85b72bee576b6569f84647810039ecd2f71ac73aa02edb1cd937a47829661 -->

# 6. エンドポイント

エンドポイントは、推論リクエストを処理する、実行中のモデルインスタンスです。R4 は、プラットフォーム管理のエンドポイント（UMRS／Slurm／K8s 経由）とパブリッククラウドエンドポイントの両方をサポートします。

## プラットフォームエンドポイント

プラットフォームエンドポイントは、UMRS のモデルサービング用サンドボックスである mini-RiVault 内で動作します。R4 は、UMRS を通じてエンドポイントをプロビジョニングし、管理するクライアントです。
このサンドボックスの対象は、モデルの実行と、エンドポイントに明示的にマウントされた MCP サーバーだけです。

ローカルの stdio MCP サーバーは R4 セッションアドオンに属します。一方、ハードウェア MCP サーバーは信頼されたホスト上で動作し、UMRS を通じて到達します。
ワークフロージョブとエージェントセッションには、mini-RiVault ではなく、それぞれ独自のサンドボックスがあります。

### プロビジョニング

```bash
# Basic endpoint
r4 endpoint up --model Qwen/Qwen2.5-7B-Instruct --wait

# With tier specification
r4 endpoint up --tier user --model Qwen/Qwen2.5-7B-Instruct

# With custom mounts
r4 endpoint up --model Qwen/Qwen2.5-7B-Instruct \
  --mount-mcp /home/user/my-mcp:/mcp-servers/my-mcp \
  --mount-data /projects/datasets:/project \
  --mount-rag /projects/rag-index:/rag-index

# With egress domains
r4 endpoint up --model Qwen/Qwen2.5-7B-Instruct \
  --egress-domains api.example.com

# With GPU/resource configuration
r4 endpoint up --model Qwen/Qwen2.5-32B-Instruct \
  --gpu-count 2 \
  --max-model-len 8192

# Vision endpoint (BentoML)
r4 endpoint up --model sam3 --backend bentoml --service-kind bentoml_vision
```

### 短縮形式

```bash
r4 up --model my-qwen                 # Shorthand; already waits for readiness
r4 endpoint up --model my-qwen --wait # Explicit equivalent
r4 up                                # Interactive model picker
r4 down <endpoint-id>                # Shorthand for r4 endpoint down
r4 down --all                    # Stop all active endpoints
r4 down --force <endpoint-id>    # Force stop without graceful shutdown
```

## エンドポイントプール

YAML ロースターファイルを使用して、複数のエンドポイントを一度にプロビジョニングまたは削除できます。

### プール定義ファイル

```yaml
# pool.yaml
endpoints:
  - model: Qwen/Qwen2.5-7B-Instruct
    source: ai4s
    tier: user
    max_model_len: 4096
  - model: Qwen/Qwen2.5-32B-Instruct
    source: rccs-cloud
    tier: project
    gpu_count: 2
    max_model_len: 8192
```

### プールコマンド

```bash
# Provision all endpoints in a roster
r4 pool up pool.yaml
r4 pool up pool.yaml --dry-run          # Preview without provisioning
r4 pool up pool.yaml --sequential       # One-by-one instead of parallel
r4 pool up pool.yaml --continue-on-error

# Stop all endpoints tracked by a roster
r4 pool down pool.yaml

# Or use the shorthand via r4 up
r4 up --pool-file pool.yaml
r4 up --pool-file pool.yaml --dry-run
r4 down --pool-file pool.yaml
```

プールは、タスクベースのルーティング（`r4 chat --task ...`）と組み合わせると便利で、
異なるワークロードに対応する複数のモデルをウォーム状態に保てます。エントリーごとのオプションである `source`
は、アクティブなソースを変更せずに、そのエントリーのゲートウェイを選択します。これにより、
1 つのプールで独立した複数の HPC システムを同時にプロビジョニングできます。

### エンドポイントのライフサイクル

```bash
# List all endpoints
r4 endpoint list
r4 endpoint list --all            # include stopped instances

# Inspect an endpoint
r4 endpoint describe <endpoint-id>
r4 endpoint status <endpoint-id>

# View logs
r4 endpoint logs <endpoint-id>
r4 endpoint logs <endpoint-id> --tail 100

# Stop an endpoint
r4 endpoint down <endpoint-id>
r4 endpoint down <endpoint-id> --force
```

### 提供時間枠

> **状況（2026-12-04）：** ADR-122 改訂 2（D-13：`--for` はすべてのサイトで有効）とともにリポジトリ側で実装済み。新しい UMRS が動いているサイトで適用される。サイトの上限（後述）が適用されるのは、そのサイトの設定に上限値が書かれ、デプロイされた後である。

`--for` はエンドポイントに提供時間枠を与える。時間枠が終わるとエンドポイントは自動的に停止するので、止め忘れたエンドポイントが GPU を占有し続けることはない。すべてのサイトで使える。

```bash
r4 endpoint up --model my-qwen --for 2h    # also 30m, 90s, or plain seconds
r4 up --model my-qwen --for 30m
r4 endpoint extend <endpoint-id> --by 30m  # more time, up to the ceiling
r4 endpoint status <endpoint-id>           # time left and the ceiling
```

- **時計はエンドポイントが READY になった時点で動き始める。** キューでの待ち時間とモデルの読み込み時間は時間枠に数えない。
- **上限**は、サイトが上限を設けている場合はその値（後述）、そうでなければサイトの Slurm の時間制限である。上限を超える時間枠は拒否され、そのエラーには上限が示される。
- **`extend --by`** は、READY から数えた上限まで時間を追加する。上限を超える要求は上限までに切り詰められる（応答に、実際に追加された時間が示される）。エンドポイントがすでに上限に達している場合は延長が拒否されるので、新しいエンドポイントを起動する。延長できるのは、エンドポイントの所有者、そのプロジェクトの管理者、または管理者（admin）である。
- **期限が来るとエンドポイントは停止し**、その Slurm ジョブは取り消される。処理中のリクエストは、そのエンドポイントを使うワークフローステップも含めて失敗する。それより前に止めるには `r4 endpoint down` を使う。
- **`r4 endpoint status` と `r4 endpoint list`** は、期限のあるエンドポイントについて残り時間と上限を表示する。
- **実行中のエンドポイントは再利用される。** 同じモデルがすでにあなたのために提供中であれば、`up` はそれをそのまま返す。それが時間枠を持たない場合、`up --for` はその旨を示し、`r4 endpoint down` を案内する。
- **上限のないサイトで `--for` を付けない場合**、エンドポイントはこれまでどおり、`r4 endpoint down` またはサイトの時間制限まで提供を続ける。

**提供時間に上限を設けたサイト（RIKYU）。** サイトは、ユーザーのエンドポイントが提供を続けられる時間に上限を設けることがある。そこでは GPU 時間が 1 時間単位で課金されるためである。ai4s（RIKYU）では、既定の時間枠は 1 時間、上限は 4 時間である。そのサイトでは：

- **`--for` を付けない場合**は、サイトの既定の時間枠になる。5 分より短い時間枠は 5 分に引き上げられる。
- **`--ttl-sec`** も時間枠を決める。0 または 3600 は既定の時間枠になり、それ以外の値は時間枠として使われる（最小値に引き上げられ、上限を超えると拒否される）。`--for` を使うほうがよい。
- **ワークフローがステップのために起動するエンドポイント**は既定の時間枠を受け取り、その後停止する。
- **管理者には上限がない。** プールと常時稼働のサービスモデルは、サイトの通常の上限のままである。管理者が `--for` で指定した時間枠は、それでも守られる。

ワークフロー実行のエンドポイント（2026-12-05）：`r4 workflow status <execution-id>`
は、実行のステップが使う各エンドポイントについて、その状態、あとどれだけ提供するか、
保持モードを一覧表示します（`keep:run` は実行の終了時に解放され、`keep:window`
はウィンドウが終わるまで提供します）。まだ起動中のハードデッドライン付きエンドポイントは
`window@ready` と表示されます。ウィンドウは準備完了時に始まります。
[実行のサービング状態](09-workflows-jobs.md#serving-status-of-a-run)を参照してください。

### エンドポイントの階層

| 階層 | 所有者 | ライフサイクル | 外部通信 |
|------|-------|-----------|--------|
| **system** | 管理者 | ウォームプール（常時稼働） | なし（オフライン） |
| **project** | プロジェクトリード | オンデマンド | EgressGuard による制御 |
| **user** | 個人 | オンデマンド | EgressGuard による制御 |

階層は、エンドポイントを誰が*所有*し、その費用を負担するかを示します。誰が*使用*できるかは、
別のアクセスリストで決まります（2026-10-01）。

| スコープ | リクエストをルーティングできる主体 | 付与できる主体 |
|---|---|---|
| （所有プロジェクト） | 常時 — 何も設定されていない場合のデフォルト | — |
| `user:<id>` | 任意のプロジェクトからの、そのユーザー | 所有プロジェクト |
| `project:<id>` | そのプロジェクト内で作業する呼び出し元 | 所有プロジェクト |
| `circle:<project>/<id>` | そのサークルのメンバー（`/umrs/circles`） | 所有プロジェクト |
| `system` | 認証済みのすべてのユーザー | 管理者のみ |

```bash
r4 endpoint up --model Bespoke-Nimble-9B --access circle:proj-a/lab --access user:bob
r4 endpoint access <endpoint-id>                    # show
r4 endpoint access <endpoint-id> --set system       # admin: open to everyone
r4 endpoint access <endpoint-id> --private          # owning project only
```

リクエストは常に、最初に自分のプロジェクトのエンドポイントを試し、次に自分に共有されている
エンドポイントを試します。`/v1/models` と `r4 endpoint list` にはその両方が表示されます。
プールレシピには `access:` を指定できます（例：常時稼働の決定モデルは
`access: [system]`）。これは、プロビジョニングを行う呼び出し元がそのアクセスを付与できる場合に適用されます。

**モデル制限：`/v1/models`**（2026-10-05）。一覧に含まれる各モデルには、
最大 5 つの追加フィールドがあります。プラットフォームが値を把握していない場合、そのフィールドは `null` になります。

| フィールド | 意味 | 由来 |
|---|---|---|
| `context_window` | エンドポイントが処理するコンテキスト長 | 提供側の `max_model_len`（vLLM が報告）、なければプロビジョニング時の値 |
| `max_output_tokens` | このモデルのデフォルトの出力トークン予算 | サービングプロファイルの `max_output_tokens`、なければモデルの `generation_config` にある `max_new_tokens` |
| `reasoning` | モデルが推論に出力トークンを消費するかどうか | レジストリの機能またはモデルファミリーのフラグ |
| `supports_reasoning_effort` | エンドポイントが尊重する `reasoning_effort` | レジストリの `reasoning_effort_levels` |
| `reasoning_effort_levels` | モデルが受け付けるレベル（例：`none, high`）。不明な場合は省略されます | レジストリの `reasoning_effort_levels`、なければそのモデルバージョンの既知のレベル |

vLLM が報告する場合の `max_model_len` を含め、既存のフィールドはすべて
変更されません。これらの値は、エンドポイントのプロビジョニング時に記録されます。
以前にプロビジョニングされたエンドポイントでは、これらは `null` として一覧表示され、
再度プロビジョニングされるまでこの状態が続きます。`max_output_tokens` は、サービングプロファイルの新しいオプションフィールドで、
設定先は `max_model_len` の隣です。現在、この値はこの一覧でのみ公開され、
モデルサーバーへ起動引数として渡されることはありません。

**同じアクセスリストが、共有可能なすべてのリソース種別を管理します**（2026-10-03）。ナレッジグラフ（`r4 knowledge graph-access`）、
科学カタログ（`r4 catalog access`）、ワークフロー（`r4 workflow access`）、RAG
コーパス（`r4 rag corpus-access`）、個人バケット（`r4 bucket access`）には、
同一の `user:/project:/circle:/system` リストがあります。要素ごとに複数のユーザー
および複数のサークルを指定でき、呼び出し元が属するすべてのサークルのメンバーシップが考慮され、
`system` は管理者だけが付与できます。このリストは*使用*（読み取りと実行。
バケットオブジェクトは読み取りと書き込み）を管理し、ライフサイクルの書き込み権限は所有者
または所有プロジェクトに残ります。プロジェクトごとの外部ストレージバインディングは、
決して共有可能にはなりません。認証情報を含むため、プロジェクトに固定されたままです。

### マウントタイプ

| フラグ | 目的 | コンテナー内のパス |
|------|---------|-----------------|
| `--mount-mcp SRC:DST` | カスタム MCP サーバーコード | `/mcp-servers/`（読み取り専用） |
| `--mount-data SRC:DST` | プロジェクトデータディレクトリ | `/project/`（読み取り専用） |
| `--mount-rag SRC:DST` | 事前構築済み RAG インデックス | `/rag-index/`（読み取り専用） |

すべてのマウントは読み取り専用で、例外は `/scratch/`（一時ワークスペース）

## パブリッククラウドエンドポイント

UMRS インフラストラクチャなしで、任意の OpenAI 互換クラウド API を使用できます。

### サポートされているプロバイダー

| プロバイダー | コマンド |
|----------|---------|
| OpenAI | `r4 up --public openai --api-key sk-xxxx --model gpt-4o` |
| Google Gemini | `r4 up --public gemini --api-key AIza-xxxx --model gemini-2.0-flash` |
| AWS Bedrock | `r4 up --public bedrock --model anthropic.claude-sonnet-4-6` |
| Groq | `r4 up --public groq --api-key gsk_xxxx --model openai/gpt-oss-120b` |
| Together AI | `r4 up --public together --api-key xxxx --model Qwen/Qwen3.5-9B` |
| DeepSeek | `r4 up --public deepseek --api-key xxxx --model deepseek-chat` |
| Mistral | `r4 up --public mistral --api-key xxxx --model mistral-large-latest` |
| OpenRouter | `r4 up --public openrouter --api-key xxxx --model anthropic/claude-sonnet-4-6` |

実際に利用できるモデルは、プロバイダーとアカウントの利用権限によって決まります。
例を使用する前に、プロバイダーの `/v1/models` の一覧でモデル ID を確認してください。
名前付きソースの場合は、`r4 model list --source NAME` を使用します。

### カスタムエンドポイント URL

```bash
r4 up --public http://my-server:8080 --api-key xxxx --model my-model
```

### パブリックエンドポイントの削除

```bash
r4 down --public
```

プロバイダーの詳細については、[パブリックエンドポイント](../r4/public-endpoints.md)を参照してください。

## マルチソースルーティング

R4 は複数のバックエンドに同時に接続できます。[第 11 章 — マルチソースルーティング](11-sources.md)を参照してください。

## Python SDK

```python
from r4 import Client

client = Client()

# Endpoint methods are on Client itself and return dictionaries
endpoints = client.list_endpoints()["endpoints"]

# Provision
endpoint = client.provision_endpoint(model="my-qwen", wait=True)
endpoint_id = endpoint["instance_id"]

# Status
status = client.get_endpoint_status(endpoint_id)

# Teardown
client.stop_endpoint(endpoint_id)
```

## 次のステップ

- [第 7 章 — RAG](07-rag.md)
- [第 10 章 — Vision](10-vision.md)
- [第 11 章 — マルチソースルーティング](11-sources.md)
