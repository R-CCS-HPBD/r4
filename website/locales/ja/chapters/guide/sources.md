<!-- r4-source-sha256: f5b228585ed0fea688468b37ea252c892dc2a9d308c4cf4fb3b8d5dab32768ce -->

# 11. マルチソースルーティング

R4 は、自分のプラットフォーム、パブリッククラウド API、その他の OpenAI 互換サービスなど、複数の LLM バックエンドへ同時に接続できます。これらの接続は `source` システムで管理します。

## 概念

**ソース**とは、LLM バックエンドへの名前付き接続です。各ソースには次のものがあります。

- 名前（簡単に参照するため）
- URL（API エンドポイント）
- 種類（`platform` または `public`）
- オプションの認証（API キー、AWS 認証情報）

プラットフォームバックエンドでは、R4 のソースと UMRS の接続プロファイルは
同じデプロイメントを識別しますが、使用するクライアントが異なります。

- R4 は `~/.config/r4/sources.json` を読み取り、そのソースの
  Gateway URL へ HTTP リクエストを送信します。
- `umrs` は `~/.config/umrs/connections/<name>.json` を読み取り、
  ZMQ と HTTP の診断に使用します。
- `r4 source use <name>` は、両クライアントのデフォルトポインターを変更します。
  デプロイメントをロックしたり、別のコマンドが別のソースを対象にするのを
  妨げたりするものではありません。

ソース名はルーティング用のラベルであり、ホスト名ではありません。複数のソースで
同じホスト上の異なる URL プレフィックスを使用しつつ、それぞれ独立した Gateway と
UMRS のデプロイメント、レジストリ、スケジューラー、認証情報を対象にできます。

`site` と `local` という名前は r4 自身のために予約されています（2026-10-15）。
大文字小文字に関係なく、新しいソース行にこれらの名前を付けることはできません。
`r4 source add`、`r4 source add-ollama`、ログインが書き込むソース行、
コンパニオンの `source_add` ツールは、いずれもこれらを拒否します。以前に
同じ名前で書き込まれた行は、引き続き更新または削除できます。

### 各ソースが使用するのは自身の認証情報とアイデンティティだけ（2026-10-15）

あるソースへのリクエストには、そのソースに属するものだけが含まれます。これは、
`--source`、`model@source`、ソースをまたぐ `r4 endpoint`／`pool`／`health`、
コンパニオンの `source=` ツール、モデル一覧、スケールプローブを含む、
すべての経路に適用されます。

- **認証情報。** 最初に、`sources.json` 内にあるそのソース自身のキーが使われます。
  なければ、r4 は `R4_API_KEY_<NAME>`、またはそのソース自身の名前で保持された
  ログイン（`r4 login --profile <name>`）を使用します。ただし、そのログインに
  そのソースのデプロイメント向けとして作成された記録がある場合に限ります。
  別のデプロイメントを記録しているログイン、またはデプロイメントをまったく
  記録していないログインは使用されません。認証情報が見つからなければ、
  `Authorization` ヘッダーは送信されません。別のデプロイメントのログインが
  再利用されることはありません。これは、アクティブプロファイルのログインと
  `R4_API_KEY` にも適用されます（従来の `R4_GATEWAY_URL` に関する 1 つの例外は後述）。
- **プロジェクトとユーザー。** 別のデプロイメント上のソースには、そのソース自身の
  `project` があれば、それが送信されます。なければ `X-Project-ID` ヘッダーは
  送信されません。`X-User-ID` ヘッダーは、そのソース自身のトークンに記載された
  ユーザーになります。アクティブなデプロイメントのプロジェクトとユーザーが
  送信されることはありません。プロジェクトを操作するコマンド
  （`r4 project storage`、ナレッジ、RAG、アーティファクト）は、`--source` の
  指定下ではそのソースのプロジェクトだけを使用し、アクティブなデプロイメントで
  切り替えたプロジェクトは使用しません。
- **データプレーン。** `--source` は、ZMQ エンドポイントもそのソースの
  `--zmq-host`／`--zmq-port` へ移します。ZMQ セッションはそのソースに
  ソース自身のトークンで登録され、CURVE キーは専用のセッションファイルに保持されます。
  サブコマンドのない `r4 --source NAME` は、そのソースで Console v3 を開きます。
- **ログインの所属先。** プロファイルのログイン（または `R4_API_KEY`）が
  どのデプロイメント向けかを、r4 は次の順序で判断します。
  1. `r4 login`／`r4 auth login` が記録したゲートウェイ。2026-10-15 以降、
     すべてのログインには、指定した `--gateway-url`、トークンの `gateway_url`
     クレーム、またはプロンプトで入力した URL からその情報が記録されます。
     どれも指定しないログイン（パイプ経由の `--api-key-stdin` ログイン、
     プロンプトでの Enter）には、置き換え対象のログインが記録していた
     デプロイメントが引き継がれます。そのため、別のソースがアクティブな間の
     トークン更新でも所属先は変わらず、CLI には所属を変更する `--gateway-url`
     の行が表示されます。以前に何も記録されていない場合は、その時に r4 が
     使用したゲートウェイ（`R4_GATEWAY_URL` またはアクティブソース）が記録されます。
     組み込みの `http://localhost:8080` は、その 2 つのどちらかが明示した場合以外
     記録されません。プロファイルやリポジトリ TOML では、これが古いプロンプトの
     デフォルトとして残っていることが多いためです。記録できるものがなければ、
     所属先は不明のままです。
     `r4 init --gateway-url URL` は、次回のログインのゲートウェイを指定します。
     このコマンド自体が認証情報を保存しない場合、そのプロファイルでゲートウェイを
     指定しない次回のログインは `URL` へ向かいます。以前に記録されたゲートウェイや、
     `R4_GATEWAY_URL` または `R4_SOURCE` のゲートウェイではありません。有効な OIDC ログインを
     見つけただけのログインは、それを作成された場所にそのまま保持し、CLI が
     その旨を表示します。`r4 init` 自体が認証情報を保存し、使用中のプラットフォームが
     置き換え対象の OIDC ログインを指定していた場合は、そのプラットフォームソースも
     `URL` へ移ります。
  2. 保存されたトークンの `gateway_url` クレーム。
  3. `R4_GATEWAY_URL` が設定されている場合、プロファイルの `gateway_url` が
     登録済みプラットフォームデプロイメントであり、かつ `R4_GATEWAY_URL` が
     別の登録済みデプロイメントであるときは、プロファイルの値を使用します
     （プロファイルが `http://localhost:8080` だけを指定している場合を除く）。
  4. `R4_GATEWAY_URL`。
  5. プロファイルの `gateway_url`。登録済みプラットフォームソースがその
     デプロイメントである場合に使用します。
  6. 保存されたアクティブソースがない場合は、プロファイル自身が使用するゲートウェイ。

  ソースがアクティブな間は、リポジトリの `.r4/*.toml` にある `gateway_url` が
  所属先を決定することはありません。
- **アクティブソース。** アクティブソースが自分のログインの所属先デプロイメントで
  ない場合、そのソースはプロファイルのログイン、プロジェクト、ユーザーを継承しません。
  そのソース自身のキー、ZMQ エンドポイント、そのトークンに記載されたユーザー
  （または `UMRS_USERNAME`）が使われ、プロジェクトは次の順序で決まります。
  `R4_PROJECT_ID`、次に `r4 project switch` で選択されたプロジェクトのうち
  このデプロイメントを記録しているもの（`r4 project create --gateway URL`）、
  最後にそのソース自身の `project` です。ソース自身の認証情報がなければ、
  r4 は認証情報を送信しません。ログインの所属先を判断できず、かつ複数の
  プラットフォームデプロイメントが登録されている場合も、そのログインの情報は
  何も移されません。プラットフォームデプロイメントが 1 つだけなら、ログインは
  従来どおり使用されます。そのようなソースに送信されないプロジェクトを
  `r4 project switch` が選択した場合には、その旨と、プロジェクトを送信する
  `r4 source set` の行が表示されます。
- **ログイン自身のデプロイメント。** プロセスが別のソースを対象としている間でも、
  自分のログインの所属先デプロイメントへのリクエスト（`--source a`、
  `model@a`、`r4 health --all`）には、そのログインと、そのプロジェクト、
  ユーザーが引き続き含まれます。
- **`R4_GATEWAY_URL`。** ログインが別のデプロイメントに属する場合（上記 1～3）、
  その認証情報、プロジェクト、ユーザーは `R4_GATEWAY_URL` へ送信されません。
  その URL の登録済みプラットフォームソースには、そのソース自身のキーが使われます。
  これとともにエクスポートされた `R4_API_KEY` は保持されます。両者は明示的な
  ペアだからです。明示的な `R4_SOURCE` は `R4_GATEWAY_URL` より優先されるため、
  `export R4_SOURCE=standalone` はサイトの `rccs.env` と併用できます。
  従来の例外として、何も記録していないログイン（2026-10-15 より前に、不透明な
  トークンまたは OIDC トークンで作成）では、上記 3 で別の所属先が決まらない限り、
  従来どおり `R4_GATEWAY_URL` へ送られます。r4 は、未登録の `R4_GATEWAY_URL`
  （例えばログインの所属先デプロイメントへの SSH フォワード）、未登録の
  プロファイル `gateway_url`、古いデフォルトの `http://localhost:8080` を、
  そのログインのデプロイメントと区別できません。`--gateway-url` を指定して
  再度ログインし、所属先を記録してください。
- **1 つのホスト、1 つのアドレス。** 同じアドレスの表記は 1 つのホストです。
  `localhost:8080` は `127.0.0.1:8080` と同じで、`127.1:8080` も同じです。
  その他のループバックアドレス（`127.0.0.2`、`[::1]`、`foo.localhost`）は、
  例えばリモートデプロイメントへの SSH フォワードのような別のリスナーであるため、
  別のデプロイメントとして扱われます。
- **認証情報がない場合。** ソース自身の認証情報がないとき、CLI は設定方法を案内します。
  ソースが認証情報を拒否した場合（401／403）にも同じ案内が表示されます。
  `r4 source set` はキーを保存し、その行のその他すべてのフィールド
  （ZMQ、トンネル、説明、デフォルトモデル、プロジェクト）を保持します。
  アクティブなログインは変更されません。

  ```bash
  printf '%s' "$TOKEN" | r4 source set far --api-key-stdin
  # an http:// address on another host also needs --allow-insecure-http
  ```

2026-10-15 より前は、キーのないソースにはアクティブなデプロイメントのトークンが渡され、
`model@<platform source>` チャットにはアクティブなプロジェクトとユーザーの
ヘッダーが送られていました。これに依存していた設定では、現在そのソースから 401 が
返されます。この 401 に付随するメッセージには、修正するコマンドが示されます。
`r4 source use` で複数のデプロイメントを切り替える場合は、それぞれに
`r4 source set NAME --project ID` でプロジェクトを設定してください。
プロファイルのプロジェクトが他のデプロイメントへ送信されることはなくなりました。

## ソースの管理

### ソースの一覧表示

```bash
r4 source list
```

### ソースの追加

```bash
# Platform source (your UMRS-backed Gateway). The token comes from a pipe:
# never an argument, never echoed (--api-key-env VAR also works; --api-key
# still works but warns that the key stays in shell history).
printf '%s' "$TOKEN" | r4 source add my-hpc \
  --url https://gateway.hpc.example.com \
  --kind platform \
  --api-key-stdin

# Public cloud source
r4 source add openai-prod \
  --url https://api.openai.com \
  --kind public \
  --api-key sk-xxxx

# AWS Bedrock source
r4 source add bedrock-us \
  --url https://bedrock-runtime.us-east-1.amazonaws.com \
  --kind public \
  --provider bedrock \
  --aws-region us-east-1 \
  --aws-profile my-profile

# UMRS source with ZMQ transport
r4 source add umrs-direct \
  --url https://umrs.internal:8000 \
  --kind platform \
  --zmq-host umrs.internal \
  --zmq-port 5555

# Local stand-alone UMRS stack (see Chapter 29 for bring-up and login)
r4 source add standalone --kind platform --url http://localhost:8080 --zmq-host 127.0.0.1 --zmq-port 5555

# A source with its own default model and project (2026-10-15)
printf '%s' "$TOKEN" | r4 source add standalone --replace --kind platform \
  --url http://localhost:8080 --zmq-host 127.0.0.1 --zmq-port 5555 \
  --default-model llama3.2:3b --project default --api-key-stdin

# Local Ollama (OpenAI-compatible; --use also activates it)
r4 source add-ollama --use
```

#### デフォルトモデル、プロジェクト、ソースの置き換え（2026-10-15）

- `--default-model NAME` は、コマンドでモデルを指定しない場合に r4 がこのソースで
  使用するモデルを設定します。`--model`、`model@source`、`R4_MODEL` が常に優先されます。
- `--project ID` は、このソースへ `X-Project-ID` として送信するプロジェクトを
  設定します。ソースがアクティブなデプロイメント上にある場合は `R4_PROJECT_ID` が
  優先されます。別のデプロイメント上のソースでプロジェクトがない場合、
  プロジェクトはまったく送信されません。
- すでに存在する名前を追加すると、従来どおり、その行がその場で更新されます。
  指定しなかったすべてのフィールドは消去されます。1 つのフィールドだけを変更し、
  その他を保持するには、`r4 source set`（後述）を使用してください。
- `--replace` は、古い行のために保存された認証情報、すなわち UMRS 接続
  プロファイルとトークン、その名前で保持された r4 ログイン、CURVE セッション
  ファイルも削除します。これにより、それらのどれからも新しい URL へ到達できなくなります。
  その名前を別のデプロイメントへ向ける更新でも、`--replace` の有無に関係なく、
  これらは削除されます。自分のプロファイルのログインが変更されることはありません。
- `sources.json` は単一のアトミックなステップで、モード 0600 により書き込まれます。
- `r4 source list --json` には、各行の `default_model` と `project` が表示されます。
  `has_api_key` は表示されますが、キー自体は表示されません。
- [一度のログインですべてのサイトを使う](03-authentication.md#one-login-for-every-site)場合、r4 は
  ログインサービスのサイトごとにプラットフォームソースを 1 つ保持します。サイトのトークンは
  `tokens.json` にあり、`sources.json` にはありません。このようなソースを削除しても、次のログインまたは
  `r4 auth refresh` で再び追加されます。
- `r4 auth login`、`r4 login`、`r4 onboard` は、ログイン先 URL に対応する行を更新します。
  2026-10-15 以降、それらはその行のその他すべてのフィールド（デフォルトモデルと
  プロジェクト、OIDC、CURVE、トンネルの設定）を保持します。

#### ソースの 1 フィールドを変更する（`r4 source set`、2026-10-15）

```bash
printf '%s' "$TOKEN" | r4 source set far --api-key-stdin   # its own credential
r4 source set far --project proj-b                          # the project it is sent
r4 source set far --default-model qwen3:8b
```

指定しなかったすべてのフィールドは保持されます。新しいキーを設定すると、
古いキーで保持された CURVE セッションも削除されます。キーのフラグは `source add` と
同じで、平文 HTTP のチェックも同じです。別のホスト上の `http://` URL には
`--allow-insecure-http` が必要です。キーが表示されることはありません。

### OpenAI 互換プロバイダー（OpenAI API 形式）

`GET /v1/models` と `POST /v1/chat/completions` を提供する任意のバックエンド
— OpenAI 自身、セルフホストの vLLM／LiteLLM サーバー、Groq、Together、
DeepSeek など — は、`public` ソースとして登録します。**`--provider`
フラグは指定しません**（省略するか、`--provider openai-compatible` を指定）。R4 は
API キーを Bearer トークンとして送信します。

#### 永続的に登録する

```bash
r4 source add openai \
  --url https://api.openai.com \
  --kind public \
  --api-key sk-xxxx

# Self-hosted OpenAI-compatible server (vLLM, LiteLLM, TGI-with-openai-shim, ...)
r4 source add my-vllm \
  --url http://my-host:8000 \
  --kind public

# A remote Ollama (or any local one) — shortcut, no key needed
r4 source add-ollama --use                        # localhost:11434
r4 source add-ollama rikyu --url http://rikyu:11434 --use
```

URL のルールは次のとおりです。

- **ベース URL** を渡してください。`/v1` はプロバイダー層が追加します。
- 末尾が `/v1` の登録 URL は正規化されます（末尾の `/v1` が削除される）。
  したがって、`http://host:8000` と `http://host:8000/v1` は同等です。
- ソースは `~/.config/r4/sources.json` に保存されます。

#### 簡単な一回限りの設定：`r4 up --public`

名前付きソースを登録せずに単一モデルを使用するには、`r4 up --public` で
アクティブプロファイルにパブリックエンドポイントを設定します。

```bash
r4 up --public openai --api-key sk-xxxx --model gpt-4o
r4 up --public gemini --api-key AIza-xxxx --model gemini-2.0-flash
r4 up --public http://my-host:8000 --model my-served-model   # arbitrary URL
```

組み込みプロバイダーのショートカット（それぞれのベース URL に展開）は次のとおりです。

| ショートカット | ベース URL |
|----------|----------|
| `openai` | `https://api.openai.com` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `groq` | `https://api.groq.com/openai` |
| `together` | `https://api.together.xyz` |
| `openrouter` | `https://openrouter.ai/api` |
| `deepseek` | `https://api.deepseek.com` |
| `fireworks` | `https://api.fireworks.ai/inference` |
| `mistral` | `https://api.mistral.ai` |

サイトが運用するエンドポイントにショートカットはありません。完全な URL を渡してください。
簡易エンドポイントを削除するには `r4 down --public` を使用します。

#### 確認

```bash
r4 source list                          # shows registered sources + auth mark
r4 model list --source openai           # live /v1/models probe
r4 chat --source openai --model gpt-4o-mini "hello"
```

パブリックソースは「定義した時点でプロビジョニング済み」であり、`r4 endpoint up` は
不要です。モデルを明示的にルーティングするには、呼び出しごとに `--source`、
TUI／エージェント画面内では参照ごとに `model@source` を使用するか、
`r4 source use openai` でそのソースをデフォルトにします。

#### パブリックソースと機微プロジェクト（2026-10-16）

データクラスが `sensitive` のプロジェクトでは、何かが送信される前にパブリックソースが
拒否されます。r4 は、ソースの名前や種類ではなく、そのアドレスに基づいて判断します。

- 自分のマシン上のアドレス（`localhost`、`127.0.0.1`）は許可されます。
- 所属機関のプロバイダーのアドレスは許可されます。デプロイメントが
  これらのプロバイダーのリストを保持し、r4 はログイン時にそれを読み取ります。
- その他すべてのアドレスはパブリックとして扱われ、拒否されます。

`non_sensitive` プロジェクトでは任意のソースを使用できます。各クラスの意味と
拒否時の表示は [第 5 章](05-projects-models.md#data-class-what-may-leave-your-machine)を参照し、
`r4 project data-class` も確認してください。

### アクティブソースの切り替え

```bash
# Set active source
r4 source use my-hpc

# Clear active source (revert to profile default)
r4 source use
```

**プラットフォームとモデルは別々の選択です（2026-12-22）。** r4 は、使用中の
UMRS プラットフォーム（プロジェクト、ジョブ、ファイル）を、モデルを提供する
ソースとは別に保持します。

| コマンド | 使用中のプラットフォーム | モデルの提供元 |
|---|---|---|
| `r4 source use <platform>` | そのプラットフォーム | そのプラットフォーム |
| `r4 source use <public source>` | 変更なし | そのパブリックソース |
| プラットフォームへの `r4 login` | そのプラットフォーム | パブリックソースが選択されていれば変更なし、そうでなければそのプラットフォーム |
| `r4 source use`（名前なし） | プロファイルのデフォルト | プロファイルのデフォルト |

両者が異なる場合、`r4 source list` は両方を表示します。以前は、ログインすると
選択済みのパブリックソースが置き換えられ、パブリックソースを選択すると
プラットフォームコマンドがプロファイルのデフォルトゲートウェイへ送られていました。

パブリックソースが許可されるかどうかも、使用中のプラットフォーム上のプロジェクトが
決めます。`sensitive` プロジェクトは、どのように選択されたパブリックソースも拒否します
（[パブリックソースと機微プロジェクト](#public-sources-and-sensitive-projects-2026-10-16)を参照）。

### ソースの削除

```bash
r4 source remove openai-prod
```

ソースを削除すると、保存された認証情報、すなわち UMRS 接続プロファイルとトークン、
その名前で保持された r4 ログイン、CURVE セッションファイルも削除されます。
これらはローカルファイルだけです。r4 の実行に使うプロファイルのログイン
（`R4_PROFILE`、なければ `default`）は、ソースに同じ名前が付いていても
削除されることはありません。プッシュ済みのパブリックソースは、サーバーからも
アンプッシュされます。プラットフォームソース、または URL がこのマシン上の
ソースはプッシュできないため、削除時にゲートウェイへ接続することもありません
（2026-10-15）。2026-10-15 より前は、削除時にソースの名前でログアウトも行われ、
ネットワーク経由でアクティブなデプロイメントの ZMQ セッションが失効していました。

### ソースのプッシュ（リモートセッション）

`r4 source push <name>` は、リモートセッションで使用できるように、アクティブな
プラットフォーム上で**パブリック**プロバイダーのキーをシールします。
プラットフォームソースは拒否されます。あるデプロイメントのログインが別の
デプロイメントへ送信されることはないためです。このマシン上（ループバック）の
ソースも拒否されます。リモートセッションからは到達できないためです。
ループバック URL はどの表記でも認識されます。例えば `localhost.`、`127.1`、
`127.0.0.2`、`[::1]`、`[::ffff:127.0.0.1]`、`0.0.0.0`、`2130706433`、
または HTTP クライアントがドットとして読み取る全角の句点 `。．｡` を使った
表記（`127。0。0。1`）です。このマシンに解決される DNS 名
（`localtest.me` など）は認識されません。r4 は判断のために DNS ルックアップを
行わないからです。また、実際にはデプロイメントログインであるパブリックソースも
拒否されます。具体的には、URL が登録済みプラットフォームソースの
デプロイメントのルートであるもの（例：`https://b.example/gw/llm` と
プラットフォームソース `b` が併存する場合）、またはキーがゲートウェイを指定するトークンである
ものです。これらの拒否はすべて、ネットワーク呼び出しの前に行われます（2026-10-15）。

プッシュされたパブリックソースを持ち込むことになる場合、所属機関のプロバイダーを
除き、`sensitive` プロジェクトのリモートセッションは開始されません。エラーの
`source_class_refused` には拒否されたソースの名前が示されます（2026-10-16。
[第 5 章](05-projects-models.md#data-class-what-may-leave-your-machine)を参照）。

## ソースの使用

### コマンドごとの上書き

```bash
# Chat using a specific source
r4 chat "Hello" --source openai-prod

# Model list from a specific source
r4 model list --source my-hpc

# Provision without changing the active/default source
r4 endpoint up --source my-hpc --model Qwen/Qwen2.5-7B-Instruct

# Query one source; omit --source to aggregate all registered sources
r4 endpoint list --source my-hpc
r4 endpoint list
```

明示的な `--source` ルーティングでは、どちらのアクティブポインターも変更されません。
したがって、独立したコマンドでエンドポイントを同時にプロビジョニングできます。

```bash
r4 endpoint up --source ai4s --model model-a &
r4 endpoint up --source rccs-cloud --model model-b &
r4 endpoint up --source bdrt --model model-c &
wait
```

マルチソース起動を繰り返し行うには、各プールエントリーに `source` を設定します。
R4 はエントリーごとに独立したクライアントを構築し、デフォルトではエントリーを
並列にプロビジョニングします。

```yaml
endpoints:
  - name: model-on-ai4s
    source: ai4s
    model: model-a
    tier: system
  - name: model-on-rccs
    source: rccs-cloud
    model: model-b
    tier: system
```

```bash
r4 pool up pool.yaml
```

各ターゲットには、それぞれ独立して、有効な認証情報、モデル登録、スケジューラー容量、
正常な Gateway が必要です。1 つのフロントエンドホスト名を共有しても、
ソース間でエンドポイントレジストリやモデルレジストリが統合されることはありません。

### ソース間モデルルーティング

複数のソースを設定している場合、R4 はモデルの利用可能性に基づいて、モデルリクエストを適切なソースへ自動的にルーティングします。

```bash
# Source "my-hpc" has Qwen models; source "openai-prod" has GPT models
r4 chat "Hello" --model gpt-4o          # Routes to openai-prod
r4 chat "Hello" --model qwen3:8b        # Routes to my-hpc
```

### 名前付きソースへのルーティング

各プロバイダーを個別の名前付きソースとして登録し、明示的にルーティングします。

```bash
r4 source add openai \
  --url https://api.openai.com --kind public --api-key sk-xxxx
r4 source add gemini \
  --url https://generativelanguage.googleapis.com/v1beta/openai \
  --kind public --api-key AIza-xxxx

r4 chat "Hello" --model gpt-4o --source openai
r4 chat "Hello" --model gemini-2.0-flash --source gemini

# Inline model@source references work too
r4 chat "Hello" --model gpt-4o@openai
r4 chat "Hello" --model gemini-2.0-flash@gemini
```

一方、`r4 up --public` を簡易実行するたびに、アクティブプロファイルの単一の
パブリックエンドポイント設定が上書きされ、そのモデルが共有の `public` ルートへ
ルーティングされます。OpenAI に対して 1 回、Gemini に対してもう 1 回実行しても、
両方が独立して利用できる状態にはなりません。そのような構成には、上記のように
個別の名前付きソースを使用してください。

## ロール固有のサービスモデル（2026-11-03、境界を 2026-11-20 に明確化）

チャットモデルは自分で選択します。これに加えて、次の 3 つのクライアント側ロールでは、
チャットが独自のパブリックエンドポイントを使用する場合でも、プラットフォーム上の
稼働中の `svc-*` エイリアスを解決先にできます。

- **decision**：計画／選択ゲートと `decision_evaluate` は `svc-decision` を使用します。
- **fast**：モデルを明示しないサブエージェントは `svc-fast` を使用します
  （レビュー用サブエージェントは例外で、チャットモデルまたは `R4_REVIEW_MODEL` を使用します）。
- **vision**：チャットモデルが画像を読み取れない場合、VS Code は添付画像の
  説明に `svc-vision` を使用します。

解決では、明示的な選択が最優先され、次にプラットフォームが READY または DEGRADED と
報告する `svc-*` ロール、その次に従来のチャットモデルの動作または機能オフへの
フォールバックが選ばれます。稼働状態は `connect-info.default_models` から得られ、
集約された `/v1/models` リストからではありません。これらの経路でモデル情報が出力される場合、
サブエージェントの行には委任が示され、決定出力には「Read by …」と表示され、
VS Code は画像説明モデルの名前を示します。

これらのロールを上書きするには、`R4_FAST_MODEL` または `R4_DECISION_MODEL`
（例：`R4_FAST_MODEL=my-small@my-openai`）を設定するか、VS Code の
`r4.visionProxyModel` 設定を使用します。

サーバー側のモデルコンシューマーのすべてが、サービスモデル（`svc-*`）のロールとは
限りません。コンパクションはチャットモデルを使い続けます。研究ループが自動的に
`svc-chat` へ移ることはありません。取り込みの Docling／GLiNER モデルは、別の
ローカル `umrs-docmodels` サービスで実行されます。検索埋め込み、再ランキング、
OCR はフロント自身のモデル設定を使用し、その設定でサービスエイリアスを指定できるのは、
それらのロールが実際に提供されている場合だけです。

## 1 つのセッションで複数の HPC サイトを使用（2026-10-24）

登録済みの各**プラットフォーム**ソースは 1 つの HPC サイトです（独自のゲートウェイ、
ログイン、プロジェクトを持ちます）。1 つのセッションでそれらすべてを使用できます。
サイト間で何かがコピーされることはなく、各サイトに送られるのはそのサイト自身の
認証情報だけです。Gateway がログインサービスを案内している場合は、
[一度のログイン](03-authentication.md#one-login-for-every-site)でこれらのソースが追加されます。それ以外の場合は、
自分でソースを追加し、サイトごとにログインします。

```bash
r4 hpc sites            # every site: health, access mode, your account, scheduler, staged lane, GPU
r4 hpc sites --json     # the same as JSON (every run probes afresh)
r4 hpc jobs             # your jobs at every site, each once, as <id>@<site>
r4 hpc cancel 1234@bdrt # cancel (or retry) through the site that runs the job
```

ジョブテーブルは RIKEN のサイト間で共有されているため、各ゲートウェイにはすべての
ジョブが一覧表示されます。`r4 hpc jobs` は各ジョブを 1 回だけ表示し、
それを実行するサイト（`venue`）のラベルを付けます。サイトを特定できないジョブ
（共有行、venue をまだ報告しないサーバー、自分のサイトではないサイト）には、
サイトのない id が表示され、理由が角括弧で示されます。`r4 hpc cancel|retry <id>` で
`@site` を指定しない場合は、ホームサイトにジョブを問い合わせ（ジョブの古さを問わず
検索は 1 回）、そのジョブを実行しているサイトのゲートウェイへ操作を送信します。
そのサイトを特定できない場合は、`<id>@<site>` の形式で指定するよう求められます。
どのサイトも一覧できなかった場合、`r4 hpc jobs` は終了コード 1 で終了します。

**サイトが持つもの（2026-12-29）。** `r4 hpc capabilities [site]` は、各サイトが
自身について測定した内容を表示します。パーティションとその制限、サーベイされた
各パーティションの計算ノード 1 台、モジュール、ツール、ファイルシステムです
（例：`r4 hpc capabilities examplehpc --partition gpu-a`）。これらの事実は何も
許可しません。ジョブが何を要求できるかは、サイトのポリシーと UMRS が決めます。
`?`、`not measured`、`not surveyed`、`pending` と表示される項目は不明であって、
存在しないのではありません。レコードのないサイトは、そのサイトが何を持つかについて
何も示しません。サイト管理者は、自分の端末で `r4 hpc checkup <site>` を実行して
新しい測定を開始します。アシスタントは開始できません。
[第13章](13-cli-reference.md#site-capabilities-2026-12-29)を参照してください。

**エージェント内。** サイトが 2 つ以上ある場合、エージェントは最初のメッセージで
その一覧を受け取り（`<hpc_sites>`。15 分ごとに更新され、サイトで障害がある間は
30 秒ごとに更新）、プラットフォームツールは `site=<name>` を受け取ります
（ワークフロー、ジョブ、ファイル、エンドポイント、ヘルスの各ツール）。
サイトが 1 つの場合、一覧も `site=` パラメーターも送信されません。各結果には
サイトが示されます（例：`exec_7f@bdrt`）。ジョブの行にはそれを実行するサイトの
ラベルが付き、エージェントの `job_cancel`／`job_retry` はそのサイトのゲートウェイへ
送られます。読み取り（状態、一覧、結果、ダウンロード、ヘルス）は自分のどのサイトでも
行えます。作業の開始または変更（実行、再実行、キャンセル、再試行、プロビジョニング、
停止、アップロード）をセッション自身以外のサイトで行うには、そのサイトを
選択可能である必要があります。エージェントは推測せず、拒否します。

| 拒否 | 意味 |
|---|---|
| `unknown_site` | その名前のサイトが存在しないか、ジョブを実行しているサイトが自分のサイトではありません。エラーには有効なサイトが一覧表示されます |
| `site_access_undeclared` | そのサイトは、ユーザーがそこで実行できる方法（アクセスモード）をまだ宣言していません。宣言されるまで、別のサイトからそこで作業が開始・変更されることはありません |
| `no_site_account` | そのサイトでの自分のアカウントが存在しないか、無効であるか、読み取れませんでした |
| `site_unavailable` | サイトが応答しませんでした（30 秒後に再プローブされるか、`hpc_sites(refresh=true)` ですぐに再プローブされます） |
| `site_conflict` | `site=` と `id@site` ハンドルが一致しないか、ジョブに実際の実行サイトとは別のサイトが指定されているか、2 つのソースが同じサーバーサイト名を報告しています（代わりにソースを指定してください） |

アクセスモードが未宣言のサイトは一覧には表示されますが、**選択不可**とマークされます。
それでもセッション全体をそのサイトへ切り替えることはできます
（`/source`、または開始前の `r4 source use`）。エージェントの `source_use`
ツールは、保存されたソースを*次の*セッションのためだけに変更します。
実行中のセッションでは `site=` を使用します。

あるサイトの結果を次のサイトへ渡すことが現在可能なのは、利用側のサイトに
ステージ済みステップレーン（rccs）があり、データが個人バケット内にあり、
利用側のワークフローがそれを渡すパラメーターを宣言している場合だけです。

## プロバイダーの種類

| プロバイダー | 認証タイプ | 説明 |
|----------|-----------|-------------|
| `openai-compatible` | Bearer トークン | 任意の OpenAI 互換 API |
| `bedrock` | AWS SigV4 または Bearer | AWS Bedrock Converse API |
| `anthropic` | Bearer トークン | Anthropic API |

## 次のステップ

- [第 6 章 — エンドポイント](06-endpoints.md)
- [第 12 章 — Ask：エージェント、検索、Teamup](12-ask.md)
