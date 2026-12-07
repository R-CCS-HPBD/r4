<!-- r4-source-sha256: 27aa990d3d23ccfe9bd84710b87e08c96e9dfb201cdf605b58c7eaf011ad429a -->

# 3. 認証

R4 は、デプロイメントに応じて複数の認証モードをサポートしています。

## 認証モード

| モード | 使用場面 | ログインが必要か | ID の仕組み |
|------|------|-----------------|-------------------|
| **API キー / JWT** | 開発、HPC、自動化 | はい | `r4 auth login --api-key TOKEN` |
| **OIDC** | 共有デプロイメント | はい | `r4 auth login --oidc`（ブラウザーベース） |

ユーザークライアントは、管理者が発行した JWT または OIDC で認証します。安全な直接 ZeroMQ
では、同じログインによって **session-CURVE** 鍵ペアが UMRS に登録されます。HPC 内部で
ログイン不要の mTLS モードはありません。管理者が管理する長期アカウント CURVE 鍵、不透明な
管理者トークン、管理者 JWT は、管理対象クライアント向けの代替手段であり、ユーザー認証を
回避するものではありません。SSH で到達できることはホストへのネットワーク経路を提供するだけで、
プラットフォームの ID を確立するものではありません。

## API キー認証

開発環境と HPC デプロイメントで最も一般的な方法です。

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

エンタープライズ ID プロバイダー（Okta、Azure AD など）を使用する共有デプロイメント向けです。

### セットアップ

```bash
export R4_OIDC_ISSUER="https://<your-okta-domain>/oauth2/default"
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

初めて認証を行う際に推奨される方法です。プロファイルの設定、
トークンの保存、オプションのオンボーディングを 1 つのコマンドにまとめています。

```bash
# Token with embedded gateway URL (minted where UMRS_PUBLIC_GATEWAY_URL is set)
r4 login --api-key TOKEN

# OIDC variant
r4 login --gateway-url "https://HOST/SITE" --oidc

# Extended setup — prompts for model selection, scaffolds R4.md, runs health checks
r4 login --api-key TOKEN --full
```

追加フラグ:
- `--profile NAME` — 名前付きプロファイルに保存（デフォルト: `default`）
- `--model NAME` — デフォルトモデルを設定
- `--umrs-username NAME` — ジョブ/データ操作用の UMRS ユーザー名を設定

### 認証サブコマンド（`r4 auth`）

```bash
r4 auth login [--gateway-url URL] [--api-key TOKEN | --oidc] [--project ID]
r4 auth logout [--profile NAME] [--revoke-server-session]
r4 auth status [--profile NAME]     # Verify current credentials
r4 auth refresh [--profile NAME]    # Refresh expired token
```

### 削除対象: `r4 auth logout` が削除するもの（2026-10-22）

`r4 auth logout`（およびその別名 `r4 logout`）は、このマシン上でのみ動作します。
プロファイルの選択方法にかかわらず、ネットワーク経由で資格情報を送信することはありません。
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
つまり、1 回の `r4 login` で両方のツールを使用できます。

## 環境変数

| 変数 | 目的 |
|----------|---------|
| `R4_GATEWAY_URL` | Gateway URL（プロファイルを上書き） |
| `R4_API_KEY` | API キー（プロファイルを上書き） |
| `R4_PROJECT_ID` | デフォルトのプロジェクト ID |
| `R4_OIDC_ISSUER` | OIDC 発行者（issuer）URL |
| `R4_OIDC_CLIENT_ID` | OIDC クライアント ID |
| `R4_PROFILE` | アクティブなプロファイル名（umrs のフォールバックとしても使用） |

## セキュリティに関する注意

- トークンは `~/.config/r4/` に、制限の厳しいファイルパーミッションで保存されます。
- サーバーはリクエストごとにすべてのトークンを再検証します。クライアント側での抽出は、ユーザー操作性のためだけのものです。
- 作業終了時には、`r4 auth logout` を使用して保存された資格情報を消去してください。
- 自動化では、保存されたプロファイルよりも環境変数を優先して使用してください。

## 次のステップ

- [第 4 章 — チャットと Companion](04-chat.md)
- [第 6 章 — エンドポイント](06-endpoints.md)
