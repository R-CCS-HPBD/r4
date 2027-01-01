<!-- r4-source-sha256: afda735cd712d132ee7b399925a274afb8fe2089cfb1b31f3ce17629334b99af -->

# 9. ワークフローとジョブ

R4 は、複雑な複数ステップのタスク向けに、宣言型ワークフローと永続ジョブ追跡をサポートします。

## 基本的な考え方

**R4 で作成し、UMRS を通じて実行し、R4 で実行状況を確認します。**

<ol class="doc-step-flow" aria-label="Workflow ownership and execution path">
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · define</span>
    <strong>Describe the steps</strong>
    <span>Entry points, dependencies, inputs and resources</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · submit</span>
    <strong>Lint and upload</strong>
    <span>Catch definition errors before creating a durable run</span>
  </li>
  <li data-owner="UMRS">
    <span class="doc-step-flow__owner">UMRS · execute</span>
    <strong>Schedule and track</strong>
    <span>Sandboxed work, retries and recorded attempts</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · inspect</span>
    <strong>Review the outcome</strong>
    <span>Status, logs and outputs remain available after disconnect</span>
  </li>
</ol>

**ワークフローとジョブの違い：** ワークフローは再利用可能な定義です。実行すると、
試行と出力を UMRS が追跡する永続ジョブが作成されます。ジョブの実行中に
クライアントを接続したままにしておく必要はありません。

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
  "execution_mode": "slurm",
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

アップロードされたステップコードでは、`execution_mode: in_process` を指定しても、
通常は UMRS 内でステップが実行されるわけでは**ありません**。
[ADR-074](../adr/074-uploaded-step-code-runs-sandboxed.md) に基づき、サイトの
connected-HPC レーンが開いている場合、UMRS は HPC 以外のリクエストをそのレーンへ
リダイレクトします。レーンが閉じている場合は、アップロードコードの実行を名前を
示して拒否します。このレーンを明示的に対象とする場合は、上記のように
`execution_mode: slurm` を使用してください。

オペレーターは代わりに、明示的なレガシー移行設定
`step_executor.uploaded_code: legacy_in_process`（または
`UMRS_STEP_UPLOADED_CODE=legacy_in_process`）を選択できます。これにより、
ADR-074 以前の、マニフェスト／デプロイ環境で選択されたレーンが維持されます。
選択されたレーンが `inproc` の場合は、インプロセス実行も含まれます。この設定は、
レガシー移行としてオペレーターの同意がある場合にのみ有効にしてください。新しい
デプロイ環境のデフォルトや、アップロードコードのレーンポリシーを回避する
ユーザーごとの手段として使用してはいけません。この移行設定の適用外では、
ローカル専用の Pipeline SDK 開発では引き続き `in_process` を利用できます。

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

### 1 つのコマンドで：データを入れ、結果を受け取る（2026-12-15）

以前は、最初の実行に 4 つのコマンド（`r4 bucket create`、`r4 files upload`、
`r4 workflow trigger`、`r4 files download`）が必要でした。`--data` を付けると、トリガー自体が
準備を行います。準備の内容は、ワークフロー自身の `workflow.json` の宣言から決まります。
すなわち、各ステップの `stage_inputs`（実行が読み取るバケットのプレフィックスとパラメーター）と、
各ステップの `model` / `requires`（ステップが呼び出すエンドポイント）です。

```bash
# a registered workflow: create the bucket, upload, run, wait, fetch the outputs
r4 workflow trigger image-pipeline@2.1.0 --project mylab \
  --data images/=./slices --data models/=./weights.pth \
  --download ./results

# a local bundle: the same, with the upload of the workflow in front
r4 workflow run ./my-workflow --project mylab --data ./inputs --download ./results

# see what would happen; nothing is created, uploaded or run
r4 workflow trigger image-pipeline@2.1.0 --project mylab \
  --data images/=./slices --plan-setup
```

準備処理は、次の順に行われます。

1. **バケット。** `bucket` パラメーターを指定した場合（`-p bucket=…` またはパラメーターファイル）は、
   それを使用します。指定しない場合は、`<you>.<project>.<alias>` と、対になる `-output` のバケットを
   作成し、パラメーターを設定します。エイリアスは `--bucket-alias` の値で、なければワークフロー名です。
   すでに存在するバケットの作成は存在を確認するだけなので、2 回目の実行では同じバケットが再利用されます。
2. **アップロード。** 各 `--data [DEST=]PATH` は、ローカルのファイルまたはフォルダーです。`DEST` は、
   ワークフローがステージングするプレフィックス（`images/`）またはパラメーター
   （`input_files`）です。パラメーターの場合、ファイルは `<parameter>/` の下に置かれ、
   パラメーターにはそれらのキーが設定されます。ワークフローが宣言する宛先がちょうど 1 つの場合は、
   `DEST=` を省略できます。同じサイズでバケットにすでにあるファイルは、再送されません。
3. **確認。** ワークフローがステージングするプレフィックスが空のままの場合、何かがキューに入る前に
   実行は拒否され、不足している `--data` がメッセージに示されます。
4. **モデル。** ステップが呼び出すモデルを一覧表示します。提供中でないエンドポイントは、実行が
   トリガーされたときに UMRS が起動し、ステップはそれを待ちます
   （[実行のサービング状態](#serving-status-of-a-run)を参照）。`r4` は何も起動しません。
5. **トリガー。** これらのフラグがない場合と同じです。

`--setup` は、何もアップロードせずに手順 1、3、4 を行います（すでにバケットにあるデータで実行する前の
確認）。`--download DIR` は `--wait` と同様に実行の完了を待ち、その後、出力バケットの
`runs/<id>/` を `DIR` にミラーリングします。

**後でダウンロードする。** `--download` は省略できます。省略した場合、コマンドは実行がキューに入ると
すぐに実行 ID を返します。出力は、必要なときにいつでも取得できます。

```bash
r4 workflow status  wf-XXXXXXXXXXXX                       # finished?
r4 workflow manifest EXEC_ID [--json] [--site SITE]       # native-file result manifest
r4 workflow outputs EXEC_ID [--json] [--site SITE]        # server-built outputs manifest
r4 workflow results wf-XXXXXXXXXXXX --download ./results  # outputs of that run
```

`manifest` と `outputs` では、`--site SITE` を指定すると、登録済みサイトのゲートウェイと認証情報を
使ってマニフェストを読み取ります。明示的な `manifest --download DIR` にも、選択された同じクライアントが
使われます。`--site` を指定しない場合、サイトはすべての `r4 workflow` コマンドと同じ方法で選択されます
（[§13、どのサイトに送るか](13-cli-reference.md#workflows-r4-workflow)）。これらのコマンドは、デフォルトでは
マニフェストのメタデータを表示するだけです。ダウンロードオプションを指定しない限り、結果のバイト列が
ローカルに保存されることはありません。

`r4 workflow manifest EXEC_ID [--json]` は、サーバーが構築したネイティブファイルの結果マニフェストを
読み取ります。各出力について記録された `bucket` と `key` を、利用可能なメタデータとともに表示します。
ファイルをコピーすることも、すべてのファイルが 1 つの実行プレフィックスを共有すると仮定することも
ありません。`r4 workflow outputs EXEC_ID [--json]` は、サーバーが構築した別の出力マニフェストを
読み取ります。これには、ソースごとの出力と再生候補が含まれます。どちらのコマンドも既存の実行レコードを
調べるもので、新しい結果ストアを作成することも、新しいサーバー機能を必要とすることもありません。

`--download` を指定しない場合、`manifest` のテキスト表示は、マニフェストに記録されていれば、
出力のメタデータも示します。

- `media type:` は、出力のメディア（MIME）タイプです。
- `size:` は、出力のバイト単位のサイズです。コマンドはまず `size_bytes` を読み取ります。
  `size` を使用するのは、`size_bytes` がない場合です。
- チェックサムは、`sha256:` のようなアルゴリズムのラベルを付けて表示されます。ラベルは
  `checksum.algorithm` から、値は `checksum.value` から取得されます。
- `verification state:` は、出力について記録された検証状態です。

このメタデータ表示では、出力ファイルはダウンロードされません。ファイル自体を取得するには、
`--download DIR` を `r4 workflow manifest` に付けるか、`r4 workflow results ... --download DIR` を
使用します。

後で出力をダウンロードするには、既存のネイティブファイルの経路
`r4 workflow results EXEC_ID [--json] [--download DIR]` を使用します。例えば、
`r4 workflow results wf-XXXXXXXXXXXX --download ./results` です。このコマンドはネイティブの
結果マニフェストを読み取り、記載された各出力を、それぞれ記録されたバケットとキーから `DIR` に
ダウンロードします。そのディレクトリの下では、キーのパスが維持されます。
`--download` を指定しない場合、`results` はステップごとの出力キーと追加情報を表示します。つまり、
`manifest` と `outputs` は確認用のコマンドであり、ネイティブの出力を取得するのは既存の
`results --download` コマンドです。

`results --download` は、出力の場所を実行自体のレコードから取得します。そのため必要なのは実行 ID だけで、
準備処理が作成したバケットを指定する必要はありません。

制限事項：

- 確認の対象は、`stage_inputs` で宣言されたものだけです。バケットを自分で一覧表示するステップや、
  UMRS の外部で提供されるモデルは検出されません。
- スキップの規則は、サイズが同じであることだけです。変更されたファイルでもサイズが同じなら
  再送されません。バケットから削除するか、別のキーを使用してください。
- `--download` が取得するのは、ステップが書き込んだものです。モデルサービスが入力キーの横に書き込む
  オブジェクトは、`runs/<id>/` の外にあります。
- ワークフローが取り込みトリガーで監視しているバケットにアップロードすると、そのワークフローも
  開始されます。
- `--site`（自分の HPC アカウントでの実行）を指定した場合、準備処理は行われますが、
  `--download` は機能しません。

### 多数のファイルに対するワークフローの実行

ワークフローは、数百から数千のファイルの選択を受け取れます。ワークフローの作成者が
`workflow.json` で次のように宣言します。

```json
"selection": {"param": "videos", "form": "refs", "accept": [".mp4"], "mode": "chunked"}
```

`"mode": "chunked"` の場合、サーバーは選択をチャンクに分割し、1 つの親実行の下で
チャンクごとに 1 つの実行を開始します。利用者は親を開始し、親を監視します。

```bash
# upload a folder and give the upload a name
r4 intake push ./videos --bucket alice.mylab.videos --batch june-videos

# plan: nothing runs; the last line says how many runs it makes
r4 workflow plan video-features --input-batch june-videos -o plan.json
# plan written: plan.json
# chunks       : 3 runs for 450 objects (200, 200, 50)

r4 workflow commit video-features --plan plan.json
r4 workflow status <execution-id>
```

- **分割の方法。** 1 つの実行が受け取るファイル数（既定は 200）とバイト数はサイトが
  決めます。ワークフローは `chunk_items`、`max_items`、`max_total_bytes` で、より小さい
  上限を設定できます。実際の実行数が分かるのはプランだけです。1 つの選択は最大 10,000
  ファイル、最大 500 実行です。
- **同時に動く数。** 1 人の利用者のチャンクが同時に動く数はサイトが制限します。
  残りは `submitted` のまま待ちます。
- **監視。** 親に対する `status`、`watch`、`results` は、各チャンクの番号、ファイル数、
  状態、実行 ID を一覧表示します。チャンクの実行 ID を同じコマンドに渡すと、その
  ステップと出力を確認できます。`--json` には `chunks` が加わります。一覧が端末の
  高さを超える場合、`watch` は失敗、キャンセル、実行中のチャンクを先に表示し、残りの
  数を示します。
- **終了コード。** 親に対する `status`、`watch`、`results` と `trigger --wait` は、親が
  失敗またはキャンセルされた場合に 1 を返します。親はすべてのチャンクが終わると終了し、
  1 つでも失敗したチャンクがあれば失敗になります。
- **失敗した後。** `status` は、失敗またはキャンセルされたチャンクだけを再実行する
  コマンド `r4 job reproduce <parent-job-id>` を表示します。
- **キャンセル。** 親に対する `r4 workflow cancel <execution-id>` は、まだ終わっていない
  すべてのチャンクをキャンセルします。
- **ダウンロード。** 親に対する `r4 workflow results <execution-id> --download DIR` は、
  すべてのチャンクの出力を取得します。`trigger --download DIR` は、チャンクごとに
  `DIR/chunk-0`、`DIR/chunk-1` のような別々のフォルダーに保存します。

ファイルは `--select s3://BUCKET/KEY`（繰り返し可）または `--select-from FILE` でも
指定できます。Web アプリでは、Media ページの **Run** ペインに分割の予定が表示され、
開始後は親と各実行へのリンクが表示されます。**Refresh runs** で状態を読み直します。

**まだ検査されていないファイル（2026-12-25）。** 実行が受け取るのは、プラットフォーム自身がチェックサムを
計算したファイルだけです。古いファイルにはチェックサムがないことがあり、新しいアップロードの検査はまだ
実行中のことがあります。そのようなファイルを選択すると、`trigger` と `commit` は実行を開始しません。
プラットフォームは検査をキューに入れ、検査ジョブの名前とともに `selection.input_verifying` を返します。
`r4 workflow trigger` と `r4 workflow run` はその旨を表示して最大 10 分待ち、検査が終わると実行を開始します。
Ctrl-C で待機を中止できます。その場合、実行は開始されておらず、検査は続きます。`commit` の場合は、検査の終了を
待ってからプランを作り直し、新しいプランをコミットしてください。

- `plan` は何もキューに入れず、`selection.input_unverified` を返します。同じ選択を `r4 workflow trigger` で
  1 回送信してください。検査がキューに入り、未検査のファイルがある間は実行は開始されません。
- 1 回のリクエストで検査するのは最大 100 ファイルです。残りは、選択をもう一度送信すると検査されます。
- 検査に 3 回失敗したファイルは以後拒否され、メッセージに理由が示されます。ファイルをもう一度アップロード
  してください。

**結果の記録先（2026-12-25）。** 実行の結果は、プロジェクト自身のナレッジグラフに追加されます。
別のグラフを使うには、その ID または名前を指定します。

```bash
r4 workflow trigger protein-analysis --graph screening-2026
r4 workflow plan protein-analysis --graph screening-2026 -o plan.json
```

指定できるのは、同じプロジェクトのアクティブなグラフか個人グラフで、現在も実行の終了時も自分が書き込める
ものです。そうでない場合、コマンドはその旨を表示し、何も開始しません。プランはグラフを保持するため、
`commit` にオプションは不要です。古いサーバーはこのオプションを認識しません。その場合、`plan` と `trigger` は
その旨を表示し、何も開始しません。Python からは `client.workflows.trigger(..., graph_id=...)`
を使います。

チャンクに分割する選択は、利用者自身の HPC アカウントでは実行できません。1 つの署名が
対象とするのは 1 つの実行だけだからです。チャンク分割や入力バッチに対応していない
サーバーは、プランを拒否し、その理由を示します。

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

### 実行のサービング状態

`r4 workflow status`（2026-12-05）は、モデルエンドポイント上で動く各ステップについて、そのステップが使うエンドポイント、その状態、あとどれだけ提供を続けるかも表示します。残り時間を含むすべての事実は UMRS が計算し、
`r4` はそれを整形するだけで、自分の時計は読みません。

```text
$ r4 workflow status 3f9c2a61
execution_id : 3f9c2a61
status       : running
workflow     : cell-seg@1.4.0
progress     : 40.0%

L0 ● [STEP] fetch
L1 ◐ [STEP] segment ← fetch
     └ serve: ● READY sam3.1/fp16 1h12m left
L1 ◐ [STEP] measure ← fetch
     └ serve: ◦ WAITING qwen3-32b · PROVISIONING · gives up in 40m
L2 ○ [STEP] report ← segment, measure
     └ serve: ◦ PLANNED any llm model

serving (2 endpoints · 1/2 ready)
  STATE           MODEL        REMAINING     KEEP           ORIGIN   ENDPOINT  STEPS
  ● READY         sam3.1/fp16  1h12m left    run            started  ep-7f3a   segment
  ◦ PROVISIONING  qwen3-32b    window@ready  run (default)  started  ep-91bc   measure
  extend: r4 endpoint extend ep-7f3a --by 30m
```

**バッジの読み方。** `<glyph> <STATE> <model>[/<variant>] [<time>]`。状態が先頭に来るため、狭い端末で切り詰められるのはモデル名で、状態は切れません。時間は次のいずれかです。

- `1h12m left`：ウィンドウが進行中のハードデッドライン付きエンドポイント。
- `window@ready`：まだ起動中のハードデッドライン付きエンドポイント。ウィンドウは準備完了時に始まります。
- `idle 40m`：ハードデッドラインのないエンドポイント。その時間アイドルが続くと期限切れになります。
- 表示なし：エンドポイントがもう提供していない場合。

エンドポイントを待っているステップは
`◦ WAITING <model> · <endpoint state> · gives up in 40m` と表示されます。能力だけを要求するステップは `◦ PLANNED any llm model` と表示されます。エンドポイント行には、` · ` で区切って次が付きます：`keep:run`、`keep:window`、または `keep:service`（ワークフローが選ばなかった場合は `(default)`、誰かが保持した後は `(kept)`）、`shared`、`reused`、そして `release pending` または `releasing`。

**状態。**

| 記号 | 状態 | 意味 |
|---|---|---|
| `◦` | PENDING、PROVISIONING、STARTING、QUEUED、PLANNED、WAITING、DEFERRED | まだ提供していない |
| `●` | READY | 提供中 |
| `⊘` | DEGRADED、NOT VISIBLE | 提供が不調、または閲覧権限がない |
| `■` | DRAINING、EXPIRED、STOPPED、GONE、NOT RUN | もう提供していない、またはステップが実行されなかった |
| `✗` | FAILED、REFUSED、NO ROUTE、GAVE UP | エンドポイントのためにステップが失敗した |
| `✓` | HOSTED | この実行が起動していない外部エンドポイント |

遅延したステップには `· after <gate>`（エンドポイントが待つゲート）が付きます。

**起点と可視性。** ORIGIN は何が起きたかを示します：`started`（この実行がエンドポイントを起動した）、`reused`（すでに提供中だった）、`planned`、
`refused`、`external`、`gone`、または `unknown`。行のどこまでが見えるかは、そのエンドポイントに対する実行の権限で決まります。

- **full**：実行のプロジェクトのエンドポイントで、実行ユーザーが管理できるもの。エンドポイント ID とエラーを含め、すべての項目が表示されます。
- **shared**：実行が使えるが所有していないエンドポイント（他のユーザーのもの、またはサービスレプリカ）。状態と残り時間だけが表示され、ORIGIN は `shared`、ENDPOINT は `-` になります。
- **hidden**：実行が使えないエンドポイント。モデル名だけが
  `⊘ NOT VISIBLE` として表示されます。

管理者にも、実行が見たものだけが表示され、それ以上は表示されません。`r4` 自身もこの規則を適用します。サーバーが shared や hidden の行にエンドポイント ID やエラーを送ってきても、`r4` はそれを表示しません。

**表の幅。** 100 桁以上では 7 列の表になります。70 から 99 桁では ORIGIN と ENDPOINT を省き、そのぶん KEEP のセルに `shared` または `reused` も表示します。70 桁未満では各エンドポイントが 2 行になります。どの幅でも、該当する場合は KEEP のセルの末尾に `release pending` または `releasing` が付きます（`run · release pending`）。full 行のエラーは、その下にインデントした `error:` 行として表示されます。見出しは実行が提供するエンドポイントの数とそのうち準備完了の数を示し、ホスト型（外部）エンドポイントは別に数えます：`serving (2 endpoints · 1/2 ready · 1 hosted)`。

**ヒント。** ウィンドウが進行中の自分のハードデッドライン付きエンドポイントには、表に `extend: r4 endpoint extend <endpoint-id> --by 30m` が表示されます。実行が終わった後もある行が `keep:window` または保留中の解放を持つ場合、見出しの末尾に `(as of run end)` が付き、続けて `now: r4 endpoint list` が表示されます。エンドポイントはまだ提供している可能性があり、現在の状態は [エンドポイントのライフサイクル](06-endpoints.md#endpoint-lifecycle)
で確認できます。サービングのほかの行はすべて端末の幅で切り詰めますが、ヒントの行は切り詰めません。そこからコピーするコマンドが欠けないようにするためです。

**実行時の上書き（2026-12-05）。** `r4 workflow run|trigger` には、その実行が起動するエンドポイントに対する 2 つのフラグがあります。`--serve-for 2h` はそれらの提供時間枠を設定し、各ステップの `serve` を置き換えます。上限のあるサイトは、上限を超える時間枠をトリガーの時点で拒否します。`--keep-endpoints` はそれらを `keep:window` にします。実行の後に停止せず、時間枠が終わるまで提供を続けます。実行が始まった後で 1 つのエンドポイントだけを残すには、そのエンドポイントの所有者（または管理者）が `r4 endpoint keep <endpoint-id>` を実行します。その後は時間枠まで提供を続け、`extend` や `down` もこれまでどおり使えます。実行は、自分が起動していないエンドポイントを停止しません。

**通知。** このビューを返すサーバーでは、サービングするステップがない実行にサービングの行は何も表示されません。それ以外でビューが得られない場合は、表の代わりに 1 行が表示されます。

- `serving: not reported by this server`：UMRS がこのビューより古い。ヘッダーと DAG は表示されます。そのようなサーバーはビューを一切返さないため、サービングの有無にかかわらず、すべての `status` にこの行が付きます。
- `serving: newer format (v2), update r4`：UMRS が、この `r4` が読めるより新しい形式のビューを送っている。
- `serving: detail unavailable (run record not in memory)`：実行のレコードが UMRS のメモリから消えている。
- `serving: detail unavailable (server error)`：UMRS がビューの構築に失敗した。ステータスの残りは表示されます。

**再起動の制限。** このビューは UMRS メモリ上の実行レコードから作られます。UMRS の再起動後、データベースから復元された実行は
`run record not in memory` と表示されます。その実行が起動したエンドポイントはウィンドウを保持しており、
`r4 endpoint list` で確認できます。

**ほかのコマンド。**

- `r4 workflow status --json` は既存のキーを保ったまま、`serving`（サーバーが送ったブロックそのもの、古いサーバーからは `null`）と `steps`（`name`、
  `status`、`depends_on`、`layer`、`serving`）を追加します。ステップの `status` はサーバーが使う語そのもの（`succeeded`、`running` など）です。
- `r4 workflow status --watch`（または `r4 workflow watch`）は、バッジ付きの DAG を再描画し、実行が終わった時点でサービングの表を 1 回表示します。
  `--no-graph` を付けると、代わりにサービングするステップとそのバッジを一覧表示します。
  `--json` はポーリングごとに JSON オブジェクトを 1 つ出力します（NDJSON）。
- `r4 workflow logs` は、エンドポイントのために失敗したステップの下に `endpoint for <model>: NO ROUTE`、`GAVE UP`、または
  `REFUSED` を表示し、ステップのエンドポイント待ちについて 1 行を表示します。待機をあきらめた場合は
  `waited 12m for an endpoint`、エンドポイントが用意できた場合は `waited for an endpoint (the step time includes the wait)`
  （その待ちの終了時刻はレコードに残りません）、まだ待っている間は `waiting for an endpoint` です。
- `r4 workflow show --graph` は、ステップのエンドポイントポリシーをその下に表示します：
  `└ serve: sam3.1 · serve:2h00m · start:after_gate lead:10m · keep:run`。

## ジョブ

ジョブは、UMRS の永続ジョブシステムによって追跡される個々の作業単位です。ワークフローはジョブを作成しますが、ジョブは単独でも存在できます。

### データ準備完了の通知と永続ジョブを対応付ける

オブジェクトをバケットにアップロードした後、UMRS の既存の **HTTPS** ハンドオフを通じて、
それらの準備が完了したことを宣言します。オブジェクトごとに `--key`、`--size`、`--sha256` を
組にして繰り返し指定します。例えば、次の例では、5 バイトのオブジェクト 1 つとその SHA-256
ダイジェストを宣言します。

```console
$ r4 bucket ready my-user.my-project.inputs \
    --key inputs/hello.txt \
    --size 5 \
    --sha256 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
request_id: req-data-ready-123
job_id: job-data-ready-456
```

変化しない `request_id` は、この投入を後のジョブ表示と対応付けます。
`job_id` は、関連付けられた永続ジョブを識別します。両方の ID を保管してください。リクエスト
ID は永続ジョブ ID の代わりにはなりません。`--json` を `r4 bucket ready` に付けると、
人が読むための要約ではなく、完全な応答が表示されます。

同じリクエスト ID と永続ジョブの状態を調べるには、次のコマンドを使用します。

```bash
r4 job list --json
r4 job describe JOB_ID
```

JSON のジョブ一覧の各オブジェクトには、`request_id` と `job_id` が含まれます。
`JOB_ID` は、返されたジョブ ID に置き換えてください。`r4 job describe` は `Request ID` を
`Status` とともに表示するため、元の投入と永続ジョブの現在の状態を結び付けられます。

### ジョブの種類

| 種類 | 説明 |
|------|-------------|
| `endpoint_provision` | mini-RiVault モデルサンドボックス内でのモデルエンドポイントのプロビジョニング |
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

# Retry a failed job
r4 job retry <job-id>
```

強制キャンセルする独立した機能はありません。`r4 job cancel --force` は CLI
互換性のために解析されますが、無視されます。通常の `r4 job cancel
<job-id>` コマンドを使用してください。

### 実行前にジョブスクリプトをプランする

プランは、何かを開始する前に、ジョブスクリプトが何を使用するかを示します。UMRS が
プランに署名し、コミットできるのは署名済みのプランだけです。プロジェクトは、すべての
スクリプトジョブにプランを必須とすることができます。その場合、プランなしの投入は
`jobs.plan_required` で拒否されます。

```bash
# Show the plan and save it. Nothing runs.
r4 job plan /work/run.sh \
  --sbatch-args="--partition=gpu --gpus=1 --time=02:00:00" \
  --max-attempts 2 --output plan.json

# Start the job of the saved plan
r4 job commit --plan plan.json
```

パスは、サイト上でのスクリプトの絶対パスです。`r4` はファイルをコピーしません。プランは、
サイト、引数で指定したパーティションとアカウント、GPU 数、実行時間、全試行を合計した
GPU 時間を示します。15 分以内にコミットしてください。同じプランを再度コミットすると、
同じジョブが返されるため、応答が失われた場合は再度コミットしてください。

`r4 job commit` は、ジョブを開始する前に署名済みのプランを表示し、確認を求めます。
端末以外で実行する場合は `--yes` を指定してください。

- **プランの対象はパスと引数であり、ファイルの内容ではありません。** 各試行は、投入時点の
  ファイルの内容を実行します。
- **UMRS は `#SBATCH` 行を読みません。** 引数で `--time`、`--partition`、および GPU 要求を
  1 つ（不要な場合は `--gpus=0`）指定してください。指定しないと `estimate_complete` が
  false になり、`r4` は、ジョブが `max_gpu_hours` を超えて使用する可能性があると警告します。
- `cpus: not determined` は、ジョブが使用する CPU 数が引数からは決まらないことを意味します。

チャットでは、アシスタントが `job_plan` ツールと `job_commit` ツールで同じことを行います。
`job_plan` は、プランモードでも確認なしで実行されます。`job_commit` は署名済みのプランを
表示し、承認を求めます。autopilot では誰にも確認しないため、UMRS は自動コミットに関する
プロジェクトの上限内でのみジョブを開始します。アシスタント自身が `r4 job commit` を
実行することはできません。

| 拒否 | 対処 |
|---------|------------|
| `jobs.plan_expired`、`jobs.plan_stale` | 再度プランします。プランが古いか、ジョブが使用する内容が変わっています |
| `jobs.plan_invalid` | 再度プランし、プランファイルを編集しないでください |
| `jobs.plan_mismatch` | プランを作成したユーザーとプロジェクトでコミットします |
| `jobs.auto_commit_refused` | チャットモードまたは `r4 job commit` で、自分でプランを承認します |
| `jobs.plan_unsupported` | サーバーが `r4` より古いバージョンです。UMRS の更新を運用者に依頼してください |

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

### 1 つのレシピの表示

```bash
r4 recipe show ./my-recipe.yaml
r4 recipe show ./my-recipe.yaml --json
```

`show` は、1 つの完全なローカルレシピを調べます。レシピの実行、コンパニオンセッションの作成、
UMRS への接続は行いません。テキスト表示には、モデル、ツール、実行上限、型付きパラメーター
（必須かどうか、デフォルト値、説明）、および指示とプロンプトの全文が含まれます。`--json` は、
同じ定義をソースパスも含む 1 つの JSON オブジェクトとして出力します。検出されたすべてのレシピの
要約には、`r4 recipe list` を使用してください。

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

cron の照合は、標準的な暦日の規則に従います。曜日の `0` は日曜日、`1` は月曜日です。
日と曜日の両方が制限されている場合（どちらも `*` ではない場合）、いずれかのフィールドが一致すれば、
その日付は一致します。日と曜日のどちらかが `*` の場合は、もう一方のフィールドが一致する必要があります
（標準的な AND の動作）。月、時、分も常に一致する必要があります。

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

# Jobs: choose an ID only when the corresponding list contains a match
jobs = client.jobs.list(status="running")
if jobs:
    job_id = jobs[0].job_id
    job = client.jobs.get(job_id)
    client.jobs.cancel(job_id)

failed_jobs = client.jobs.list(status="failed")
if failed_jobs:
    client.jobs.retry(failed_jobs[0].job_id)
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
