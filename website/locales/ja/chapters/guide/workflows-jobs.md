<!-- r4-source-sha256: 0be3da679a9cdf471f64bde47f878b0a1e2a73c72fe81fef8e532e9ff281ff3e -->

# 9. ワークフローとジョブ

R4 は、複雑な複数ステップのタスク向けに、宣言型ワークフローと永続ジョブ追跡をサポートします。

## ワークフロー

ワークフローは、UMRS に保存される、再利用可能な複数ステップのタスク定義です。

### ワークフローの一覧表示

```bash
r4 workflow list
r4 workflow list --scope system
r4 workflow list --name "my-pipeline"
r4 workflow list --all   # admin only: the whole catalog across owners
r4 workflow list --all-versions   # one row per registered version
```

各行には、ワークフローのデフォルトの `VERSION` と、登録されている
`VERSIONS` の数が表示されます（[ワークフローバージョン](#workflow-versions-2026-11-08-adr-113)を参照）。

デフォルト表示には、自分のワークフロー、プラットフォームの `system`
ワークフロー、およびアクセスリスト（後述）で自分が許可されている行が一覧表示されます。
これはゲートウェイと直接 ZMQ トランスポートの両方に当てはまり、管理者についても同様です（2026-10-06）。
カタログ全体の監査ビューは、明示的な `--all` です。

### ワークフローの共有（2026-10-03）

アップロードしたワークフローは自分のものです。`system` スコープのワークフロー（管理者がアップロード）は、
全員が実行できます。同僚に*自分の*ワークフローの実行と説明表示を許可するには、
そのワークフローのアクセスリストを設定します。1 つのリストに複数のユーザー、サークル、プロジェクトを指定でき、
呼び出し元が属するすべてのサークルのメンバーシップが考慮されます。

```bash
r4 workflow access my-pipeline --set circle:proj-a/lab --set user:bob
r4 workflow access my-pipeline          # show
r4 workflow access my-pipeline --private
```

実行時の解決順序は、自分のコピー、次に `system` のもの、最後に自分に共有されたものです。
同僚が共有ワークフローを実行する場合、それは*同僚自身の*実行として処理され、
対象は**同僚自身**が使用を許可されているバケットです。実行で共有データの読み書きが必要なら、
バケットも共有してください（`r4 bucket access`）。`system`
エントリーは管理者専用で、`system` スコープのワークフローのスコープを変更できるのも管理者だけです。

プロジェクトの全員と共有するには、そのプロジェクトを指定します。メンバーには、
そのプロジェクトが自分のアクティブプロジェクトである間（`r4 project switch`）、ワークフローが表示されます。

```bash
r4 workflow access my-pipeline --set project:proj-a
```

### ワークフローのエクスポート（2026-11-07）

ワークフローを表示できる人なら誰でも、そのコードを zip で持ち帰れます。対象は所有者、
`system` ワークフローの場合の全員、アクセスリストで許可された同僚
（`project:` 共有は、そのプロジェクトをアクティブプロジェクトとしているメンバーに適用されます）、
および管理者です。それ以外の人にとってそのワークフローは存在しないものとして扱われます
（名前が不明な場合と同じ 404 になります）。

```bash
r4 workflow export my-pipeline                     # ./my-pipeline.zip
r4 workflow export my-pipeline -o ~/exports/       # ~/exports/my-pipeline.zip
r4 workflow export my-pipeline -o old.zip --force  # overwrite an existing file
r4 workflow export my-pipeline --extract ./my-pipeline-src   # also unpack it
```

zip には次の内容が含まれます。

- ワークフローの**登録済みソースツリー**。相対パスが使われます。
- `workflow.json`。`source.path` が相対パスに変換されているため、zip を
  再度アップロードできます（`r4 workflow upload my-pipeline.zip --name my-copy`）。
- `EXPORT.json`。ワークフロー名、エクスポート時刻、UMRS バージョン、各ファイルの
  sha256 とサイズ、および除外されたパスの一覧です。

除外され、`excluded` として `EXPORT.json` に一覧表示されるものは、シンボリックリンク
（たどられることはありません）、`.env*`、`.git*`、`__pycache__` の各パスの配下にあるすべてのもの、
および鍵や認証情報のファイル（`*.pem`、`*.key`、`*.p12`、`*.pfx`、`id_rsa*`、
`id_ed25519*`、`credentials`、`credentials.json`、`.netrc`、`.pgpass`、
`secrets.yaml`／`secrets.yml`）です。**コンテナイメージは含まれません**。
エクスポートされるのはコードとそのマニフェストであり、ランタイムではありません。
サーバーの上限である 200 MiB を超えるエクスポートは拒否されます（413）。登録の
ソースディレクトリが失われている場合、`workflow.json` と `EXPORT.json` だけがエクスポートされます。

r4 が検査の済んでいない中途半端なファイルを書き込むことはありません。zip はターゲットの
隣にある一時ファイルへストリーミングされ、`EXPORT.json` のすべてのチェックサムが検証されてから、
初めて所定の名前へリネームされます。既存ファイルは `--force` がなければ拒否されます。
`--extract DIR` は検査後に展開し、`DIR` の外に出るパスをすべて拒否します。
このコマンドは、パス、ファイル数、除外数を表示します（機械可読のサマリーには `--json`）。
Python からは `client.workflows.export("my-pipeline", "exports/")` を使用し、そのパスが返されます。

### ワークフローのアップロード

アップロードでは、ワークフローの**ディレクトリまたは `.zip` バンドル**を指定します。
そこには `workflow.json` とステップのソースファイルを含めてください。

```bash
# check it first: every problem the upload would be refused for, with its line
r4 workflow lint ./my-workflow/
r4 workflow upload ./my-workflow/ --name "protein-analysis"
# one-shot upload + trigger:
r4 workflow run ./my-workflow/ --param data_path=/projects/team/data.csv --wait
```

`workflow.json` は、ステップを `entrypoint`（`module:Class`）、`config`、
`depends_on` で宣言し、最上位に `description`、`source`、`parameter_schema`、
`execution_mode`、`resources` を置きます。

```json
{
  "name": "protein-analysis",
  "version": "1.0.0",
  "description": "Cleans a protein table, keeps hits above a cutoff, and writes a report.",
  "source": {"type": "local_path", "path": "./steps/"},
  "parameter_schema": {
    "type": "object",
    "properties": {"data_path": {"type": "string", "description": "CSV of protein measurements."}},
    "required": ["data_path"]
  },
  "execution_mode": "in_process",
  "steps": [
    {"name": "preprocess", "entrypoint": "preprocess:Preprocess", "depends_on": []},
    {"name": "analyze", "entrypoint": "analyze:Analyze",
     "depends_on": ["preprocess"], "config": {"cutoff": 0.7}},
    {"name": "report", "entrypoint": "report:Report",
     "depends_on": ["analyze"]}
  ]
}
```

**アップロード時に必須の宣言（2026-10-02 以降）。** UMRS は次のいずれかが欠けた
ワークフローを拒否し、すべての問題を一度に一覧表示します。

1. `description`：ワークフローが何を行い、何を必要とし、何を生成するか。
   他のユーザーとそのエージェントが最初に読む内容です。
2. フローグラフ：**すべての**ステップに `depends_on` リストがあり、
   待ち合わせるステップを指定していること。実行を開始するステップには `[]` を指定します。
   ファイル内のステップの順序には意味がないため、すべてのエッジを明示してください。

実行パラメーターも `parameter_schema` に宣言してください（推奨）。その
`required` リストはワークフローをトリガーするときに強制され、コンソールの
ワークフローカードにはトリガー時のコマンド行として表示されます。列挙値は小文字です
（`local_path`、`in_process`、`slurm`、…）。このルール以前に登録された
ワークフローは、変更なく引き続き実行できます。

完全な例は [demos/06_complex_workflow/workflow.json](../../demos/06_complex_workflow/workflow.json)
を参照してください。

### ワークフローバージョン（2026-11-08、ADR-113）

`version` は `workflow.json` 内の定義の一部です。これはセマンティックバージョンの
`MAJOR.MINOR.PATCH` で、オプションの `-prerelease` を付けられます（`1.2.0`、
`2.0.0-rc.1`）。UMRS はアップロードされたすべてのバージョンを保持し、登録済みの
バージョンが変更されることはありません。ワークフローの**名前**にバージョンを含めないでください。
ワークフロー名を `example-cnn-track` とし、`version` を上げてください。
`example-cnn-track-v0.2.9` のようにしないでください（このような名前のアップロードでは警告が出ます）。
これには ADR-113 をサポートする UMRS が必要です。古いサーバーはバージョンを無視します。

- **アップロード**では、登録されたバージョンとそのコードダイジェストが表示されます。
  同じファイルで同じバージョンを再アップロードしても何も変わりません（`status: unchanged`）。
  同じバージョンを別のファイルでアップロードすることは拒否されます。`version` を上げてください。
  有効な `version` のないアップロードは、その名前を示して拒否されます。
- **バージョンを選択**するには、`NAME@VERSION` または `--version VERSION` を、
  ワークフローを指定するすべてのコマンド（`show`、`trigger`、`export`、`delete`、
  `definition save --workflow`）で使用します。指定しなければ、登録済みの最も高いバージョンが
  実行されます（リリースが存在しない場合のみプレリリースが対象）。相互に矛盾する
  2 つのバージョンを指定するとエラーになります。
- **`run`** はアップロードしてから、登録したばかりのバージョンを正確に指定してトリガーします。
- **実行には実際に実行した内容が記録されます**。`status`、`results`、`watch` には
  `workflow : NAME@VERSION` とコードダイジェストが表示されます。保存された実行定義を
  再実行すると、記録されているバージョンが使用されます。

```bash
r4 workflow versions protein-analysis          # every version; * marks the default
r4 workflow show protein-analysis@1.1.0
r4 workflow trigger protein-analysis --version 1.1.0 --param data_path=...
r4 workflow delete protein-analysis@1.0.0      # one version; without @: every version
r4 workflow triggers protein-analysis --pin 1.1.0   # ingest triggers run 1.1.0 (--unpin: default)
# a workflow that kept its version in the name (owner or admin):
r4 workflow adopt example-cnn-track-v0.2.9 --as example-cnn-track --version 0.2.9
```

`adopt` は、古いワークフローのファイルを `NAME@VERSION` として登録し、
そのアクセスリストとトリガーを引き継ぎます。古い名前のトリガーは無効になり、
何からも使われなくなった時点で古い名前を削除できます。アクセス（`r4 workflow access`）は
名前に属し、すべてのバージョンに適用されます。

**コンソールの場合（TUI v3、2026-11-09）。**
- `/workflow list` と Work ペインには、各ワークフローとそのデフォルトバージョン、
  他に存在するバージョンの数が `relax · v1.2.0 (+2)` のように表示されます。
- Work ペインでワークフローの行に対して `v` を押すと次のバージョンを選択し
  （`V` は前のバージョン）、その行は `relax@1.1.0 · picked (+2)` のように変わります。
  Enter でそのバージョンの定義カードを開き、`t` で実行します。
- 定義カードには、すべてのバージョン（デフォルトに印付き）、コードダイジェスト、
  およびファイルが失われているバージョンの `code · unavailable` が一覧表示されます。
  カード内では `v`／`V` でバージョンを順に切り替えられます。`r` を押すと、
  `/workflow trigger NAME@VERSION …` が、カードに表示されているバージョンに
  固定された状態でコンポーザーへ入力されます。
- `/workflow show NAME@VERSION` はそのバージョンを説明します。実行の表示
  （Work ペインの行、実行オーバーレイ、`/workflow status|results`）には
  `NAME@VERSION` とコードダイジェストの先頭 12 文字が表示されます。

**VS Code の場合（2026-11-09）。** Workflows ビューでは、各ワークフローに
`v<default> (+N)` のラベルが付きます。複数のバージョンを持つワークフローは、
バージョンごとに 1 行へ展開され（デフォルトに印付き）、バージョン行のトリガーボタンは
そのバージョンを実行します。そのワークフロー自体の行をトリガーすると、実行する
バージョンを尋ねられ、デフォルトが最初に示されます。トリガープロンプトに
`NAME@VERSION` と入力するとそのバージョンが実行され、確認画面には実行で固定された
バージョンが示されます。

ADR-113 をサポートしないサーバーに対しては、コンソールと VS Code は
ワークフローを 1 つのバージョンとして表示し、バージョンを尋ねることはありません。

### ワークフローのトリガー

```bash
# Trigger with parameters
r4 workflow trigger protein-analysis \
  --param data_path=/projects/team/data.csv \
  --project mylab

# Trigger and wait for completion
r4 workflow trigger protein-analysis \
  --param data_path=/projects/team/data.csv \
  --wait

# Trigger with a params file (JSON object of run parameters)
r4 workflow trigger protein-analysis \
  --params-file params.json

# Attach a registered input file (repeatable: file ID or S3 key)
r4 workflow trigger protein-analysis \
  --input-file s3://mylab/inputs/data.csv
```

### ステップポリシー：再試行と期限

すべてのステップでオプションの実行ポリシーを使用でき、両方のエグゼキューター
（`workflow.json` のパイプラインステップ→エグゼキューターと `WorkflowPipeline`）で共通です。

```json
{
  "name": "analyze",
  "entrypoint": "my_module:AnalyzeStep",
  "max_retries": 3,
  "retry_delay": 30.0,
  "timeout_seconds": 3600
}
```

- `max_retries`（int、0 = 再試行なし）— 失敗後に再実行します。
  各試行が記録されます。
- `retry_delay`（秒）— 試行間のバックオフです。キャンセルされた
  実行では、この待ち時間が直ちに中断されます。
- `timeout_seconds`（ソフト期限）— 実行がこの上限を超えたステップは、
  期限到達時に失敗となり、1 回の試行として数えられます。その後に基盤のワーカーが
  完了しても、その結果は破棄されます（ソフト期限であり、強制終了ではありません）。

試行履歴は実行詳細に残り、`steps[].extra.attempts`／`last_error` に記録され、
`r4 workflow status` で確認できます。

### ヒューマン・イン・ザ・ループのゲート

コードを実行する代わりに、人間の決定を待つステップを設定できます。
`gate: true` を設定してゲートを宣言します（`entrypoint` は不要です）。

```json
{
  "name": "human-review",
  "gate": true,
  "gate_timeout_seconds": 86400
}
```

ゲートのライフサイクルは次のとおりです。

1. ランナーがこのステップに到達すると、実行は `waiting_approval` で待機します
   （`r4 workflow status` とダッシュボードで確認できます）。
2. 人間が CLI で決定します。

   ```bash
   r4 workflow approve <execution-id> human-review --comment "analysis looks good"
   r4 workflow reject  <execution-id> human-review --comment "rerun with correct params"
   ```

3. 承認されると、ワークフローは後続の依存ステップへ進みます。拒否されると、
   決定が記録されたうえで実行が失敗します。
4. `gate_timeout_seconds`（デフォルトは 24 時間）までに誰も決定しない場合、
   期限切れによりステップが失敗します。
5. 決定は実行内に監査記録されます（`results.gate_audit`）。永続的に保持され、
   完了後も確認できます。

ルール：ゲートは承認によって駆動されるため、再試行が発動することはありません。
待機中であっても、キャンセルが常に優先されます。

### イベントトリガー（アップロード → ワークフロー）

カタログにファイルが格納されたときに、ワークフローを自動的に発動できます。
ワークフローファイルの最上位でサブスクリプションを宣言します。

```json
"triggers": [
  {"on": "ingest", "bucket": "uploads", "prefix": "images/", "project": "proj-a"}
]
```

この後、アップロード後の取り込みごとにワークフローが起動されます（パラメーターには
`ingest_s3_key`、`bucket`、`project_id` が含まれます）。空のフィールドはすべてに一致します。
サブスクリプションはいつでも検査できます。

```bash
r4 workflow triggers protein-analysis
r4 workflow triggers protein-analysis --pin 1.1.0   # fire this version (ADR-113)
```

複数のバージョンを持つワークフローは、イベントごとに**1 回**発動します。
ピン留めされたバージョンがあればそれを、なければデフォルト（最も高い）バージョンを使用します。
`r4 workflow triggers NAME@VERSION` はそのバージョンで宣言されている内容を表示します。
adopt で引き継いだ古い名前では、トリガーが無効として表示されます。バージョンの
エラーでは次の操作が示されます（例えば、登録されていないバージョンでは
`r4 workflow versions NAME` が案内されます）。

別のコマンドである `r4 schedule add` は、cron 形式の定義をローカルファイルに保存するだけで、
このワークフローをスケジュールすることも実行することもありません。この実行されない
レコードストアについては、[スケジュールレコード](#schedule-records-local-metadata-only)を参照してください。

### 実行の監視

```bash
# Check execution status
r4 workflow status <execution-id>

# Cancel a running workflow
r4 workflow cancel <execution-id>
```

コンソール（`r4`、2026-10-24）では、実行をライブグラフとして監視できます。

- ワークフローの実行中、ステータスバーには `▶ 1 workflow · ◐ 3/7` のような
  バッジが表示されます。これは、実行中の実行数と、最新の実行で完了したステップ数／
  全ステップ数を示します（`3/7+` は、合計はまだ分からず、開始済みのステップ数だけが
  分かっていることを意味します）。現在のプロジェクトの実行を `/work` と同様に数えます。
  キー `A` を `/work` 内で押すと、すべてのプロジェクトを表示できます。実行中のものがない場合と、
  端末の幅が 100 桁未満の場合は表示されません。
- **Alt+W** で、最新の実行中の実行のライブグラフを開きます。各ステップは状態付きの
  ボックスで表示され（✔ 完了、◐ 実行中、○ 保留、✖ 失敗、◌ 待機、⚠ ブロック
  またはスキップ）、下のステップリストには実経過時間と測定された GPU コストが示されます。
  `Shift+T` でトレースを表示し、`x` でキャンセルし、Esc で閉じます。事前に開いている
  ダイアログ（ヘルプ、承認プロンプト）をすべて閉じてください。
- `/workflow graph` は、最新の実行中の実行（実行中のものがなければ最新の実行）について
  同じビューを開きます。`/workflow graph <id>` は指定した実行を開き、id は
  先頭の数文字だけで足ります。実行がまだない場合は `/work` が案内されます。
  そこで実行の行に対して Enter を押すと、同じビューが開きます。

ワークフローの定義を読み取れない場合、グラフは報告されたステップを順番にリンクし、
ヘッダーに `linear (no definition)` と表示します。詳細は
[TUI リファレンス](../r4/TUI_REFERENCE.md)を参照してください。

## ジョブ

ジョブは、UMRS の永続ジョブシステムによって追跡される個々の作業単位です。ワークフローはジョブを作成しますが、ジョブは単独でも存在できます。

### ジョブの種類

| 種類 | 説明 |
|------|-------------|
| `endpoint_provision` | mini-RiVault インスタンスのプロビジョニング |
| `index_build` | RAG 埋め込みの構築 |
| `embedding_batch` | **登録名のみ：** 永続ディスパッチバックエンドが存在しないため、API からの投入は拒否されます |
| `pipeline_run` | **登録名のみ：** 永続ディスパッチバックエンドが存在しないため、API からの投入は拒否されます |
| `fine_tune` | **登録名のみ：** 許可ゲートが閉じたままのため、API からの投入は拒否されます |
| `cleanup` | リソースの解体 |

実装済みの埋め込み処理には `KNOWLEDGE_EMBED` または RAG インデックス構築を、実装済みの複数ステップ実行には UMRS ワークフローを使用してください。この表でディスパッチできない名前は、単独ジョブの選択肢としては利用できません。

### ジョブコマンド

```bash
# List jobs
r4 job list
r4 job list --status running
r4 job list --type endpoint_provision
r4 job list --project mylab --limit 20

# Inspect a job
r4 job describe <job-id>

# Cancel a running job
r4 job cancel <job-id>
r4 job cancel <job-id> --force

# Retry a failed job
r4 job retry <job-id>
```

### ジョブの状態

```
queued → running → completed
                 → failed (→ retry → running)
                 → cancelled
```

### 永続ジョブのセマンティクス

このプラットフォームは、クラッシュに耐える永続ジョブ追跡を使用します。

- **Job** = ユーザーの意図（不変の仕様、論理ジョブごとに 1 行）
- **Attempt** = 1 回の実行試行（再試行によりジョブごとに複数の試行が存在し得る）
- **Commit Pointer** = どの Attempt の出力が「現在」のものかを示す

主な保証は次のとおりです。
- すべての出力は Attempt をスコープとします（`s3://…/jobs/<job_id>/attempt_<n>/…`）
- ジョブごとに同時実行される Attempt はありません（Postgres advisory lock）
- クラッシュからの回復時、実行中だった Attempt は `LOST` とマークされ、再試行が残っていればジョブは再キュー登録されます
- 実行権限（slurm／k8s／compose）はジョブ作成後に変更されることはありません

## Pipeline SDK（ローカル）

ローカルでの開発とテストでは、Pipeline SDK を使用して、アップロード前にパイプラインを定義・検証できます。

```python
from umrs.pipeline_sdk.builder import PipelineBuilder

workflow = (
    PipelineBuilder("my-analysis")
    .add_step("ingest", "steps/ingest.py:Ingest")
    .add_step("process", "steps/process.py:Process", depends_on=["ingest"])
    .add_step("report", "steps/report.py:Report", depends_on=["process"])
    .set_source("/path/to/steps/")
    .set_execution_mode("IN_PROCESS")          # IN_PROCESS | SUBPROCESS | SLURM | K8S
    .build()                                   # validates the DAG, returns a dict
)

import json
json.dump(workflow, open("workflow.json", "w"))   # bundle it and `r4 workflow upload`
```

## レシピ管理

レシピは、ワークフロー定義とデフォルトパラメーターをまとめた、再利用可能なパイプラインテンプレートです。

### レシピの一覧表示

```bash
r4 recipe list
```

### レシピの検証

```bash
r4 recipe validate ./my-recipe.yaml
```

### レシピの実行

```bash
# Run with default parameters
r4 recipe run ./my-recipe.yaml

# Override parameters
r4 recipe run ./my-recipe.yaml --param data_path=/projects/data.csv --param epochs=10
```

## スケジュールレコード（ローカルメタデータのみ）

`r4 schedule` は、ローカル JSON ファイル内の cron 形式の定義を編集します。追加、
一時停止、再開、削除が変更するのはそのメタデータだけです。**これらのレコードを
実行するワーカーは存在せず、UMRS にも同期されません**。`connector_sync`、
`recipe_run`、`maintenance` という名前があっても、それらの作業種類を
ディスパッチできるようにはなりません。将来のスケジュール実行レーンができた場合でも、
実行の所有権は明示的な設計判断に委ねられます。R4 は第 2 のスケジューラーではありません。

### ローカルスケジュールレコードの一覧表示

```bash
r4 schedule list
```

### 定義の保存

```bash
# Save a cron-shaped definition; this does not launch recurring work
r4 schedule add --name "nightly-sync" \
  --cron "0 2 * * *" \
  --job-type recipe_run \
  --param recipe=protein-analysis
```

### ローカルメタデータの編集

```bash
r4 schedule pause <schedule-id>
r4 schedule resume <schedule-id>
r4 schedule remove <schedule-id>
```

## Python SDK

```python
from r4 import Client

client = Client()

# Workflows (2026-11-08: keyword names corrected to the SDK's
# `parameters=` and `execution_id`; versions per ADR-113)
workflows = client.workflows.list_workflows()          # .version, .versions per row
execution = client.workflows.trigger("my-pipeline@1.2.0", parameters={"key": "value"})
status = client.workflows.status(execution.execution_id)
print(status.workflow_version, status.source_sha256)

# Jobs
jobs = client.jobs.list(status="running")
job = client.jobs.get(job_id)
client.jobs.cancel(job_id)
client.jobs.retry(job_id)
```

## UMRS Monitor TUI

リアルタイムのジョブ監視（オペレーターアクセス）には、次を使用します。

```bash
umrs monitor
```

この TUI には、ジョブ、サーバー状態、モデル、ワークフロー、接続のための複数タブビューがあります。

## 次のステップ

- [第 10 章 — Vision](10-vision.md)
- [第 12 章 — Ask：エージェント、検索、Teamup](12-ask.md)
