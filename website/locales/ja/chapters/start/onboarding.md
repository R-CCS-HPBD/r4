<!-- r4-source-sha256: 3f92c48ee9be0f19b599b224b67019b51fbd5609fd2a4e077cdd583e032387a7 -->

# 0. アカウント作成とオンボーディング

このガイドでは、管理者と新規ユーザーそれぞれの視点から、ユーザーアカウントの作成と
初回ログインの完了までを説明します。

UMRS は、アカウント、プロジェクト、モデル実行、ストレージ、永続ジョブを所有します。R4 は任意で使用するエージェントクライアントです。
モデル実行と、mini-RiVault にマウントされた MCP サーバーは、UMRS の mini-RiVault モデルサンドボックス内で動作します。
ローカルのエージェントプロセスとローカル stdio MCP サーバーは、mini-RiVault 内ではなくワークステーション上で動作します。

両方の役割を順に説明します。管理者がパート A を完了し、その後、資格情報を
新規ユーザーに送って、ユーザーにはパート B の手順を実行してもらいます。

---

## パート A — 管理者: アカウントを作成する

以下の手順は、UMRS サーバーホスト上のそのサイトのサーバーコンテナー内
（またはサーバー側の `user_files/` ディレクトリーを読み取れる別のサーバー環境）で実行します。

### A1. 管理 CLI の場所を確認する

`umrs-front` では、そのサイトのコンテナーを選択し、コンテナー内で CLI を確認します。

```bash
ssh <umrs-front-host>

podman exec umrs-server-rccs umrs-server admin --help
# The other fronts are:
# podman exec umrs-server-ai4s umrs-server admin --help
# podman exec umrs-server-bdrt umrs-server admin --help
# podman exec umrs-server-octopus umrs-server admin --help
```

以下の管理コマンドは、同じサイトのコンテナー内で実行します（上記のとおり
`podman exec <server-container>` を先頭に付けます）。その他のデプロイメントでは、
実際のデプロイメントディレクトリーと、`umrs/deploy/templates/` 配下の該当テンプレートにある
環境設定手順を起点にしてください。`umrs-front` のパスやコンテナー名を仮定しないでください。

### A2. ユーザーを登録する

```bash
umrs-server admin user add <username> \
  --fullname "Firstname Lastname" \
  --email <user@example.org> \
  --role user \
  --project <project-id>
```

HPC デプロイメント（Slurm）では、ユーザーがエンドポイントをプロビジョニングできるように、
Slurm のアカウンティング名も設定します。

```bash
umrs-server admin user add <username> \
  --fullname "Firstname Lastname" \
  --email <user@example.org> \
  --role user \
  --project <project-id> \
  --slurm-account <slurm-account-name>
```

> **ヒント:** `--issue-token` を指定して実行すると、1 つのコマンドでアカウントの作成とログイン
> トークンの生成を行えます（下記 A3 のワンライナーを参照）。

サイトに[ログインサービス](03-authentication.md#one-login-for-every-site)がある場合は、トークンを作る
（A3）代わりに、本人のアカウントがあるすべてのサイトで、アカウントを所属機関のログインに関連付けます。
本人には Gateway のアドレスを知らせてください。

```bash
umrs-server admin user set-oidc-subject <username> <oidc-subject>
```

### A3. ログイントークンを生成する

トークン発行コマンドは、サーバーが稼働する場所、つまりサーバーホスト上のそのサイトの
サーバーコンテナー内で実行します（例: `podman exec <server-container> umrs-server admin
token generate-jwt ...`）。2026-10-03 の変更を含む converge が適用された環境では、
発行されたトークンにそのサイトの公開 Gateway URL が埋め込まれます
（`UMRS_PUBLIC_GATEWAY_URL`。converge が各サイトのサーバーコンテナーに設定します）。
そのため、ユーザーは `r4 auth login --api-key TOKEN` だけでログインできます。
その converge より前に発行されたトークンには URL が含まれないため、引き続き
`--gateway-url` が必要です。
別の URL を埋め込むには `--gateway-url URL` を、URL を埋め込まないには `--no-gateway-url` を指定します。
以下の `USERNAME`、`PROJECT_ID`、`ACCOUNT` は、実際の値を表すプレースホルダーです。

```bash
# Option 1: Re-generate separately (if user was already added without --issue-token)
umrs-server admin token generate-jwt \
  --user USERNAME \
  --project PROJECT_ID \
  --days 90
```

または、アカウント作成とトークン発行を組み合わせた次のワンライナーを使用します。

```bash
# Option 2: Create account + token in one step
umrs-server admin user add USERNAME \
  --fullname "Firstname Lastname" \
  --email user@example.org \
  --role user \
  --project PROJECT_ID \
  --slurm-account ACCOUNT \
  --issue-token \
  --token-days 90
```

トークンが標準出力に表示され、その後ろに一緒に送るログイン用の行が表示されます。
両方をコピーして、新規ユーザーに送ってください。

**出力例**（サーバーコンテナー内での `user add ... --issue-token`）:

```
...
  Onboarding token (valid 90d):
    eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...

  Onboarding steps for the new user:
  1. (recommended) r4 via Gateway HTTP (the token carries the externally configured gateway URL, so no other flag is needed):
       r4 auth login --api-key eyJhbGci...
  2. (alternative) umrs direct ZMQ — requires CURVE keys if CURVE auth is enabled:
       umrs login --host HOST --api-key eyJhbGci...
...
```

環境変数 `UMRS_PUBLIC_GATEWAY_URL` が設定されていない環境で発行されたトークンには Gateway URL が
含まれません。その場合のログイン用の行は
`r4 auth login --gateway-url https://HOST/SITE --api-key ...` となるため、送信前に
`https://HOST/SITE` をサイトの公開 URL に置き換えてください（トークン発行
コマンド自体は、この例示用のリテラルをそのまま使用することを拒否します）。

### A4. ユーザーレコードを確認する

```bash
umrs-server admin user list
umrs-server admin user show <username>
```

### A5. （任意）レガシーな experience/config テンプレートを生成する

```bash
umrs-server admin user generate-template <username> \
  --fullname "Firstname Lastname" \
  -o user_<username>.json
```

これは、レガシーな UMRS の experience/modality/bucket 設定を必要とするクライアント専用です
（B3 を参照）。通常の R4 オンボーディングには不要で、ログイントークンや接続情報の検出を
置き換えるものでもありません。

---

## パート B — ユーザー: 初回ログイン

以下の手順は**ユーザーのマシン**（ノート PC、ログインノード、コンテナー）で実行します。

### B1. クライアントをインストールする

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
export PATH="$HOME/.local/bin:$PATH"
```

このクライアントは PyPI 上にないため、`pip install r4` を実行すると無関係なパッケージが
取得されます（2026-11-07 修正）。上記のインストーラーか、クローンを使用してください（
[クイックスタート](02-quickstart.md)を参照）。macOS と Linux、および Windows では
WSL2 内で動作します。アップグレードするにはインストーラーを再実行し、アンインストールするには
`uv tool uninstall r4` を実行します。

より充実した機能を利用するには、クローンからアクティブな仮想環境へ
追加コンポーネントをインストールします。

```bash
pip install -e "./r4[chat]"         # Rich formatting for chat
pip install -e "./r4[companion]"    # Rich/prompt-toolkit Python REPL fallback
pip install -e "./r4[umrs]"         # Optional pyzmq direct-ZMQ transport
pip install -e "./umrs/src[client]" # HTTP-capable UMRS CLI
```

Console v3 は `r4 tui install` で別途インストールし、`r4 console` で起動します。
`r4[companion]` がインストールするものは、旧来の JS/Ink サーフェスではありません。
Gateway HTTP はファイル/データ操作にも対応しているため、直接 ZMQ は任意です。

インストールを確認します。

```bash
r4 --version
```

### B2. 認証を行う

管理者から受け取ったのが Gateway のアドレスだけで、トークンがない場合は、次のように一度ログインすれば
すべてのサイトを使えます。

```bash
r4 login --gateway-url "https://HOST/SITE"
```

トークンがある場合は、それを使います（`TOKEN` をそのトークンに置き換えてください）。

```bash
r4 login --api-key TOKEN
```

`r4 login` は、名前付きの**プロファイル**を `~/.config/r4/` に保存し、Gateway に対して
トークンを検証します。トークンが JWT の場合、ユーザー名、プロジェクト、Gateway URL、有効期限を
自動的に抽出するため、他のフラグは必要ありません。

**SSH トンネルの例**（Gateway がそのホストからしか到達できない場合）:

```bash
# First open the SSH tunnel (once per session)
ssh -fN \
  -L <gateway-port>:127.0.0.1:<gateway-port> \
  <gateway-host>

# Then log in — override gateway_url to use tunnel endpoint
r4 login --gateway-url http://127.0.0.1:<gateway-port> --api-key TOKEN
```

[第 3 章](03-authentication.md)では、OIDC も含めたすべてのログイン方法と、Gateway ごとにどの方法を
使うかを説明しています。

### B3. （任意）レガシーな experience/config テンプレートをインポートする

管理者から `user_<username>.json` テンプレートが提供され、そのレガシーな UMRS の
experience/modality/bucket 設定が特に必要な場合:

```bash
umrs config init \
  --template user_<username>.json \
  --username <username>
```

これはサーバーエンドポイントを設定**せず**、現在の R4 オンボーディングにも不要です。
通常の `r4 login` は、トークンと connect-info から R4/UMRS のプロファイル、Gateway、
直接 ZMQ の接続詳細を作成して同期します。

### B4. 接続を確認する

```bash
r4 config show          # Active profile (gateway URL, project, username)
r4 health               # Platform readiness check
r4 model list           # First authenticated API call
```

以下は `r4 health` の想定される出力です（形式はバージョンによって多少異なる場合があります）:

```
✓ Gateway is ready
  gateway     ok
  auth_sidecar ok
  umrs        ok
Checked context: profile=default project=<project>
```

ここで `gateway`、`auth_sidecar`、`umrs` の各行により、エッジの連携と、
プラットフォーム側の UMRS に利用者の資格情報を通じて到達できることが確認できます。

もし `r4 model list` が `Authentication failed` を返す場合は、トークンの有効期限が切れているか、
Gateway URL が誤っている可能性があります。管理者にトークンの再発行を依頼してください。
一度のログインですべてのサイトを使っている場合は、`r4 auth status` が対処方法を表示します。

---

## パート C — 簡単なスモークテスト

ログインに成功したら、アカウントでプラットフォームが機能することを確認するため、
1 つのコマンドをエンドツーエンドで実行します。

```bash
r4 chat "Hello from <username>. What is 2 + 2?"
```

モデルから応答があれば、アカウントのオンボーディングは完了です。

---

## リファレンス: 管理者がよく行う操作

### ユーザーのトークンを再設定する

```bash
umrs-server admin token generate-jwt \
  --user USERNAME \
  --project PROJECT_ID \
  --days 90
```

### ユーザーを別のプロジェクトに追加する

```bash
umrs-server admin user add-to-project <username> <project-id>
```

### Slurm アカウントを設定または変更する

```bash
umrs-server admin user set-slurm-account <username> <slurm-account-name>
```

### ユーザーを無効化 / 再有効化する

```bash
umrs-server admin user disable <username>
umrs-server admin user enable <username>
```

### ブラウザーでのログイン — 既存ユーザーを IdP サブジェクトに結び付ける

```bash
# Take the OIDC subject from the identity provider's user administration
umrs-server admin user set-oidc-subject <username> <oidc-subject>
```

---

## トラブルシューティング

| 症状 | 考えられる原因 | 対処方法 |
|---------|--------------|-----|
| `Authentication failed` — 発生箇所: `r4 model list` | トークンの有効期限切れ、または誤ったトークン | 再生成に使用するコマンド: `umrs-server admin token generate-jwt` |
| `Connection refused` — 発生箇所: `r4 health` | SSH トンネルが開いていない | トンネルを開く: `ssh -fN -L <gateway-port>:127.0.0.1:<gateway-port> <gateway-host>` |
| `Cannot provision endpoint` | Slurm アカウントが未設定 | 管理者が実行: `umrs-server admin user set-slurm-account` |
| ブラウザーでのログインに失敗する（どのサイトにも該当するアカウントがない、またはアカウントが関連付けられていない） | サブジェクトが結び付けられていない | 管理者が実行: `umrs-server admin user set-oidc-subject` |
| `r4 login` は成功するがモデルがない | モデルがステージングされていない | 実行: `r4 model list --scope system`。その後、管理者にモデルのステージングを依頼する |

---

## 次のステップ

- [第 2 章 — クイックスタート](02-quickstart.md) — 最初のチャット、RAG、エンドポイントのワークフロー
- [第 3 章 — 認証](03-authentication.md) — すべてのサイトで使える一度のログイン、トークン、セキュリティキー、プロファイル
- [第 6 章 — エンドポイント](06-endpoints.md) — モデルエンドポイントのプロビジョニングと管理
- [第 20 章 — ユーザーとアクセス管理](20-user-management.md) — 完全な管理者向けリファレンス
