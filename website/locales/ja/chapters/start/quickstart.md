<!-- r4-source-sha256: 9547af85c33dd202ffc23212f20f81eeac7f14a87a9122ed1f88accc00a6fbaf -->

# 2. クイックスタート

**目標:** 約 5 分で利用可能なモデルとチャットできる状態にします。管理者から受け取った Gateway のアドレスまたはトークンを用意してください。サイトとモデルのインフラはすでにデプロイされている必要があります。

UMRS は、アカウント、プロジェクト、モデルの実行、ストレージ、永続ジョブを管理します。R4 は、必要に応じて使うエージェントクライアントです。
HPC デプロイメントでは、UMRS がモデルサーバーを mini-RiVault モデルサンドボックスで実行します。
スタンドアロンのローカルモデルサービスは、別の mini-RiVault ではありません。

<ol class="doc-step-flow" aria-label="Quickstart at a glance">
  <li data-owner="R4">
    <a href="#step-1-install-the-client">
      <span class="doc-step-flow__owner">Install</span>
      <strong>Get the R4 client</strong>
      <span>One installer for CLI, SDK and console</span>
    </a>
  </li>
  <li data-owner="R4">
    <a href="#step-2-authenticate">
      <span class="doc-step-flow__owner">Authenticate</span>
      <strong>Log in to your site</strong>
      <span>In the browser, or with a token</span>
    </a>
  </li>
  <li data-owner="R4">
    <a href="#step-3-verify">
      <span class="doc-step-flow__owner">Verify</span>
      <strong>Check the connection</strong>
      <span>Run health and model checks before continuing</span>
    </a>
  </li>
  <li data-owner="UMRS">
    <a href="#step-4-use-the-platform">
      <span class="doc-step-flow__owner">Use</span>
      <strong>Chat or build knowledge</strong>
      <span>Start with one question; add a project when ready</span>
    </a>
  </li>
</ol>

> **新規ユーザーで、まずアカウントが必要ですか？** [第 0 章 — アカウント作成とオンボーディング](00-onboarding.md)を参照してください。
>
> **サーバーがまだありませんか？** 1 台のマシンで[スタンドアロンスタック](../../deploy/standalone/README.md)を試すか、運用担当者に[第 16 章 — デプロイメント概要](16-deployment.md)の手順を依頼してください。

## ステップ 1: クライアントをインストールする

R4 クライアントは、次の 3 つの軽量パッケージで構成されています。

| パッケージ | 目的 | CLI |
|---------|---------|-----|
| `r4-contracts` | 共通スキーマ（標準ライブラリーのみ、依存関係なし） | — |
| `r4` | 主要なユーザー向け CLI/SDK | `r4` |
| `umrs` | UMRS の診断とコントロールプレーン | `umrs` |

### 推奨: ワンコマンドインストーラー

macOS と Linux で利用できます。Windows では
[WSL2](https://learn.microsoft.com/windows/wsl/install) 内で実行してください。

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
export PATH="$HOME/.local/bin:$PATH"   # only if the installer says so
```

2026-11-07 以降、インストーラーは最新リリース（リリース候補を含む）を
[uv](https://docs.astral.sh/uv/) ツールとしてインストールします。既存の `uv` を使用するか
公式インストーラーで導入し、リリースのクライアントバンドル `r4-client-<tag>.tar.gz` を
ダウンロードして、各パッケージをバンドルの `SHA256SUMS` と照合します（不一致の場合は中断）。
その後、それらのローカルファイルのみから `r4` と `umrs` をインストールし（Python 3.12）、
`r4 tui install` を実行して同じリリースのコンソールバイナリーをインストールします。

| タスク | コマンド |
|------|---------|
| リリースを固定する | `curl -fsSL .../install-r4.sh \| R4_VERSION=v0.2.0-rc2 bash` |
| アップグレード | インストールコマンドを再実行 |
| アンインストール | `uv tool uninstall r4`。`rm -f ~/.local/share/r4/bin/r4-tui` はコンソールバイナリーを削除します（`$R4_TUI_HOME/bin/r4-tui` は `R4_TUI_HOME` 設定時のパス。残りの `~/.local/share/r4` には削除ガード用のゴミ箱が保持されます） |
| コンソールバイナリーをスキップ | `R4_SKIP_TUI=1` |
| 代わりにソースからインストール | `R4_FROM_SOURCE=1`（`R4_BRANCH=<branch or tag>` と併用） |

クライアントバンドルを公開しているリリースがまだない場合、または `R4_FROM_SOURCE=1` を指定した場合、
インストーラーはソースインストールにフォールバックします。クローンは `~/.r4/src` に、
仮想環境は `~/.r4/venv` に作成されます（`git` と Python 3.10 以降が必要）。すべての設定は
`scripts/install-r4.sh` の先頭に記載されています。

これらのパッケージは PyPI 上にありません（`r4` はこのリポジトリーのワークスペースパッケージに
依存するため）。したがって、`pip install r4` ではインストールできません。インストーラーまたは
ローカルクローンを使用してください。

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
pip install -e "./r4[umrs]"              # Optional direct ZMQ; gateway HTTP file/data works too
pip install -e "./r4[mcp-use]"           # MCP protocol support (Python 3.11+)
pip install -e "./umrs/src[client-full]" # ZMQ/CURVE + S3 transport for umrs
```

### サーバーがまだない場合は、スタンドアロンスタックを実行する

リポジトリーのクローンから `./r4-local up` を実行すると、事前ビルド済みイメージ
`ghcr.io/r-ccs-hpbd/r4-standalone-umrs` を使い、UMRS のコアサービスをコンテナーで起動します。
モデルバックエンドは Ollama です。Linux ではデフォルトでコンテナーの Ollama を使用し、
Ollama がインストールされたサポート対象の macOS ホストでは、ホスト上のネイティブ Ollama を使用します。
したがって、モデルが常にもう 1 つのコンテナーで実行されるわけではありません。
`STANDALONE_MODEL_HOST` は、この選択を記録または上書きします。詳しくは
[スタンドアロンスタック](../../deploy/standalone/README.md)を参照してください。

## ステップ 2: 認証を行う

### 一度のログインですべてのサイトを使う

管理者から Gateway のアドレスを受け取った場合は、この方法から始めてください。Gateway がログインサービスを
案内していれば、ブラウザーで一度ログインするだけで、自分のアカウントがあるすべてのサイトを r4 から使えます。

```bash
r4 login --gateway-url "https://HOST/SITE"
```

### トークンでログインする

管理者から送られたトークンで `TOKEN` を置き換えてください。フロントエンドで発行されたトークンには、
そのサイトの Gateway URL とプロジェクトが含まれているため（2026-10-03）、トークンだけで認証できます。

```bash
r4 login --api-key TOKEN

# Extended setup — prompts for model, scaffolds R4.md, runs health checks
r4 login --api-key TOKEN --full
```

トークンに Gateway URL が含まれていない場合（古いトークン、または `--no-gateway-url` で発行された
トークン）は、サイトの公開 URL `https://HOST/SITE` を明示的に指定してください。

```bash
r4 login --gateway-url "https://HOST/SITE" --project PROJECT_ID --api-key TOKEN
```

これらの方法と、セキュリティキーや、デプロイメントの ID プロバイダーを使う OIDC などの他の方法は、
[第 3 章](03-authentication.md)で説明しています。

### トークンを取得する

管理者にアカウントの作成とトークンの発行を依頼してください。サイトの UMRS サーバーコンテナー内で
実行すると、そのサイトの公開 Gateway URL が `UMRS_PUBLIC_GATEWAY_URL` からトークンに埋め込まれます。
それ以外の場所では `--gateway-url "https://HOST/SITE"` を指定してください。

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

`r4 model list` が `Authentication failed` を返す場合、Gateway はログインを受け付けていません。
`r4 auth status` で理由を確認し、`r4 auth login` をもう一度実行してください。トークンを使っている
場合は、新しいトークンが必要です。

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

インストールされた Console v3 バイナリーには Node.js は不要です。コンソール内では、`/models` で
モデルを選択し、`/mode` で対話モードを変更し、`/trust` でツールの承認を調整し、
`/quit`（または Ctrl+Q を 2 回）で終了します。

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

`r4 project import` は永続的な取り込みチェーンをすでに実行するため、その後に非推奨の
ローカルマニフェスト `r4 project init` を実行しないでください。

### Python SDK

```python
from r4 import Client

client = Client()
response = client.chat("What is quantum computing?")
print(response.content)
```

## ステップ 5: デモスイートを実行する（リポジトリーをチェックアウトした場合のみ）

R4 リポジトリーをクローンした場合は、そのルートから実行します。このステップは、
リリースインストーラーを使用した後には不要です。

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

- 詳細な認証オプションは[第 3 章 — 認証](03-authentication.md)を参照
- 対話機能は[第 4 章 — チャットと Companion](04-chat.md)を参照
- エンドポイント管理は[第 6 章 — エンドポイント](06-endpoints.md)を参照
