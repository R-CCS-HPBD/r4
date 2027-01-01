<!-- r4-source-sha256: 4e620c2c3e715d2c68121cd2b526f6c4285df5487496791419f960f424b03041 -->

# 開発者オンボーディング — 1日目から最初の PR まで

**ステータス:** LIVE — 2026-10-18 に記述（計画 H-11.5）、同日時点のツリーと照合して検証済み。
読書順序と各種の正準情報の所在: [docs/README.md](../README.md)。
規則: [AGENTS.md](../../AGENTS.md)（短縮版）および [CONSTITUTION.md](../../CONSTITUTION.md)（拘束力あり）。
人間のワークフロー: [CONTRIBUTING.md](../../CONTRIBUTING.md)。このファイルが、セットアップ、
ゲート、スイートのコマンドを保持する唯一の場所です。

## 1. 日常利用と開発を分ける

開発用チェックアウトから起動したコンソールは、そのチェックアウトのワーキングツリーを
実行します。`r4 console` は、その `r4` のインポート元となったチェックアウトの Console v3
ソースを優先し（`r4/src/r4/_cli/console.py`、起動順序）、そこから生成される Python ブリッジは
コミット前のコードをインポートします。日々の研究には、別のインストールを使用してください。

```bash
# the release's wheels as a uv tool (r4, umrs in ~/.local/bin) plus its
# console binary; pin a tag with R4_VERSION
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | R4_VERSION=<tag> bash
```

（2026-11-07: 以前のインストーラーは `~/.r4/src` にクローンし、`R4_BRANCH` で
ピン留めしていました。現在、これはフォールバック `R4_FROM_SOURCE=1 R4_BRANCH=<tag>` であり、
クライアントバンドルを公開するリリースがない場合にのみ自動的に使用されます。）

日常作業では、そのインストールの `r4` を `PATH` の先頭に置き、チェックアウトの
`.venv/bin/r4`（または `make` ターゲット）は開発中にのみ呼び出してください。ピン留めした
インストールを次へ進めるのは意図的な操作です。次のタグを指定してインストーラーを再実行してください。

`r4 doctor` は、実行中の `r4` パッケージの由来を確認します（行
`install_source`、2026-10-18 追加、計画 H-3.5）。ピン留めしたインストール
（2026-11-07 以降は wheel インストール。ソースフォールバックの場合は `~/.r4/src` のクローンを
editable インストール）とクリーンな開発用チェックアウトは、どちらも合格します。パッケージ
ディレクトリ配下にコミット前の変更があると、その行は数とパスを示す警告（`–`）に変わります。
`r4 doctor --json` は `kind` も表示します。ソースフォールバックのクローンを含む
あらゆる git クローンでは `checkout`、インストーラーの wheel のような git 以外の
インストールでは `installed` です。この警告によって doctor が失敗することはありません。
日常利用中にこの警告が表示されたら、示されたパスを確認してください。通常は、使用している
`r4` が開発用チェックアウトのものです。

## 2. 開発用チェックアウト

このセクションがセットアップを保持する唯一の場所です（2026-10-18）。変更がプルリクエストから
リリースへ至る流れは、[CONTRIBUTING.md](../../CONTRIBUTING.md) に記載されています。

前提条件: Python 3.11+（チェックアウトの `uv.lock` と `.python-version`。
r4 クライアント単体は引き続き 3.10 もサポート、ADR-096）、[uv](https://docs.astral.sh/uv/)、
git（`umrs` サブモジュール、`UMRS-org/umrs` は公開）、統合テスト用の Podman または Docker、
コンソールの開発に限り bun ≥ 1.3.14（`Makefile` の `BUN_MIN`）。

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
git submodule update --init --recursive    # only if you cloned without submodules
make venv && source .venv/bin/activate
make install                       # client + server (or: make install-client); also readies packages/r4-tui-v3 when bun is found
# alternative to make venv/install: uv sync --all-packages --all-extras
# (a venv made before 2026-10-21 is 3.10: rm -rf .venv, then sync again; ADR-096)
bash scripts/install-hooks.sh       # links the tracked pre-commit and pre-push hooks (idempotent)
git -C umrs remote add upstream https://github.com/UMRS-org/umrs.git   # the pre-push hook fetches from a remote named "upstream"
```

非公開開発リポジトリのメンテナーは、代わりに各自のリモートからクローンします
（インストーラー用に `R4_REPO_URL` / `R4_RELEASE_REPO` を設定し、`r4 tui install` にも反映）。

**umrs リモート（2026-10-18 訂正。2026-12-18：UMRS の作業は `devel` にランディングし、
親は `devel` のコミットにリンクします。これは、メンテナーが `main` へのマージを依頼するまで続きます
（[ADR-128](../adr/128-umrs-client-and-r4-separation.md) D-7）。** `.gitmodules` は `UMRS-org/umrs` の
ブランチ `devel` を指定します（ADR-117 U5/U6 により 2026-11-21 から単一ブランチ。
`ai4s-platform` は `bd53fb08` でアーカイブ済み。それ以前については
[ADR-010](../adr/010-umrs-submodule-branch-policy.md) を参照）。したがって新規クローンでは、
サブモジュールの `origin` は*そのまま* UMRS-org になります。pre-push フック
（`scripts/check-umrs-lineage.sh`）は `upstream` という名前のリモートを探します。
これが、上記の最後のコマンドで origin の URL をその名前でも重複設定する理由です。

- **メンテナーの配置:** `origin` = UMRS-org。系譜フック用に同じ URL を `upstream`
  としても重複設定します。機能ブランチでコミットし、`UMRS-org/umrs` の `devel` へ PR を作成します。
  マージ後、親をマージ済みの `devel` コミットへピン留めします。converge は、この正準リポジトリと
  ブランチを直接フェッチします。
- **UMRS-org への push 権限を持たないコントリビューター:** umrs をフォークし、自分の
  ブランチをそのフォークへ push して、`UMRS-org/umrs` のブランチ `devel` に対する PR を作成します。
  マージ後、親ポインターをマージ済みコミットへ更新してください（またはメンテナーに依頼）。
  フックは、ピンが UMRS-org 上にない親の push を拒否し、CI はそのピンを UMRS-org からフェッチします。
- **UMRS のプルリクエストは、準備完了になるとランディングします（2026-12-18、ADR-126 D-26）。**
  `devel` に向けて作成し、**レビュー中はドラフトのままにしてください**。レビュー準備完了
  （ready for review）にすることは「グリーンになったらマージする」という意味です。その後、
  すべてのチェックが合格してマージ可能になると、autodev ラインが `devel` へマージします。
  マージはチェックしたコミットに固定され、`ci-success` の合格後に行われます。`.github/` 配下の変更、UMRS の CI が
  合否の判定のために読むファイル（`label_paths`：ラチェット、スキップリスト、ゲートスクリプト、
  lint と pytest の設定、conftest ファイル、CODEOWNERS、ルールファイル）の変更、および
  ファイルの名前変更やコピーには、引き続き `autodev:land` ラベルが必要です。`needs-maintainer`、
  またはレビュアーの変更要求（そのレビュアーが承認するか、レビューが却下されるまで）があると
  保留されます。`main` へマージされることはありません。向き先を `devel` に変更したプルリクエストは、
  必須チェックが再実行されるまでランディングしません（コミットを push してください）。UMRS の CI は
  ベースの変更では再実行されないためです。セッションのブランチに、このラインのブランチ
  プレフィックス `wave/autodev-` を使わないでください。
  [運用ガイド](../operations/autodev.md#how-umrs-pull-requests-land-2026-12-18-adr-126-d-26)。

**フック**（2026-10-18 書き換え、計画 H-3.4）。フックは `scripts/git-hooks/` で
追跡されています。`bash scripts/install-hooks.sh` は、これらを共有の `.git/hooks/` にリンクします
（1回の実行ですべての worktree をカバー。リンクはメインチェックアウトの `scripts/git-hooks/` を指します）。
インストーラーはべき等で、実行内容を表示し、通常ファイルであるフック
（以前に手作りした `.git/hooks/pre-commit`、または `pre-commit install` によるもの）を
置き換えることは拒否します。例外は `--force` を渡した場合で、古いファイルは
`<hook>.local-backup` として保持されます。

- `pre-commit`（遮断）: `bun run check` を、`packages/r4-tui-v3` 内のファイルが
  ステージされている場合にそこで実行し、その後、すべてのコミットで
  `scripts/ci-lint-local.sh --files <staged paths>` を実行します。ゲート自身の判定で遮断します。
  複雑度ベースラインがラチェットであり、lizard、C901、xenon は CI と同様に情報提供のみにとどまるため、
  既存の lizard のノイズでは遮断されません。チェックはすべての `GIT_*` 変数を除去した状態で
  実行されるため、一時リポジトリを作成するテストが実際のリポジトリに書き込むことはできません
  （計画 H-3.3）。
- `pre-push`: umrs のピンが UMRS-org の `devel` と `main` のどちらにもない親の push を拒否します
  （`scripts/check-umrs-lineage.sh`）。

追跡されている `.pre-commit-config.yaml` には、`pre-push` ステージのバリデーターが
5つ列挙されています。5つすべてがゲートの境界チェックで実行されるため、pre-commit フックでも
カバーされます。`pre-commit install` は実行しないでください。これらのフックが置き換えられてしまいます。

**依存関係とイメージのロック**（2026-10-26、
[ADR-100](../adr/100-dependency-locks-cooldown-refresh.md)）。ワークスペースの
`uv.lock` がバージョンの唯一の情報源です。converge がビルドするイメージは、そこからエクスポートされ
コミットされたロックを、`pip install --no-deps` を使ってインストールします。

- メンバーの `pyproject.toml` で依存関係を追加または変更してから、`uv lock`、
  `python scripts/deps/lockctl.py export`、
  `python scripts/deps/lockctl.py derive-umrs`（`umrs/src/uv.lock` を書き換え）、
  `python scripts/deps/lockctl.py check` を実行します。umrs 側の半分
  （`src/uv.lock`、`docker/server-image/`）は `umrs/` でコミットし、それ以外は親でコミットします。
  これは他の umrs 変更と同じ扱いです。`*.lock.txt` を手作業で編集してはいけません。
  `check` には uv が必要です（オフライン）。各ワークスペースイメージのロックは、新規の
  `uv export` と一致しなければなりません。gateway sidecar と assistant-frontend のロックは、
  uv.lock を制約としてコンパイルされ、それと一致しなければなりません。
- 月次リフレッシュが一度実行されると、`pyproject.toml` に `exclude-newer` の締め切り
  （7日間のクールダウン）が設定され、uv はそれより新しいものを解決しません。その後にリリースされた
  パッケージについては、先に `python scripts/deps/lockctl.py allow-new <pkg>` を実行してください。
- 以下に挙げるワークフロー（`security-weekly.yaml`、`deps-refresh.yaml`、
  `server-image-smoke.yaml`）は開発リポジトリでのみ実行されます（2026-11-07 注記）。
  それらが呼び出すスクリプトはこのツリーにあり、ローカルで実行できます。
- セキュリティ修正（`security-weekly.yaml` または CI スキャンでの Trivy CRITICAL/HIGH）:
  ローカルで `bash scripts/deps/refresh.sh <pkg>...` を実行するか、
  `deps-refresh.yaml` を `packages` 付きで dispatch します。対象パッケージだけが、uv.lock と
  すべてのイメージロック内で更新されます。Trivy はイメージロックもスキャンします
  （`TRIVY_FILE_PATTERNS`）。
- 月次リフレッシュ（`deps-refresh.yaml`、毎月2日）は、PR `deps/refresh-YYYY-MM` を作成します。
  CI はメンテナーがそのブランチへ push したときに開始されます。umrs 側の半分は、push された
  umrs ブランチ、または PR 本文にコマンドを記載したパッチアーティファクトとして提供されます。
- FastAPI を更新するリフレッシュでは、同じコミットでエージェントマニフェストを再生成します。
  `python tools/umrs_agent_manifest.py --write` は、
  `contracts/umrs-http/v1/agent-{openapi,tools}.json` と、
  `mcp-servers/src/r4_mcp/contracts/` 内のバイト一致する複写を書き換えます。
  その後 `--check` が合格しなければなりません。比較器は説明文も比較するため、FastAPI の
  バージョン変更によって両方の複写がずれる可能性があります。*（2026-11-24、
  [decisions-2026-11-24.md](../development/decisions-2026-11-24.md) §2.4
  DEC-D66-COMPARE。）*
- イメージスモークテスト: `bash scripts/deps/image-smoke.sh` はサーバーイメージ（CPU）を
  ビルドし、その中で spaCy モデルを読み込みます。`server-image-smoke.yaml` は、
  依存関係 PR でこれを実行します。

## 3. 最初のグリーンゲート

```bash
bash scripts/ci-lint-local.sh --full             # whole tree; must print ALL CHECKS PASSED (AGENTS.md rule 1)
bash scripts/ci-lint-local.sh --files <changed>  # what you run before every commit (AGENTS.md rule 1)
bash scripts/ci-lint-local.sh --umrs-changed     # after umrs edits (git -C umrs add -N new files first) (AGENTS.md rule 1)
```

ゲートは、シークレットスキャン、ruff lint と format、複雑度ゲート
（関数ごとに最大9。ベースラインは縮小のみ）、境界バリデーター、コンポーネントごとのテストを
実行します。自分が触っていないファイルで赤になった場合は、原因を追う前に、自分のブランチが
`origin/main` にリベース済みかを確認してください。

完全なスイート（PR の前に、変更が影響するものを実行）:

```bash
.venv/bin/python -m pytest r4/tests -q -p no:cacheprovider
cd packages/r4-tui-v3 && npx tsc --noEmit -p . && bun run test
cd umrs && ../.venv/bin/python -m pytest tests/ --ignore=tests/s3_test/old --ignore=tests/test_rag_pipeline.py -q -p no:cacheprovider
PYTHONPATH=umrs/src .venv/bin/python -m pytest tests/ -q -p no:cacheprovider   # repo root
```

リポジトリルートのスイート全体は完了します（2026-10-18: 約2,600テスト、約2分）。
これは、以前に「3つの E2E ファイルでハングする」と記載されていた注記の訂正です。
重量級の E2E ファイルは、オプトインしない限りスキップされます（`R4_E2E_K8S=1`、
`R4_E2E_COMPOSE=1`、`ASSISTANT_E2E_URL`、または `R4_RUN_E2E=1`（`e2e` 層の場合））。
また、`tests/test_root_suite_default_skips.py` がその挙動を維持します。例外が1つあります。
`tests/test_research_journey_e2e.py` は、`GATEWAY_URL`（デフォルト `localhost:8080`）で
何かが応答する場合は必ず gateway ステップを実行するため、ローカルスタックが起動している
マシンでは、そのスタックに対して実行されます。テスト層とマーカー: [TESTING.md](../../TESTING.md)。
`make ci` は、自分の変更に対して `scripts/ci-lint-local.sh` を実行します
（2026-11-07 修正。以前は存在しないターゲットを指定していました）。

## 4. 最初の PR

1. メンテナーと相談して、issue、計画項目、ギャップ行（`D-nn`）を1つ選びます。
   ギャップ行は[ギャップ分析](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)にあります。
2. セッションごとに1つずつ、自分専用の worktree で作業します（計画 H-3.2）:
   `git fetch origin && git worktree add ../r4-<slug> origin/main -b <topic>`。
   変更が umrs に及ぶ場合は、そこでサブモジュールを初期化します
   （`git -C ../r4-<slug> submodule update --init umrs`）。人間とエージェントのいずれであっても、
   1つのチェックアウトで2つのセッションを同時に実行してはいけません。
3. 古いコードでは失敗するテストを書き、次に修正を書きます。
4. ゲートを実行し（インストール済みの pre-commit フックがすべてのコミットで実行）、
   同じコミットで、変更によって不正確になった文書（日付付き）とギャップ分析の行を更新します。
   メンテナーは、移植する際に非公開リポジトリの開発記録にも変更を記録します。
5. `origin/main` をフェッチしてリベースし、`<topic>` を push して PR を作成し、
   [テンプレート](../../.github/pull_request_template.md)に記入します。
6. **提案されている慣例。メンテナー決定 M-H8 待ち**（計画 H-3.1）:
   wave ごとに1つの PR。CI がグリーンの場合にのみ、マージコミットを使ってマージし、
   台帳エントリーがその変更とともに残るようにします（1コミットの wave であれば squash でも問題ありません）。
   メンテナーが M-H8 を決定するまでは、メンテナーが `main` への直接 push を認めた
   エージェント wave が直接 push します。コントリビューターは PR を作成してください。
7. マージ後: `git worktree remove ../r4-<slug>` を実行し、ブランチを削除します。

禁止事項: 場当たり的な SSH デプロイやホスト編集（Ansible のみ）、認証情報の取り扱い、
`git stash`、包括的な `git checkout -- .`、force-push。

## 5. 問い合わせ先

- スコープ、権限、計画内で **[M]** とマークされた事項はメンテナーへ。他の連絡手段がない場合は、
  スコープに関する質問である旨を記載した GitHub issue を作成してください
  （このリポジトリには issue テンプレートがありません）。
- 不具合は、プロファイル、クラスター、バージョンを添えて GitHub issue へ。先に
  [トラブルシューティング](../getting-started/troubleshooting.md)を読んでください。
- 作業を妨げるエスカレーションは、名前を明示して PR または issue に記入し、
  チャットだけに書き込んではいけません。
