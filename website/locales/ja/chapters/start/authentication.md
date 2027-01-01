<!-- r4-source-sha256: 111d547af20b5df2e288c1926d0b0d20d2325bcbc2367f7a9d699c2c0e6981f6 -->

# 3. 認証

ログインの方法は、サイトの Gateway によって異なります。詳しい説明はすべてこの章にあり、
他の章からはここへリンクしています。

## 認証モード

| モード | 使用場面 | ログインが必要か | ID の仕組み |
|------|------|-----------------|-------------------|
| **一度のログイン** | Gateway がログインサービスを案内している場合 | はい | `r4 auth login`（ブラウザーを使用）。すべてのサイトで有効 |
| **セキュリティキー** | Gateway がログインサービスを案内している場合 | はい | `r4 auth login --key`（FIDO2 キーとその PIN）。すべてのサイトで有効 |
| **API キー / JWT** | Gateway がログインサービスを案内していない場合。自動化にも使用 | はい | `r4 auth login --api-key-stdin` と、管理者から受け取ったトークン |
| **OIDC** | Gateway がログインサービスを案内しておらず、ID プロバイダーのトークンを受け付ける場合 | はい | `r4 auth login --oidc`（ブラウザーを使用） |

安全な直接 ZeroMQ では、同じログインによって **session-CURVE** 鍵ペアが UMRS に登録されます。HPC 内部で
ログイン不要の mTLS モードはありません。管理者が管理する長期アカウント CURVE 鍵、不透明な
管理者トークン、管理者 JWT は、管理対象クライアント向けの代替手段であり、ユーザー認証を
回避するものではありません。SSH で到達できることはホストへのネットワーク経路を提供するだけで、
プラットフォームの ID を確立するものではありません。

## 一度のログインですべてのサイトを使う

サイトがログインサービスに属している場合は、ブラウザーで一度ログインするだけで、
自分のアカウントがある HPC サイトをすべて r4 から使えるようになります。

```bash
r4 auth login --gateway-url "https://HOST/SITE"
```

> **サーバー側の対応が必要です。** この節の機能は、セキュリティキーも含めて、Gateway が
> ログインサービスを案内している場合にだけ使えます。それ以外の場合は、後で説明するように、
> トークンまたは OIDC でログインします。また、0.3.4 より後の r4 のリリースが必要です。
> お使いのバージョンは `r4 --version` で確認できます。

r4 は、ログインサービスがあるかどうかを Gateway のホストに問い合わせます
（`https://HOST/.well-known/umrs-login`）。ない場合は、以降の節で説明する方法でログインします。
パスのない Gateway アドレス、たとえばトンネルの `http://127.0.0.1:PORT` でも同じです。
そのような Gateway はログインサービスになりすまして応答できるため、r4 はそこからの案内を
受け付けません。`--api-key`、`--api-key-stdin`、`--oidc-issuer`、`--oidc-client-id` のいずれかを
指定したログインでは、問い合わせは行われません。端末のないスクリプトでこの方法を使うには、
`--oidc` を付けてください。対話形式のセットアップ `r4 onboard` と、コンソールの `/login TOKEN` は
ログインサービスを使いません。端末で `r4 auth login` を実行してください。

コマンドはアドレスを表示し、そのアドレスをブラウザーで開きます。応答は
`http://127.0.0.1:18338` に返されるため、ブラウザーは r4 と同じコンピューターで動かす必要が
あります（r4 が待ち受けるポートは `R4_OIDC_CALLBACK_PORT` で変更できますが、ログインサービスも
同じポートへブラウザーを戻す必要があります）。ブラウザーのないコンピューターでは、
[セキュリティキー](#logging-in-with-a-security-key)か、管理者から受け取ったトークンを使ってください。

応答には、それを返したログインサービスの名前が入っています。r4 が問い合わせた相手と違う名前の
場合や、名前がない場合、r4 はログインを中止し、応答をどこにも送らずに
"The answer does not come from the login service at ..." と表示します。
そのときは、もう一度試す前に Gateway の管理者に問い合わせてください。

この Gateway 用のプラットフォームトークンをすでに持っていて、サービスがそのトークンを受け付ける
場合、r4 はブラウザーを開く代わりにそのトークンを提示します。これは 1 つのトークンにつき 1 回だけ
使えます。アカウントに 2 要素目の認証が必要な場合など、サービスに拒否されたときは、ブラウザーでの
ログインに進みます。

最後に r4 は、ログインしたユーザー、ログインの有効期限、各サイトの状態を表示します。

```text
✓ Logged in as alice, for every site, until 2027-01-08 09:30
  ✓ site-a: https://HOST/site-a
  - site-b: you have no account at this site: ask its administrator to add you. Then run: r4 auth refresh
```

### 使えるサイト

ログインすると、サービスのすべてのサイトが、サービスが付けた名前でソース一覧に入ります。
同じ Gateway のソースをすでに追加していた場合、その名前は変わりません。

```bash
r4 source list
r4 source use SITE
```

サイトがトークンを発行するのは、そのサイトのアカウントが有効な間だけです。ログインしても、
アカウントは作られず、プロジェクトも割り当てられません。サイトがトークンを発行しない場合、r4 は
その理由をログイン時と `r4 hpc sites` で表示します。

| アカウントの状態 | 対処方法 |
|---------|------------|
| アカウントがない | そのサイトの管理者に、アカウントの追加を依頼する |
| 無効になっている | そのサイトの管理者に問い合わせる |
| 関連付けられていない | 自分の名前のアカウントをログインに関連付けるよう、そのサイトの管理者に依頼する |

対応が終わったら、`r4 auth refresh` を実行してください。r4 がサイトの状態を読み直します。
その間も、他のサイトは使えます。どのサイトにも該当するアカウントがない場合は、ログイン自体が
拒否されます。いずれかのサイトの管理者に、アカウントの追加を依頼してください。

指定した Gateway がログインサービスの対象でない場合、r4 はそのことと、その Gateway で使える他の
ログイン方法を表示し、対象のサイトで続行します。

あるサイト用に自分で保存したキーがある場合、そのキーは残り、r4 はそのサイトで引き続きキーを
使います。代わりにこのログインを使うには、そのサイトのアドレスを指定してログインします。
`r4 auth login --gateway-url "https://HOST/SITE"` を実行すると、r4 はサイトのトークンを
受け取った後でキーを置き換え、そのことを表示します。

### ログインの有効期間

- ログインの有効期間は最長 7 日です。ログインサービスの設定によっては、さらに短くなります。
- 各サイトには、それぞれ専用の短期トークンが発行されます。有効期間は最長 1 時間です。r4 は
  期限が切れる前に更新し、サイトに拒否された場合も一度だけ更新します。操作は必要ありません。
- 管理者権限が有効なのは、ログインから最長 8 時間です。その後は一般ユーザーとして使い続ける
  ことになり、r4 はそのことを表示します。管理者権限を取り戻すには、もう一度ログインしてください。
- ログインの期限が切れると、r4 はもう一度ログインするためのコマンドを表示します。

`r4 auth status` は、ログインが受け付けられるかどうかを Gateway に確認します。ユーザー名、サイト、
ログインの期限も表示します。

```text
✓ Profile 'site-a' has credentials and Gateway accepts them
  Gateway: https://HOST/site-a
  JWT identity (display only):
    Username: alice
    Site: site-a (r4 renews this token by itself)
    Login ends: 2027-01-08 09:30
```

`r4 auth refresh` は、すべてのサイトのトークンを一度に更新します。そのとき更新できなかったトークンは、
期限が切れるまでそのまま使われます。`umrs` コマンドのように、トークンを読み取るだけで更新は
しないプログラムを長時間使う前や、管理者がアカウントを変更した後に実行してください。
`r4 mcp hatch connect` が起動したパッケージは、起動時のトークンを使い続けます。拒否された
場合は、パッケージを接続し直してください。

### 2 要素認証

ログインサービスは、管理者だけに、または全員に 2 要素目の認証を求めることができます。その場合は、
所属機関のログインページで求められます。2 要素目を確認できないログインに対して、r4 は
"this account needs a second factor" と表示します。2 要素目を使ってログインし直してください。
[セキュリティキー](#logging-in-with-a-security-key)とその PIN を使ったログインは、常に 2 要素認証として
扱われます。

### ログイン情報の保存先と送信先

ログイン情報は `~/.config/r4/tokens.json` に保存され、本人だけが読み取れます。r4 はこれを、
ログインしたホストのログインサービスにだけ送ります。サイト、他のホスト、子プロセス、ログには
渡りません。後になってホストが別のアドレスをログインサービスとして案内しても、ログインし直すまでは
最初のサービスのログインが使われます。サイトが受け取るのは、そのサイト専用の短期トークンだけです。
このトークンは、他のサイトでは使えません。

`r4 auth logout` をいずれかのサイトに対して実行すると、サービス側でログインが終了し、この
コンピューターにある全サイトのトークンが削除されます。アカウントのないサイトを指定した場合も同じです。
別のサイト用に自分で保存したキーは残ります。サービスに接続できない場合も、r4 はトークンをすべて削除し、
ログインが自動的に終了する日時を表示します。すでに使われているサイトのトークンは、その期限まで、
最長 1 時間有効です。

### セキュリティキーでログインする

ログインサービスがセキュリティキーを受け付けている場合は、ブラウザーの代わりに、FIDO2
セキュリティキーとその PIN でログインできます。これは 2 要素認証として扱われます。OpenSSH 8.4 以降が
必要です。macOS に付属の `ssh-keygen` はセキュリティキーに対応していないため、Homebrew で OpenSSH を
インストールしてください。

1. ログイン用の鍵を作ります。専用の鍵を用意してください。ジョブの署名に使っている鍵や、
   セキュリティキーではない鍵は、パスフレーズ付きのものも含めて、r4 が拒否します。

   ```bash
   ssh-keygen -t ed25519-sk -O verify-required -f ~/.ssh/id_umrs_login    # or ecdsa-sk
   ```

2. 作った鍵をアカウントに追加します。追加できるのは、2 要素認証でログインしてから 15 分以内です。
   ブラウザーで 2 要素目を使うか、アカウントに登録済みのセキュリティキーでログインします。所属機関に
   ログインしたままの場合は、ブラウザーでログインする前にログアウトしてください。どちらの方法でも
   ログインできない場合は、`id_umrs_login.pub` ファイルをログインサービスの管理者に送り、
   追加を依頼してください。

   ```bash
   r4 auth login --gateway-url "https://HOST/SITE"
   r4 auth key add
   ```

3. それ以降は、この鍵でログインします。

   ```bash
   r4 auth login --key --gateway-url "https://HOST/SITE"
   ```

`--key` と `r4 auth key add` には、鍵ファイルが `~/.ssh/id_umrs_login` でない場合にそのパスを
指定できます。PIN の入力とキーへのタッチは `ssh-keygen` が端末上で求めます。r4 が PIN を知ることは
ありません。鍵が署名する内容にはログインサービスの名前が含まれるため、署名はそのサービスで、
1 回だけ、ログインのためだけに使えます。アドレスと異なる名前を名乗るサービスに対して、r4 は
署名しません。

ログイン情報の保存方法と使い方は、ブラウザーでログインした場合と同じです。サイト、更新、ログアウトに
ついてのこの章の説明は、すべてそのまま当てはまります。

`r4 auth key list` は、アカウントに登録された鍵（最大 5 個）を表示します。
`r4 auth key remove SHA256:...` は鍵を 1 つ削除します。追加するときと同じく、直前のログインが必要です。
削除すると、別の鍵を使ったものも含めて、そのアカウントのセキュリティキーによるログインがすべて
終了します。

**キーをなくした場合**は、そのキーを使わず、アカウントに登録済みの別のセキュリティキーで、または
ブラウザーで 2 要素目を使ってログインしてください。
`r4 auth key list` で一覧を確認し、なくしたキーと、心当たりのないキーをすべて削除します。
どちらの方法でもログインできない場合は、ログインサービスの管理者に削除を依頼してください。

鍵によるログイン、鍵の追加、鍵の削除は、本人だけが行う操作です。アシスタントのシェルの中や、
端末がない環境では、r4 が拒否します。

## API キー認証

Gateway がログインサービスを案内していない場合と、自動化で使う方法です。

### ログイン

管理者から送られたトークンで `TOKEN` を置き換えてください。

```bash
# Admin-issued JWT with embedded gateway_url — single flag is enough:
r4 auth login --api-key TOKEN

# A token without gateway_url (older tokens, --no-gateway-url) — name it:
r4 auth login \
  --gateway-url "https://HOST/SITE" \
  --api-key TOKEN
```

トークンが JWT の場合、`r4 auth login` はユーザー名、プロジェクト、Gateway URL、有効期限を
自動的に抽出して表示します。明示的に指定したフラグは JWT クレームよりも優先されます。

デプロイメントで設定される `UMRS_PUBLIC_GATEWAY_URL`
を持つサーバーが発行したトークンには、そのサイトの公開 Gateway URL が含まれます（例:
`https://gateway.example.test/front`）。この外部設定された URL が埋め込まれます。トークン発行コマンドは、
`UMRS_PUBLIC_GATEWAY_URL` を使用します。この値は、デプロイメントが各サイトのサーバー
コンテナーに設定します。ただし、`--gateway-url URL` で上書きするか、`--no-gateway-url`
を指定した場合は除きます。古いトークンには含まれないため、`--gateway-url` が必要です。
トークン発行コマンドは、対応するログイン用の行を出力します。URL 埋め込み時は `r4 auth login --api-key
TOKEN` と表示されます。

### トークンの種類

| トークンの種類 | 作成方法 | 有効期間 | ユースケース |
|------------|---------|----------|----------|
| **不透明な管理者トークン** | `umrs-server admin token generate` | 現在の CLI では 90 日 | 特権を持つ直接 ZMQ の管理操作。r4/Gateway ログインには使用不可 |
| **JWT** | `umrs-server admin token generate-jwt` | デフォルト 30 日、または `UMRS_JWT_DEFAULT_DAYS`。整数の `--days` で上書き | Gateway 経由のユーザー認証 |
| **環境から供給される資格情報** | デプロイメントのシークレットマネージャー / 環境 | その資格情報自体の発行者と有効期限を継承 | CI/CD 自動化 |

### トークンの取得

管理者に依頼してください。

```bash
# On the UMRS server host, inside the site's server container — e.g.
# podman exec <server-container> umrs-server admin ... — so the token embeds
# that site's gateway URL.
# Option 1: Create user with token in one step
umrs-server admin user add alice \
  --project team-alpha \
  --issue-token

# Option 2: Generate token separately
umrs-server admin token generate-jwt \
  --user alice \
  --project team-alpha \
  --days 30
```

出力には `sub`、`project_id`、`roles`、`gateway`（埋め込まれている場合）、`expires` が表示されます。これらが意図した ID と一致することを確認してください。

## OIDC 認証

Gateway がログインサービスを案内しておらず、ID プロバイダーのトークンを直接受け付ける
デプロイメント向けです。次の 2 つの値は管理者から受け取ってください。

### セットアップ

```bash
export R4_OIDC_ISSUER="https://<identity-provider>/oauth2/default"
export R4_OIDC_CLIENT_ID="<public-client-id>"

r4 auth login \
  --gateway-url "https://HOST/SITE" \
  --project PROJECT_ID \
  --oidc
```

OIDC トークンには Gateway URL が含まれないため、ここでも `--gateway-url` は必須です。
このコマンドを実行すると、対話型ログインのためにブラウザーが開きます。トークンはローカルにキャッシュされます。

プロバイダーのプリセットでは issuer/scope が自動的に入力されますが、**そのプロバイダーの公開クライアント ID を
必ず指定する必要があります**。Gateway とプロジェクトも指定してください。

```bash
r4 login --gateway-url "https://HOST/SITE" \
  --project PROJECT_ID \
  --provider gakunin \
  --oidc-client-id "<public-client-id>"
```

プリセットの `orcid` と `github` にも `--oidc-client-id` が必要です。
プリセットだけでは、設定済みの OIDC クライアントにはなりません。

**SSH / ヘッドレスホスト:** 現在のブラウザーフローでは、CLI ホスト上でブラウザーを開き、
コールバックリスナーを実行します。そのマシンに利用可能なブラウザーと
ループバックコールバック経路がない場合は、コマンドを待機状態のままにしないでください。代わりに管理者が
発行した JWT を使用してください（埋め込まれた Gateway はログイン時に採用されます）。

```bash
printf '%s' "$TOKEN" | r4 auth login --api-key-stdin
r4 auth status
```

トークンは保護された環境変数またはシークレットマネージャーに保管してください。
シェルの履歴、Issue の本文、ドキュメントに貼り付けないでください。

## プロファイル管理

R4 は資格情報をプロファイルに保存します。デプロイメントごとに複数のプロファイルを管理できます。

### プロファイルを表示する

```bash
r4 config show                    # Active profile
r4 config context list            # All profiles and contexts
r4 config context list --json     # Machine-readable output
```

### コンテキストを切り替える

```bash
r4 config context --project new-project
r4 config context --umrs-username alice
r4 config context --clear-project
```

## 認証コマンド

### 統合ログイン（`r4 login`）

`r4 auth login` と同じログインです。加えて `--provider` を指定できます。

```bash
# One login, or OIDC: the gateway decides
r4 login --gateway-url "https://HOST/SITE"

# Token with embedded gateway URL (minted where UMRS_PUBLIC_GATEWAY_URL is set)
r4 login --api-key TOKEN

# Extended setup — prompts for model selection, scaffolds R4.md, runs health checks
r4 login --api-key TOKEN --full
```

追加フラグ:
- `--profile NAME` — 名前付きプロファイルに保存（デフォルト: `default`）
- `--model NAME` — デフォルトモデルを設定
- `--umrs-username NAME` — ジョブ/データ操作用の UMRS ユーザー名を設定

### 認証サブコマンド（`r4 auth`）

```bash
r4 auth login [--gateway-url URL] [--api-key TOKEN | --oidc | --key [PATH]] [--project ID]
r4 auth logout [--profile NAME] [--revoke-server-session]
r4 auth status [--profile NAME]     # Verify current credentials; show when the login ends
r4 auth refresh [--profile NAME]    # One login: read the sites again, renew their tokens
r4 auth key add [PATH]              # Add a FIDO2 security key to your account
r4 auth key list                    # Its security keys
r4 auth key remove SHA256:...       # Remove one
```

### 削除対象: `r4 auth logout` が削除するもの（2026-10-22）

`r4 auth logout`（およびその別名 `r4 logout`）は、このマシン上でのみ動作します。
ただし例外が 1 つあり、ログインサービスでのログインは、そのサービス側でも終了します（2026-12-24、
[ログインの保存先と送信先](#where-the-login-goes)を参照）。プロファイルの選択方法にかかわらず、
それ以外の資格情報をネットワーク経由で送信することはありません。
選択には `--profile`、`R4_PROFILE`、アクティブなソース、`default` を使用できます。ログインについて、
プロファイルの API キーと保存されたトークンのローカルコピーに加え、
プラットフォームソース行のコピー、umrs 接続トークン、レガシーな
`s3cfg_<user>` ファイル、このログインの CURVE セッションファイルも、すべて削除されます。CURVE
セッションのクライアント秘密鍵はそのファイル内にのみ存在するため、ファイルを削除すると、
このマシンではセッションが終了します。

サーバー側のセッションは、その TTL が切れるまでサーバーに保持されます。
デプロイメントが記録されている削除済みセッションごとに、ログアウトは今すぐそのセッションを失効させる
コマンドを出力します。このコマンドには `<TOKEN>` というプレースホルダーが含まれ、
実際のトークンは決して含まれません。また、Gateway URL 内のパスワード（`https://user:pw@host`）
は `***@` と表示されます（2026-10-22）。

```text
curl -fsS -X DELETE -H "Authorization: Bearer <TOKEN>" https://HOST/SITE/umrs/zmq/session/<id>
```

`--revoke-server-session` を指定すると、ログアウト自身がセッションを失効させます。ログアウトは
保存された資格情報を読み取り、ローカルコピーをすべて削除した後、以下のすべての条件が
満たされる場合に限って、その資格情報を送信します。

- セッションファイルに、そのデプロイメント URL（通常の `http(s)` URL）と
  サブジェクトが記録されている。
- サブジェクトがこのログインのものである。
- そのデプロイメントに資格情報が属することが証明できる。つまり、JWT の
  `gateway_url` クレームがそのデプロイメントを示しているか、資格情報にクレームがなく、
  この資格情報自体を保存したログインでその Gateway が指定されている（`r4 auth login
  --gateway-url URL`、プロンプトで入力された URL、または `r4 onboard`）。

記録された Gateway だけでは何も証明されません（2026-10-22）。ログアウトはその Gateway を保持し、
また、`r4 source add`、`r4 init`、またはトークンの更新によって、別の
資格情報がその下に保存される可能性があります。Gateway を指定していないログイン、Gateway が
HTTP 401 を返したログイン、それ以外の方法で保存された資格情報、更新されたトークンは拒否されます。
その場合は、出力されたコマンドを使用してください。

これらのいずれかに疑いがある場合、ログアウトは拒否して理由を示しつつ、ローカルファイルは削除します。
環境変数 `R4_GATEWAY_URL`、`UMRS_BASE_URL`、`R4_API_KEY` は、
失効処理には決して使用されません。

## r4 と umrs 間のプロファイル同期

まず `r4 login` を実行すると、対応する umrs 接続プロファイルが
自動的に `~/.config/umrs/connections/<profile>.json` に書き込まれます。これにより、
両方のツールが同じ Gateway と ZMQ エンドポイントを参照するようになります。

**フォールバックチェーン** — アクティブな名前に対応する umrs プロファイルが存在しない場合、
umrs はフォールバックとして r4 の設定を読み取ります。

1. `~/.config/umrs/connections/<name>.json`（優先）
2. `~/.config/r4/sources.json` → 一致するソースエントリー（フォールバック）
3. `~/.config/r4/config.json` → 一致するプロファイルエントリー（フォールバック）

umrs に使用する r4 プロファイルを指定するには、`R4_PROFILE` を設定します。

```bash
R4_PROFILE=blue umrs ping       # uses r4's "blue" profile
R4_PROFILE=blue umrs model list  # same fallback
```

**トークンの共有** — umrs は r4 のトークンストアにもフォールバックします。
対象は（`~/.config/r4/tokens.json`）で、アクティブなプロファイルに `.token` ファイルが存在しない場合です。
OIDC トークンはこのトークンストアにのみ保存されます。`sources.json` にはログインの名前
（`login_profile`）が記録され、`.token` ファイルは書き込まれません。貼り付けたキーは、
これまでどおり両方のファイルに書き込まれます。

OIDC ログイン後、`umrs` コマンドと umrs Python クライアントは、呼び出す Gateway を持つ
ソースを `sources.json` で探し、そこからログインの名前を、`tokens.json` からトークンを
読み取ります。そのため、1 回の `r4 login` で両方のツールを使用できます。ログインは、
それが行われた Gateway に対してのみ使用されます。古い umrs はログインの名前を読み取りません。
トークンが見つからない場合は、umrs を更新するか、環境変数にトークンを設定してください。

- `umrs` コマンドは `UMRS_JWT_TOKEN`、次に `UMRS_API_KEY` を読み取ります（古い
  `umrs ping`、`reload`、`workflow upload`、`workflow export` は、
  `umrs login` で保存されたトークンだけを読み取ります）。
- umrs Python クライアントは、この 2 つ、次に `UMRS_JWT` を読み取ります。
- MCP サーバー `umrs-mcp` は `UMRS_API_KEY`、次に `UMRS_JWT` を読み取ります。
  `UMRS_JWT_TOKEN` は読み取りません。

**r4 の実行中に再度ログインする場合** — 開いている r4 セッションは、新しいトークンが
同じユーザーを示していれば、自動的にそのトークンへ切り替わります。`r4 login` がサーバーの
サイト名で保存した場合も同様です。新しいトークンが別のユーザーを示している場合、または
ユーザーを判別できない場合、開いているセッションは、開始時のトークンをその期限まで使い続けます。
新しいログインを使用するには、r4 を再起動してください。
別の Gateway にあるソースのモデル（`model@source`）への要求には、常に、その時点で
そのソースが持つ資格情報が使用されます。

**r4 の実行中にログアウトする場合** — `r4 logout` の後、またはログインの期限が切れた後、
開いている r4 セッションはそのトークンを送信しなくなります。同じユーザーが再度ログイン
すると、セッションは続行します。別のユーザーがログインした場合は、上記の規則が適用されます。
OIDC ログインを使用していた開いているセッションは、後から貼り付けたキーも採用しません。
そのキーを使用するには、r4 を再起動してください。

**別の Gateway アドレス** — 保存された資格情報は、OIDC ログインでも保存されたキーでも、
それが作成された対象の Gateway にのみ送信されます。保存されたキーの Gateway は、その
ソースの URL、`r4 auth login` または `r4 init` が記録した URL、それらがなければキー内の
`gateway_url` クレームです。ソースのないキーは、プロファイルの `gateway_url` にも
送信されます。これは自分の `config.json` にある値で、書き込むのは `r4 auth
login`、`r4 init`、`r4 onboard` だけです（トンネルや、サーバーの別名など）。OIDC ログインは
そこには送信されません。`Client(gateway_url=...)`、`R4_GATEWAY_URL`、またはリポジトリーの
`.r4/config.toml` によって r4 が別のアドレスに向けられた場合、r4 は資格情報を送信しません。
そのアドレスに対してログインするか（`r4 auth login --gateway-url
URL --api-key-stdin`）、キーを渡してください。`r4 mcp hatch connect` が起動するパッケージには、
r4 自身が送信するものと同じ資格情報が渡されます。r4 が何も送信しない場合、パッケージには
`sources.json` のキーではなく、すべての Gateway が拒否するプレースホルダーが渡されます。

リダイレクトがあっても、この規則は変わりません。同じ Gateway アドレスにとどまる
リダイレクト（末尾のスラッシュや、`http` から `https` への変更）には、r4 は通常どおり
従います。同じホスト上の別のサイトやストレージのダウンロードなど、別の場所へのリダイレクトには、
資格情報を付けずに従います。リクエストの内容をその場所へ転送することは決してありません。
内容の再送を求めるリダイレクト（ステータス 307 または 308）の場合、リクエストはエラーで
終了します。

`r4 init --gateway-url URL` は、プロファイルの Gateway を変更します。このコマンド自体が
資格情報を保存しない場合、そのプロファイルの次の新しいログインは、そのログインで別の
Gateway を指定しない限り `URL` に対して行われます。`R4_GATEWAY_URL` または `R4_SOURCE` が別の Gateway を
示している場合も同様です。その場合 r4 はその旨を表示し、`--gateway-url` を指定すれば
そちらにログインします。単なる `r4 auth login` が、以前の Gateway の有効な OIDC ログインを
見つけただけの場合は、そのログインを維持し、`URL` にログインする方法を表示します。

次の 3 種類の資格情報は、r4 の接続先に送信されます。コードで渡されたキー
（`Client(api_key=...)`、または読み込んだ `Config` に設定したもの）、`R4_API_KEY` または
`R4_API_KEY_<PROFILE>` のキー、そして Gateway が記録されていない保存済みの資格情報です。
最後の種類は、古い r4 が保存したもの、または r4 が Gateway を把握していない状態で Gateway を
指定せずに行ったログインが保存したものです。`--gateway-url` で Gateway を指定してください。
独自のキーを持つソースは、`R4_API_KEY` ではなくそのキーを使用します。

**公開エンドポイントのキー**（`r4 up --public URL`）にも同じ規則が適用されます。保存された
キーは、保存時の対象だったエンドポイントにのみ送信されます。別の `endpoint_url` を
`R4_ENDPOINT_URL` またはリポジトリーの `.r4/config.toml` で指定する場合は、
`R4_ENDPOINT_API_KEY` を設定してください。

同じプロファイルに別の Gateway 用の貼り付けキーを保存すると、そのプロファイルの OIDC
ログインは終了します。両方を維持するには `--profile` を使用してください。サーバーが
サイトのプロファイル名に変更したログインは、そのプロファイルが保持していたものを置き換えます。
新しい OIDC ログインは、それ以前に貼り付けられたキーを置き換え、別の Gateway に対して
記録されたログインは削除されます。

VS Code では、どのソースがアクティブであっても、`r4.gatewayUrl` 設定が Gateway を指定します。
拡張機能は、その URL に登録されたソースの資格情報を使用します。アクティブなソースに
従わせるには、この設定を消去してください。

## 環境変数

| 変数 | 目的 |
|----------|---------|
| `R4_GATEWAY_URL` | Gateway URL（プロファイルを上書き） |
| `R4_API_KEY` | API キー（プロファイルを上書き） |
| `R4_PROJECT_ID` | デフォルトのプロジェクト ID |
| `R4_OIDC_ISSUER` | OIDC 発行者（issuer）URL |
| `R4_OIDC_CLIENT_ID` | OIDC クライアント ID |
| `R4_OIDC_CALLBACK_PORT` | ブラウザーでのログインの応答を待つ、このコンピューターのポート（デフォルト `18338`） |
| `R4_PROFILE` | アクティブなプロファイル名（umrs のフォールバックとしても使用） |

## セキュリティに関する注意

- トークンは `~/.config/r4/` に、制限の厳しいファイルパーミッションで保存されます。
- サーバーはリクエストごとにすべてのトークンを再検証します。クライアント側での抽出は、ユーザー操作性のためだけのものです。
- 作業終了時には、`r4 auth logout` を使用して保存された資格情報を消去してください。
- 自動化では、保存されたプロファイルよりも環境変数を優先して使用してください。

## 次のステップ

- [第 4 章 — チャットと Companion](04-chat.md)
- [第 6 章 — エンドポイント](06-endpoints.md)
