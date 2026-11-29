<!-- r4-source-sha256: c72b8b93142209e7fffccb67a231b39f6e9166e3e95b917bbb319ca3754b6ce4 -->

# 28. ナレッジとカタログ — プレーン、可視性、動作モード

> **WP-22（2026-09-13）** 時点のナレッジとカタログの利用体験を深掘りする章です。
> 背景を最もよく理解できる読み順:
> [27. ナレッジ管理](27-knowledge-management.md)、
> [7. RAG](07-rag.md)、
> [6. エンドポイント](06-endpoints.md)。
> 基盤: 正準グラフ、RAG の統合枠組み、アセット許可、型付き契約としてのオントロジー、
> **可視性の階層化 + セッション履歴ビルド**。

R4 のナレッジアセットは複数のデータプレーンにまたがります。本章では、通常のユーザーが
参照できるすべてのプレーン、それを誰が参照できるか、書き込みがどのようにゲートを
通過するか、そしてその時点で r4 クライアントと UMRS コントロールプレーンがどの
動作モードにあるかを説明します。

---

## 1. プレーン（ナレッジを保持するものが実際に存在する場所）

| # | プレーン | 物理的な配置 | 保持するもの | 読み取りゲート |
|---|-------|-------|------|-----|
| 1 | プロジェクトグラフ + コーパス | PostgreSQL `knowledge_nodes` / `knowledge_edges`（umrs_db） | ナレッジグラフごとの、取り込み済みドキュメント、知見、注釈ノード／エッジ | プロジェクトオーナー + system 階層 |
| 2 | カタログ | PostgreSQL `catalog_objects`（migration 0054。`visibility` 列は 0093、2026-09-13 から） | S3 オブジェクトに関するメタデータ行（状態、モダリティー、スコープ ACL） | プロジェクトオーナー + system 階層 |
| 2b | 衛星カタログプレーン | PostgreSQL `sat_knowledge_objects`（`visual_visibility` は 0092 から） | グラフプレーン用にミラーされた衛星側のナレッジオブジェクト | プロジェクトオーナー + system 階層 |
| 3 | 中央コーパスレーン | K3 ファサードから照会される、同じ `knowledge_nodes` | 永続的な ingest によって構築されたコーパスサブグラフ | ファミリールール（後述） |
| 4 | 埋め込みレーン | pgvector `knowledge_node_embeddings` + セマンティックインデックスモデル | セマンティックレーン用のノードごとのベクトル | 所有プレーンと同じ |
| 5 | アーティファクトのバイト列 | S3/MinIO `umrs-files` バケット（`staged/`、`work/`） | 原本。署名付き URL でアクセス | プロジェクトスコープの URL のみ |
| 6 | エンドポイントコーパス | 各 mini-RiVault の `rag_service` の背後にあるベクトル | エンドポイントスコープのインデックス、プロジェクト／ユーザーの存続期間 | エンドポイントごと。**dual-corpus dwell の有効期間中は読み取り専用** |
| 7 | レジストリー: グラフ | `knowledge_graphs`（migration 0069。`access` は 0116 から） | グラフ ID、名前、オーナー／プロジェクト、種類／状態、オントロジーバインド、アクセスリスト | スコープ + アクセスリスト |
| 8 | レジストリー: オントロジー | `knowledge_ontologies`（migration 0091） | 廃止 tombstone を伴う、バージョン管理された語彙契約 | 選択された任意のグラフのバインダー |
| 9 | レジストリー: 許可 | `asset_grants`（migration 0083） | アセットごと・被付与者ごとの、バージョン固定の読み取り許可 | デフォルト拒否、tombstone 管理 |
| 10 | セッション | `~/.config/r4/companion/sessions.db`（SQLite。`R4_COMPANION_DB` で上書き） | チャット履歴、メッセージ、`/acquisition` モード、 venue | 所有ユーザーのマシンのみ |

**GPU ノード上には何も存在しません。** vLLM + LiteLLM はモデルの重みを保持して
リクエストを処理します。すべてのナレッジ行、グラフエッジ、カタログ行、バンドルは
UMRS（PostgreSQL）と S3 に存在します。推論は読み取りプレーンを消費しますが、
それらを所有することはありません。

---

## 2. 可視性ファミリー（権威ある定義）

カタログ相当のすべての行には **`visibility` 列**があります。`knowledge_nodes` と
`sat_knowledge_objects` では migration 0092、`catalog_objects` では migration 0093
（2026-09-13）で導入されました。

| 階層 | 意味 | 例 |
|-------------|---------|-----------------|
| `project` | 1 つのプロジェクトが所有 | ingest／upload がデフォルトで生成するすべてのもの |
| `system` | プラットフォーム全体としてマーク | 運用者が承認したプラットフォームハンドブック、キュレーション済みノート |
| `ambient` | すべての場所で読み取りゲートの対象 | シード済みデモコーパス、廃止されたプロジェクトの行 |

すべての読み取りレーンが適用する**ファミリールール**は次のとおりです。

```
visible  := (row.project_id == caller_project AND visibility in ('project','system'))
         OR (visibility == 'system')
excluded := visibility == 'ambient'  (always)
```

**現在ゲートされているレーン（2026-09-13）:** rag レーン、ナレッジグラフレーン、
埋め込み（セマンティック）レーン、カタログ検索です。いずれも
`umrs.knowledge.access_scope` の 1 つの階層述語を通ります。**まだゲートされていないもの:**
グラフトラバーサル（`walk`／クロージャー読み取り）とバンドルエクスポートです。
参照可能な行から開始したトラバーサルまたはエクスポートでも、ファミリールールでは
隠れるはずの行に到達する可能性があります。これは保証ではなく、未解決項目として扱ってください。
`DEFAULT 'project'` なので、マイグレーション時に既存ユーザーのコンテンツのセマンティクスは
変わりません。

**階層を超えた共有（2026-10-03）:** 共有可能なすべてのファミリー（ナレッジグラフ、
Scientific Catalog、RAG コーパス、ワークフロー、個人バケット、エンドポイント）には、
行レベルのアクセスリストが 1 つあります
（`user:<id> | project:<id> | circle:<project>/<id> | system`。各種類のエントリーを複数指定可能。
呼び出し元のすべてのグループメンバーシップが考慮され、`system` は管理者が付与）。
上記の階層は引き続きデフォルトであり、アクセスリストの*ない*行は従来とまったく同じように
動作します。リストは*利用*（読み取りと実行）を制御し、ライフサイクルへの書き込みは
オーナー／所有プロジェクトに残ります。ファミリーごとの管理には
`r4 knowledge graph-access`、`r4 catalog access`、`r4 rag corpus-access`、
`r4 workflow access`、`r4 bucket access` を使用します（§13）。
また、**ambient 行が削除されることは決してありません**。読み取り時に除外されるだけで、
再マークされない限り、マーク解除によって可逆的に戻せます。

非目標: ambient の非表示化は中央（CENTRAL）プレーンだけに作用します。エンドポイント
コーパスはそのオーナーの venue であり（エンドポイントとともに消滅するか、残るかのいずれかで）、
ambient になることは決してありません。

### ambient／system のマーク（運用者）

```bash
# audit what's out there
python umrs/tools/mark_ambient_corpus.py --dsn postgresql://... --audit

# hide a seeded corpus
python umrs/tools/mark_ambient_corpus.py --dsn postgresql://... \
    --mark-ambient seed-demo-corpus

# make a corpus visible to everyone (platform knowledge)
python umrs/tools/mark_ambient_corpus.py --dsn postgresql://... \
    --mark-system platform-handbook

# undo: return a corpus to the project tier (2026-09-13)
python umrs/tools/mark_ambient_corpus.py --dsn postgresql://... \
    --mark-project seed-demo-corpus
```

**明示的なプロジェクトリスト**なしに何かがマークされることはありません。マークはグラフ、
衛星、カタログの各プレーンを対象とします（カタログプレーンは 2026-09-13 から）。

### インポートされたナレッジも 1 つのファミリーとして扱う

バンドルインポートで具体化された行は、呼び出し元のプロジェクトに階層 `project` で取り込まれ、
**加えて**インポートの来歴が付きます。これらはファミリールールに従って可視になり、かつ、
レジストリー行でインポートリンクを証明できます（companion の `knowledge_bundle.py`／
CLI `r4 knowledge import`）。ファミリールールを超えた共有は**アクセスリスト**で行います
（上記の 2026-10-03 の更新）。行の `access` には `user:/project:/circle:/ system` の
読み取り者を指定し、各種類のエントリーを複数指定でき、サークルは有効なメンバーシップで
解決されます。アセット**許可**は、**モデル**レジストリーにおける、tombstone 管理され、
バージョン固定の読み取り共有メカニズムのままです。操作面では、許可に由来するモデル行に
`[shared]` チップが表示されます。グラフ／ワークフロー／エンドポイントに対して作成可能な
許可行は、読み取りを許可したことのない互換性のための名残であり、読み取りを許可するのは
アクセスリストです。

---

## 3. 接続性（同じ読み取り処理が実行される場所）

4 つの操作面はすべて、§2 で示したゲート付きレーン（rag、グラフ、埋め込み、
カタログ検索）を通じて読み取ります。

| 操作面 | アクセス | 典型的な操作 |
|---------|--------|-----------------|
| **CLI（`r4`）** | プロジェクト + system + オーナーのインポート | `r4 knowledge query`/`search`、`graphs`、`upload`、`export`/`import`、`ingest`、`stats` |
| **チャット（companion）** | 同じプレーンにセッションを追加 | `knowledge_build_from_context` を含むナレッジツール。すべての呼び出しが `/acquisition` モードでゲートされる |
| **TUI** | 同じプレーン | `/knowledge`、`/acquisition`、グラフ選択用のスラッシュヒント |
| **Web コンソール** | 同じプレーン | Models ビュー（許可バッジ）、Graph ビュー |
| **API** | 同じプレーン | `/umrs/knowledge/*`、`/umrs/knowledge/graphs`、`/umrs/catalog/stats` |

**セッション／チャット履歴はローカルに保持されます。** 保存先はコーパスではなく、
ユーザーのマシン上の SQLite です。ナレッジフローがその一部を具体化するまで、
コンテキストがサーバー側で読み取られることは決してありません（§4.3 を参照）。

---

## 4. 書き込みフロー（行が生成される仕組み）

すべての書き込みは、順番に 2 つのゲートを通過します。

1. **取り込み書き込みゲート**（`/acquisition open|off|extend <graph>`）
   — セッションスコープ。`disabled` では拒否し、`extend` モードではピン留めされた
   グラフに限定し、`open` では任意の場所への書き込みを許可します。
2. **承認／提案チェーン** — 承認は永続的です（Postgres の companion インボックス）。
   重要な各書き込みは検査され、個別に承認されます。

### 4.1 ライブフィード（「有効化してからチャット」）

1. セッション開始時に `/acquisition open` を実行します（または選択したグラフを extend）。
2. 通常どおりチャットします。指定されたファイル／URL／検索語に対して
   ``r4 knowledge_ingest`` が実行され、それぞれが UMRS 上で永続的な
   `KNOWLEDGE_INGEST` ジョブをキューに入れます（Slurm/K8s/compose）。
3. ジョブはナレッジを抽出し、`knowledge_nodes/edges`、埋め込み、カタログ行を書き込みます。
   これらの階層は `project` で、現在のプロジェクトに所有されます。物理的な流れは、
   S3 へのバイトステージング → 抽出ジョブ → PG 行です。

失敗の可視性は明確で、型付けされ、名前が付きます（`job list`、`/health`、
companion ツールの結果）。サイレントなゼロにはなりません。

### 4.2 ループフロー（「研究を反復する」）

`research_loop_start` は永続的な研究ループを起動し、来歴（artifact → hypothesis）を伴う
検証済み FINDING ノードを追加します。同じ方法でゲートされ、findings はセッション
メッセージではなく、具体化されたナレッジ行です。

### 4.3 履歴ビルド（「今は対話し、後でビルドする」）

新しい操作: **`knowledge_build_from_context`**（companion 上のツール。
`/acquisition` でクリアされる ship-like なものではありません）。これは、ユーザーが
先にビルドせずにチャットした場合に使用します。

1. companion エージェントは、ユーザーが選択したターンの**逐語的な**抜粋を
   `session-history` JSONL ペイロードにまとめます（`lane: session-history`。
   `built_by: agent` は 2026-10-24 からで、以前は `user-initiated`）。
2. ペイロードは、同じく取り込みゲートのある中央アップロード
   （`/knowledge/upload`）に入り、通常どおり書き込みゲートが適用されます。
   `disabled`／`pinned` の不一致は明確に拒否されます。*2026-10-24（ナレッジ K1
   パート B のレビュー）:* このアップロードはエージェントによる書き込みとしてマークされます。
   モデルが抜粋を入力するため、承認済みの提案（`proposal_id`）が必要で、proposed として
   取り込まれます。マークがない場合、ユーザーのものとして established になっていましたが、
   K-1 はこれを禁じています。セッションストアから読み取られた逐語的な保存は、ユーザーの
   `/save` です（マニュアル 27）。
3. 意味: 語句について合成されるものは何もありません。ユーザーが選択した部分が永続的な
   プロジェクトナレッジになり、完全な来歴によってセッションに結び付けられます。

ピンによって強制されるパッケージの不変条件: 空のコンテンツ／プロジェクトなし／
ピンの不一致／4 MiB を超える部分／アップロードエラーは、いずれも明確に中止されます。

### 4.4 すべての場所での一貫性

同じゲートチェーンが `r4 knowledge upload/import/ingest`、companion ツール、
`/umrs/knowledge/upload` ルートを支えています。プライベートな経路はありません。

---

## 5. 動作モード（r4 クライアントと UMRS サーバー）

### 5.1 r4 クライアントモード

| モード | セレクター | 影響 |
|------|----------|--------|
| API キー | `r4 auth login --api-key` | ローカルプロファイル。呼び出しごとのヘッダー |
| Gateway（strict） | ログイン後のデフォルト | Gateway が検証した ID ヘッダー。UMRS はデフォルトで strict |
| トランスポート選択 | `R4_TRANSPORT_MODE=gateway \| direct \| auto`（デフォルト `auto`。`r4/src/r4/config.py`） | `gateway` = Gateway HTTP のみ。`direct` = UMRS と直接通信（admin／harness 経路）。`auto` = Gateway を優先し、フォールバック。`r4 health --direct-umrs` は診断フラグであり、モード値ではありません |
| デモ | `VITE_R4_WEB_DEMO=1` | モックビューが表示される（デフォルトでは決して有効にならない） |

### 5.2 取り込み（セッションごと。ナレッジ作業）

| モード | 値 | 動作 |
|------|-------|----------|
| **open** | `/acquisition open` | 書き込みを許可し、呼び出しごとに承認 |
| **disabled** | `/acquisition off` | すべての書き込みを明確に拒否 |
| **pinned（extend）** | `/acquisition extend <graph(,g2)>` | ピン留めされたグラフのみを拡張。名前／ID によるピン留めを相互解決 |

### 5.3 UMRS サーバーモード

| モード | トリガー | ナレッジへの影響 |
|------|---------|---------------------|
| Strict auth + HMAC | デフォルト | Gateway が検証した呼び出し元のみ。それ以外の ID には 401 |
| MVP（開発のみ） | `UMRS_AUTH_MODE=mvp` | 開発環境でのみ、未検証のレガシーヘッダーを使用 |
| Dual-corpus dwell | 現在 | 書き込みは中央へルーティング。エンドポイントコーパスは読み取り専用で保持 |
| オフライン推論 | デフォルト、`HTTP_PROXY=""`、`TRANSFORMERS_OFFLINE=1` | 推論時に外部から暗黙にダウンロードしない |
| Egress | ジョブ側の EgressGuard プロファイル | プロファイルが有効化された場合のみ、EgressGuard 経由で出力。`R4_TRANSPORT_MODE` とは無関係 |
| ナレッジレーン | フラグ不要 | ファミリールールに従って rag／グラフ／埋め込み／カタログ検索を提供。トラバーサル + エクスポートはまだゲートされていません |
| ワーカー venue | `RIVAULT_ORCHESTRATOR` 経由の Slurm/K8s/Compose | ジョブは引き続き同じ PG + S3 に書き込み、venue は計算場所だけを変更 |

### 5.4 レーンの正直な報告に関する規約

読み取りレーンの各ヒットは、venue（`corpus_venue`、`lane`、`corpus_*`）と、
ファサード応答の `wired_backends`／`unavailable_backends` を示します。
空であることは許容されますが、捏造は許容されません。

---

## 6. 型付き契約としてのオントロジー

グラフ行は**オントロジー**にもバインドされます（バージョン管理され、レジストリーは
migration 0091 から）。読み取りと書き込みは、それに応じて発展します。

| 機能 | 動作 |
|------------|----------|
| 書き込み検証 | コンパイラーは書き込み前に、語彙の外にあるペイロードを拒否 |
| 抽出の拡張 | `extraction_fields` は宣言されたフィールドを追加のリレーションにマッピング（追加のみ） |
| クロージャー推論 | `walk()` は、循環安全で深さに上限のあるセマンティクスで推移的依存関係を返す。推移的と宣言されていないリレーション、collapse された sat 名、未知のものでは CLOSED に失敗 |
| サブタイプ束 | `subtype_of` の組が型階層を宣言。親タイプのクエリは推移的に子孫へ展開（暗黙に拡張されることは決してない） |
| 応答の可視性 | クエリ + グラフ詳細ペイロードには解決済みオントロジーを含める（`ontology_error` は未知の参照を示し、曖昧にしない） |
| トラバーサルの型フィルタリング | カスタムオントロジーはその `entity_types` で行をフィルタリング。デフォルトオントロジーは no-op のまま |

読み取り時のクロージャーと書き込み時の検証は、既存レーンへの追加です。
グラフがカスタム語彙にバインドされない限り、何も変更されません。

---

## 7. 失敗のセマンティクス（すべてのユーザーが想定すべきこと）

すべての拒否には型と名前があります。

| コードファミリー | 意味 |
|---------|-------|
| `knowledge_acquisition_blocked` | その時点で書き込みゲートが off、または不一致 |
| `project_missing` | 現在のプロジェクトがなく、操作がそれを推測できない |
| `ontology_error` | グラフが未知／未登録のオントロジーにバインドされている |
| `wired/unavailable_backends` | バックエンドプレーンが停止。レーンごとに理由を明示 |
| `*_blocked / *_failed` | その他すべて。サイレントな空／ゼロにはならない |

メトリクスには、カーディナリティー上安全なラベル（`lane`、`venue`、`kind`、
`graph kind/status`、`model`、`site`）だけが付きます。

---

## 8. 相互参照

- [可視性の階層化 + セッション履歴ビルド（設計ノート）](../../docs/adr/050-visibility-and-session-history-build.md)
- [型付き契約としてのオントロジー（設計ノート）](../../docs/adr/049-ontology-typed-contract.md)
- [アセット許可とスコープ階層（設計ノート）](../../docs/adr/041-asset-grants-scope-grammar.md)
- [統合ナレッジスパイン（設計ノート）](../../docs/adr/027-unified-knowledge-spine.md)
- [正準グラフ／sat マイグレーション（設計ノート）](../../docs/adr/026-sat-kg-disposition.md)
- [27. ナレッジ管理](27-knowledge-management.md)、
  [7. RAG](07-rag.md)、
  [4. チャットと Companion](04-chat.md)、
  [21. UMRS 運用](21-umrs-operations.md)。
