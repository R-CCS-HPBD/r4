<!-- r4-source-sha256: 0717ae809c3613749b2d42358fa9ed9440f4820f813095ae777fdd10574f2940 -->

# 7. RAG（検索拡張生成）

UMRS ナレッジサービスでは、ドキュメントのアップロード、埋め込みの構築、および LLM による回答拡張を組み合わせたセマンティック検索でデータを照会できます。

## クイックスタート

```bash
# Upload a document
r4 rag upload paper.pdf --project mylab

# Query with semantic search
r4 rag query "What are the key findings?" --project mylab

# List uploaded documents
r4 rag docs list --project mylab
```

## ドキュメントのアップロード

```bash
# Upload a single file (one file per call)
r4 rag upload paper.pdf --project mylab

# Upload every supported file in a directory
r4 rag bulk-upload ./research-papers/ --project mylab

# Corpus statistics
r4 rag stats --project mylab
```

サポートされているファイル形式には、PDF、TXT、Markdown、HTML、CSV、JSON、その他のテキスト形式が含まれます。
同じコーパス操作は、次のコマンド体系でも実行できます: `r4 knowledge upload|bulk-upload|docs|stats`

## コーパスの共有（2026-10-03）

デフォルトでは、そのコーパスを読み取れるのは自分のプロジェクトだけです（これとは別に、プラットフォームの `system`
コーパスは全員が読み取れます）。プロジェクトのメンバーは、指定したユーザー、サークル、
プロジェクト、または全員に読み取りアクセスを開放できます。各種類のエントリーを複数指定でき、
呼び出し元が所属するすべてのサークルのメンバーシップが考慮されます。

```bash
r4 rag corpus-access mylab --set circle:proj-a/lab --set user:bob   # share reads
r4 rag corpus-access mylab                                     # show the list
r4 rag corpus-access mylab --private                           # project only again
```

このリストは**読み取り**（`query`、`docs`、`stats`、検索）を制御します。取り込みと
削除は、引き続き所有プロジェクトだけが実行できます。`system` エントリーは管理者だけが付与できます。
同僚は `--project mylab` を指定して、共有されたコーパスを読み取ります
（[27. ナレッジ管理](27-knowledge-management.md)を参照）。

## 照会

```bash
# Basic query
r4 rag query "What causes MPI_Init failures?" --project mylab

# Control result count
r4 rag query "UCX shmget error" --project mylab --top-k 10

# Force the legacy absolute cut (omitted by default since 2026-10-10: the server's adaptive cut decides)
r4 rag query "quantum computing" --project mylab --threshold 0.7

# Query without source citations
r4 rag query "summarize findings" --project mylab --no-sources
```

## ドキュメント管理

```bash
# List all documents
r4 rag docs list --project mylab

# Delete a specific document
r4 rag docs delete <doc-id> --project mylab --yes
```

## チャンク分割と埋め込み

チャンク分割と埋め込みはプロジェクトごとの定義ではなく、サイト設定です。UMRS は
チャンク分割に `UMRS_RAG_CHUNK_MAX_TOKENS` を使用し、
`UMRS_RAG_EMBEDDING_MODEL` を使用して埋め込みます。変更が必要な場合はサイト運用者に依頼してください。
サイトで提供されているコンポーネントは、次のコマンドで一覧表示できます。

```bash
r4 rag retriever components chunkers
r4 rag retriever components embedders
r4 rag retriever components rerankers
```

> **2026-10-18 に廃止:** `r4 rag ingest list|show|create|update|delete`。
> 保存された取り込みパイプラインはサーバーメモリー内にのみ存在し、再起動のたびに消失し、
> 取り込みや検索から読み取られることもありませんでした。現在、このコマンドはこの
> 説明への案内を表示するだけで、何も送信しません。

### チャンカーのオプション

| チャンカー | 説明 |
|---------|-------------|
| `token` | トークン数が固定のチャンク |
| `sentence` | SpaCy の文境界に基づくチャンク |

### 埋め込みモデル

| モデル | 説明 |
|-------|-------------|
| `intfloat/e5-base-v2` | パッケージ化され、事前にステージ済みのデフォルト（768 次元） |
| カスタムモデルのパス | サイトが選択した、事前にステージ済みの別のモデル |
| `sentence-transformers/all-MiniLM-L6-v2` | 明示的にステージされたナレッジモデルまたはユーザー設定モデルのいずれも解決できない場合の、組み込みの最終フォールバック |

したがって、通常の現在のデフォルトはパッケージ化された E5 モデルであり、
MiniLM L6 v2 が推奨される埋め込みモデルではありません。

## リトリーバーコンポーネント

> *2026-10-18 更新:* リトリーバープロファイルの CRUD は廃止され、そのルートも削除されました。
> プロファイルはサーバーメモリー内に保持され、再起動のたびに失われ、
> 取り込み時や検索時に読み取られることもありませんでした（2026-08-22 以降は 410 を返し、削除コマンドは
> `r4 rag retriever list|show|create|update|delete`。強化 H-10.1 の
> rag-profiles フェーズで削除されました）。検索の調整はサイト設定
> （`UMRS_RAG_CHUNK_MAX_TOKENS`、`UMRS_RAG_EMBEDDING_MODEL`）で行います。コンポーネント
> カタログは残っています。

```bash
# List available retriever components
r4 rag retriever components chunkers
r4 rag retriever components embedders
r4 rag retriever components rerankers
```

### 検索方式

| 方式 | 説明 |
|--------|-------------|
| `vector` | pgvector によるコサイン類似度 |
| `hybrid` | BM25 とベクトル検索を Reciprocal Rank Fusion（RRF）で組み合わせる方式 |

### リランカーのオプション

| リランカー | 説明 |
|----------|-------------|
| `none` | リランキングなし |
| `cross-encoder` | Cross-encoder/ms-marco-MiniLM-L-6-v2 |

## Python SDK

*2026-10-10 更新:* `chat_with_context()` と `inject_context()`
は削除されました。`retrieve()` と `fetch_passage()` が新たに追加され、`query()` は
類似度しきい値を渡さない限り送信しなくなりました。

```python
from r4 import Client

client = Client()

# Upload
client.rag.upload("paper.pdf", project_id="mylab")

# Passages, best first, with UMRS's sufficiency verdict (no model call)
result = client.rag.retrieve("What are the key findings?", project_id="mylab")
print(result.sufficiency.status)   # sufficient | partial | insufficient | unknown
for p in result.passages:
    print(f"[{p.rank}] {p.source_name} › {p.section}: {p.text[:100]}")

# More text around one passage (window = neighbouring chunks on each side, 0-2)
if result.passages:
    more = client.rag.fetch_passage(result.passages[0].source_id, project_id="mylab", window=1)
    print(more["text"])

# An answer composed on the platform, with its sources
response = client.rag.query("What are the key findings?", project_id="mylab", top_k=5)
print(response.answer)
for src in response.sources:
    print(f"{src.source_name}: {src.content[:100]}")

# List documents (dicts from the server)
for doc in client.rag.list_documents(project_id="mylab"):
    print(doc.get("document_id"), doc.get("filename"))

# Delete document: the knowledge artifact it names, with everything derived
# 404 when the id names no artifact of the project
result = client.rag.delete_document(doc_id, project_id="mylab")
print(result.counts)   # rows deleted per kind; result.objects: stored bytes
```

UMRS が、どのパッセージが関連しているか、およびそれらが質問に回答できるかを判定します
（`sufficient`、`partial`、`insufficient`。オフラインバンドルや古いサーバーでは `unknown` が返されます）。
スコアでパッセージを再度絞り込まないでください。パラメーターと、
独自モデルで回答する方法については、
[第 14 章](14-sdk-reference.md#rag)を参照してください。

コンソールでは、エージェントの `search_docs` ツールも同じ動詞を使用します。モデルの最初のラウンドの前に R4 に
検索を実行させ、回答内の引用を確認するには、
設定に使う `R4_RAG_*` 変数について、
[付録 B](appendix-b-env-vars.md#r4-retrieval)を参照してください。

## RAG の内部動作

1. **アップロード:** UMRS は S3 経由でオブジェクトを保存します。現在のフロントでは SeaweedFS を使用し、MinIO サポートアダプターも引き続き利用できます。
2. **チャンク分割:** ドキュメントはチャンクに分割されます（トークンまたは文ベース）。
3. **埋め込み:** 設定された埋め込みモデルを使用してチャンクを埋め込みます。
4. **保存:** 埋め込みは pgvector を使用して PostgreSQL に保存されます。
5. **照会:** ユーザーのクエリーを埋め込み、保存済みチャンクと比較します。
6. **検索:** 関連性の高い上位 k 件のチャンクを取得します（ベクトル検索またはハイブリッド検索）。
7. **リランキング:** 必要に応じてクロスエンコーダーでリランキングし、精度を高めます。
8. **回答:** 取得したコンテキストを LLM に渡し、コンテキストに基づく回答を生成します。

> **注:** RAG のインデックス作成と埋め込みの経路は、UMRS のナレッジアダプターが所有します。
> mini-RiVault はモデルサンドボックスであり、これらすべての処理の実行境界ではありません。
> テキストレーンでは、埋め込みの計算はデフォルトで UMRS プロセス内で実行されます。サイトが
> オプトインした場合は、`embedding-job` サンドボックス内で実行されます。retrieve 動詞の
> ランキングは、以下で説明するように UMRS 検索コア内で実行されます。

*2026-10-10 更新:* retrieve 動詞（`GET /gw/rag/retrieve`、
これは `client.rag.retrieve()` とコンソールの `search_docs` が使用）は、スコアリングを行う
UMRS 検索コア内の単一のパス
（`umrs/src/umrs/knowledge/retrieval/pipeline.py`）です。まず UMRS ナレッジサービスに
クエリーの埋め込みを要求します。次に、密検索と字句検索を実行し、各レーンの結果を融合し、
必要に応じてリランキングを行い、十分性の判定を伴う適応的カットを適用します。チャットモデルは
呼び出されません。パッセージ数とプールのサイズは、パッセージを読み取る
モデルに合わせて決定されます。`threshold` を渡すとレガシーパスが維持され、
その絶対類似度を超える密検索の上位 `k` 件が返されます。

## 次のステップ

- [第 8 章 — MCP ツール](08-mcp.md)
- [第 9 章 — ワークフローとジョブ](09-workflows-jobs.md)
