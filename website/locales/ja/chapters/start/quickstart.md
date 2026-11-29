<!-- r4-source-sha256: 6b11ca77324c3c41f811f7eee242f42c31c3b6c83b21f29ff0f319c2ed599b34 -->

# 2. クイックスタート

このガイドでは、5 分以内にモデルとチャットできる状態になるまでの手順を説明します。管理者が Gateway、UMRS、およびその基盤となるインフラストラクチャーをすでにデプロイしていることを前提とします。

> **新規ユーザーで、まずアカウントが必要ですか？** 管理者とユーザーの両方向けの完全な手順については、[第 0 章 — アカウント作成とオンボーディング](00-onboarding.md)を参照してください。

> **先にインフラストラクチャーをデプロイする必要がありますか？** [第 16 章 — デプロイメント概要](16-deployment.md)を参照してください。

## ステップ 1: クライアントをインストールする

R4 クライアントは、次の 3 つの軽量パッケージで構成されています。

| パッケージ | 目的 | CLI |
|---------|---------|-----|
| `r4-contracts` | 共通スキーマ（標準ライブラリーのみ、依存関係なし） | — |
| `r4` | 主要なユーザー向け CLI/SDK | `r4` |
| `umrs` | UMRS の診断とコントロールプレーン | `umrs` |

### 推奨: ワンコマンドインストーラー

macOS と Linux で利用できます。Windows では、
[WSL2](https://learn.microsoft.com/windows/wsl/install) 内で実行してください。

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
export PATH="$HOME/.local/bin:$PATH"   # only if the installer says so
```

2026-11-07 以降、インストーラーは最新リリース（リリース
候補を含む）を [uv](https://docs.astral.sh/uv/) ツールとしてインストールします。既存の
`uv` を使用するか、公式インストーラーで導入し、リリースの
クライアントバンドル `r4-client-<tag>.tar.gz` をダウンロードし、各パッケージを
バンドルの `SHA256SUMS` と照合します（不一致の場合は中断）。その後、`r4` と `umrs` をそれらの
ローカルファイルのみからインストールし（Python 3.12）、`r4 tui install` を実行して同じリリースのコンソール用
バイナリーをインストールします。

| タスク | コマンド |
|------|---------|
| リリースを固定する | `curl -fsSL .../install-r4.sh \| R4_VERSION=v0.2.0-rc2 bash` |
| アップグレード | インストールコマンドを再実行 |
| アンインストール | `uv tool uninstall r4`。`rm -f ~/.local/share/r4/bin/r4-tui` はコンソールバイナリーを削除します（`$R4_TUI_HOME/bin/r4-tui` は `R4_TUI_HOME` 設定時のパス。残りの `~/.local/share/r4` には削除ガード用のゴミ箱が保持されます） |
| コンソールバイナリーをスキップ | `R4_SKIP_TUI=1` |
| 代わりにソースからインストール | `R4_FROM_SOURCE=1`（`R4_BRANCH=<branch or tag>` と併用） |

クライアントバンドルを公開しているリリースがまだない場合、または `R4_FROM_SOURCE=1` を指定した場合、
インストーラーはソースインストールにフォールバックします。クローンは `~/.r4/src` に、
仮想環境は `~/.r4/venv` に作成されます（`git` と Python 3.10 以降が必要）。すべての
設定は `scripts/install-r4.sh` の先頭に記載されています。

これらのパッケージは PyPI 上にありません（`r4` はこのリポジトリーの
ワークスペースパッケージに依存するため）。したがって、`pip install r4` ではインストールできません。
インストーラーまたはローカルクローンを使用してください。

### ローカルクローンからインストールする

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
make install-client              # r4 + r4-contracts + umrs client
# or
make install                     # full monorepo install (developers)
```

### オプションの追加コンポーネント

クローンから、アクティブな仮想環境へ追加コンポーネントをインストールします。

```bash
pip install -e "./r4[chat]"              # Chat command extras
pip install -e "./r4[jupyter]"           # Jupyter notebook integration
pip install -e "./r4[umrs]"              # ZeroMQ transport for efficient file transfers
pip install -e "./r4[mcp-use]"           # MCP protocol support (Python 3.11+)
pip install -e "./umrs/src[client-full]" # ZMQ/CURVE + S3 transport for umrs
```

### サーバーがまだない場合は、スタンドアロンスタックを実行する

デプロイ済みサイトなしで 1 台のマシン上の R4 を試すには、スタンドアロンスタックを実行します。
このスタックは、UMRS サーバーとその Gateway をコンテナーで動かし、事前ビルド済みイメージ
`ghcr.io/r-ccs-hpbd/r4-standalone-umrs` とローカルモデルサーバーを使用します。クローンから `./r4-local up` を実行してください。
詳しくは[スタンドアロンスタック](../../deploy/standalone/README.md)を参照してください。

## ステップ 2: 認証を行う

### 統合ログイン（推奨）

管理者から送られたトークンで `TOKEN` を置き換えてください。フロントエンドで発行されたトークンには、
そのサイトの Gateway URL とプロジェクトが含まれているため（2026-10-03）、
トークンだけで認証できます。

```bash
r4 login --api-key TOKEN

# Extended setup — prompts for model, scaffolds R4.md, runs health checks
r4 login --api-key TOKEN --full
```

トークンに Gateway URL が含まれていない場合（古いトークン、または
`--no-gateway-url` で発行されたトークン）は、サイトの公開 URL `https://HOST/SITE` を明示的に指定してください。

```bash
r4 login --gateway-url "https://HOST/SITE" --project PROJECT_ID --api-key TOKEN
```

### API キー / JWT（代替方法）

```bash
r4 auth login --api-key TOKEN
```

### OIDC（共有デプロイメント）

OIDC トークンには Gateway URL が含まれないため、`--gateway-url` は引き続き必須です。

```bash
export R4_OIDC_ISSUER="https://<your-okta-domain>/oauth2/default"
export R4_OIDC_CLIENT_ID="<public-client-id>"

r4 auth login \
  --gateway-url "https://HOST/SITE" \
  --project PROJECT_ID \
  --oidc
```

### トークンを取得する

管理者にアカウントの作成とトークンの発行を依頼してください。サイトの UMRS サーバーコンテナー内で実行すると、
そのサイトの公開 Gateway URL が `UMRS_PUBLIC_GATEWAY_URL` からトークンに埋め込まれます。
それ以外の場所では `--gateway-url "https://HOST/SITE"` を指定します。

```bash
# Admin runs on the UMRS server (USERNAME, PROJECT_ID: your values):
umrs-server admin user add USERNAME --project PROJECT_ID --issue-token

# Or generate a token separately:
umrs-server admin token generate-jwt \
  --user USERNAME \
  --project PROJECT_ID \
  --days 30
```

## ステップ 3: 確認する

```bash
r4 config show        # Show saved profile
r4 auth status        # Verify credentials
r4 health             # Platform health check
r4 model list         # First authenticated call
```

もし `r4 model list` が `Authentication failed` を返す場合、トークンが無効です。トークンを再生成し、`r4 auth login` を再実行してください。

## ステップ 4: プラットフォームを使用する

### エンドポイントを起動する

```bash
# List available endpoints
r4 endpoint list

# Provision a new endpoint
r4 endpoint up --model Qwen/Qwen2.5-7B-Instruct --wait

# Or use a public cloud endpoint (no UMRS required)
r4 up --public openai --api-key sk-xxxx --model gpt-4o
```

### チャット

```bash
# One-shot
r4 chat "What is quantum computing?"

# Streaming
r4 chat "Count from 1 to 10." --stream

# Interactive session
r4 chat -i
```

### 対話型 Console v3

```bash
r4 tui install   # once per machine or client update
r4 console
```

インストールされた Console v3 バイナリーには Node.js は不要です。コンソール内では、`/models` でモデルを選択し、`/mode` で対話モードを変更し、`/trust` でツールの承認を調整し、`/quit`（または Ctrl+Q を 2 回）で終了します。

### プロジェクトを作成し、出典付きの質問をする

```bash
r4 project create mylab        # local project record
r4 project register mylab      # durable UMRS project
r4 project switch mylab        # make subsequent commands target mylab
r4 project import ./papers     # durable ingest → understand → embed → verify
r4 knowledge ls
r4 rag docs list --project mylab
r4 rag query "What are the key findings?" --project mylab
```

`r4 project import` は永続的な取り込みチェーンをすでに実行するため、その後に非推奨のローカルマニフェスト `r4 project init` を実行しないでください。

### Python SDK

```python
from r4 import Client

client = Client()
response = client.chat("What is quantum computing?")
print(response.content)
```

## ステップ 5: デモスイートを実行する（リポジトリーをチェックアウトした場合のみ）

R4 リポジトリーをクローンした場合は、そのルートから実行します。このステップは、リリースインストーラーを使用した後には不要です。

```bash
bash demos/run_all.sh --auto
```

## 簡単なトラブルシューティング

| 問題 | 解決方法 |
|---------|----------|
| `r4` が見つからない | `export PATH="$HOME/.local/bin:$PATH"` |
| 認証に失敗する | トークンを再生成: `umrs-server admin token generate-jwt` |
| 接続が拒否される | Gateway URL が正しいかを `r4 config show` で確認 |
| 利用できるモデルがない | エンドポイントの動作確認: `r4 endpoint list` |
| タイムアウトエラー | サービスのステータスを `r4 health` で確認 |

## 次のステップ

- [第 3 章 — 認証](03-authentication.md)で詳細な認証オプションを確認する
- [第 4 章 — チャットと Companion](04-chat.md)で対話機能を確認する
- [第 6 章 — エンドポイント](06-endpoints.md)でエンドポイント管理を確認する
