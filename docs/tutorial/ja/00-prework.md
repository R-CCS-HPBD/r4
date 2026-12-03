# 事前準備 — 当日までにノート PC を準備する

2026-12-02 · R4 + UMRS チュートリアル · 日本語 ([English](../en/00-prework.md))

**イベントの前に**必ず済ませてください。所要時間は 30〜60 分で、その大半は
ダウンロードの待ち時間です。当日は 5 分間の確認だけを行います。うまくいかない
場合は、`./r4-local check --tutorial`（手順 5）の出力を運営に送ってください。
当日まで待たずにご連絡ください。

## 1. 自分のマシンで動きますか？

| | 対応（テスト済み） | 可能な範囲で対応（未テスト） | 非対応 |
|---|---|---|---|
| OS | Linux x86_64 | macOS（Apple シリコンまたは Intel）、Windows 11 + WSL2 | WSL2 のない Windows |
| メモリ | RAM 16 GB 以上 | — | 16 GB 未満 |
| ディスク | full は 15 GB、minimal は 10 GB＋チャットモデル（下記）＋多言語埋め込み **1.13 GB**＋演習用 **5 GB**。コンテナイメージを手元でビルドする場合は 30 GB＋各モデル | — | それ未満 |
| コンテナ | Docker + Compose v2、または Podman 4.7 以上（`podman compose`）で、その実行役（プロバイダ）に Docker Compose v2 を使うもの（macOS：`brew install podman docker-compose`。Linux：`docker-compose-plugin` パッケージまたは Compose v2 のバイナリ） | — | Python 版の `podman-compose` |
| GPU | 不要 | NVIDIA の GPU があるとモデルが速くなる | — |

macOS は、コマンド 1 つの手順をまっさらな Mac で実際に通すまでは「可能な範囲で
対応」としています。動くはずなので、ぜひ試して結果を知らせてください。

ほかに `git`、`python3`、`curl`、`nc`、`openssl` と、空いているポート
8080 および 5555〜5563 が必要です。スタック（ノート PC 1 台で動くサービス一式）は、メモリ量に合わせて
無料のモデルを選びます。そのダウンロードが、ディスクの行の「モデル分」です：

| お使いのマシン | モデル | ダウンロード |
|---|---|---|
| RAM 16〜48 GB で、GPU メモリ 12 GB 以上の GPU がない（Ollama アプリのない Apple シリコンも） | `qwen2.5:7b` | 4.7 GB |
| GPU メモリ 12 GB 以上の NVIDIA GPU、または 24 GB 以上の Apple シリコン（ユニファイドメモリ：CPU と GPU が共有するメモリ）で **[Ollama アプリ](https://ollama.com/download) をインストール済み** | `qwen2.5:14b` | 9.0 GB |
| RAM 48 GB 以上 | `qwen3:30b` | 18.6 GB |
| 指定したときだけ：`STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up --model llama3.2:3b` | `llama3.2:3b` | 2.0 GB |

ネットワークが遅い場合は、手順 3 のどちらかの完全なコマンドに
`--model qwen2.5:7b` を付けると、ダウンロードを小さく抑えられます。
ノート PC の CPU ではモデルの動作は遅いものの、使うことはできます。
回答に数十秒かかることを見込んでおいてください。

**コンテナ VM のメモリ割り当ては、ノート PC 全体の RAM とは別です。** チュートリアルの
軽量構成（`STANDALONE_MINIMAL=1` と macOS 上のネイティブ Ollama
（`STANDALONE_MODEL_HOST=native`）の組み合わせ）では、Docker Desktop または
Podman の VM を **8 GB** にします。full イメージ（`STANDALONE_MINIMAL=0`）や
Ollama も VM 内で動かす構成では **16 GB** にしてください。大きいモデルには、
上表のモデル用メモリも別途必要です。この VM の既定値を下げても、ノート PC
全体の RAM 16 GB 要件や、Linux／WSL2 の共有メモリの確認は変わりません。

## 1A. コンテナエンジン（Docker または Podman）を用意する

**最も簡単な方法：** apt／dnf／pacman の Linux、または Homebrew のある macOS では、
`./r4-local up` に任せられます。エンジンの確認の前に、不足しているホストツール、
Docker／Podman＋Compose v2、uv、macOS のネイティブ Ollama をまとめて提示します。
対話での承諾（または `--yes`）により、そのパッケージの取得と起動を許可します。
パッケージマネージャが sudo の認証を求める場合があります。承諾しない場合は
何もダウンロードせず、シェルの開始ファイルも変更しません。既存のエンジンは
そのまま使い、`STANDALONE_MODEL_HOST=container` を明示した場合はネイティブ
Ollama をインストールしません。

`docker compose version && docker info`、または `podman compose version && podman info`
がすでに動く場合は、この節を飛ばして構いません。動かない場合は、`up` が提示する
計画を承諾するか、以下の手順で **どちらか一方** のエンジンを手動で用意してください。
パッケージマネージャのパスを使い、`/opt/podman/bin` などインストール方法に依存する
ディレクトリを手で PATH に追加しないでください。

### Linux：ルートレス Podman（Docker Desktop 不要）

Debian／Ubuntu：

```bash
sudo apt-get update
sudo apt-get install -y podman docker-compose-v2 uidmap dbus-user-session
sudo loginctl enable-linger "$USER"
systemctl --user enable --now podman.socket
```

Fedora／Rocky／AlmaLinux：

```bash
sudo dnf install -y podman docker-compose
sudo loginctl enable-linger "$USER"
systemctl --user enable --now podman.socket
```

どちらの場合も、Compose とルートレスサービスを確認します。

```bash
podman --version
podman compose version
podman info
```

すでに Docker が動いている場合は、そのまま Docker を使えます。
`docker compose version && docker info` を確認してください。手順 3 には
各エンジンの完全なコマンドがあります。選択は `up` の行に直接書くため、
別に `export` する必要はありません。

### macOS：Homebrew で Podman を導入する

```bash
eval "$(brew shellenv)"
brew install podman docker-compose
hash -r

podman machine init --memory 8192 --disk-size 30
podman machine start
podman compose version
podman info
```

`podman compose` は、ここで Homebrew から入れた Compose v2 プラグインを使います。
machine がすでにある場合は `podman machine start` だけを実行してください。
**上の 8 GB 割り当てが既定なのは、minimal サービスと macOS 上のネイティブ
[Ollama アプリ](https://ollama.com/download) を使う構成だけです**（
`brew install --cask ollama`、`open -a Ollama` を行い、`up` に
`STANDALONE_MODEL_HOST=native` を付けます）。ネイティブ Ollama 自身は、VM の外で
Mac のメモリを使用します。

full イメージや Ollama も VM 内で動かす構成では、Mac の全メモリと空き容量に
応じて **16 GB** にしてください。新規 machine では `--memory 8192` を
`--memory 16384` に置き換えます。既存のスタックを停止してから、ボリュームを
削除せずに machine のメモリだけを変更するには、次を実行します。

```bash
./r4-local down
podman machine stop
podman machine set --memory 16384  # 8192 は minimal＋ネイティブ Ollama の場合だけ
podman machine start
```

Docker Desktop では、**Settings → Resources → Memory** で同じように変更します。
minimal＋ネイティブ Ollama だけを 8 GB とし、full／コンテナ内 Ollama は 16 GB にします。

### Windows 11：Windows ネイティブではなく、必ず WSL2 を使う

Windows ネイティブには対応していません。Ubuntu の WSL2 ディストリビューションを
使い、その中で R4 のコマンドを実行します。エンジンは 2 通りから選べます。

**A：Docker Desktop の WSL 連携。** Docker Desktop for Windows を入れ、使う
Ubuntu ディストリビューションに対して WSL 連携を有効にします。Ubuntu で次を
確認してください。

```bash
docker compose version
docker info
```

手順 3 の Docker の完全なコマンドを使います。エンジンはその行で選択します。

**B：Ubuntu 内でルートレス Podman を使う。** 必要なら Ubuntu を入れてから、
systemd と Podman を有効にします。

```bash
# Ubuntu がまだない場合は、Windows PowerShell で：
wsl --install -d Ubuntu

# 次は Ubuntu の中で実行します：
sudo apt-get update
sudo apt-get install -y podman docker-compose-v2 uidmap dbus-user-session
printf '[boot]\nsystemd=true\n' | sudo tee /etc/wsl.conf
```

WSL で開いている作業を保存し、Windows PowerShell で `wsl --shutdown` を実行して
再起動します（開いていたセッションは閉じますが、ファイルもボリュームも消えません）。
Ubuntu を開き直して、次を確認します。

```bash
sudo loginctl enable-linger "$USER"
systemctl --user enable --now podman.socket
podman --version
podman compose version
podman info
```

最初に `no supported container engine found` が出た場合は、お使いの OS の確認を
すべて終えてから、もう一度 `up` を実行してください。`doctor` をインストールの
確認に使わないでください。`up` が失敗したあとの `doctor` は、ゲートウェイ、UMRS、
RAG のコンテナが起動していないことを表示するだけです。`up` が成功してから実行します。

## 2. チュートリアルのリポジトリを取得する

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
git submodule update --init umrs     # --recurse-submodules なしで clone した場合
```

## 3. 手元のスタックを起動する（コマンド 1 つ）

先に [`bun`](https://bun.sh) 1.3.14 以降をインストールしてください
（`curl -fsSL https://bun.sh/install | bash` のあと、新しいターミナルを開く）。
チュートリアルはコンソール（TUI：ターミナル内で動く操作画面）で進めます。
`./r4-local up` がコンソールの依存パッケージを入れるのは、bun がすでに入っている
ときだけです。bun をインストールできない場合は、この手順のあとに
`r4 tui install` でリリース版のバイナリを取得します。

手順 1A で確認したエンジンを選び、**どちらか 1 つ**の完全なコマンドを
実行します。

```bash
# Docker
STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up

# Podman
STANDALONE_ENGINE=podman STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up
```

エンジン、多言語埋め込み、minimal パッケージの指定は、すべて `up` の行に
直接書きます。コマンドをコピーするだけで 3 つの選択がそろい、別の
`export` は不要です。`STANDALONE_MINIMAL=1` で小さいチュートリアル用
UMRS パッケージを使います。Markdown RAG、通常の PDF/PPTX テキスト抽出、
チャット、埋め込みはそのままで、Docling のレイアウト抽出と GLiNER の
事前タグ付けを省きます。`STANDALONE_MULTILINGUAL=1` は、実測 **1.13 GB** の
`intfloat/multilingual-e5-base` を専用の **me5b** 埋め込み空間に取得し、
日本語の検索に使います。元の e5 空間とボリュームはそのまま残ります。
`up` を再実行するときも、同じ完全なコマンドを使ってください。
`STANDALONE_MINIMAL=1` を外すと full イメージ、
`STANDALONE_MULTILINGUAL=1` を外すと e5-base-v2 が既定に戻ります。

このコマンドは次のことを順に行います。

1. マシンの確認（メモリ、ディスク、ポート、ツール）
2. モデルの選択とダウンロード
3. 手元の UMRS（R4 の処理を実行する基盤：データベース、オブジェクトストレージ、
   モデルサーバ）をコンテナで起動
4. `r4` クライアントを `.venv/`（リポジトリ内の Python 仮想環境）にインストール
   （Python のパッケージ管理ツール [`uv`](https://docs.astral.sh/uv/) が必要です。
   ない場合はインストール方法を表示します）
5. スタックを `r4` の接続先 `standalone` として登録
6. 動作確認（チャット 1 回、文書のアップロード 1 回、検索 1 回）

上のどちらかの完全なコマンドに `--yes` を付けると、途中の質問にはすべて
既定値で答えます。

bun をこの手順の*あと*に入れた場合や、あとで `git pull` した場合は、クライアントと
コンソールを最新にしてください（`./r4-local up` を再実行しても、既存の
クライアントはそのまま残ります）：

```bash
uv sync --all-packages --extra client --inexact && make tui-deps
```

bun もリリース版のバイナリもない場合、`r4` は画面を分割しない、1 行ずつ
入出力する簡単な画面で動きます。

## 4. スタックを確認し、コンソールを開く

ターミナルで：

```bash
./r4-local status
./r4-local doctor
source .venv/bin/activate
r4
```

`./r4-local doctor` の最後の 2 行はプラットフォームの開発者向けです。
`ollama parallel slots` のヒント（`OLLAMA_NUM_PARALLEL`、`env/local.env` での
設定例つき）と、`plane conformance` の警告（`R4_RUN_E2E=1 pytest …`）です。
どちらもチュートリアルには影響しないので、そのままにしてください。大事なのは、
その上にある ✓ / ✗ の行です。

ここから先、チュートリアルはすべて**コンソールの中**（`r4` が開く R4 の TUI）
で進めます。`/` で始まる行はコンソールのコマンドです。`!` で始まる行は、
ワークスペース（作業フォルダ）でシェルコマンドを実行します。コンソールから直接
実行でき、その出力はモデルにも渡ります。コンソールで：

```text
/source                 # standalone を選ぶ
/health                 # ゲートウェイ・エンドポイント・プラットフォームの状態：すべて緑？
/models                 # ./r4-local up でダウンロードしたチャットモデル
```

ゲートウェイは UMRS の入口となる API サーバ、エンドポイントはモデルなどの接続先です。
続けて、チャットに入力します：*1 文で挨拶して。*

## 5. 演習（Lab）用に追加する Python パッケージ 3 つ

エージェントは Python を手元のマシン上で実行するので、エージェントが使う
ライブラリがその環境に入っている必要があります。そのままコンソールで
（`!` はログインシェルで実行されるので、クライアント自身の Python である
`.venv/bin/python` を指定します）：

```text
!uv pip install --python .venv/bin/python matplotlib pandas numba
!.venv/bin/python -c "import numpy, matplotlib, pandas, numba, pytest; print('labs ok')"
```

`matplotlib` と `pandas` は作図用です。`numba` は、Lab 1.3 で走時ソルバ（地震波が
届くまでの時間を計算するプログラム）を速くする方法の 1 つに使います。NumPy を
使う方法は `numba` なしでも動くので、お使いのマシンに `numba` をインストール
できない場合は、そのまま進めて運営に知らせてください。

`/quit` でコンソールを閉じ、3 秒以内に **Ctrl+Q** を押して確定します。続けて
ターミナルで、演習に必要なものをまとめて確かめるチェックを 1 つ実行します：

```bash
./r4-local check --tutorial
```

何も変更せず、表を 1 つ表示します。スタック、コンソール、bun、演習用の
パッケージ、Lab 1.3 のアイコナールのテスト、ISC Bulletin が応答するか、
ディスクの空き、モデルのコンテキスト長（`/context` では 32,768 と表示され、その隣に
それより小さい作業用の予算 25,395 も出ます。理由は Lab 1.1 で説明します）、
演習用のファイルです。WARN の行は任意です。FAIL の行が 1 つでもあれば、表全体を
運営に送ってください。

`/health` がすべて緑で、1 文の回答と `labs ok` が返り、FAIL の行がなければ、
準備は完了です。当日までは `./r4-local down` でスタックを止めておいてください
（データは残ります）。再起動するときは、使うエンジンの完全なコマンドを
もう一度実行します。

```bash
# Docker
STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up

# Podman
STANDALONE_ENGINE=podman STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up
```

*コンソールの外で*（代わりの方法）：`r4 source use standalone`、`r4 doctor`、
`r4 chat "…"` を使えば、普通のターミナルから同じ確認ができます。

## 6. データはどこに置かれるか

ここまでの構成はすべてノート PC の上で動きます。ファイルと結果は手元の
オブジェクトストレージ（SeaweedFS：S3 互換のファイル置き場）に、文書のベクトル
（意味を表す数値の並び）は手元の Postgres + pgvector（ベクトル検索のできる
データベース）に、モデルは手元の Ollama（モデルを動かすサーバ）にあります。
外部の AI サービスには何も送信されません。別の構成を選ぶ場合とその方法は、
チュートリアルの中で扱います。

1 つの演習だけは、意図的にインターネットに接続します。エージェントが、実際の
地震で観測された到達時刻を、公開されている ISC Bulletin（国際地震センターの
地震カタログ）からダウンロードします（International Seismological Centre (2026),
On-line Bulletin, https://doi.org/10.31905/D808B830 ）。ノート PC から出ていく
のは、その地震のデータを求めるリクエストだけです。ネットワークにつながらない
場合、この演習では代わりに合成データ（計算で作った模擬の観測データ）の地震を使います。

## 問い合わせ先

[サポート窓口 / メールアドレス — 後日案内]。`./r4-local check --tutorial` と、
コンソールの `/health`（または `r4 doctor`）の出力を添えてください。
