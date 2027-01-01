<!-- r4-source-sha256: b505b1fa1bd791e69dc3226a777fb2a7f5f6997ea35cef5b38bbbfab72a90eb8 -->

# 14. SDK リファレンス

これは `r4` SDK の完全な Python API リファレンスである。

## インストール

R4 SDK は、[クイックスタート](02-quickstart.md#step-1-install-the-client)にある正規の
インストーラーでインストールする。PyPI の `r4` という名前は無関係のパッケージのものである。
`pip install r4` は使わないこと。

モデル、データ、ワークフローの操作には、共有の UMRS Python クライアントを使用する。
[共有 UMRS Python クライアントのドキュメント](../../umrs/doc/python_client.md)を参照。
R4 はオプションのエージェント層であり、その SDK は互換性のための移行期間中も引き続き
利用できる。既存の R4 API リファレンスを以下に残す。

## クイックスタート

```python
from r4 import Client

client = Client()
response = client.chat("Hello, world!")
print(response.content)
```

## クライアント

### コンストラクター

```python
from r4 import Client

client = Client(
    gateway_url="https://gateway.example.com",  # Or R4_GATEWAY_URL env
    api_key="sk-xxxx",                           # Or R4_API_KEY env
    project_id="mylab",                          # Or R4_PROJECT_ID env
)
```

デフォルト値（`R4_MODEL` によるモデル、`R4_TIMEOUT` によるタイムアウト）は
アクティブなプロファイル／環境から取得されます。呼び出しごとのパラメーター
（`model`、`temperature`、`max_tokens`、再試行）は個々のメソッドで調整します。

### サブクライアント

| プロパティ | 型 | 目的 |
|----------|------|---------|
| `client.rag` | `RAGClient` | RAG 操作 |
| `client.mcp` | `MCPClient` | MCP ツール統合 |
| `client.jobs` | `JobClient` | 永続ジョブの追跡 |
| `client.data` | `DataClient` | ZeroMQ による生のファイルアップロード／ダウンロード（RAG 取り込みではない） |
| `client.workflows` | `WorkflowClient` | ワークフロー管理 |
| `client.vision` | `VisionClient` | ビジョンモデル推論 |
| `client.knowledge` | `KnowledgeClient` | ナレッジグラフ／クエリ、取り込み、準備状態、研究ループ、`.kb` のエクスポート／復元 |
| `client.artifacts` | `ArtifactsClient` | A2L アーティファクト + 実行系譜（第24章） |
| `client.dashboard` | `DashboardClient` | 運用ボードデータ（ジョブ、モデル、ヘルス、コネクター） |
| `client.data_catalog` | `DataCatalogClient` | カタログオブジェクトと取り込み |

> なお、`client.models` サブクライアントは存在せず、直接 `client.list_models()` を使用する。

## チャット

### `client.chat()`

シンプルなチャットインターフェイス。`message` またはキーワード専用の `messages`
（構築済みのメッセージ履歴）のいずれかを渡します。両方を指定した場合は `messages` が優先されます。
`response_format` は、最適化として OpenAI 互換 HTTP パスでのみ転送されるため、
呼び出し側では引き続き応答を検証する必要があります。

```python
from typing import Any, Iterator, List, Optional, Union

from r4.chat_types import ChatResponse

def chat(
    message: Optional[str] = None,
    *,
    messages: Optional[List[Any]] = None,
    model: Optional[str] = None,
    stream: bool = False,
    temperature: float = 0.7,
    max_tokens: Optional[int] = None,
    system: Optional[str] = None,
    task: Optional[str] = None,       # X-R4-Task header for routing
    agent: Optional[str] = None,      # X-R4-Agent header for routing
    response_format: Optional[dict[str, Any]] = None,
    reasoning_effort: Optional[str] = None,  # sent as given, unchecked; unset sends no key
) -> Union[ChatResponse, Iterator[str]]:
    ...
```

**例：**

```python
# Simple chat
response = client.chat("What is Python?")
print(response.content)

# With options
response = client.chat(
    "Write a haiku",
    model="rivault-gpt-oss-static",
    temperature=0.9,
    max_tokens=100,
)

# Pre-built message history; message is optional
response = client.chat(
    messages=[{"role": "user", "content": "Summarize the results."}],
)
print(response.content)

# Streaming
for chunk in client.chat("Tell a story", stream=True):
    print(chunk, end="", flush=True)
```

### `client.chat_completion()`

メッセージ履歴を使用する、OpenAI 互換の完全なチャット補完です。
`ChatResponse` を返します。`stream=True` の場合はテキストチャンクのイテレーターを返します。

```python
def chat_completion(
    messages: List[ChatMessage],
    *,
    model: str = None,
    stream: bool = False,
    temperature: float = 0.7,
    max_tokens: int = None,
    tools: List[dict] = None,
    tool_choice: str = None,
    task: str = None,          # X-R4-Task routing header
    agent: str = None,         # X-R4-Agent routing header
    response_format: dict = None,
    reasoning_effort: str = None,
) -> Union[ChatResponse, Iterator[str]]:
    ...
```

**例：**

```python
from r4.chat_types import ChatMessage

response = client.chat_completion([
    ChatMessage.system("You are a helpful assistant."),
    ChatMessage.user("What is quantum computing?"),
    ChatMessage.assistant("Quantum computing uses qubits..."),
    ChatMessage.user("How does it differ from classical?"),
])
print(response.content)
```

元の OpenAI 形式の応答ペイロードが特に必要な場合にだけ
`response.raw_response["choices"]` を使用してください。`ChatResponse` 自体には
`choices` 属性はありません。

## RAG

*2026-10-10 更新：* `client.rag.chat_with_context()` と
`client.rag.inject_context()` は削除された。`retrieve()` と `fetch_passage()`
が新たに追加された。`query()` は、類似度しきい値を渡さない限り送信しなくなった。

### `client.rag.upload()`

```python
client.rag.upload("paper.pdf", project_id="mylab")
# Ingest each corpus document through the RAG route, not DataClient:
client.rag.upload("papers/related-work.pdf", project_id="mylab")
```

`DataClient.upload()` と `upload_directory()` は、ZeroMQ による生のストレージ転送です。
RAG コーパスの取り込みは行いません。その目的には `client.rag.upload()` を使用してください。

### `client.rag.retrieve()`

ランク付けされたパッセージと UMRS の判定を `GET /gw/rag/retrieve` を通じて取得する。
この呼び出しではチャットモデルを呼び出さない。

```python
result = client.rag.retrieve(
    "What are the key findings?",      # or a list of 1-3 variants, fused server-side
    project_id="mylab",                # default: the client's project
    k_max=6,                           # upper bound, 1-12; omit for the server's default
)
print(result.sufficiency.status)       # sufficient | partial | insufficient | unknown
for p in result.passages:              # r4_contracts.retrieval.RetrievedPassage, best first
    print(p.rank, p.source_name, p.section, p.scores, p.lanes)
    print(p.text[:200])
```

戻り値の型は `r4_contracts.retrieval.RetrieveResult`。そのフィールドは、
`passages`、`sufficiency`（`status`、`basis`、`value`、`threshold`、`detail`）、
`searched`（スコープ内の候補行。`0` は検索対象がないことを意味する）、`space`
（埋め込みモデル）、および `lanes`（ステージごとのステータス。`lanes["profile"]` は
カットのサイズを決定したプロファイル名を示す）である。

オプションのキーワード引数。設定しなかったものは送信されず、サーバーの
デフォルトが適用される。

| 引数 | 意味 |
|----------|---------|
| `graphs`, `exclude_graphs` | 検索対象に限定する、または除外するグラフの ID または名前 |
| `k_max`, `pool`, `per_artifact` | パッセージ数の上限（1-12）、候補プール（10-200）、文書ごとのパッセージ数（1-4） |
| `lexical`, `rerank`, `merge` | ステージのスイッチ：`auto`、`on`、または `off` |
| `cutoff` | `adaptive`（デフォルト）または `fixed` |
| `threshold` | 浮動小数点数を指定すると、従来の絶対類似度カットに切り替わる |
| `profile` | `auto`、`small`、`medium`、または `large`：リーダーに対するサーバーのデフォルトのサイズを決定する |
| `reader_model` | パッセージを読むモデル。サーバーはこれに基づいてプロファイルを選択する |
| `trace` | `True` はステージトレースを要求する |
| `timeout` | 秒数（デフォルトは `R4_RAG_RETRIEVE_TIMEOUT`、10。`R4_TIMEOUT` を超えることはない） |

関連性、カット、十分性は UMRS が決定する。
`result.sufficiency.status` を読み、スコアによって `result.passages` を再カットしてはならない。
`r4.rag.passage_score(p)` は、表示すべき単一のスコアを返す。
この動詞を持たない古いサーバーには、`/gw/rag/query`
へのフォールバック呼び出しを1回行う（`lanes["fallback"]`、ステータスは `unknown`、何も通らなかった場合は `insufficient`）。
ナレッジバンドルがロードされている場合（`client.rag.load_bundle(path)`、または
`R4_KNOWLEDGE_BUNDLE=path`。後者は `r4 chat --knowledge` が設定する）、バンドルは
BM25 でオフライン検索される。カットはなく、ステータスは `unknown` となる。
`lanes["local_bundle"]["unapplied"]` には、
バンドル検索で適用できなかったオプションが列挙される。

### `client.rag.fetch_passage()`

ハンドル（`RetrievedPassage.source_id`）を指定して、
`GET /gw/rag/passages/{node_id}`を通じて1つのパッセージを取得する。アクセス規則は `retrieve()` と同じである。

```python
if result.passages:
    passage = client.rag.fetch_passage(
        result.passages[0].source_id,
        project_id="mylab",            # the project the handle was retrieved in
        window=1,                      # neighbouring chunks on each side, 0-2
        max_chars=4000,
    )
    print(passage["source_name"], passage["span"], passage["text"])
```

戻り値は `{source_id, artifact_id, source_name, text, span, window,
text_source}` である。参照権限のないパッセージでは `APIError`（HTTP 404）が発生する。

### 取得したコンテキストを使った回答（`chat_with_context()` の代替）

```python
from r4_contracts.context_pack import render_pack

question = "Explain the methodology"
result = client.rag.retrieve(question, project_id="mylab")
if result.passages and result.sufficiency.status != "insufficient":
    status = "sufficient" if result.sufficiency.status == "sufficient" else "partial"
    prompt, labels = render_pack(question, result.passages, status=status)
    print(client.chat(prompt).content)  # cites passages as [1], [2]; labels maps them to source_id
else:
    print("The project's documents do not answer this.")
```

`render_pack` は、プラットフォームの回答パスと R4 コンソールが使用するものと同じレンダラーである。
モジュールヘルパー `r4.rag.inject_context_into_messages(messages,
sources)` は存続している。これは、`RAGSource` オブジェクト（例：
`client.rag.query(...).sources`）をメッセージリストの system メッセージに追加する。

### `client.rag.query()`

プラットフォーム上で作成された回答とそのソースを、`POST /gw/rag/query` を通じて取得する。

```python
response = client.rag.query(
    "What are the key findings?",
    project_id="mylab",
    top_k=5,
    # threshold=0.7,  # optional legacy absolute cut; default None = the server decides
)
print(response.answer)
for src in response.sources:            # response.documents is a read-only alias
    print(f"{src.source_name}: {src.score:.3f} — {src.content[:100]}")
```

`RAGSource` は、`document_id`、`content`、`score`、`metadata`、
プロパティの `source_name` と `section`、および `to_dict()` を持つ。
`RAGQuery.threshold` では、`None`（デフォルト）はこのフィールドを送信しないことを意味する。

### `client.rag.list_documents()`

```python
docs = client.rag.list_documents(project_id="mylab")   # list of dicts from the server
for doc in docs:
    print(doc.get("document_id"), doc.get("filename"))
```

### `client.rag.delete_document()`

```python
result = client.rag.delete_document(doc_id, project_id="mylab")
print(result.artifact_id, result.counts)
```

ドキュメント ID が示すナレッジアーティファクトを解決し、
`client.knowledge.delete_artifact()` と同様に削除する。
`ArtifactDeleteResult` を返す。ID がプロジェクトのアーティファクトを示さない場合は `APIError`（404）が発生し、
何も削除されない。

### `client.knowledge.delete_artifact()`

```python
result = client.knowledge.delete_artifact("art-0123abcd", project_id="mylab")
print(result.counts)          # {"artifacts": 1, "nodes": …, "edges": …, "embeddings": …,
                              #  "ir": …, "findings": …, "events_detached": …}
for obj in result.objects:    # stored bytes: deleted | kept_shared | kept | failed | not_attempted
    print(obj["key"], obj["outcome"])
```

アーティファクトとそこから派生したすべてを対象とする、サーバー側の1つのトランザクション。
保存されたバイトもベストエフォートで後続処理される（失敗したものは `result.failed_objects` に列挙される。
行は削除されたままとなる）。未知の ID、他者の ID、すでに削除された ID では 404 となる。
これはユーザー用の動詞であり、エージェントコンテキストのクライアントは拒否される。

## モデル

### `client.list_models()`

```python
models = client.list_models()  # List[str]
for model_name in models:
    print(model_name)
```

### モデルスケール

*2026-10-10 追加。* R4 は、パッセージを読むモデルに合わせて検索のサイズを決定する。
そのモデルのサイズクラスは、ソース上で
`r4 model scale` と同じ方法を使って検出する
（[第13章](13-cli-reference.md#model-scale)）。

```python
from r4.model_scale import detect_model_scale

scale = detect_model_scale("llama3.2:3b", source="ollama")   # a registered source; never raises
print(scale.size_class, scale.profile, scale.basis)         # e.g. "small small ollama"
print(scale.params_b, scale.active_params_b, scale.context)
```

最初に決定的な根拠となったものが優先される。

1. ピン設定：`R4_MODEL_SCALE`、次に `r4 model scale set`。
2. ソースのプローブ：ollama の `/api/show`、プラットフォームモデルレジストリ、
   OpenAI 互換の `/v1/models`、またはホスト型ファミリー（bedrock と
   anthropic は large）。
3. 名前の規則。

いずれにも当てはまらない場合、クラスは `unknown` となり、不明なモデルは
`medium` プロファイルで読み取る。small は最大 4B パラメーター、large は 14B 超であり、
Mixture-of-Experts モデルでは sqrt(total × active) を使用する。プローブは 2 秒に制限される。
結果は `<config>/cache/model_scale.json` に 7 日間キャッシュされる。

## MCP

### `client.mcp.list_servers()`

```python
servers = client.mcp.list_servers()
```

### `client.mcp.list_tools()`

```python
tools = client.mcp.list_tools()
```

### `client.mcp.invoke()`

修飾されていないツール名と、その引数をキーワード引数として渡します。

```python
result = client.mcp.invoke("read_file", path="/data/results.json")
```

### `client.mcp.chat_with_tools()` — 古い／利用不可

現在のドキュメント対象の SDK パスでは、このヘルパーを使用しないでください。
その実装は `tools=` を `Client.chat()` に渡しますが、同メソッドはこのキーワードを受け付けません。
その後、返された `ChatResponse` を `choices` を持つ辞書として読みます。動作するツール呼び出しインターフェイスではありません。
既知のツールには `client.mcp.invoke()` を直接使用してください。ここでは回避策を提示しません。

## ジョブ

### `client.jobs.list()`

```python
jobs = client.jobs.list(project_id="mylab", status="running")
```

### `client.jobs.get()`

```python
if jobs:
    job_id = jobs[0].job_id
    job = client.jobs.get(job_id)
    print(f"Status: {job.status}, Type: {job.job_type}")
```

### `client.jobs.cancel()` / `client.jobs.retry()`

```python
if jobs:
    client.jobs.cancel(jobs[0].job_id)

failed_jobs = client.jobs.list(project_id="mylab", status="failed")
if failed_jobs:
    client.jobs.retry(failed_jobs[0].job_id)
```

## ワークフロー

### `client.workflows.list_workflows()`

```python
workflows = client.workflows.list_workflows()
```

その他のワークフロー動詞：`upload`、`describe`、`get_results`、`cancel`、
`wait_for_completion`、`approve_gate`、およびオフライン検証用の `lint_file`。

バージョン（ADR-113、2026-11-08）：各行は `version`（デフォルト）、
`versions`（登録されているすべてのバージョン）、および `source_sha256` を持つ。
`list_workflows(all_versions=True)` はバージョンごとに1行を返す。
ワークフローを指定するすべての動詞（`trigger`、`plan`、`describe`、`definition_package`、
`export`、`delete`、`save_run_definition`）は、`version=` または
`"name@1.2.0"` という省略記法を受け付ける。`r4.workflows.parse_workflow_ref("name@1.2.0")`
は `("name", "1.2.0")` を返す。`adopt(from_name, name, version)` と
`set_trigger_version(name, version | None)` は、移行とトリガーのピン設定を担う。
実行ステータスと結果は `workflow_version` と `source_sha256` を持つ。

### `client.workflows.export()`

```python
path = client.workflows.export("my-pipeline", "exports/", overwrite=False)
```

参照可能なワークフロー（自分のもの、`system`、または共有されたもの）を zip としてダウンロードし、
その `Path` を返す。デフォルトは `./NAME.zip`。パス `DIR/NAME.zip` は既存のディレクトリーに対するもので、
保存先の末尾に `/` を指定した場合も同様となる（指定先が存在しない場合は作成される）。ファイルは所定の位置にリネームされる前に `EXPORT.json` のチェックサムで検証される。
不一致の場合は `R4Error` が発生し、ファイルは残らない。
`r4.workflows.extract_export(path, dest_dir)` は展開する際に、指定されたディレクトリーの外に出るパスを拒否する。
そのディレクトリーは `dest_dir` である。コンテナーイメージは含まれない。

### `client.workflows.trigger()`

```python
# 2026-11-08: keywords corrected to the SDK's (`parameters=`, `project_id=`).
execution = client.workflows.trigger(
    "my-pipeline",
    version="1.2.0",          # optional; default: the highest registered
    parameters={"key": "value"},
    project_id="mylab",
)
```

### `client.workflows.status()`

```python
status = client.workflows.status(execution_id)
```

## データ

### `client.data.upload()` / `client.data.download()`

```python
client.data.upload("data.csv", project_id="mylab")
client.data.download("results/output.csv", local_path="./output.csv")

# Catalog metadata (not a raw bucket listing):
catalog_rows = client.data_catalog.list("mylab")

# Objects in a bucket you own:
from r4.files import FilesClient

objects = FilesClient(client.config).list_objects("my-bucket", prefix="")
```

`DataClient.list_files()` は廃止され、ルートエラーを発生させます。カタログメタデータには
`client.data_catalog.list()`、所有バケット内のオブジェクトには `r4.files.FilesClient.list_objects()` を
使用してください。上記の ZeroMQ による生の `client.data.upload()` は RAG 取り込みではありません。

## ビジョン

### `client.vision.submit()`（非同期タスクフロー）

```python
submitted = client.vision.submit(
    "cell.png",
    model="sam3",
    adapter="sam3",
)
task_id = submitted["task"]["task_id"]
status = client.vision.status(task_id, model="sam3")
result = client.vision.get(task_id, model="sam3")

# Low-level helper: upload a file for vision input
file_ref = client.vision.upload_file("cell.png")
```

## ヘルス

```python
health = client.health()
readiness = client.readiness()
```

## 環境変数

| 変数 | クライアントパラメーター | 目的 |
|----------|-----------------|---------|
| `R4_GATEWAY_URL` | `gateway_url` | ゲートウェイエンドポイント |
| `R4_API_KEY` | `api_key` | 認証トークン |
| `R4_PROJECT_ID` | `project_id` | デフォルトプロジェクト |
| `R4_MODEL` | `model` | デフォルトモデル |
| `R4_TIMEOUT` | `timeout` | リクエストタイムアウト |
| `R4_RAG_RETRIEVE_TIMEOUT` | `rag.retrieve(timeout=...)` | 検索およびパッセージ取得のタイムアウト。デフォルト 10 秒（2026-10-10 追加） |
| `R4_KNOWLEDGE_BUNDLE` | `rag.load_bundle(path)` | オフライン検索で `client.rag` が使用するバンドル（2026-10-10 追加） |

検索ルーター、プロファイル、引用チェックの変数（`R4_RAG_*`、
`R4_MODEL_SCALE`）は、
[付録 B](appendix-b-env-vars.md#r4-retrieval)に列挙されている。

## コード例

実行可能なスクリプトについては、[examples ディレクトリー](../r4/examples/README.md)を参照。

- [simple_chat.py](../r4/examples/simple_chat.py) — 基本的なチャット
- [streaming_chat.py](../r4/examples/streaming_chat.py) — ストリーミング応答
- [multi_turn_conversation.py](../r4/examples/multi_turn_conversation.py) — マルチターン対話
- [rag_workflow.py](../r4/examples/rag_workflow.py) — RAG パイプライン
- [mcp_tools.py](../r4/examples/mcp_tools.py) — MCP ツールの使用
- [batch_processing.py](../r4/examples/batch_processing.py) — バッチ操作
- [error_handling.py](../r4/examples/error_handling.py) — エラー処理パターン
