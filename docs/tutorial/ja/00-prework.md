# 事前準備 — 当日までにノート PC を準備する

2026-11-23 · R4 + UMRS チュートリアル · 日本語 ([English](../en/00-prework.md))

**イベントの前に**必ず済ませてください。所要時間は 30〜60 分で、その大半は
ダウンロードの待ち時間です。当日は 5 分間の確認だけを行います。うまくいかない
場合は、`./r4-local check --tutorial`（手順 5）の出力を運営に送ってください。
当日まで待たずにご連絡ください。

## 1. 自分のマシンで動きますか？

| | 対応（テスト済み） | 可能な範囲で対応（未テスト） | 非対応 |
|---|---|---|---|
| OS | Linux x86_64 | macOS（Apple シリコンまたは Intel）、Windows 11 + WSL2 | WSL2 のない Windows |
| メモリ | RAM 16 GB 以上 | — | 16 GB 未満 |
| ディスク | 空き 15 GB ＋ モデル分（5〜19 GB、下記）。コンテナイメージを手元でビルドする場合は 30 GB ＋ モデル分 | — | それ未満 |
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
| 指定したときだけ：`STANDALONE_MINIMAL=1 ./r4-local up --model llama3.2:3b` | `llama3.2:3b` | 2.0 GB |

ネットワークが遅い場合は、`STANDALONE_MINIMAL=1 ./r4-local up --model qwen2.5:7b` とするとダウンロードを
小さく抑えられます。ノート PC の CPU ではモデルの動作は遅いものの、使うことは
できます。回答に数十秒かかることを見込んでおいてください。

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

```bash
STANDALONE_MINIMAL=1 ./r4-local up
```

この指定で、チュートリアル用の小さい UMRS パッケージを使います。Markdown の
RAG、e5 埋め込み、通常の PDF/PPTX テキスト抽出、チャットはそのまま使え、
Docling のレイアウト抽出と GLiNER の事前タグ付けだけを省きます。
`up` を再実行するときも同じ指定を付けてください。指定がない場合は、
引き続きフル版イメージが既定です。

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

`STANDALONE_MINIMAL=1 ./r4-local up --yes` とすると、途中の質問にはすべて既定値で答えます。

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
（データは残ります）。`STANDALONE_MINIMAL=1 ./r4-local up` で再び起動します。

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
