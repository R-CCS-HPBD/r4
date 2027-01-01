<!-- r4-source-sha256: 12c07c6840a8d9849a639cb57b249c3339fed2dbece11eaa26c69fe8f8ff3c38 -->

# 付録 B — 環境変数

コンポーネント別環境変数の完全なリファレンス。

## R4 クライアント

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_GATEWAY_URL` | — | ゲートウェイエンドポイント URL |
| `R4_CONFIG_HOME` | — | r4 設定ホームそのもの（設定、トークン、ソース、セッション、フック、キーマップ、プロンプト履歴）。未設定の場合は `$XDG_CONFIG_HOME/r4`、それもなければ `~/.config/r4`。CLI、コンパニオン、コンソール、VS Code 拡張機能はすべてこの1つの規則に従う（2026-11-23。以前はコンソールだけが `R4_CONFIG_HOME` を読み、複数の CLI パスが `XDG_CONFIG_HOME` を無視していた） |
| `R4_COMPANION_DB` | `<config home>/companion/sessions.db` | ローカルセッションデータベース（チャット履歴、メッセージ、ベニュー）。2026-11-24 以降、r4 の唯一のセッションデータベース |
| `R4_SESSION_DB` | — | **2026-11-24 削除**（SH-D2）。廃止された第2ストア `r4.chat_core.session_store` が `<config home>/sessions.db` を指すために使用されていた。r4 は現在これを読み込まない。残っている `~/.config/r4/sessions.db` は読み込みも移行もされず、削除できる。使用すべきなのは `R4_COMPANION_DB` |
| `R4_API_KEY` | — | 認証トークン |
| `R4_PROJECT_ID` | — | デフォルトプロジェクト ID |
| `R4_MODEL` | — | デフォルトモデル名 |
| `R4_DECISION_MODEL` | `Bespoke-Nimble-9B`（2026-10-03 以降。プラットフォームがこれを提供する場所でのみ使用） | 決定モデルとして `decision_evaluate` とハーネスゲートで使用する（`off` で無効化）。上書きする対象は `/decision-model` |
| `R4_TIMEOUT` | `300` | リクエストタイムアウト（秒）。ストリーミングされるエージェントラウンドでは、チャンク間のアイドル時間の上限となる |
| `R4_STREAM_BLOCKING` | `1` | エージェントループのモデル呼び出しはサーバーからストリーミングされて組み立てられる。`0` は通常の非ストリーミング POST として送信する |
| `R4_MAX_OUTPUT_TOKENS` | （未設定） | すべてのエージェントラウンドで送信される出力上限。未設定の場合はモデルの公開上限。それがなければ推論モデル（glm-5、kimi-k2/k3、deepseek-r1、qwen3、gpt-oss…）では 131,072、それ以外はサーバーのデフォルト。`0` は上限を一切送信しない。プロンプトの後にコンテキストウィンドウに残っている量に制限される |
| `R4_MODEL_CONTEXT_WINDOW` | （未設定） | モデルのコンテキストウィンドウをトークン数で上書きする。圧縮予算（ウィンドウ × 0.90 − 4,096）とツール履歴予算を設定する。デフォルトはエンドポイントが公開するウィンドウ。Ollama サーバー上で直接到達したモデルでは `/api/ps` と `/api/show` から得られる min(trained, served)、それがなければ 32,768、それ以外は R4 のモデルテーブル。`/context` は使用中のウィンドウを表示する（2026-10-30） |
| `R4_MEMORY_DIR` | `~/.config/r4/memory` | 保存されたメモリーの格納場所（`user/` と `projects/<key>/`、ノートごとに1ファイル）。呼び出しごとに読み込まれる（2026-11-07） |
| `R4_MEMORY_INDEX_CHARS` | `6000` | 1ターンが保持する保存済みメモリーインデックスの文字数。より長いインデックスは、さらに存在する旨を示すマーカーで終わる（2026-11-07） |
| `R4_COMPANION_MEMORY_DIR` | `~/.config/r4/companion` | 旧 `memory.json` のフォルダー。2026-11-07 以降はノートをユーザースコープへコピーするためだけに1回読み込まれる。そのスコープは `R4_MEMORY_DIR` |
| `R4_COMPANION_LENGTH_RECOVERIES` | `4`（`12` は `R4_AUTONOMOUS=1` の場合） | 応答が出力上限で打ち切られた後、停止するまでにエージェントが1ターンで継続する回数 |
| `R4_AUTONOMOUS` | （未設定） | `1` は無人実行を示す（Terminal-Bench ドライバーが設定する）。スタックループガードは、チェックポイントダイジェストで終了する代わりに「アプローチを変更する」という促しを送り、出力上限および空応答からの回復回数が増える |
| `R4_AUTOPILOT_SERVER_POLICY` | （未設定 = off） | `1` はセッションのプロジェクトスコープで組織の許可リストを参照し、`autopilot(policy)` を表示する。2026-11-09 のオートパイロットポリシー更新以降、ローカルポリシーのプロンプトには、オートパイロットをブロックする代わりに、監査注記付きで自動応答する。バックエンドの認可は引き続き適用される。off の場合、ローカルでの組織ポリシー参照は行わない |
| `R4_COMPANION_REASONING_KEEP` | `2` | 推論を完全に再生する、過去のアシスタントラウンド数。それより古いラウンドには短いプレースホルダーを使用する（`-1` = すべて再生） |
| `R4_COMPANION_REASONING_MAX_CHARS` | `24000` | 保持されたラウンドでは、「以前の推論を省略」というマーカーの後に、推論の最後の N 文字だけを再生する（`0` = 全体）。116k トークンの推論を完全に再生すると、TB 4.0 のプロンプトが 15k トークンから 131k トークンに増大した |
| `R4_COMPANION_THINK_BUDGET` | `16000` | 回答またはツール呼び出しの前に、モデルラウンドが使用できる推論トークン数（4 文字を1トークンとして計数）。これを超えるとラウンドは停止し、エージェントは検討を締めくくってモデルが計画に基づいて行動できるようにする。`0` = 予算なし。モデルサーバーが締めくくりのリクエストを拒否した場合、セッションでは無効化される |
| `R4_COMPANION_THINK_BUDGET_SEC` | `600` | 回答またはツール呼び出しの前に、モデルラウンドが検討できる秒数（リクエスト時から）。これを超えると `R4_COMPANION_THINK_BUDGET` と同様に検討が締めくくられ、早い方が適用される。`0` = 時間制限なし |
| `R4_COMPANION_TEXT_BUDGET` | `64000`（`R4_AUTONOMOUS=1` の場合）、それ以外は `0` | ツール呼び出しの前に、ラウンドが書き出せる応答テキストの文字数。これを超えるとラウンドは停止し、エージェントは次のステップのツール呼び出しを求める。ツールモードでは、出力上限で打ち切られたテキスト応答が最終回答として扱われることは決してない |
| `R4_COMPANION_TOOL_ARGS_BUDGET` | `100000` | 1つのモデルラウンドがストリーミングできるツール呼び出し引数の文字数。これを超えた場合、または行の少なくとも 80% がコメントである場合にその 4 分の 1 を超えた場合（コード内に計画を記述）、呼び出しを実行する前にラウンドは停止し、エージェントは実行可能なステップを求める。`0` = 制限なし |
| `R4_COMPANION_HISTORY_FULL_ROUNDS` | `40` | 通常のトリミングで保持するツールラウンド数。それより古いラウンドは、各結果と引数文字列の `R4_COMPANION_OLD_ROUND_CHARS` だけを保持する。境界は 10 ラウンドのブロック単位で移動する。`tool_result_fetch` は短縮された結果を再読み込みする。`0` = off |
| `R4_COMPANION_OLD_ROUND_CHARS` | `400` | 結果および引数文字列ごとに保持する文字数であり、より古いラウンドの判定に使うのは `R4_COMPANION_HISTORY_FULL_ROUNDS` |
| `R4_COMPANION_ARG_MAX_CHARS` | `2000` | 過去のラウンド（最新を除くすべて）のツール呼び出しは、長い各引数文字列をおよそこの文字数に切り詰め、先頭と末尾を保持して再生される（`0` = 完全に再生）。`shell_exec` のヒアドキュメントまたは `file_write` を通じて書き込まれたファイル全体が、リクエストごとに逐語的に再生されていた。TB 4.0 の 510k 文字のプロンプトのうち 390k 文字に相当した |
| `R4_COMPANION_LENGTH_TAIL_CHARS` | `12000` | 打ち切られた応答の推論のうち、継続を促すメッセージに持ち越す文字数。継続を開始する条件は `finish_reason=length` |
| `R4_COMPANION_SUBAGENT_MAX_DEPTH` | `2` | ルートコンパニオンの配下における最大の子孫深度（ルート 0、その子 1、孫 2）。同期および非同期の生成はこの上限を共有する。ルートで一度だけ読み込まれ、子孫は自身の環境でこれを緩和できない（2026-11-29） |
| `R4_COMPANION_SUBAGENT_MAX_TOTAL` | `32` | ルートコンパニオンの配下における固有の子孫の最大総数。同期、非同期、入れ子の生成を合計する。実際に開始された子は完了または失敗後も割り当てを保持し、フォローアップは新たな割り当てを消費しない。開始前の失敗では予約を解放する（2026-11-29） |
| `R4_REVIEW_MODEL` | （未設定：セッション自身のモデル） | レビュー用サブエージェントのモデル。ビルドコントラクトのレビューと、タイプ `review` で開始されたヘルパーに使用する。エージェントが特定のヘルパーに指定したモデルが優先される。他のサブエージェントが使う小型の `fast` モデルがレビューを行うことはない（2026-12-25） |
| `R4_TRANSCRIPT_PATH` | （未設定） | セッション（ツール呼び出し、結果、モデルラウンド、促し）の JSONL トランスクリプトをこのファイルに書き込む |
| `R4_TRANSCRIPT_DIR` | （未設定） | 上記と同様だが、このディレクトリーにセッションごとに1つの `<session_id>.jsonl` を書き込む |
| `R4_OIDC_ISSUER` | — | OIDC 発行者 URL。Gateway がログインサービスを案内している場合は使われない（[第 3 章](03-authentication.md#one-login-for-every-site)） |
| `R4_OIDC_CLIENT_ID` | — | OIDC クライアント ID |
| `R4_OIDC_CALLBACK_PORT` | `18338` | ブラウザーでのログインの応答を r4 が待つ、このコンピューターのポート |

### R4 ローカルツールサンドボックス

*2026-10-30 追加*（サンドボックスの動作
については[付録 D](appendix-d-security.md#local-tool-sandbox-on-your-workstation)を参照）。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_SANDBOX` | （未設定 = off） | `on` / `off`（`true`/`false`、`1`/`0`、`yes`/`no` も可）：独自の選択を持たないローカルセッション用のローカルツールサンドボックス。優先順位：`r4 --sandbox`、セッション独自の選択、この変数、プロファイルのデフォルト（`r4 config sandbox`）、off。起動時の `off` が、すでに on のセッションを緩めることは決してない。ここでの `on` はセッションに保存されるため、後で再開しても on のままとなる |
| `R4_LAUNCH_SANDBOX` | （未設定） | 設定元は `r4 --sandbox on\|off` で、コンソールブリッジ、`r4 -p`、REPL 用に設定される。最初の読み取り側が環境から削除するため、エージェントが起動するものには継承されない。手動で設定することを意図していない |
| `R4_WORKTREE` | （未設定 = プロファイルのデフォルト、それもなければ `off`） | `auto` / `off`：`auto` では、エージェントは最初の書き込み前にセッションを git worktree（`.r4/worktrees/auto-<session>`）へ移動し、その後のすべての書き込みもその内部にとどまる。優先順位：セッションの `/worktree mode`、この変数、プロファイルのデフォルト（`r4 config worktree`）、off |
| `R4_SANDBOXED` | （未設定） | サンドボックス化されたすべてのプロセス内で、バックエンド（`bwrap` または `seatbelt`）に設定される。その内部で起動された `r4` はサンドボックスを `on (inherited)` と報告し、再度ラップしない。ユーザーにとっては読み取り専用。手動で設定しても、その `r4` がすでにサンドボックス化されていると思い込むだけである |

サンドボックス内では、`TOKEN`、`SECRET`、`PASSWORD` を含む名前、および
末尾が `_API_KEY` の名前、AWS キー名、`SSH_AUTH_SOCK`、`GPG_AGENT_INFO`、
`DISPLAY`、`XAUTHORITY`、およびホストの `HTTP(S)_PROXY`/`ALL_PROXY`/`NO_PROXY`
は削除される。`R4_GATEWAY_URL` と `R4_GATEWAY_TOKEN` は保持される。別の
名前を保持するには、`sandbox_policy.env_keep` に追加する。これは `config.json`
内のプロファイルの下にある（`profiles.<name>.sandbox_policy`。付録 D を参照）。

### Web 検索バックエンド

*2026-10-30 追加。*
エージェントの `web_search` ツールは、Web アクセスが Public のセッションでのみ動作し、
SearXNG インスタンスを必要とする。`r4 search-server up` はこのマシン上で
インスタンスを起動する（podman、なければ docker）。`r4 search-server status` と `down`
はそれぞれ確認と削除を行う。インスタンスがなければ `web_search` は提供されず、
Public を `/web` で選択すると起動を提案する（2026-11-01。コンソールの `/search-server`
でもいつでも同じ操作ができる）。`web_fetch` には不要である。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_WEB_SEARCH_URL` | （未設定） | JSON 形式を有効にした SearXNG ベース URL（`search.formats: [html, json]`）。ローカルインスタンスより優先される |
| `R4_SEARXNG_PORT` | `8888` | ローカルインスタンスのループバックポート（`127.0.0.1` のみ） |
| `R4_SEARXNG_IMAGE` | `docker.io/searxng/searxng:2026.10.15-b00212a83` | ローカルインスタンスのイメージ |
| `R4_CONTAINER_ENGINE` | （未設定：podman、なければ docker） | エンジンは `r4 search-server` が操作する |

### Web コンソール（`r4 web`）

*2026-11-27 追加。*

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_WEB_STATIC` | （未設定：プレースホルダーページ） | 提供ディレクトリーは、ビルド済み Web アプリを `r4 web` が `/app/` 以下で提供するためのもの。`--static` が優先される |

### R4 エージェント動作スイッチ（TB 4.0 ハーネス修正）

*2026-10-24 追加、レビュー後に同日改訂*（[計画](../development/tb4-harness-efficiency-2026-10-24.md)の項目 H1–H20）。
各ハーネス修正にはスイッチがあるため、ベンチマークの各条件で修正前のビルドとの比較を測定できる。
デフォルトは製品の動作であり、未設定のままにすること。
`R4_AUTONOMOUS=1`（上記）は、以下でその旨が示された無人動作を有効にするが、
ツールやスキルを削除することは決してない。`R4_AGENT_PROFILE=terminal` はベンチマークの
アブレーションであり、製品モードではない。すべての on/off スイッチは `1`/`true`/`yes`/`on` を
on、`0`/`false`/`no`/`off` を off として読み、その他の値ではデフォルトを維持する。
`R4_COMPANION_PROMPT_HYGIENE=0` で `R4_AUTONOMOUS` が未設定の場合、システムプロンプトと
ツール説明は、これらの修正前に R4 が送信していたものとなる。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_COMPANION_PROMPT_HYGIENE` | on | プロンプト修正（H19、H15）：スキルカタログは1回だけ列挙される（ターン中、`<project_state>` ブロックと `project_status` は "Companion Skills" を省く）。UMRS プラットフォームに到達できない間はプラットフォームスキルの本文を含めず（"Skills not loaded" という1行に名前を示す）、`code` スキルは検証用にプロジェクト自身のビルドおよびテストコマンドを示し、`apply_patch` は受け付ける Codex エンベロープを示す。無人実行（`R4_AUTONOMOUS=1`）ではさらに、ワークスペース行が「ユーザーに尋ねる」ではなく「タスクが別のパスを指定しない限りこのルート内にとどまる」となり、セッションの Web アクセスが拒否する間は `web_fetch` / `web_search` が提供されない（`web_fetch` には許可リストまたは public アクセス、`web_search` には public が必要）。対話型セッションでは両方を維持するため、ツールの拒否には引き続き `/web` が示される。`0` は旧プロンプトとツール説明を復元する（`apply_patch` は引き続きエンベロープを受け付ける） |
| `R4_AGENT_PROFILE` | （未設定） | `terminal`：軽量ベンチマークプロファイル（H2）。コンパニオンプロンプトではなく短いコアプロンプト、ツールは `shell_exec`、`python_exec`、`file_read`、`file_write`、`file_edit`、`apply_patch`、`list_dir`、`grep_search`、`glob_search`、`todo_write`、`tool_result_fetch` のみ、スキルは `code` と `polyglot_coding` のみで、スキルカタログ、研究スパイン、プロジェクト状態、ワークフローテンプレートはなし。シェル出力も 16,000 文字に制限し（先頭と末尾、H11）、24k トークンのツール履歴を保持し、3 ラウンド後には以前のツール呼び出し引数を 600 文字に切り詰める。大きな結果は非公開の `$TMPDIR/r4-outputs-<uid>` に退避する（0700、ファイルは 0600。2026-11-23 までは共有の `$TMPDIR/r4-outputs`）（H16）。その他の値：変更なし |
| `R4_TOOL_PYTHON` | （未設定） | インタープリターの対象は `python_exec`、`compile_code`、`run_code`、`test_code`（H1）。未設定の場合、R4 がユーザーによってアクティブ化されていない独自の venv から実行されているとき（pipx、`uv tool`）は、ユーザーのアクティブな環境（`VIRTUAL_ENV`、次に `CONDA_PREFIX`）、ワークスペースの `.venv` / `venv`、次に R4 の venv 外の `python3`/`python` を `PATH` 上から探す順で、最初に使用可能なもの（実行可能で Python 3.8 以降）を選択する。それ以外は R4 のインタープリター。パスを指定するとそのインタープリターを使用する。`sys` は旧動作（R4 独自のインタープリター）を復元する |
| `R4_SHELL_DETACH_ON_TIMEOUT` | on：`R4_AUTONOMOUS=1` の場合、それ以外は off | `1`：タイムアウトを超えても `shell_exec` コマンドは実行を継続する。結果には pid と出力先ファイル（非公開の `$TMPDIR/r4-shell-*` ディレクトリー）が示され、後で `tail` や `kill` に使用できる（H18）。25 秒の上限に達した `find` は引き続き強制終了する。デタッチされたコマンドは R4 の終了時に SIGTERM を受け取り（TUI ブリッジでは SIGTERM/SIGHUP でも）、そのとき、いずれも存続していなければディレクトリーは削除される。TUI はこのオプトインを尊重する。ACP クライアントのストリーミングシェルは決してデタッチしない。`0`：従来どおりタイムアウトでプロセスグループを強制終了する |
| `R4_COMPANION_COMPLETION_REVIEW` | on の条件は `R4_AUTONOMOUS=1` | 無人実行のみ：タスクの最初の最終回答に対して1回のレビューリクエストを行い、タスクを再提示して、終了前に各要件を実際のファイルと照合するよう求める（H4）。`0` で無効化する。対話型セッションでは行わない |
| `R4_COMPANION_TIME_BUDGET_SEC` | （未設定） | タスクの時間予算（秒）。完了レビューで経過時間とともに示される |
| `R4_COMPANION_SAME_CALL_GUARD` | on：`R4_AUTONOMOUS=1` の場合、それ以外は off | 結果がどうであれ、同じツール呼び出し（または A/B のペア）が連続して 6 回繰り返された場合にもスタックループガードを発動する（H5）。無人実行ではモデルにアプローチの変更を求める。ポーリングコマンド（`sleep`、`tail`、`watch`、`wait`）、スケジューラおよび監視プローブ（`squeue`、`sacct`、`pjstat`、`qstat`、`nvidia-smi`、`git status`、localhost への `curl`/`wget` …）、読み取り専用プローブ、ステータス系ツールは対象外。`0` で無効化する。`1` は対話型セッションでも有効にし、発動すると回答モードに切り替わる |
| `R4_COMPANION_NUDGES_AS_USER` | on：`R4_AUTONOMOUS=1` の場合、それ以外は off | ターンの途中で送られるハーネス注記（チェックポイント、ループの促し）は、システムプロンプトに統合されるのではなく、`[harness note]` で始まるユーザーメッセージとして会話内のその位置に残り、隣接するユーザーメッセージと結合されるため、2 つのユーザーメッセージが連続することはない（H8）。`0` は統合を復元する。`1` は対話型セッションでも有効にする |
| `R4_COMPANION_TEMPERATURE` | `0.4` | エージェントラウンドのサンプリング温度（H14）、0–2。無効な値は無視される |
| `R4_COMPANION_TOP_P` | （未設定：送信しない） | `top_p`：エージェントラウンドで送信（H14）、0–1。無効な値は無視される |
| `R4_COMPANION_REASONING_EFFORT` | （未設定：送信しない） | エージェントラウンド、`r4 chat MESSAGE`、`r4 worker run` のデフォルトの推論エフォート。`--effort` とモデル自身のデフォルト（`r4 model effort set`）が優先される。レベルはモデル独自のもの（[CLI リファレンス](13-cli-reference.md#interactive-tui-no-subcommand)） |
| `R4_ASK_USER_MODE` | `ask` | `auto`：`ask_user` は待機せず、「自動応答した」という注記を返す（モデルが最も妥当な選択肢を選び、その旨を述べる）。TUI ブリッジとリモートセッションでは、r4 設定の `ask_user_mode` がこの変数より優先される。応答する UI が接続されていない場合（ヘッドレス実行、ベンチマークドライバー）はこの変数だけが使用される（H12） |

### セッションメッセージング

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_SESSION_BUS` | on | 対話型コンソールタブと Rich REPL セッションはプレゼンスを登録し、3 つのリードセッションメッセージングツールを使用できる。`0` / `off` / `false` / `no` はローカル登録、永続バインディング、ポーリングを省略する。ワンショットの `r4 -p` 実行は常に off であり、存在をアドバタイズせず、直接メッセージング呼び出しは名前を示して拒否される |
| `R4_SESSION_BUS_DIR` | `~/.config/r4/session-bus` | ユーザーごとの非公開プレゼンス／受信ボックスディレクトリー（0700、ファイルは 0600）。デーモンも第2ジョブストアもなし |
| `R4_SESSION_BUS_WAKE` | on | コンソールのみ：アイドル状態のアクティブタブは、R4 の固定された受信ボックス確認指示を含むターンを開始できる。`0` は未読通知を残したまま、そのターンを無効にする。ビジー／バックグラウンドタブが自動開始することは決してない。Rich REPL とワンショットのヘッドレス実行がメッセージターンを自動開始することも決してない |

メッセージ本文が未読通知や起動指示に表示されることは決してない。
REPL では、次の明示的なユーザーターンだけが数／名前のリマインダーを保持し、テキストは
`session_inbox` を通じて読み込まれ、信頼できないツール出力として扱われる。

### R4 検索

*2026-10-10 追加。* これらの変数は、R4 が UMRS にパッセージを要求する方法と、
コンソールがそれらをどう扱うかを制御する。関連性、カット、十分性は引き続き UMRS が決定し、
ここでパッセージの再ランク付けや再カットが行われることはない。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `R4_RAG_ROUTER` | `off` | モデルの最初のラウンドの前に検索し、UMRS のパッセージをユーザーターンに入れる。`off`：実行しない。`auto`：`R4_RAG_ROUTER_AUTO` のサイズクラスのみ。`on`：すべてのモデル。スラッシュコマンド、確認応答、短いメッセージ、ファイルに関するメッセージ（コードフェンス、パス、トレースバック）、プロジェクトのないターンは決してルーティングされない。その他の値の意味は `off` |
| `R4_RAG_ROUTER_AUTO` | `small` | サイズクラスのカンマ区切りリストで、`auto` がルーティングするもの：`small`、`medium`、`large`、`unknown`。空、または既知のクラスがない場合の意味は `small` |
| `R4_RAG_PROFILE` | （未設定） | 検出されたスケールから選択されたものではなく、すべてのモデルに `small`、`medium`、`large` のいずれかのプロファイルを使用する。プロファイルはコンソールのパッセージ数とトークン上限を設定する（small 3 / 1,200、medium 4 / 2,000、large 10 / 8,000。コンテキスト予算の 12% を超えることはない）。UMRS に送信する `profile` も設定する。`auto` がルーティングするクラスは変更しない |
| `R4_RAG_VERIFY` | `annotate` | ルーターがパッセージを表示した場合の回答の引用チェック。このターンでパッセージを受け取ったか、回答が以前のターンの `[S#]` ラベルを引用している場合に行う。モデル呼び出しは行わない。`annotate`：ソースとチェック内容を示す、最大 400 文字のフッターを追加する。`strict`：`annotate` と同様で、引用された文がすべて裏付けのない回答は NOT ENOUGH INFO に格下げされる（ストリーミング時は末尾の注記）。`off`：チェックしない |
| `R4_RAG_EXPAND` | （未設定） | ルーティングされた検索の前にクエリーを拡張する：`multi`（追加の2クエリー。UMRS が融合）、`hyde` と `llm_rewrite`（評価のみ）、または `off`。未設定の場合、大きなリーダーでは `multi`、それ以外はなし。セッションのモデルを1回呼び出し、失敗した場合は質問だけを使って検索する |
| `R4_RAG_RETRIEVE_TIMEOUT` | `10` | 1回の `rag.retrieve()` または `rag.fetch_passage()` 呼び出しが待機できる秒数。超えることのない上限は `R4_TIMEOUT` |
| `R4_MODEL_SCALE` | （未設定） | `small`、`medium` または `large`：あらゆる `r4 model scale set` ピン設定やプローブより先に、このプロセス内のすべてのモデルをこのサイズクラスとして扱う |
| `R4_KNOWLEDGE_BUNDLE` | （未設定） | パス指定対象は `.kb` バンドル、`.kb.tar.gz` アーカイブ、またはバンドルディレクトリー。`client.rag` はプラットフォームではなくこれをオフラインで検索する。`r4 chat --knowledge` は起動するコンソール用にこれを設定する |

## ナレッジ / OCR

読み込み側は `ResearchProject.__init__()` で、場所は **クライアントマシン**上。
各 `r4 project init`（または `ResearchProject` を直接インスタンス化）の開始時に読み込む。
4 つすべてを一緒に設定する必要があり、いずれかが欠けていれば機能は off のままとなる。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `KNOWLEDGE_OCR_ENABLED` | `""`（off） | スキャンされた PDF の OCR フォールバックを有効にするには `1` / `true` / `yes` / `on` に設定する |
| `KNOWLEDGE_OCR_BASE_URL` | — | ビジョンモデルの OpenAI 互換ベース URL（例：`https://gw.example.com/gw/llm/v1`）。Gateway の `/gw/llm/v1` ルートを指定し、LiteLLM を直接指定してはならない |
| `KNOWLEDGE_OCR_MODEL` | — | 提供モデル名は `r4 model list` に表示されるとおりのもの（画像入力を受け付ける必要がある） |
| `KNOWLEDGE_OCR_API_KEY` | — | 転送される Bearer トークンは `Authorization: Bearer <key>` として指定する。通常は `R4_API_KEY` と同じキー |

**プラットフォームがアップロードを取り込むときの OCR（2026-12-25）。** `KNOWLEDGE_OCR_ENABLED` は
このステップを制御しない。プロジェクトで使えるタイプ `ocr` または `vlm` の準備完了エンドポイントがあれば
実行される。モデルは運用者がサーバーの `site.yaml` で選ぶ。空のリストを指定すると、このステップは無効になる。

```yaml
extra:
  service_roles:
    knowledge_ocr: []        # or, for example, [svc-ocr]
```

サーバー自身の環境に `KNOWLEDGE_OCR_BASE_URL` または `KNOWLEDGE_OCR_MODEL` が設定されている場合は、
そのモデルが使われ、リストは空であっても無視される。リストを使う前に、サーバーからこれらを削除すること。

## vLLM

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `VLLM_MODEL_PATH` | — | 事前にステージングされたモデルパス |
| `VLLM_MAX_MODEL_LEN` | `4096` | 固定の最大コンテキスト長 |
| `VLLM_MAX_NUM_SEQS` | `4` | 最大同時シーケンス数 |
| `VLLM_ENABLE_TOOL_CALLING` | `true` | 関数呼び出しを有効化 |
| `VLLM_TENSOR_PARALLEL_SIZE` | `1` | GPU テンソル並列度 |
| `VLLM_PIPELINE_PARALLEL_SIZE` | `1` | パイプライン並列度 |
| `VLLM_PORT` | `8000` | サービスポート |
| `TRANSFORMERS_OFFLINE` | `1` | 必須：インターネットアクセスなし |
| `HF_HUB_OFFLINE` | `1` | 必須：HF Hub アクセスなし |

## LiteLLM

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `LITELLM_MASTER_KEY` | — | 認証キー |
| `LITELLM_PORT` | `11434` | API ポート |

## UMRS LLM およびチャットプロキシ

OpenAI 互換プロキシ `/umrs/llm/v1/*`（`LLM_PROXY_*`）
と`/umrs/chat/v1/*`（`CHAT_PROXY_*`）のアップストリーム制限（秒）。長い推論ターンが
打ち切られないよう、2026-10-05（W5）に分割された。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `LLM_PROXY_CONNECT_TIMEOUT` / `CHAT_PROXY_CONNECT_TIMEOUT` | `10` | アップストリームへの TCP 接続 |
| `LLM_PROXY_IDLE_TIMEOUT` / `CHAT_PROXY_IDLE_TIMEOUT` | `600` | **ストリーミング**応答の2つのチャンク間で許容される最長の無通信時間。チャンクを生成し続けるストリームには合計制限がない |
| `LLM_PROXY_TOTAL_TIMEOUT` / `CHAT_PROXY_TOTAL_TIMEOUT` | `7200` | 1つの**非ストリーミング**リクエストの全体期限。超過時の LLM プロキシの応答は 504 `llm.gateway_timeout`、チャットプロキシの応答は 502 `chatapi.bad_gateway` |
| `LLM_PROXY_READ_TIMEOUT` / `CHAT_PROXY_READ_TIMEOUT` | — | **非推奨**（2026-10-05）。アイドル制限のエイリアスで、`*_IDLE_TIMEOUT` 名が未設定の場合にのみ使用される。非ストリーミングリクエストを制限しなくなった |
| `LLM_PROXY_LIST_TIMEOUT` | `120` | エンドポイントごとの読み取り制限で、集約リストは `GET /v1/models` が構築する |

## ゲートウェイ

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `GENAI_BASE_URL` | — | バックエンド LiteLLM URL（**従来の Python Gateway のみ**。NGINX + auth-sidecar エッジでは読み込まれない） |
| `UMRS_BASE_URL` | — | UMRS サービス URL |
| `RATE_LIMIT_RPS` | `5` | 1 秒あたりのリクエスト数制限 |
| `AUDIT_LOG_DB` | — | 監査ログデータベース URL（**従来の Python Gateway のみ**） |

## NGINX

NGINX の制限は、デプロイされた `nginx.conf` で設定する（client_max_body_size、
プロキシタイムアウト）。環境変数では設定しない。変更するには
`deploy/` 内の設定を編集し、Ansible で再デプロイする。

ゲートウェイエッジでは、これらは `gateway/nginx/conf.d/server.conf` で設定する。
このファイルを変更した後はゲートウェイイメージを再ビルドする。
2026-10-05 以降、`/gw/llm/` と `/gw/companion/` はプロキシの合計制限に合わせて
最大 `7200s` のアップストリーム読み取りを許可する。その他のルートは独自の制限を維持する
（例えば `/gw/chat/` は `600s` のまま）。443 の Apache TLS
フロントには独自の `ProxyTimeout 600` があり、特権プレイによって管理される。

## Slurm

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `SLURM_PARTITION` | `gpu` | Slurm パーティション |
| `SLURM_TIME` | `02:00:00` | ジョブ時間制限 |
| `SLURM_GPUS` | `1` | ジョブごとの GPU 数 |
| `SLURM_CPUS` | `8` | ジョブごとの CPU 数 |

## EgressGuard

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `EGRESS_GUARD_ENABLED` | `true` | ガードの有効化／無効化 |
| `EGRESS_PROXY_PORT` | `8888` | プロキシ待ち受けポート |
| `EGRESS_DOMAIN_ALLOWLIST` | — | カンマ区切りドメイン |
| `EGRESS_BLOCK_PATTERNS` | — | ブロックする正規表現パターン |
| `EGRESS_MAX_RESPONSE_MB` | `100` | 最大応答サイズ |
| `EGRESS_RATE_LIMIT_RPM` | `60` | レート制限（リクエスト／分） |
| `EGRESS_AUDIT_LOG_PATH` | — | 監査ログディレクトリー |
| `EGRESS_LOG_BODIES` | `false` | リクエスト／応答本文をログに記録 |

## MinIO / S3

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `MINIO_ROOT_USER` | — | MinIO root ユーザー名 |
| `MINIO_ROOT_PASSWORD` | — | MinIO root パスワード |
| `S3_ENDPOINT` | — | S3/MinIO エンドポイント URL |
| `S3_ACCESS_KEY` | — | S3 アクセスキー |
| `S3_SECRET_KEY` | — | S3 シークレットキー |

## PostgreSQL

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `POSTGRES_PASSWORD` | — | データベースパスワード |
| `POSTGRES_DB` | `umrs` | データベース名 |
| `POSTGRES_USER` | `umrs` | データベースユーザー |
| `DATABASE_URL` | — | 完全な接続 URL |

## ビジョン

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `VISION_REQUIRE_PRESIGNED_URLS` | `true` | 署名付き URL アクセスを強制 |
| `VISION_ADAPTERS` | — | 有効にするアダプター名のカンマ区切りリスト |
| `VISION_ADAPTERS_DIR` | — | アダプター定義を含むディレクトリー |
| `VISION_PRESIGNED_URL_TTL_SEC` | — | 署名付き URL の TTL |
| `VISION_S3_PRESIGN_ENDPOINT` | — | 署名付き URL に使用する S3 エンドポイント |
| `VISION_STACK` | — | ビジョンスタックの種類 |

## UMRS サーバー

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_SITE_CONFIG` | — | 設定ファイル `site.yaml`（主設定ファイル）へのパス |
| `UMRS_HTTP_HOST` | `0.0.0.0` | UMRS HTTP バインドアドレス |
| `UMRS_HTTP_PORT` | `8000` | UMRS HTTP ポート |
| `UMRS_DB_URL` | — | PostgreSQL 接続 URL |
| `UMRS_LOG_LEVEL` | `INFO` | ログの詳細度 |
| `UMRS_LOG_FORMAT` | — | ログ出力形式 |
| `UMRS_AUTH_MODE` | — | 認証モード |
| `UMRS_ADMIN_TOKEN` | — | 管理者 Bearer トークン |
| `UMRS_PUBLIC_GATEWAY_URL` | 未設定 | 2026-10-03：このサーバーの公開ゲートウェイベース URL（例：`https://gateway.example.test/front`）。`umrs-server admin token generate-jwt` と `user add --issue-token` はこれをトークンの `gateway_url` クレームとして埋め込むため、`r4 auth login --api-key TOKEN` に他のフラグは不要となる。`--gateway-url URL` はこれを上書きし、`--no-gateway-url` はこれを除外する。すべてのソース共通の1つの規則：`http(s)://HOST[:PORT][/PATH]` の形式で、使用できるのは英数字と `. _ ~ / -` だけである。末尾のスラッシュは削除される。これに当てはまらない環境変数の値は警告付きで無視され、これに当てはまらない明示的な `--gateway-url` は終了コード 2 で終了する。umrs-front では、converge がサイトごとの `.env` 行 `UMRS_<C>_PUBLIC_GATEWAY_URL`（`umrs_front_<c>_gateway_url` から）を書き込み、compose は各サイトの行をこの名前でそれぞれの `umrs-server-<c>` にマッピングする。URL はベニューごとのものであり、共有ハブはユーザーのベニューによって選択しなければならない |
| `UMRS_TRANSPORT` | — | トランスポートバックエンド（`zmq` または `http`） |
| `UMRS_TUNNEL_MODE` | — | 有効化（`true`）の場合、ZMQ を `127.0.0.1` のみにバインドする |
| `UMRS_MAX_CONCURRENT_JOBS` | — | 最大同時ジョブ数 |
| `UMRS_MAX_GPUS_PER_JOB` | — | ジョブごとの GPU 上限 |
| `UMRS_MAX_WALLTIME_SEC` | — | ジョブの最大経過時間 |
| `UMRS_REQUIRE_PROJECT` | — | API 呼び出しにプロジェクトコンテキストを要求 |
| `UMRS_SCHEDULER_ENABLED` | — | cron ベースのスケジューラを有効化（`false` はバックグラウンドの tick スレッドを完全に無効化） |
| `UMRS_SCHEDULER_TICK_SECONDS` | `60` | スケジューラエグゼキューターの tick 間隔（下限 1 秒） |
| `UMRS_SERVICE_LIFECYCLE` | — | サービスライフサイクル管理モード |
| `UMRS_ALLOWED_PARTITIONS` | — | カンマ区切りの Slurm パーティション許可リスト |

### UMRS プロジェクトデータクラス（2026-10-16）

プロジェクトのデータクラスが許可する内容と、新しいプロジェクトの初期クラス。
ユーザー向けの説明については
[第5章](05-projects-models.md#data-class-what-may-leave-your-machine)を参照。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_INSTITUTIONAL_PROVIDER_HOSTS` | 未設定または空：機関ホストなし。各デプロイが明示的にオプトインする | 所属機関が運用する推論サービスのホスト名。カンマまたはスペースで区切る。`sensitive` プロジェクトはこれらのホストのいずれかにあるプロバイダーを使用できる。その他の公開または商用プロバイダーは、このプロジェクトではすべて拒否される。**未設定または空**の場合、サイトには機関プロバイダーがなく、UMRS はいずれもパッケージ化しない（2026-11-22 以降）。RIKEN のデプロイは RIKEN の Rikyu サービスを自ら宣言する。裸のホスト名を記述する（`llm.example.ac.jp`）。スキーム、ポート、パス、末尾のドットは削除され、裸のホスト名が使用される。ホストではないエントリー（`user:password@…`、クエリー、ワイルドカード、http または https 以外のスキーム）は無視され、警告がログに記録される。警告にはホストが表示され、ユーザー名、パスワード、クエリーが表示されることは決してない。照合は完全一致で、英字の大文字小文字を区別しない。リストされたホストの任意のポートが一致する。この値は**両方**に届かなければならない。すなわち、リモートセッション開始をチェックしてログイン時に r4 へリストを渡す UMRS サーバー、**および**プロキシされる各リクエストをチェックする推論プロキシ（umrs-front の `umrs-infer`）である。これを受け取らないプロセスには機関ホストがないため、チェック結果が一致しなくなる。umrs-front ではインベントリー変数 `umrs_front_institutional_provider_hosts` を設定する。converge は1つの `.env` 行を書き込み、サーバーと `umrs-infer` の両方がそれを読む。umrs-front ではその行を手動で編集してはならない。次の converge が書き換え、インベントリー変数が未定義の間は、その行を見つけた converge が削除せずに停止する（リストを削除すると機関ホストがなくなるため）。値を変数に移すか（空文字列は「機関プロバイダーなし」を維持）、意図的に行を削除する。r4 は各ユーザーの次回ログイン時に変更を取り込む。スタンドアローンスタックでは外部の機関プロバイダーはデフォルトで設定されない。オプトインするには `UMRS_INSTITUTIONAL_PROVIDER_HOSTS` を `./r4-local up` の前に設定する |
| `UMRS_PROJECT_DEFAULT_DATA_CLASS` | `sensitive`（スタンドアローンスタック：`non_sensitive`） | プロジェクトの**作成時**に設定されるデータクラス：`sensitive` または `non_sensitive`。その他の値は `sensitive` として扱われ、警告がログに記録される。変更しても既存プロジェクトが変わることは決してない。それらは所有者が `r4 project data-class set` で変更する。プロジェクト行を作成する UMRS サーバーが読み込む |

### UMRS プロジェクト作成クォータ（2026-12-02）

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_ACTIVE_PROJECTS_PER_USER_MAX` | `30` | （2026-12-04: デフォルトを 5 から引き上げた。）1 アカウントが共有レジストリ全体で所有できるアクティブなプロジェクトの最大数。リタイア済みプロジェクトとメンバーシップはカウントしない。ユーザー名と OIDC サブジェクトの別名は共有 `users` レジストリで解決して同じ作成枠を使い、未知または競合するアイデンティティは `projects.unavailable` で拒否する。管理者による代理作成は依頼先ユーザーの枠を使う。既存 ID の再登録は上限でも冪等に成功する。上限を超える新規作成は `quota.active_projects_exceeded` (429) を返す。`0` は無制限。不正形式または負の値は警告して 30 に戻す。カウントと挿入はアカウントごとの PostgreSQL アドバイザリートランザクションロックで直列化される。umrs-front では `umrs_front_active_projects_per_user_max` を設定し、スタンドアローンの Compose でも同じ環境変数を読み込む。 |

### UMRS ストアバックエンド（永続性、2026-08）

研究サテライト、ワークフロー実行、コネクター同期状態は、
デフォルトで Postgres をバックエンドとする。すべて同じ契約に従う。`pg` = PostgreSQL を強制
（利用できない場合はエラー）、`memory` = インメモリーリファレンス、`auto`
（デフォルト）= `DB_*`/DATABASE_URL で解決できるプールがある場合は PostgreSQL、
なければインメモリー。

| 変数 | デフォルト | 機能 |
|----------|---------|---------|
| `UMRS_SCIENTIFIC_MEMORY_STORE_BACKEND` | `auto` | `/umrs/scientific-memory/*` の永続化 |
| `UMRS_EVIDENCE_STORE_BACKEND` | `auto` | エビデンスストアの永続性 |
| `UMRS_EXPERIMENT_REGISTRY_STORE_BACKEND` | `auto` | 実験レジストリの永続性 |
| `UMRS_EMBEDDINGS_STORE_BACKEND` | `auto` | 埋め込み（pgvector コサイン） |
| `UMRS_KNOWLEDGE_MODEL_STORE_BACKEND` | `auto` | ナレッジオブジェクト（バージョン + トゥームストーン） |
| `UMRS_HYPOTHESIS_LIFECYCLE_STORE_BACKEND` | `auto` | 仮説ライフサイクル + 履歴 |
| `UMRS_TENANTS_STORE_BACKEND` | `auto` | テナントカタログ |
| `UMRS_CONNECTOR_SYNC_STATE_BACKEND` | `auto` | コネクターカーソル／DLQ／重複排除 |
| `UMRS_WORKFLOW_EXECUTION_REGISTRY` | `auto` | ワークフロー実行レコード |

### UMRS ストレージ / S3

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_STORAGE_PATH` | — | ローカルファイルシステムのストレージパス |
| `UMRS_MINIO_HOST` | — | MinIO ホスト名 |
| `UMRS_MINIO_PORT` | — | MinIO ポート |
| `UMRS_S3_URL` | — | connect-info で通知する完全な S3 オブジェクトストア URL（`UMRS_MINIO_URL` は従来の名前で、引き続き読み込まれる） |
| `UMRS_S3_BUCKET` | — | デフォルト S3 バケット名 |
| `UMRS_PRESIGNED_URL_TTL_SEC` | — | デフォルトの署名付き URL TTL |
| `UMRS_PRESIGNED_URL_MAX_TTL_SEC` | — | 署名付き URL の最大 TTL |

### UMRS モデルレジストリ

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_REGISTRY_BACKEND` | — | レジストリストレージバックエンド |
| `UMRS_REGISTRY_POSTGRES_DSN` | — | モデルレジストリの Postgres DSN |
| `UMRS_ENDPOINT_REGISTRY_SHARED` | 未設定 | （2026-10-03）：`1/true/yes` の場合、エンドポイントレジストリは共有の `umrs_db`（ハブテーブル、マイグレーション 0117）に置かれ、サイトの `site.yaml` 名によってベニュースコープが付けられる。未設定の場合はクラスターごとの `UMRS_REGISTRY_POSTGRES_DSN` の分割を維持する（ロールバックパス）。**情報が失われるロールバック（2026-10-03）：** 各 `front_*` テーブルは U-1 の切り替え時点で凍結されるため、フラグを未設定にすると切り替え時点のスナップショットが読み込まれる。それ以降に登録されたエンドポイントは失われ、そのジョブは孤立したものとして回収され、削除されたものは古いホスト／ポート／ステータスで復活する。逆方向コピーツールはまだ存在しない |
| `UMRS_REGISTRY_READ_ONLY` | 未設定（スタンドアローンの UMRS ナレッジサービスでは `1`） | 2026-10-03：`1/true/yes` の場合、このプロセスは他のプロセスが所有するエンドポイントレジストリを読み取るだけとなる。DDL を実行せず、読み取り専用セッションを使用し、挿入、更新、削除を行わない（`mark_used` はメモリー内にとどまる）。`list_all` ごとにテーブルを再読み込みする。`python -m umrs.api.rag_service` はデフォルトでこれを設定する。**umrs-front の `.env` には決して設定しないこと：** `env_file` は4つすべてのサーバーに値を渡す。`start.sh` は `umrs-rag` にだけ渡し、これを見つけた `umrs-server` はエラーログを出して値を破棄する |
| `UMRS_REGISTRY_VENUE` | site.yaml の `name` | 2026-10-03：読み取り専用リーダーが共有レジストリで参照するベニュー。umrs-front では `start.sh` が `rccs-front` という値を `umrs-rag` に設定する。`UMRS_RAG_REGISTRY_VENUE`（`.env` 内）はそのベニューを変更し、空の値は `rccs-front` にフォールバックする。そこでは全ベニューの読み取りは提供されない（ハブの設計上の決定）。その他の場所では、site.yaml がなく空の場合はすべてのベニューを意味し、警告がログに記録される。書き込み側はこれを無視する。サーバーは常に自身の site.yaml 名を使用する |
| `UMRS_MODEL_STAGING_ROOT` | — | ステージングされたモデルのルートディレクトリー |

### UMRS RAG

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_RAG_DATABASE_URL` | — | RAG 専用 Postgres URL |
| `UMRS_RAG_BIND_HOST` | — | UMRS ナレッジサービスのバインドアドレス |
| `UMRS_RAG_PORT` | — | UMRS ナレッジサービスのポート |
| `UMRS_RAG_EMBEDDING_MODEL` | — | 明示的な埋め込みモデル。未設定の場合はステージ済みナレッジ埋め込みモデル、次にユーザー設定を使用し、MiniLM は最終フォールバックにのみ使用。次元数は読み込んだ埋め込みモデルから導出 |
| `UMRS_RAG_CHUNK_MAX_TOKENS` | — | チャンクごとの最大トークン数 |
| `UMRS_RAG_RERANKER_DEVICE` | — | リランカーのデバイス（`cpu` または `cuda`） |

### UMRS ZMQ トランスポート

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_CONTROL_PORT` | — | ZMQ 制御チャネルポート |
| `UMRS_DATA_PORT` | — | ZMQ データチャネルポート |
| `UMRS_ZMQ_AUTH_TYPE` | — | 認証タイプ（`curve` または `null`） |
| `UMRS_ZMQ_CURVE_SERVER_PUBLIC_KEY` | — | CURVE サーバー公開鍵 |
| `UMRS_ZMQ_CURVE_CLIENT_PUBLIC_KEY` | — | CURVE クライアント公開鍵 |
| `UMRS_ZMQ_CURVE_CLIENT_SECRET_KEY` | — | CURVE クライアント秘密鍵 |
| `UMRS_ZMQ_MAX_PAYLOAD_BYTES` | — | 最大 ZMQ メッセージサイズ |

### UMRS ステップ実行

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `UMRS_STEP_EXECUTOR` | — | ステップエグゼキューターバックエンド: `inproc`（未設定時）、`subprocess`、`podman`、`podman-staged`、`pool`、`remote`、`router`、`slurm`、`slurm-remote`。これ以外の名前ではサーバーは起動しません |
| `UMRS_STEP_EXECUTOR_TIMEOUT` | — | ステップごとのタイムアウト |
| `UMRS_STEP_IMAGE` | — | ステップのデフォルトコンテナーイメージ |
| `UMRS_STEP_GPU` | — | ステップの GPU 割り当て |
| `UMRS_STEP_PODMAN_BIN` | — | Podman バイナリーへのパス |
| `UMRS_STEP_PODMAN_NETWORK` | — | Podman ネットワーク名 |
| `UMRS_STEP_PODMAN_EXTRA_ARGS` | — | Podman の追加引数 |
| `UMRS_STEP_PAYLOAD_MAX_BYTES` | — | 最大ステップペイロードサイズ |
| `UMRS_STEP_PAYLOAD_THRESHOLD_BYTES` | — | S3 オフロードのしきい値 |

### UMRS Janitor（自動クリーンアップ）

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `JANITOR_INTERVAL_SEC` | — | スイープ間隔（秒） |
| `JANITOR_BATCH_SIZE` | — | スイープごとに処理するジョブ数 |
| `JANITOR_ENABLE_TTL` | — | TTL ベースのクリーンアップを有効化 |
| `JANITOR_ENABLE_LIVENESS` | — | 疎通確認を有効化 |
| `JANITOR_ENABLE_ORPHAN` | — | 孤立検出を有効化 |
| `JANITOR_ENABLE_STUCK` | — | スタックジョブの回復を有効化 |
| `JANITOR_STUCK_TIMEOUT_SEC` | — | スタックジョブのしきい値 |
| `JANITOR_TTL_GRACE_SEC` | — | TTL 期限切れ前の猶予期間 |
| `JANITOR_ENABLE_FAILED_RETENTION` | `true` | 保持期間後に FAILED / TERMINATED / EXPIRED のエンドポイント行を削除する（新しいサービスレシピの最初のレプリカが FAILED の場合は残る。そのサービスのアップグレードを一時停止するため） |
| `JANITOR_FAILED_RETENTION_SEC` | `21600` | 終了したエンドポイント行をレジストリに保持する期間 |
| `JANITOR_ENABLE_PARTITION_MOVE` | `true` | キューに入ったモデルジョブを、リストされた別のパーティションへ、そのパーティションが空になった時点で移動する（投入ごとに選択する Slurm サイト向け） |
| `JANITOR_PARTITION_MOVE_AFTER_SEC` | `120` | 移動を試みるまでにモデルジョブがキューに入っている必要がある期間 |
| `JANITOR_PARTITION_MOVE_COOLDOWN_SEC` | `300` | 同じジョブの2回の移動試行の間の最短時間 |
| `JANITOR_ENABLE_TTL_AUTO_EXTEND` | — | アクティブジョブの TTL を自動延長 |
| `JANITOR_TTL_AUTO_EXTEND_SEC` | — | TTL 延長期間 |
| `JANITOR_TTL_AUTO_EXTEND_THRESHOLD_SEC` | — | 自動延長をトリガーするしきい値 |

## A2L（アーティファクト & エージェント系譜）

現在のパスは **UMRS ネイティブの台帳**であり、独立した A2L パッケージ／サービス、ポーラー、
データベース、Redis イベントバスではありません。`r4 run` と `r4 artifact` は `/gw/a2l/*`
を呼び出し、ゲートウェイはそれらのリクエストを `/umrs/a2l/ledger/*` にリライトします。
UMRS 直接クライアントも後者を使用します。

| 変数 | デフォルト | 説明 |
|----------|---------|-------------|
| `A2L_HOST` | デプロイで設定 | `/gw/a2l/*` のゲートウェイアップストリームセレクター。独立した A2L サービスではなく、UMRS サーバーを選択する必要がある |
| `A2L_PORT` | デプロイで設定 | その UMRS アップストリームのポート（デプロイ固有。例: 8002 または 8082） |
