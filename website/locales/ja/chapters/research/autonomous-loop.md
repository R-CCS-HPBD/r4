<!-- r4-source-sha256: 214c3b5c68953d52b804ade21d7c7b3058e6d0eadb80542c286e27b249813644 -->

# 26. 自律的研究 — プロジェクト → ナレッジ → ループ

> **対象読者:** エンドユーザー（研究者）
> **目標:** プロジェクトを作成して初期ナレッジを投入し、自律的研究ループを開始して、
> Research Workspace でその動作を確認します。

このチュートリアルでは、空のプロジェクトから自律的研究ループの実行までの全行程を説明します。
永続的なナレッジチェーンの以下の処理を扱います。
- アップロードしたバイト列を取り込み、アーティファクトを登録します。
- ドキュメントを理解し、グラフ／ベクトルナレッジを構築します。
- 結果として得られたエビデンスを埋め込み、検証します。
- 提案されたコンパイル済みスキルをレビューします（継続学習）。

> **2026-09-24 にコードに照らして更新**（スキルレビュー、並列トラック、
> ask ポリシーのステージ）。**2026-11-20 にライフサイクルを修正:** `project import`
> が永続的な ingest → understand → embed → verify チェーンを担います。パブリケーション
> 用ヘルパーには、本番ループからの呼び出し元がありません。

ここでは `r4 project` コマンドファミリーを使用し、Research Workspace TUI で
進行状況をライブ監視する方法も示します。

エンジニアリング側の検証マトリクスとデモとワークフローの対応については、
[../autonomous-science/FUNCTIONAL_VALIDATION_AND_DEMOS.md](../autonomous-science/FUNCTIONAL_VALIDATION_AND_DEMOS.md)を参照してください。

---

## メンタルモデル

R4 は、皆さんの資料（論文、コード、ノートブック、データ）の集まりをナレッジ
グラフに変換し、行動するのに十分な理解があるかを確認して、研究計画を提案します。
皆さんが承認すると、自律ループが仮説を生成し、
実験を設計・実行して結果を分析し、自身の
ナレッジを更新します。

```mermaid
flowchart LR
    A[create project] --> B[ingest<br/>initial knowledge]
    B --> C[understand<br/>build knowledge graph]
    C --> D[verify<br/>sanity-check evidence]
    D --> E[readiness<br/>gap report]
    E --> F[plan<br/>hypotheses + experiments]
    F --> G{approve?}
    G -- yes --> H[run<br/>autonomous loop]
    H --> I[findings update<br/>knowledge, repeat]
    I --> H
```

各ステージは 1 つのコマンドに対応します。

| ステージ | コマンド | 処理内容 |
|-------|---------|--------------|
| 作成 | `r4 project create` + `r4 project register` + `r4 project switch` | ローカルレコードと永続的レコードを作成し、プロジェクトを明示的に選択する |
| 投入と理解 | `r4 project import` | 論文／コード／ノートブック／データに対して永続的な ingest → understand → embed → verify を実行する |
| 検査 | `r4 knowledge ls` | UMRS 上に取り込まれたナレッジを検査する |
| 検証 | `r4 project verify` | エビデンスと信頼度を示して質問に回答する |
| 準備状況 | `r4 project readiness` | ナレッジのギャップと、実行可／不可の推奨を報告する |
| 計画 | `r4 project plan` | グラフに基づく研究計画を生成する |
| スキル | `r4 skill pending` / `approve` / `reject` | 理解処理が提案したスキルをレビューする（テスト合格時にマージ） |
| 実行 | `r4 project loop start --approve [--workflow NAME]` | サーバーでホストされる自律的研究ループ（永続的な UMRS ジョブ）を開始する |

> **単一の基幹系（2026-09-07、WP-07）:** 研究実行は UMRS ループです。以前の
> ローカル `r4 project run`（RC1。`--simulate` のプレースホルダー知見を伴うもの）は
> 廃止されました。ループは各実験を**登録済み UMRS ワークフロー**として実行します。
> ワークフローは `--workflow NAME` で指定します（名前は `r4 workflow list` で確認）。登録が
> 1 つだけの場合は省略でき、UMRS が自動的に選択して、その選択をループに
> 記録します。未登録または複数登録の場合、開始処理はフェイルクローズし、
> 最初のイテレーションで異常終了する代わりに候補名を示します。ループは準備状況の承認後にのみ開始します
> （`--approve`、または事前の
> 承認に使った `r4 project readiness --approve`）。`--mode ask` では、
> ワークフローを起動するたびに待機します。`r4 project loop approvals` /
> `r4 project loop decide` で応答してください。import の永続的チェーン、検証、準備状況の確認、計画は
> 実データでエンドツーエンドに動作します。`plan` は登録済みワークフローを一覧表示するため、
> 内部識別子を知る必要はありません。

---

## 前提条件

- 前提として `r4` CLI がインストールされ、認証済みであること（`r4 auth login`）。
  [3. 認証](03-authentication.md)を参照してください。
- 推論／分析に使用できるモデルエンドポイントが少なくとも 1 つ到達可能であること。
  [6. エンドポイント](06-endpoints.md)を参照してください。`r4 model list` で確認できます。
- 元資料がディスク上にあること（PDF、ソースコード、ノートブック、
  CSV／実験データ、README などのディレクトリー）。
- 図の多い PDF やスキャン PDF では、デプロイメントのドキュメントモデル
  サポートを `r4 doctor` で確認してください。クライアント側に OCR をインストールする必要はありません。

---

## ステップ 1 — プロジェクトの作成

```bash
r4 project create demo --name "Demo Project"
# To set a default model at creation instead, add --model rivault-gpt-oss-static
# Register the durable UMRS record, then explicitly select it:
r4 project register demo
r4 project switch demo
r4 project current
```

- `project_id`（`demo`）は、以降のすべてのコマンドで使用する安定した識別子です。
- `--model` はプロジェクトのデフォルト推論モデルを設定します（オプション）。
- `--security-level high` は、プロジェクト内のすべてのチャットセッションに
  セキュアモードを強制します（オプション）。

---

## ステップ 2 — 初期ナレッジの投入と理解

まず `import` に 1 つ以上のローカルディレクトリーを指定します。事前に `demo` に切り替えてください。
UMRS が永続的な ingest → understand → embed → verify チェーンを実行し、
その出力をプロジェクトの管理対象ナレッジプレーンに保存します。

```bash
r4 project import ./papers ./code ./notebooks ./data
r4 knowledge ls
```

`r4 project import` には、すでに理解ステージが含まれています。その後に非推奨となった
ローカルマニフェストの `r4 project init` を実行しないでください。これは研究ループが使用する
永続的チェーンではありません。

ヒント:
- 後から資料を追加するために、`import` を複数回実行できます。
- ドキュメントのみの RAG アップロードには、次のコマンドも使用可能です: `r4 rag bulk-upload <dir> --project demo`
  （[7. RAG](07-rag.md)を参照）。研究ループには `project import` が適切なエントリーポイントです。
  ナレッジストアにアーティファクトを登録するためです。
- 「空のプロジェクトテスト」に従ってください。実際の資料（論文、ノートブック、git リポジトリー、
  実験データ、README）だけをアップロードし、残りは R4 に任せます。

---

## ステップ 3 — 理解内容と来歴の検査

検査には `r4 knowledge ls` とコンソールの Knowledge ルートを使用します。対象は UMRS 側のノード、
エッジ、埋め込み、処理結果です。構造化 IR、グラフデータ、アーティファクトの来歴は
UMRS が管理します。このチュートリアルで以下のディレクトリーにファイルが作成されるわけでは
ありません: `~/.r4/projects/demo/`。

次に、エビデンスに基づく質問をして、UMRS が学習した内容を健全性チェックします。

```bash
r4 project verify demo "What is this project about?"
r4 project verify demo "Which experiments have already been run?"
```

想定される出力:

```
Q: What is this project about?
A: <grounded answer>
Confidence: 0.82
Evidence (3):
  - [paper] smith2024.pdf: ...
  - [code] train.py: ...
  - [notebook] eda.ipynb: ...
```

回答が弱い、または信頼度が低い場合は、資料を追加で取り込んでください。新しい入力に対して、
永続的チェーンが理解処理を再実行します。

---

## ステップ 3a — PDF のレイアウトとスキャンコンテンツ

現在の UMRS デプロイメントでは、Docling による PDF レイアウト解析と GLiNER による
エンティティの事前タグ付けが**デフォルトで有効**です。これらはプラットフォーム上でオフライン実行され、
通常は起動済みの `umrs-docmodels` サービスで動作します。これらはオプションのクライアント
プラグインではなく、永続的な import は `KNOWLEDGE_OCR_*` 変数を
ワークステーションから継承しません。

まず `r4 doctor`（または `r4 health full`）で `knowledge_models` の行を確認してください。
サーバーイメージやモデルサービスが古すぎる場合や利用できない場合は、フォールバックであることが
正直に報告されます。スキャンされた PDF は、プラットフォームに対応するモデルがある場合は OCR で読み取られ、
そのテキストはレビューを待ちます（[ナレッジ管理](27-knowledge-management.md#how-documents-are-read-docling-and-gliner)の
「スキャンされた PDF」を参照）。それでも図内のテキストが失われる可能性があるため、研究課題にとって重要な
スキャン資料や図の多い資料は検査してください。

これらのモデルは、運用者設定によってプラットフォーム全体で制御されます。PDF 抽出を変更するためだけに、
研究者が代替モデルをプロビジョニングしたり、API キーをプロジェクト内に配置したりすべきではありません。
動作、フォールバック名、無効化スイッチについては、
[ナレッジ管理](27-knowledge-management.md#how-documents-are-read-docling-and-gliner)を参照してください。

---

## ステップ 3b — 提案されたスキルのレビュー（フェーズ 3、オプション）

ここでは `r4 project import` の理解ステージで、ナレッジグラフを*コンパイル済みスキル*に蒸留します。
これは、アーティファクト内で見つかった手法、アルゴリズム、実行フローを記述する手続き単位です。
これが**継続学習**のパスです。すべての提案は
UMRS に **無効、`pending_review`** の状態で登録され、有効化できるのは
人間によるレビューだけです。

```bash
r4 skill pending                      # proposals awaiting review (--json for scripts)
r4 skill approve <id-or-name> --skill-dir ./my-skill --note "method checked"
r4 skill reject  <id-or-name> --note "duplicates skill X"
```

**テスト合格時のマージ。** 承認すること*が*マージであり、スキルのテスト一式が合格しない限り拒否されます。
また、`approve` は `<skill-dir>/tests/run.sh`
を実行します（終了コード 0 = 合格、`--timeout` で秒数を指定、デフォルト 120）。結果を決定とともに送信します。
テスト一式がない場合、タイムアウトした場合、不合格の場合は理由が表示され、
何もマージされません（サーバーは `skills.merge_not_green` を返します）。コンパイル済みの
提案にはテストが付属しません。ローカルのスキルディレクトリーにテスト一式を作成し、
それを `--skill-dir` で渡すか、その提案を拒否してください。

- レビューできるのは人間だけです。エージェントの呼び出し元は名前を示して拒否されます。
- 2 人のレビュー担当者が同時に決定した場合、一方が成功し、もう一方は `skills.conflict` を受け取ります。
- 合否結果は、現在はクライアントが報告します。サーバー上でテスト一式を実行することは、
  後のサンドボックス対応項目です。

同じ理解内容を再コンパイルする処理は**べき等**です。スキル ID はソース IR 系統のコンテンツハッシュであるため、
提案は 1 回だけ登録されます。

> **ローカルランタイムに関する注記。** オフラインプロジェクト（`--runtime local`）は、以前の
> Python API（`ResearchProject.compile_knowledge_skills()` /
> `review_compiled_skill()`）を保持し、決定を記録する場所は
> `~/.r4/projects/<id>/skill_reviews.json` です。これは上記のサーバーレビューではありません。

---

## ステップ 4 — 準備状況と計画

R4 に、行動するのに十分な知識があるか、そして何を行うかを尋ねます。

```bash
r4 project readiness demo
```

想定される出力:

```
Readiness: ready
Confidence: high
Critical issues: 0
Recommendation: Proceed to planning.
```

関心のある目標について、グラフに基づく研究計画を生成します。

```bash
r4 project plan demo "What research should we perform next?"
```

想定される出力:

```
✓ Research plan for demo
  Objectives: 3, hypotheses: 5, experiments: 4
  Success probability: 0.68
  Grounded in 27 knowledge artifact(s)
```

計画とその目標はプロジェクトワークスペースに保存されるため、`run` がそれらを
自動的に読み込めます。

---

## ステップ 5 — 自律的研究ループの開始

ループは**人間による承認が条件**です。準備状況が承認されるまで実行されません。
初回実行時は `--approve` で承認します。ループは UMRS 上の永続的ジョブであるため、
ループが作成されるとすぐにコマンドが戻ります。その後は監視してください。

> **オプションのエンジンホスト（ADR-128 D-5）:** オプションの **R4 セッションアドオン**
> （パッケージ **`umrs-r4`**）は、既存のループエンジンの承認済みの移行先です。
> **エンジンはまだ移行していません:** 移行が完了するまで、既存の UMRS ループエンジンが
> 唯一のエンジンです。以下のコマンドは、引き続き永続的な UMRS ジョブを開始します。アドオンが
> 2 つ目のエンジンを提供することはありません。
> [ADR-128 D-5](../adr/128-umrs-client-and-r4-separation.md#d-5-one-optional-loop-engine-c7) を参照してください。

```bash
r4 project loop start demo --approve --max-iterations 10   # add --workflow NAME when several are registered
r4 project loop watch <loop-id>
```

想定される出力（開始後、監視）:

```
✓ started: loop loop-3f2a… → running (workflow demo08_yield_eval)
Loop loop-3f2a… — project demo
  Status: stopped  phase: completed  iteration 10/10
  Hypotheses: 10  experiments: 8  findings: 6  success: 75%
```

実際のイテレーションで得られた知見は、系統情報とともにプロジェクトのナレッジグラフに生成されます
（`knowledge_show` / `knowledge_query` で確認できます）。シミュレーションによるプレースホルダー知見は
もはや存在しません。

各イテレーションでは、関連ナレッジの検索 →
仮説のランク付けと選択（検索されたナレッジとのエビデンスの重なり）→
実験の選択 → 登録済み UMRS ワークフローとしての実行 → 出力の収集 →
分析 → 評価 → ナレッジグラフへの知見の生成を行います。ループは、目標を達成したとき、
イテレーション予算を使い切ったとき、またはプロジェクトの予算上限（実時間）に達したときに停止します。
（実行がスタブだったという 2026-07 の注記は旧情報です。WP-07 以降、
実験は実際のワークフロー実行です。）

### 並列仮説トラック

```bash
r4 project loop start demo --approve --tracks 3
```

`--tracks N`（1〜4）では、最大 N 個の仮説を同時に追求します。イテレーションは
アクティブなトラックにラウンドロビンで割り当てられ、各トラックは独自の実験シーケンスを持ちます。
候補仮説がトラック数より多い場合、どれを追求するかを
1 回だけ尋ねられます（`competing_hypotheses`）。1 つのトラックで質問が保留されても、
他のトラックが待たされることはありません。また、あるトラックの実験を拒否すると、ループ全体を失敗させずに
そのトラックだけが閉じられます。すべてのトラックが閉じられるとループは停止します。

### ループが質問する場合（ask ポリシー）

ループは、プロジェクトの ask ポリシーに従って皆さんの決定を待つため一時停止します。
コンソールの受信トレイ、または
`r4 project loop approvals` / `r4 project loop decide <approval-id> --decision once|always|no` で応答します。
ポリシーはプロジェクトごとに設定します。最も簡単な方法は成熟度ステージを指定することです。

```bash
r4 project ask_policy demo --stage learning
```

| ステージ | 一時停止する条件 |
|---|---|
| `bootstrapped` | ゲート付きのすべてのステップ |
| `learning` | コスト、競合する仮説、方向転換、物理的アクション |
| `competent` | 競合する仮説、方向転換、物理的アクション |
| `autonomous` | 物理的アクションのみ |

- **コスト:** すべてのワークフロー実行。
- **物理的アクション:** 次の設定を宣言する実験の実行:
  `metadata.physical_action: true`（機器を駆動するもの）。この種の実行では、
  対象は `bootstrapped` より上のすべてのステージで、引き続き毎回質問されます。
- **方向転換:** シングルトラックループが別の仮説に切り替わろうとしているとき。
  「no」と応答すると、以前のブランチが維持されます。

より細かく制御するには `--mode profile --triggers A,B` を使用します。`--clear` はプロジェクトの
デフォルトを削除します。ステージの変更は次回のループ開始時に適用されます。

- 準備状況がすでに承認されていれば、後続の実行では `--approve` を省略します。
- 実行を制限するには `--max-iterations N` を使用します。
- どのコマンドにも `--json` を追加して、機械可読な出力を得られます。

---

## Research Workspace（TUI）での監視

Research Workspace では、エージェント、ナレッジグラフ、承認、タイムライン、戦略、説明可能性を含む
ループの状態をライブかつ視覚的に確認できます。

### 起動

起動元のディレクトリーは `packages/r4-tui-v3` です。

```bash
# Live mode — drives the real r4/umrs CLI:
R4_TUI_BACKEND=cli bun run start

# Offline demo mode — seeded with sample data (no backend needed):
R4_TUI_BACKEND=offline bun run start
```

> **注:** オフラインモードでは、ワークスペースに**デモデータ**が事前投入されるため、
> バックエンドなしで操作を試せます。プレースホルダー文字列が表示されるのは想定どおりです。実際のプロジェクトとループを表示するには、
> `R4_TUI_BACKEND=cli` を使用してください。

### ナビゲーション

左側のナビゲーターの **Command Center** で **🔬 Research Workspace** を選択します。
コマンドパレットは `Ctrl+P` で開き、いつでも `?` または `Ctrl+H` でヘルプを表示できます。

### レイアウトとキー

| 領域 | 目的 | キー |
|------|---------|------|
| **Mission Control**（上部） | 目標、予算、エージェント数と承認数、進行状況 | — |
| **Agent Monitor** | 実行中のエージェント、タスク、信頼度、推論 | — |
| **Knowledge Graph** | ライブグラフのノード／エッジ、現在の選択 | — |
| **Verification Chat** | グラフに対して「なぜ？」という質問をする | 入力 + `Enter` |
| **Bottom Panel** | タブ付きの詳細ビュー | `1` Ops · `2` Strategy · `3` Explain |
| **Autonomous Loop**（Strategy タブ） | ループの操作 | `S` 開始 · `T` 停止 · `R` 1 イテレーション実行 |
| **Approval Gates**（Ops タブ） | ヒューマンインザループによる決定 | `A` 承認 · `R` 拒否 · `C` コメント |

ループは承認ゲートで一時停止します。承認（`A`）すると処理を続行できます。

---

## サポートされているループのエントリーポイント

取り込んだプロジェクトナレッジに基づくループには `r4 project loop start` を使用し、
対話的な監督にはコンソールの `/research` 画面を使用します。

独立したスタンドアロンの `r4 research` コマンドファミリーは削除されました。削除日は
2026-09-11 です（ADR-014）。古い `r4 research start|auto|export` の例は、
有効な代替手段ではありません。Publication の構築／保存用ヘルパーは存在しますが、
現在、本番ループや CLI から呼び出すものはありません（D-45）。ループの知見やカタログ候補を、
完成した Publication と解釈しないでください。

---

## コマンド概要

```bash
# 1. Project: local record, durable registration, explicit selection
r4 project create demo --name "Demo Project"
r4 project register demo
r4 project switch demo

# 2a. Optional: inspect platform document-model availability
r4 doctor

# 2. Knowledge: durable ingest → understand → embed → verify
r4 project import ./papers ./code ./notebooks ./data
r4 knowledge ls
r4 project verify demo "What is this project about?"

# 2b. Review skills proposed by ingestion (merge-on-green, see Step 3b)
r4 skill pending
r4 skill approve <id> --skill-dir ./my-skill

# 3. Plan + readiness
r4 project readiness demo
r4 project plan demo "What research should we perform next?"

# 4. Autonomous loop (durable UMRS job; --workflow when several are registered)
r4 workflow list
r4 project loop start demo --approve --max-iterations 10
r4 project loop start demo --approve --tracks 3              # parallel hypothesis tracks
r4 project ask_policy demo --stage learning                  # when the loop pauses for you
r4 project loop approvals && r4 project loop decide <approval-id> --decision once
r4 project loop watch <loop-id>

# 5. Loop under a durable session (survives client disconnect)
r4 project sessions
r4 project loop start demo --session latest --runtime hybrid --requires '{"gpu": 1}'
r4 project loop status <loop-id>
r4 project loop stop <loop-id>

# 6. Research Workspace TUI
r4 console            # live backend; --demo for fixture data
```

永続的な import チェーンによって空でないナレッジグラフが生成された後にのみ、ループを開始してください。
`r4 project loop` は `list`、`iterations [--watch]`、`pause`、および
`resume` もサポートします。`--runtime {umrs|local|hybrid}` は、クラスタークラスの要件を
hybrid モードで UMRS に振り分けます。セッション（`r4 project sessions`）を使用すると、1 つの調査の下で
複数のループを再開可能な状態に保ち、クライアントや再起動をまたいで扱えます。

---

## トラブルシューティング

| 症状 | 原因 | 対処方法 |
|---------|-------|-----|
| `✗ No artifacts for <id>` | 何も取り込まれていない、または別のプロジェクトが選択されている | `r4 project switch <id>` で切り替え、続けて実行するコマンド: `r4 project import <dirs...>` |
| `✗ No research goal` | `loop start` を実行した時点で未実行だった操作: `plan` | 先に `r4 project plan <id> "<goal>"` を実行する（または目標を渡す） |
| `Research readiness not approved` (403) | 初回開始時に承認しなかった | 再実行するコマンド: `r4 project loop start <id> --approve` |
| `none is registered` / `Several workflows are registered` (400) | ループ開始時にワークフローを選択できなかった | `r4 workflow list` を実行してから `--workflow NAME` を指定する（`r4 workflow upload` でワークフローを登録） |
| 検証 `verify` の信頼度が低い | ナレッジグラフが疎である | 永続的チェーンを通じて資料を追加で取り込む |
| TUI にプレースホルダーデータが表示される | オフラインデモモードである | 起動に使う設定: `R4_TUI_BACKEND=cli` |
| スキャン PDF や図の多い PDF でエビデンスが失われる | レイアウト／図の抽出上の制限、またはドキュメントモデルのフォールバック | 参照: [ステップ 3a](#step-3a--pdf-layout-and-scanned-content)。`r4 doctor` とソースを検査する |
| `compile_knowledge_skills()` の戻り値が `[]` | アーティファクトに手法／アルゴリズムのシグナルがない | 手法が文書化された論文やコードを取り込む |

---

## 関連する章

- [5. プロジェクトとモデル](05-projects-models.md) — プロジェクトのライフサイクルとモデルの探索
- [7. RAG](07-rag.md) — ドキュメントのアップロード、埋め込み、検索
- [12. Ask: エージェント、検索、Teamup](12-ask.md) — エージェント型ワークフロー
- [15. TUI リファレンス](15-tui-reference.md) — 対話型 UI のモードとコマンド
- [13. CLI リファレンス](13-cli-reference.md) — 完全なコマンドツリー
