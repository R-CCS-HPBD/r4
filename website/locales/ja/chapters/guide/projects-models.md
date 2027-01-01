<!-- r4-source-sha256: f96e50b586ec7505a4014fd906013926d4b1272310d6144ffd27e907027fbeba -->

# 5. プロジェクトとモデル

## プロジェクト

プロジェクトは、チームや研究グループのための分離されたワークスペースです。登録済みプロジェクト、
メンバーシップ、サーバー側のリソースは UMRS が所有します。R4 は、ローカルでのプロジェクト選択と
コマンドのためのクライアントです。プラットフォームのすべてのリソース（データ、モデル、エンドポイント、ワークフロー）は、プロジェクトをスコープとします。

### プロジェクトコマンド

```bash
# List all projects
r4 project list

# Create a new project (on this machine)
r4 project create mylab-r4 --name "My Lab Research"

# Register it on the platform (server), once
r4 project register mylab-r4 --name "My Lab Research"

# Switch active project
r4 project switch mylab-r4

# Show current project
r4 project current

# Delete the local project configuration
r4 project delete mylab-r4
```

`r4 project delete` が削除するのは、ローカルのプロジェクト設定だけです。
プラットフォームサーバー上のプロジェクト、そのメンバーシップやデータの
登録解除・削除は行いません。

ログインコマンド `r4 auth login` の実行後、`r4 project list` には次のプロジェクトが表示されます。
- 自分が所有するプロジェクト。
- 管理者が自分を追加したプロジェクト（`umrs-server admin user add-to-project`）。
- 自分がサークルを保持しているプロジェクト。

`r4 project switch` を実行すると、後続のリクエストはそのプロジェクト内で処理されます。自分が所有するプロジェクト、
または自分が追加されたプロジェクト内で作業できます。サークルだけを保持している場合は、
プロジェクトと自分のサークルに共有されている内容を表示できますが、そのプロジェクト内で作業することはできません。
ゲートウェイは各リクエストを現在のメンバーシップと照合するため、
プロジェクトに追加されても新しいトークンは不要です。自分がメンバーではないプロジェクトからは、
`403 project_not_member` が返されます。

### プラットフォームへのプロジェクト登録

*2026-11-03 に追加。*

`r4 project create`（およびコンソールの `/project create`）は、
**自分のマシン上にのみ**プロジェクトを作成します。プラットフォームはまだそのプロジェクトを認識していないため、
その中のループ、ジョブ、ナレッジからは `403 project_not_member` が返されます。次のコマンドで一度だけ登録してください。

```bash
r4 project register mylab-r4 --name "My Lab Research"
```

コンソールでは `/project register mylab-r4` を実行します。サインインしているユーザーは誰でも
プロジェクトを登録でき、実行したユーザーがその所有者になります。コマンドを繰り返しても
安全です。ID がすでに他の誰かに所有されている場合は、その旨がコマンドで表示されるので、
別の ID を選んでください。登録しても現在のプロジェクトは切り替わりません。他の誰かの
プロジェクトで作業するには、代わりにその所有者（または管理者：
`umrs-server admin user add-to-project <user> <project>`）に追加してもらってください。

**プロジェクト作成クォータ（2026-12-02。上限は 2026-12-04 に引き上げ）。**
アカウントが所有できるアクティブなプロジェクトは、共有プラットフォーム全体で
**デフォルト 30 件**です（2026-12-04 までは 5 件でした）。自分が所有するプロジェクトを
取り除くには、`r4 project owned` で自分のプロジェクトを確認し、`r4 project retire <id>` で
廃止（retire）します。廃止すると、そのプロジェクトのメンバーはアクセスできなくなり、作成枠が
1 つ空きます。データは保持され、その ID は再利用できません。`r4 project delete` は、
自分のマシン上のプロジェクト設定を消すだけです。メンバーとして参加しているだけの
プロジェクトと、廃止済みのプロジェクトはカウントしません。管理者がユーザーに代わって作成する
場合も、管理者ではなく、そのユーザーの上限を消費します。すでに存在する ID の再登録は、
上限に達していても安全に行えます。プロジェクトを廃止すると作成枠が空きますが、
その tombstone は削除されません。上限を超える新規作成には、HTTP 429
`quota.active_projects_exceeded` が返されます。デプロイメントでは
`UMRS_ACTIVE_PROJECTS_PER_USER_MAX` で変更でき、`0` は無制限です。この上限はサーバーへの
永続登録だけに適用され、ローカルの `r4 project create` の記録とプロジェクトメンバーシップ
には適用されません。

### プロジェクトのスコープ

ほとんどのコマンドは `--project` を受け付け、アクティブなプロジェクトを上書きできます。

```bash
r4 rag upload paper.pdf --project team-alpha
r4 model list --project team-alpha
r4 job list --project team-alpha
```

### データクラス：マシン外へ送信してよいもの

*2026-10-16 に追加。*

デプロイメントに記録されているプロジェクトには、**データクラス**があります。
このクラスは、そのプロジェクト内でチャットの実行、研究ループの実行、ジョブの開始を行う際に、
どのモデルプロバイダーがプロジェクトのデータを受け取ってよいかを決定します。

自分で `r4 project create` だけを使って作成したプロジェクトは、自分のマシン上にのみ存在します。
デプロイメントにはその記録がないため、データクラスもありません。
そのプロジェクトについて何も拒否されず、`r4 project data-class get` では
プロジェクトが見つからないと報告されます。このようなプロジェクトに機微なデータを入れる前に、
プラットフォームへ登録してください（`r4 project register <project>`。上記の
「プラットフォームへのプロジェクト登録」を参照。*2026-11-03 に訂正*：以前は
管理者に依頼するよう記載していましたが、サインインしているユーザーなら誰でも登録できます）。
スタンドアロンスタックでは、`./r4-local register <user> <project>` がプロジェクトを作成し、
作成されたプロジェクトが `standalone` ソースで使用するプロジェクトになります。

| クラス | プロジェクトのモデルを実行してよい主体 |
|---|---|
| `sensitive` | プラットフォーム自身のモデル、**所属機関のプロバイダー**（デプロイメントがそのリストを保持。RIKEN では Rikyu）、**自分のマシン上**で実行されているモデル（例：`localhost` 上の ollama） |
| `non_sensitive` | 上記のすべてに加え、自分のキーを使用する**パブリックおよび商用プロバイダー**（OpenAI、Gemini、Anthropic など） |

- クラスターサイトなどの共有デプロイメントは、新しいプロジェクトを
  `sensitive` として記録します。
- 自分のマシン上のスタンドアロンスタックは、新しいプロジェクトを `non_sensitive` として記録します。
  データはすでに自分のマシン上にあり、自分が唯一のユーザーであるためです
  （[第 29 章](29-standalone-deployment.md)）。そのデータを商用プロバイダーへ
  送信してはならない場合は、そのプロジェクトのクラスを制限してください。
- どのサービスを「所属機関のプロバイダー」とみなすかを決定できるのは、
  デプロイメントを運用する人だけです。ソースに自分で所属機関の印を付けることはできません。
  それ以外のアドレスで追加したソースは、パブリックとして扱われます。
- 「自分のマシン上」かどうかはアドレスだけから判断されます。`localhost`、
  対象は `127.x.x.x` アドレスまたは `::1` です。R4 は、そのアドレスにあるプログラムが
  データをどう処理するかを把握できません。商用プロバイダーへのローカルリレーや `ssh -L` トンネルも、
  自分のマシン上として扱われます。このような宛先を
  `sensitive` プロジェクトに指定しないでください。
- ユーザー名やパスワードを含むモデルアドレス
  （`http://user:pass@localhost:4000`）は、自分のマシン上であっても常にパブリックとして扱われます。
  代わりに、キーをそのソースの API キーとして渡してください
  （[第 11 章](11-sources.md)）。
- 接続先アドレスを自身で選択するクラウドサービスのソース、例えば
  Amazon Bedrock は、登録時にどのアドレスを指定しても、常に
  パブリックとして扱われます。

#### プロバイダーが拒否される場合

プロジェクトが `sensitive` である場合、パブリックまたは商用プロバイダーは、
**何も送信される前に**拒否されます。

- **自分のマシン上。** R4 は、次で始まるエラーで停止します。
  `Public inference route '<source>' refused: the active project is data_class=sensitive`。
  このメッセージには、拒否されたソースと、クラスの制限を緩和するコマンドが示されます。
- **リモートセッション内。** パブリックプロバイダーのキーを持ち込む場合、
  セッションは開始されません。エラーは `source_class_refused` であり、拒否された
  ソースの名前が示されます。
- **プラットフォームのモデルプロキシ経由。** リクエストは
  `source_class_refused` で拒否されます。

対処方法は次のとおりです。

1. プラットフォームのモデルの 1 つ
   （`model@<platform-source>`。[第 11 章](11-sources.md)を参照）、所属機関のプロバイダー、
   または自分のマシン上のモデルなど、そのプロジェクトで許可されているモデルを使用します。
2. そのプロバイダーへデータを送信しても本当に問題ない場合は、プロジェクトの所有者に
   クラスの制限緩和（後述）を依頼します。

#### クラスの確認または変更

```bash
r4 project data-class get mylab-r4                  # the class, and what it allows
r4 project data-class set mylab-r4 sensitive        # narrow: takes effect at once
r4 project data-class set mylab-r4 non_sensitive \
  --confirm 'mylab-r4 non_sensitive'                # widen: typed confirmation
```

- クラスを変更できるのは、プロジェクトの所有者または管理者だけです。
- デプロイメントはクラスの変更をすべて記録します。記録されるのは、変更者、
  対象プロジェクト、変更前後のクラスです。
- **制限強化**で `sensitive` にする場合、確認は不要です。
- **制限緩和**で `non_sensitive` にすると、プロジェクトのデータがパブリック
  プロバイダーへ送信される可能性があるため、表示どおりの正確な文字列、つまりプロジェクト名と新しい
  クラスを入力して確認する必要があります。ターミナルでは、R4 がその入力を求めます。
  スクリプトでは `--confirm` で渡してください。入力がない場合、または他の文字列を指定した場合は、
  何も変更されません。
- プロジェクト名を省略すると、どちらのコマンドも現在のプロジェクトを使用します。
- 別のデプロイメント上のプロジェクトでは、先頭に `R4_SOURCE=<source>` を付けます。
  例：`R4_SOURCE=standalone r4 project data-class get default`。

## モデル

モデルレジストリは、スコープ付きのアクセス制御を用いて、LLM、埋め込み、ビジョンモデルを管理します。

### モデルのスコープ

| スコープ | 所有者 | アクセス |
|-------|-------|--------|
| `system` | 管理者 | すべてのユーザー（読み取り） |
| `project` | プロジェクト管理者 | プロジェクトメンバー |
| `user` | ユーザー | 所有者のみ |

### モデルの一覧表示

```bash
# List all visible models
r4 model list

# Filter by scope
r4 model list --scope system
r4 model list --scope project

# Filter by type
r4 model list --type llm
r4 model list --type embedding
r4 model list --type vision

# Filter by status
r4 model list --status available
r4 model list --status staging
```

### モデル情報

```bash
r4 model info Qwen/Qwen2.5-7B-Instruct
```

### HuggingFace からのモデルのステージング

管理された UMRS ダウンロードジョブを使用して、HuggingFace Hub からモデルをステージングします。

```bash
# Stage a model (registers and initiates download)
r4 model stage Qwen/Qwen2.5-7B-Instruct \
  --name my-qwen \
  --scope project

# Stage with default name
r4 model stage Qwen/Qwen2.5-7B-Instruct

# Check staging job status
r4 job list
```

> **重要：** モデルのダウンロードは、パブリック egress が許可される唯一の操作です。推論コンテナーは常にオフラインです（`TRANSFORMERS_OFFLINE=1`）。

### 事前ステージング済みモデルの登録

ファイルシステム上にすでにあるモデルを登録します。

```bash
r4 model register my-local-model \
  --path /shared/models/my-model \
  --scope project \
  --type llm

# For vision models with BentoML backend
r4 model register sam3 \
  --path /shared/models/sam3 \
  --type vision \
  --backend bentoml \
  --service-kind bentoml_vision
```

### 公開と削除

```bash
# Publish a staged model to a project (make available for project members)
r4 model publish my-qwen --project mylab-r4

# Delete a model
r4 model delete my-qwen
```

## モデルの使用

モデルが利用可能になったら、任意のコマンドでそのモデルを使用できます。

```bash
# Chat with a specific model
r4 chat "Hello" --model my-qwen

# Provision an endpoint for a model
r4 endpoint up --model my-qwen

# Set as default in your profile (this is a login: it can open the browser)
r4 auth login --model my-qwen

# Set the active chat model (shortcut)
r4 model use my-qwen

# Bind a model to a named source for cross-source routing
r4 model route my-qwen my-hpc

# Auto-detect capabilities from model files (context len, tool support, ...)
r4 model detect my-qwen
```

## Python SDK

```python
from r4 import Client

client = Client()

# List model names (list_models returns strings, not metadata objects)
models = client.list_models()
for model_name in models:
    print(model_name)

# Chat with a specific model
response = client.chat("Hello", model="my-qwen")
```

## 次のステップ

- [第 6 章 — エンドポイント](06-endpoints.md)
- [第 7 章 — RAG](07-rag.md)
