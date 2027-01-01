<!-- r4-source-sha256: ceed71ccbf5da87f7bed3ff7616a194e9149c4ca24e78a20430afb62470d8d1b -->

# 27. ナレッジ管理

R4 プロジェクトには、ドキュメント、埋め込み、ナレッジグラフ、カタログ、科学的メモリー、
エビデンスから成る永続的な研究レイヤーが蓄積されます。これらはすべて UMRS が所有し、
プロジェクトごとにスコープが設定されます。本章では、このレイヤーを探索、検索、検証し、
デプロイ環境間で移動する方法を説明します。

R4 は、UMRS のオプションのクライアント／インターフェースです。UMRS が所有するオブジェクトパイプラインが
バケットのアーティファクトを処理し、UMRS が所有するナレッジサービスがプロジェクトの
ドキュメントを派生ナレッジに変換します。

> **2026-09-24 更新**（27.3～27.5: エクスポート／インポートの転送方式、正準ドキュメント ID、
> 管理者のみのリストア）。27.1～27.2 は、それぞれに記された日付時点の実装を説明したままです。
>
> **2026-11-12:** 27.1 に「オントロジー（LinkML）」を追加（ADR-116: オントロジーの登録、
> グラフとのバインド、ドキュメント全体からの抽出、`same_as` のレビュー）。
>
> **2026-11-13:** 27.1 に「ドキュメントの読み取り方法（Docling と GLiNER）」を追加。
> 両モデルがデフォルトで有効であること、その確認方法と無効化方法を説明します。

4 つの操作面は次のとおりです。

| 操作面 | 場所 | 目的 |
|---------|-------|---------|
| **統合クエリ** | バックエンドを意識した検索 | プロジェクトのナレッジバックエンド全体を検索する単一の入口 |
| **Explorer TUI** | 対話型コックピット | エビデンスと来歴を示しながら研究レイヤーを*確認する*ための 3 ペイン UI |
| **バンドルのエクスポート** | `r4 project export` → `r4 knowledge export-download` | 共有または DR 用に、プロジェクトのナレッジを署名付き `.kb.tar.gz` として出力 |
| **バンドルのインポート** | `r4 knowledge import <archive>` | 別のインストール環境で作成されたものを含め、バンドルを自分のプロジェクトへ取り込む |

---

## 27.1 統合ナレッジクエリ

通常なら 5 つの経路で取得するものを、すべてエアギャップ環境で扱えます。

```bash
r4 knowledge query "transformer optimization" \
  --scope all --limit 20
```

出力では、スコア順に並べられた結果とともにカバレッジレシートが表示されます。これには、
どのバックエンドが応答し、どのバックエンドが理由を添えて*利用不可*であると正直に報告したか
（例: デプロイ済みサービスがないため埋め込みを利用できない）が含まれます。

```
3 result(s) for "transformer optimization" [catalog; 12ms]
  catalog_hit         0.74  attention_survey.txt
      This paper surveys attention mechanisms in transformer models...
Unwired backends:
  - embeddings: query-embedding generation requires the embedding service
  - rag: RAG search requires the UMRS knowledge service's RAG backend
```

検索範囲は `--scope catalog|knowledge_graph|embeddings|rag` で指定し、件数は
`--limit N`（最大 100）で制限します。`--json` を指定すると、生のペイロードを出力します。

### マルチグラフ — 名前付きナレッジグラフ

プロジェクトでは、複数の名前付きナレッジグラフ（マルチグラフ）をホストできます。
クエリでは、バックエンドの種類を指定する `--scope` とは別に、グラフを明示的に選択します。

```bash
r4 knowledge graphs                          # List registered graphs
r4 knowledge graphs --query proteins         # Discovery search by name/description
r4 knowledge graph <id-or-name>              # Show one graph
r4 knowledge graph-create "proteins-lit" --project-id mylab [--kind KIND]
r4 knowledge graph-ingest proteins-lit --file ./papers/ --url https://example.org/p1   # files only with --file (2026-11-14: was shown as a bare path)
r4 knowledge graph-archive proteins-lit      # Soft delete (archive is the only delete)

# Share reads beyond the tier ladder (2026-10-03):
r4 knowledge graph-access proteins-lit --set circle:proj-a/lab --set user:bob
r4 knowledge graph-access proteins-lit          # show the list
r4 knowledge graph-access proteins-lit --private

# Query specific graphs / exclude graphs (exclude wins):
r4 knowledge query "binding sites" --graphs proteins-lit,materials
r4 knowledge query "binding sites" --exclude-graphs scratch
```

各ヒットにはグラフごとの来歴が付きます。Companion ツールからグラフを拡張する場合は権限でゲートされ、
`knowledge_graph_propose` → ユーザーの承認 → `knowledge_graph_decide` → `knowledge_ingest`
という順序で進みます（暗黙に実行されることは決してありません）。

共有のセマンティクス: `access` リストは、複数の指定ユーザー／サークル／プロジェクトによる
グラフの**読み取り**（詳細、コンテンツ、一覧表示）を一括して制御します。呼び出し元が有効な
メンバーとして所属するすべてのサークルが考慮され、`system` エントリーは管理者だけが付与できます。
書き込み（メタデータ、アーカイブ、取り込み）は、従来どおり階層（owner / project / admin）で制御され、
リストが*未設定*の場合は、従来の動作がそのまま維持されます。

同じプロジェクトのグラフでは、`circle:` エントリーで読めるのは、そのプロジェクトに所属する人だけです。
2026-12-25 以降、これは個人グラフにも当てはまります。プロジェクトを離れた人は、そのプロジェクトの
サークルを通じてあなたのグラフを読めなくなります。そのような人と共有するには、`user:ID` で指定してください。

### プロジェクトが保持するナレッジの確認（`r4 knowledge ls`）

2026-10-24 に追加されました（ナレッジ計画 K1.3）。プロジェクトのナレッジを新しい順に一覧し、
各項目を誰が追加したかも表示します。

```bash
r4 knowledge ls                    # ADDED · WHO · KIND · SIZE · INDEXED · GRAPH · ID · TITLE
r4 knowledge ls --mine             # what you added (--by USER: what a member added)
r4 knowledge ls --since 7d --kind document --graph methods --json
```

`WHO` は、各人がその項目をどのように追加したかを示します。`mika`（アップロード、または本人の
テキスト）、`mika (kept)`（本人が保存したアシスタントの回答。チームメイトが確定するまでは
proposed）、`mika (vouched)` または `mika (agent)`（本人のエージェントが書き込んだもの。
proposed）です。`INDEXED` は、その項目を検索で見つけられる状態かどうかを示します。
`yes`、`pending`（埋め込みジョブがまだ終了していない）、または `stale` です。
不正な `--since`、またはユーザー ID のない `--mine` は終了コード 2 で終了します。
`--json` 指定時のエラーは `{"error": …, "exit_code": …}` として出力されます。
`--graph` には、プロジェクトのグラフ（または自分の個人グラフ）の名前、あるいはグラフ ID を指定します。
同じサーバー側リストが `r4 knowledge docs list`、`r4 knowledge stats`、コンソールの
Knowledge ペインの基盤になっているため、アップロード後は 4 つすべてに同じ項目とその投稿者が表示されます。
他のメンバーの個人グラフ内の項目が一覧表示されることは決してありません。
`r4 knowledge bundles`（旧 `list`。現在もエイリアスとして使用可能）は、ローカルの `.kb`
バンドルを一覧表示します。

### チャットのターンを保存する（`/save`）

2026-10-24 に追加されました（ナレッジ計画 K1.6）。コンソールまたはチャット REPL で使用します。

```
/save                    the last answer
/save 2                  turn 2's answer (t2 works too)
/save 2 mine             your own message of turn 2
/save 2 --vouch          turn 2's answer, and you vouch for it
/save 2 --title "MOF-5 uptake" --tag mof --graph methods
/save notes.md           (unchanged) write the transcript to a file
```

トランスクリプトカーソルをメッセージに合わせた状態で `s` を押すと、そのメッセージを保存します
（フォーカス中の行のフッターには `s save tN` と表示されます。これは `/save` に渡すターン番号です。
回答行では、そのターンの最終応答が `s` の対象になります）。エージェントがまだ応答している間に
保存しようとすると拒否されるため、回答を待ってから保存してください。保存するとプロジェクトの
共有グラフに公開されるため、コンソールセッションで最初に保存する際には一度だけ確認が求められます。
8 秒以内にもう一度 `s` を押す（または同じ `/save` を繰り返す）と保存されます。そのセッション内の
後続の保存では確認されません（2026-10-25）。テキストはセッションに表示されていたものをそのまま
取得し、モデルが入力し直すことはありません。項目には、元となったセッションとターンが記録されます。
階層は K-1 に従います。自分のメッセージは **established** になります。アシスタントの回答は
**proposed**（origin は `agent_authored_user_kept`）になるため、チームメイトが
`r4 knowledge review` で確定します。ただし、自分が保証（vouch）した場合は、自分を確定者として
established になります（origin は `agent_authored_user_vouched`）。保存時に保証してください。
すでに保存済みの回答に `--vouch` を付けても、名前を示して拒否されます（保存済み項目は変わらないためです）。
代わりに `r4 knowledge review` で確定してください。レシートには UMRS が決定した階層が表示されます。
例: `saved t3 (answer) → example-project-b · proposed (kept) · job … — r4 knowledge ls`。
テキスト、タイトル、タグに認証情報が含まれる場合は、その名前を示して拒否され、何も保存されません。
対象は、トークンの形式（JWT、GitHub、GitLab、OpenAI 形式、Stripe、Google、Hugging Face、Slack、
AWS キー ID、秘密鍵、URL 内の `user:password@`、`Bearer …`）、または秘密値らしき値を持つ
認証情報キー（`password: …`、`"api_key": "…"`）です。`pwd = os.getcwd()` のように
キー名だけが現れる場合は拒否されません。セッションの `/acquisition` モードが適用されます
（`disabled` は拒否し、`pinned` はピン留めされたグラフに保存します）。保存した項目は、
`r4 knowledge ls` に自分の名前と `(kept)` または `(vouched)` 付きで表示されます。

エージェントの `knowledge_build_from_context` ツールは、2026-10-24 以降、エージェントによる
書き込みとして扱われます（K1 パート B のレビュー）。モデルが抜粋を入力するため、承認済みの提案が必要で、
`knowledge_ingest` と同様に proposed として取り込まれます。ターンを一字一句そのまま保存するには、
`/save` を使用してください。

### コーパス操作（`r4 rag` と同じ操作面）

```bash
r4 knowledge upload paper.pdf [--project ID]
r4 knowledge bulk-upload ./papers/ [--project ID]
r4 knowledge docs list [--project ID]
r4 knowledge docs delete DOC_ID [--project ID] [--yes]   # same delete as below
r4 knowledge stats [--project ID]
r4 knowledge inventory [--project ID]   # Catalogue rows with canonical badges
r4 knowledge health                     # Plane reconciliation health per asset
```

### 取り込み可能な Web サイト

2026-10-25 に追加されました。URL または git リポジトリーを取り込む場合
（`r4 knowledge graph-ingest … --url URL`、またはアシスタントに渡した URL）、
取得を行うのはワークステーションではなく UMRS サーバーです。取得できるのは、そのサイトの
**ingest allowlist** にある Web サイトだけです。このリストを確認するには、次を実行します。

```bash
r4 knowledge allowlist                               # the sites, grouped
r4 knowledge allowlist --check https://doi.org/10.1038/s41586-020-2649-2
r4 knowledge allowlist --json                        # the server's answer
```

RIKEN の各フロントはすべての公開 Web サイトを許可しており、`r4 knowledge allowlist` でも
その旨が表示されます。より厳格なフロントでは、代わりに許可サイトが一覧表示されます。
`[*.]nature.com` は `nature.com` とそのサブドメインを意味します。多くの厳格なフロントでは、
推奨リストを使用しています。DOI・インデックスサービス（doi.org、Crossref、OpenAlex、ORCID）、
プレプリントサーバー・データリポジトリー（arXiv、bioRxiv、Zenodo、figshare、OSF、Dryad）、
ライフサイエンス・材料データベース（NCBI/PubMed、Europe PMC、RCSB PDB、UniProt、EMBL-EBI、
Materials Project、NIST）、大手出版社（DOI リンクは出版社へリダイレクトされ、すべての
リダイレクトもリストに照らして確認されます）、RIKEN の公開 Web サイト、J-STAGE と CiNii、
GitHub、GitLab、Hugging Face、Read the Docs、PyPI、Wikipedia です。

`--check` は、URL のホスト（とポート）がリストにあるかどうかを示します。ある場合は終了コード 0、
ない場合は 1 で終了します。その他のチェックは、実際に取得するときにだけ実行されます。
サイトのアドレスは、そのフロント自身のネットワーク外の公開アドレスでなければなりません
（リストの内容にかかわらず、プライベートアドレスと RIKEN イントラネットは拒否されます）。
リストで別のポートが明示されていない限り使用できるのはポート 80 と 443 だけで、ダウンロードには
サイズと時間の上限があり、保存前に認証情報と個人データのスキャンが行われます。

`--check` では許可と表示されるのに失敗する DOI リンクもあります。IEEE と Springer の書籍は
HTTPS の DOI を平文 HTTP にリダイレクトしますが、このリダイレクトは決してたどられません。
また、RSC ではリダイレクトが 5 回を超えます。代わりに出版社の HTTPS の記事 URL を取り込んでください
（例: `https://ieeexplore.ieee.org/document/771073`）。

拒否された URL は、ホスト名を示すメッセージで失敗します。例:
`domain "blog.example.net" is not on this site's ingest allowlist`。サイトを追加してもらうには、
UMRS 運用者に依頼してください。このリストはフロントの `site.yaml` にある設定
`extra.knowledge_ingest.allowed_domains` で、変更は次回のフロントのデプロイ時に有効になります。
自分のディスク上のファイルに許可リストは不要です。`r4 knowledge upload FILE` を使用します。

2026-10-25 以降は、プロジェクトの Web ポリシーも適用されます。これは、そのプロジェクトで
エージェントの Web アクセスを制限する設定（off、allowlist、public）と同じもので、管理者が設定し、
プロジェクトオーナーが範囲を狭められます
（[ADR-099](../adr/099-session-policy-and-quotas.md#amendment-5-2026-10-25-knowledge-url-ingest-follows-the-web-policy)）。
`r4 knowledge allowlist` は、現在のプロジェクトのポリシー（別のプロジェクトは `-p ID`）と、
それを設定したルールを表示します。**off** の場合、URL とリポジトリーの取り込みは拒否されます。
**allowlist** の場合は、そのサイトだけを取得し（`.arxiv.org` は arXiv とそのサブドメインを意味します）、
DOI がリスト外の出版社にリダイレクトされる場合は、そのリダイレクト時に拒否されます。
**public** の場合は、上記のサイトリストが適用されます。`--check` では両方のリストが適用されます。
変更するには、プロジェクトオーナーまたは管理者に依頼してください。

### アーティファクトの削除

```bash
r4 knowledge delete art-0123abcd [--project ID]   # asks to confirm
r4 knowledge delete art-0123abcd --yes --json     # scripted
```

サーバー上の 1 つのトランザクションで、アーティファクト行と、そこから派生したすべてのものを削除します。
対象は、ファイル、チャンク、セマンティックノード（および rag アップロードが作成したチャンク）、
それらのベクトルとエッジ、IR 行、検証結果です。`knowledge_events` 行はアーティファクトへの
リンクを解除した状態で残るため、監査証跡は保持されます。途中で失敗した場合は、何も削除されません。

コミット後、保存されたバイト列はベストエフォートで削除されます。別のアーティファクト行が
同じコンテンツハッシュで参照しているバイト列は保持されます（`kept_shared`）。オブジェクトの
削除に失敗した場合は、理由とともに `failed` と表示されますが、行は削除されたままです。

ほかの人も同じアーティファクトを追加している場合、`r4` は自分の追加分だけを取り除き、そのことを
表示します。アーティファクトはほかの人のために残ります（`"deleted": false`、`--json` 指定時）。
プロジェクトの所有者または管理者が削除すると、全員分が削除されます。自分が追加していないものは、サーバーが拒否します（403）。

削除は自分のプロジェクトだけに作用します。別のプロジェクトの ID、未知の ID、すでに削除された ID
では 404 が返され、何も削除されません。これはユーザー向けの操作であり、エージェントと
Companion ツールは削除できません。

SDK からは `Client().knowledge.delete_artifact(artifact_id, project_id=...)` を使用します。
戻り値には、行の種類ごとの件数とオブジェクトの処理結果が含まれます。

### 提案されたナレッジのレビュー（`r4 knowledge review`）

2026-10-24 に追加されました（ナレッジ計画 K1.5）。エージェントと研究ループはナレッジを
**proposed** として書き込み、人が確定します。モデルが**自分自身の**アップロードから抽出する
エンティティーとリレーションも同様です（決定 K-1、ADR-084 D-2）。ドキュメントとその構造は
established として取り込まれ、モデルによるその解釈は proposed として取り込まれます。
インボックスの行の多くは、この抽出由来になると想定してください。

**エージェントが開始するジョブ（2026-12-25）。** エージェントがジョブやワークフローを開始すると、
そのジョブがグラフに追加するもの（ドキュメント、そのテキストチャンク、実行の記録）も、あなたのレビューを
待ちます。ホスト型セッションでは、すべての呼び出しがエージェントのものとして扱われます。自分のマシンでは、
r4 がエージェントの呼び出しに印を付け、プラットフォームはその印を信頼します。人が確定した行を
エージェントが変えることはありません。確定済みのドキュメントを異なる内容で読み取った場合、ジョブは
ドキュメントをそのまま残し、結果にその旨を記録します。テキストチャンクは 1 つずつが独立した行なので、
インボックスは長くなると想定してください。`establish --run` を使うと、そのようなドキュメントのすべての行を
1 回で確定できます。

レビューインボックスには、プロジェクトのグラフと自分の個人グラフについて、保留中のグラフ拡張提案
（提案者を含む）、proposed のノードとエッジが表示されます。実行ごとに 1 行で、行数と由来
（`agent`、`loop`、またはアップロードからモデルが抽出した場合は `extracted`）が示されます。

```bash
r4 knowledge review [-p PROJECT] [--graph G] [--json]   # the inbox, by run
r4 knowledge review --rows                              # every row, with its id
r4 knowledge review show node-9012                      # open one proposed node
r4 knowledge review approve gp-1234                     # approve a proposal
r4 knowledge review reject gp-1234                      # decline it
r4 knowledge review establish art-5678                  # promote one row
r4 knowledge review establish --run loop-42             # every row of one run
```

ループやチームアップは、自身の作業レベルの下に提案を書き込みます。その行を確定するまで、ほかのレベルにも
自分の検索にも表示されません。インボックスには表示されます。すべてのレベルの提案が一覧に含まれ、`scope=` が
そのレベルを示します。`show` はノード ID を指定して 1 件を開き、テキスト、根拠、リンクを表示し、省略や欠落が
あればその旨を示します。
グラフへの書き込み権限が必要です。使えるのは自分だけで、アシスタントは使えません。

インボックスには各グラフの最新行が表示され、さらに行があるグラフではその旨が示されます。
`establish --run` と `establish <row-id>` は、どれほど古い行にも到達できます。実行とは、
ループの知見ではループ ID、アップロードからモデルが抽出したものではアーティファクト ID です。
`establish --run` は、1 回の操作で、その実行のノードと、それらのノードから出るエッジを昇格します
（ADR-084 D-2 の「establish run」）。`approve` と `reject` には現在のプロジェクトは不要です。

決定と昇格は、必ず自分自身の操作として送信され、エージェントの操作として送信されることはありません。
サーバーはエージェントによる決定や昇格を名前を示して拒否し、アシスタントがシェルでこのコマンドを
実行した場合も、コマンド側が決定を拒否します。各行には由来と実行が表示され、
`r4 knowledge ls` には各項目を誰が追加したかが表示されます（K1.3）。

SDK からは `Client().knowledge.graph_proposed(graph_id, run_id=...)` と
`Client().knowledge.establish(graph_id, row_id, kind="node"|"edge")` を使用します。

### ループ、チーム実行、worktree のナレッジ

2026-12-25 に追加されました。研究ループ、チーム実行、worktree は、それぞれ 1 つの作業レベルです。
レベルが提案したものは、人が先へ移すかアーカイブするまで、そのレベルとその下のレベルの中だけに
表示されます。worktree では、`r4 worktree merge` と `r4 worktree remove --discard` が、
ブランチと一緒にこれを行います。それ以外のレベルの場合や、後からこの手順を繰り返す場合は、次を使います。

```bash
r4 knowledge ls --long                                  # shows each item's level
r4 knowledge merge s-1/loop-42                          # move its proposals one level up
r4 knowledge merge s-1/loop-42 --include-beneath        # and those of the levels beneath it
r4 knowledge discard s-1/loop-42 --reason "dead end"    # archive them, and those beneath
```

- **マージは確定ではありません。** 最上位に移った項目は、ほかの提案と同じく `r4 knowledge review` で
  レビューを待ちます。
- **破棄は削除ではありません。** 項目は理由とともにアーカイブされ、どの回答にも表示されません。
- **下のレベル。** 下のレベルが独自の提案を保持している間、マージは拒否されます。r4 がそのレベルを
  示すので、それぞれについて決めるか、`--include-beneath` を付けます。
- **実行中のジョブ。** まだ何かを追加する可能性のあるジョブの数を r4 が示します。約 1 分後に
  コマンドを繰り返してください。繰り返しても安全です。
- **サーバーが応答しない場合**も、完了した git のマージや worktree の削除はそのまま有効です。
  r4 は残ったものを伝え、繰り返すためのコマンドを表示します。このコマンドは worktree が
  なくなった後でも使えます。

これを行えるのは人だけです。アシスタントのシェルではこれらのコマンドは拒否され、
`r4 worktree merge` も拒否されます。

### オントロジー（LinkML）

> 2026-11-12 に追加（ADR-116）。オントロジールートを備えた UMRS サーバーが必要です。
> 古いサーバーは "This server has no ontology routes" と応答します。

オントロジーは、モデルがドキュメントからグラフへエンティティーを抽出する際に使用すべき
クラス（事物の種類）とリレーションを列挙したものです。[LinkML](https://linkml.io) YAML で
記述して登録し、グラフをそれにバインドします。オントロジーのないグラフでは、組み込みの
`r4-science@1` 語彙が使用されます。

R4 が読み取るのは LinkML のサブセットです。

- スキーマの `name`（オントロジー ID）、`id`、`version` は 3 つとも必須です。
  `description` と `prefixes` は任意です。
- `classes` では、`is_a`、`aliases`、`description`、`abstract`、
  `annotations.r4_bucket`（`class`、`function`、`file`、`module`、`concept`、`entity`、
  `relationship` のいずれか。デフォルトは `entity`）を使用できます。
- `slots`（またはクラスの `attributes`）のうち、`range` がクラスであるものはリレーションになり、
  `domain`、`range`、`transitive`、`aliases`、`description` を使用できます。

`imports` で指定できるのは `linkml:types` だけです。サーバーがリモートスキーマを取得することは
ありません。YAML のアンカーとエイリアス（`&name`、`*name`）は拒否されます。クラス名と
リレーション名は小文字の snake_case で保存されます（`Sample` は `sample` になります）。
上限は、ソース 256 KiB、クラスとリレーション 2,000、用語ごとのエイリアス 50 です。

3 つのクラスを持つ小さな例 `lab.yaml` を示します。

```yaml
id: https://example.org/lab
name: lab
version: "1"
description: Samples, instruments and measurements in our lab.
prefixes:
  linkml: https://w3id.org/linkml/
imports:
  - linkml:types
classes:
  Sample:
    description: A physical specimen prepared for study.
    aliases: [specimen]
  Instrument:
    description: A device that takes measurements.
    aliases: [apparatus]
  Measurement:
    description: One recorded observation of a sample.
    annotations:
      r4_bucket: concept
slots:
  measured_by:
    description: The instrument that took the measurement.
    domain: Measurement
    range: Instrument
  of_sample:
    domain: Measurement
    range: Sample
```

登録、一覧表示、詳細表示、廃止は次のとおりです。

```bash
r4 knowledge ontology register lab.yaml        # for the current project
r4 knowledge ontology register lab.yaml --global   # every project (admins only)
r4 knowledge ontology list                     # live versions, built-ins included
r4 knowledge ontology list --all               # retired versions too
r4 knowledge ontology show lab                 # newest live version
r4 knowledge ontology show lab@1 --json
r4 knowledge ontology retire lab@1             # asks to confirm; --yes skips it
```

形式はファイル拡張子から決まります。`.yaml` と `.yml` は LinkML、`.json` は通常の
オントロジー JSON です。`--format linkml|json` で上書きできます。プロジェクトオントロジーには
プロジェクトへの書き込みアクセス権が必要です。オントロジーを登録または廃止できるのは人だけで、
サーバーはエージェントを拒否します。オントロジーを変更するには、ファイル内の `version` を上げて
再登録します。登録済みのバージョンが編集されることは決してありません。

各プロジェクトには独自のオントロジー ID があり、グローバルスコープにも独自の ID があります。
2 つのプロジェクトが互いに参照できない `lab@1` をそれぞれ登録できます。`lab@1` を表示または
バインドする場合、グローバルのレコードより自分のプロジェクトのレコードが優先されます。
別のプロジェクトのオントロジーが表示、バインド、使用されることは決してありません。
自分のプロジェクト（または `--global` 指定時はグローバルスコープ）にすでに live で存在する
バージョンを登録しようとすると拒否されるため、ファイル内の `version` を上げてください。

バージョンを廃止しても、そのレコードは残ります。後から新たにバインドできるグラフはありませんが、
すでにバインドされているグラフは、そのバージョンを使って抽出を続けます。移行するには、
別のバージョンにバインドしてください（`r4 knowledge graph-bind GRAPH ID@VERSION`）。
バージョンを指定しない `show ID` と `graph-bind GRAPH ID` は、どちらも live の最新バージョンを使用します。

グラフをバインドするには、次を実行します。

```bash
r4 knowledge graph-create lab-notes --ontology lab@1   # new graph
r4 knowledge graph-bind lab-notes lab                  # existing graph (id or name), newest live version
```

`@VERSION` がない場合、サーバーはバインド時点で live の最新バージョンに固定します。
後のバージョンは、再びバインドするまで取り込まれません。

**警告モード。** オントロジーが原因でドキュメントの抽出が拒否されることは決してありません。
プロンプトには、クラス（説明付き）とリレーション（ドメインと範囲付き）が列挙されます。
モデルが示したタイプは、大文字小文字、スペース、ハイフン、複数形を無視して、名前または
エイリアスでクラスに照合されます。どのクラスにも一致しないタイプは `unclassified` として保存され、
モデルが使用した元の語はノードの `content.type_raw` に保持されます。一致しないリレーションは
`related_to` として保存され、モデルの語は `content.rel_raw` に保持されます。これらを確認すると、
オントロジーのどこに新しいクラスやリレーションが必要かを把握できます。

**抽出が書き込む内容。** 抽出はドキュメント全体をウィンドウに分けて読み取ります
（デフォルトでは最大 24 ウィンドウ、各約 8,000 文字）。アップロードしたファイルは全文が読み取られ、
ワークフローが自動保存する出力は 1 ウィンドウで読み取られます。各エンティティーは
ドキュメントごとに 1 つのノードになります。ノードには `aliases`（見つかった別の表記）と
最大 5 件の `evidence` 引用（各 200 文字以内、出典ウィンドウ付き）が付くため、エンティティーが
どこで見つかったかを確認できます。抽出されたノードとエッジは、従来どおり **proposed** として取り込まれます。

**2 つのドキュメントに現れる同一エンティティー。** アップロードの読み取り後、そのエンティティーは
同じグラフ内の他のエンティティーと比較されます。名前またはエイリアスが一致した場合
（大文字小文字、句読点、複数形の語尾は無視）、proposed の `same_as` エッジになります。
名前の埋め込みによる照合は、関連はあるものの異なるもの（GPT-3 と GPT-3.5）を組にすることが多かったため、
デフォルトでは無効です。運用者は `UMRS_KNOWLEDGE_ER_EMBEDDING=1` で有効にできます。
ノードがマージまたは書き換えられることは決してありません。他の proposed 行と同じようにレビューしてください。

```bash
r4 knowledge review --rows                     # same_as edges are listed with the other rows
r4 knowledge review establish edge-sameas-...  # confirm one
```

`same_as` エッジを確定すると、各ノードのラベルが相手ノードのレビュー済みエイリアスに追加され、
グラフ検索では抽出済みエイリアスとともにこれらも照合されます。誤った一致は proposed のままにしてください。

SDK からは `Client().knowledge.ontology_register(text, fmt="linkml", scope="project")`、
`ontology_list()`、`ontology_show(id, version)`、`ontology_retire(id, version)`、
`graph_bind(graph_id, id, version)` を使用します。

### ドキュメントの読み取り方法（Docling と GLiNER）

> 2026-11-13 に追加（ADR-116 修正）。この日付以降にビルドされた UMRS サーバーイメージが必要です。
> それより古いものは pypdf で PDF を読み取り、ヒントは提供しません。

プラットフォームがアップロードされたドキュメントからエンティティーを抽出する際には、
2 つのモデルが支援します。どちらもデフォルトで有効です。

- **Docling** は PDF のレイアウト（見出し、表、読み順）を読み取ります。
  これがない場合は pypdf からテキストを取得するため、表や段組みは平坦化されます。
- **GLiNER** は、言語モデルが各ウィンドウを読む前に、グラフのオントロジーのクラス名を使って
  エンティティー名らしい部分に印を付けます。印はモデルへのヒントにすぎず、
  それ自体がノードになることは決してありません。

両モデルはプラットフォームのサーバーイメージに同梱され、プラットフォーム上でオフライン実行されます。
外部に送信されるものはありません。通常、プラットフォームはこれらをロードしたまま保持する独立した
`umrs-docmodels` サービスで実行します。このサービスが応答しない場合、サーバーは隔離された
ingest サンドボックスを備えている場合に限り、その中でモデルを実行します。それ以外の場合は
pypdf でヒントなしにドキュメントを読み取ります。サービスが拒否したドキュメントを再解析することは
決してありません。

想定される動作は次のとおりです。

- ドキュメントごとのエンティティーが増えます（ADR-116 の測定では GLiNER により約 4 分の 1 増加）が、
  汎用種別 `related_to` のリレーションも増えます。
- 表と見出しは取り込まれますが、図内のテキストは失われる場合があります。
- 80 ページを超える PDF、64 MiB を超えるドキュメント、解析に 2 分を超える時間がかかるものは、
  代わりに pypdf で読み取られます。
- これらのモデルが原因で処理が失敗することは決してありません。実行できない場合はそのモデルなしで
  ドキュメントを読み取り、ジョブの注記に理由が記録されます。Docling では
  `doc_parser_fallback:<reason>`、GLiNER では `pretag_unavailable:<reason>` です。
  これらは `r4 job describe <understand-job-id>` で確認できます（`r4 job list` でジョブ名を確認）。
  各試行の `Note:` 行が表示され、例えばモデルの回答に使用可能なグラフがなかった場合は
  `extract_window_unparsed:<n>` と表示されます（2026-11-14）。

**スキャンされた PDF（2026-12-25）。** ページ画像だけで構成された PDF には、抽出できるテキストがありません。
あなたのプロジェクトで使える画像読み取りモデルがプラットフォームにある場合、プラットフォームは専用の
ジョブでページを読み取り、テキストを 2 つ目のドキュメント `<name>.ocr.md` として保存します。

- テキストはモデルによる読み取り結果なので、すべての行があなたのレビューを待ちます。各テキストチャンクには、
  元のページが記録されます。
- 1 つのドキュメントで読み取るのは最大 50 ページ、最大 5 分です。長い PDF は分割してください。
- `r4 job describe <understand-job-id>` は、OCR ジョブの名前、または PDF が読み取られなかった理由を表示します。
  OCR ジョブの注記には、読み取られなかったページ（上限を超えたページ、破損したページ、テキストのないページ）が
  示されます。
- いずれかのページにテキストがある PDF は OCR に送られません。そのスキャンページは読み取られないままです。
- 機密プロジェクトでは、サイト内のモデルだけが使われます。
- PDF をアップロードした時点でモデルがなかった場合は、モデルが使えるようになってから、もう一度アップロード
  してください。

**プラットフォームが使用するモデルの確認。** `r4 doctor`（または `r4 health full`）を実行すると、
`knowledge_models` 行が表示されます。

```text
  ✓ knowledge_models  (Docling 2.150.0 on, GLiNER on, umrs-docmodels ready)
```

`r4 doctor --json` でも、同じブロックが `knowledge_models` の下に含まれます。この行の `–` は、
有効になっているモデルを実行できず、ドキュメントがフォールバックで読み取られることを意味します。
"not staged" は重みがないこと、"service not answering" はサービスが停止していてサーバー自身では
モデルを実行できない場合があること（"no local fallback" と表示）を意味します。運用者に連絡してください。
`✓` とともに "umrs-docmodels not answering (sandbox fallback)" または "(server fallback)" と表示される
場合は、サービスが停止しているものの、サーバー自身がモデルを実行しており、低速になることを意味します。
"not advertised by this platform" は、サーバーが 2026-11-13 より前のものであることを意味します。

**モデルの無効化。** これらの設定は運用者が管理し、1 つのプロジェクトではなくプラットフォーム全体に
適用されます。

| 目的 | UMRS サーバーでの設定 |
|---|---|
| PDF を pypdf で読み取る | `UMRS_KNOWLEDGE_DOC_PARSER=pypdf` |
| GLiNER のヒントを停止する | `UMRS_KNOWLEDGE_GLINER_MODEL=off` |

umrs-front では、これらを `umrs_front_knowledge_ingest_env` に設定します
（例: `rccs: {DOC_PARSER: pypdf, GLINER_MODEL: "off"}`）。次回の converge で有効になります。
スタンドアロンスタックについては
[第 29 章](29-standalone-deployment.md#document-models-docling-and-gliner)を参照してください。

### 回答中の出典

2026-10-24 以降（ナレッジ計画 K1.4）、ナレッジツール（`search_docs`、`rag_query`、
`knowledge_query`）を使用したすべての回答では、出典がセッションラベル（`[S3]`）付きで
列挙され、アシスタントは `open_passage` でコンテキスト付きの passage を読み取れます。
回答の末尾には、出典と引用チェックを示す短いフッターが付きます。

コンソールでは、回答が passage を引用している場合、引用ブロックの見出しは **Citations:** になります。
そのターンで取得した passage を 1 つも引用していない場合は **Retrieved (not cited):** になり、
応答ヘッダーにはそれぞれ `cited N` または `retrieved N` と表示されます。トランスクリプトカーソルを
応答に合わせて `o` を押すと、passage のプレビューが開きます。`←`/`→` または `[`/`]` で出典を
切り替え、`↑`/`↓` と PgUp/PgDn で長い passage をスクロールし、Esc でプレビューを閉じます。
プレビューでは、サーバーのアクセスチェックを通じて passage を取得するため、読み取りが許可されていない
passage は表示されません。

---

## 27.2 Explorer TUI（`r4 knowledge explore`）

1 つのフレームに 3 つのペインを備えた対話型コックピットです。

```
┌ Sections ──────────┬ Documents ────────────────┬ Detail ───────────────┐
│ ◐ artifacts     42 │ ◐ paper_on_mofs.pdf    │ Title: paper_on_mofs    │
│ ◑ findings      3  │ ◑ attention_notes.md   │ Lineage: derived from   │
│ ✓ memory        12 │ ✓ kb_query_notes.md    │ artifact 'a2l-src-01'…  │
│ ◐ plans         2  │                        │ Ancestors: 1 nodes      │
└────────────────────┴────────────────────────────────────────────────────┘
```

- **Sections** — プロジェクトの 4 つのナレッジ領域（artifacts、findings、memory、plans）と、
  それぞれの準備状況バッジ（✓ ready、◐ partial、✗ insufficient）を表示します。
- **Documents** — 選択したセクションの行を、同じくバッジ付きで表示します。
- **Detail** — 選択した行の来歴を表示します。artifacts の場合は、**A2L lineage**
  （そのコンテンツがどのソース／アーティファクトから派生したか）も含まれます。
- キー操作: 矢印キー／Tab でペイン間を移動、`e` で**エクスポート**（プロジェクトの `.kb` バンドル）、
  `r` で再読み込み、`q` で終了します。

起動方法:

```bash
r4 knowledge explore            # current project
r4 knowledge explore proteomics # explicit project
```

健全な使い方として、自律的研究ループ（第 26 章）を開始する前で、取り込み後に*カバレッジを確認*します。
まず 3 件の findings を解消してください。

---

## 27.3 バンドルのエクスポート（署名付き `.kb.tar.gz`）

バンドルは、プロジェクトが保持するナレッジのポータブルなスナップショットです。アーティファクト
（メタデータ）、ドキュメント、ナレッジグラフのノードとエッジ、ノードベクトル、埋め込み、
カタログ行、A2L リンクが含まれます。また、プロジェクトの Scientific Catalog レコード
（名前、バージョン、貢献者、ライセンス）と整合性マニフェスト（コンテンツハッシュ + HMAC 署名）も
含まれます。エクスポートは永続的な UMRS ジョブです。

```bash
r4 project export proteomics            # starts the job; prints the archive key
r4 project export proteomics --with-raw # + original files (owner; licence; see below)
r4 knowledge export-download <job-id>   # when done: fetches <job-id>.kb.tar.gz
r4 knowledge info <job-id>.kb.tar.gz    # per-table counts + format version
```

- アーカイブはプロジェクト自身のストレージプレフィックス
  （`<project>/knowledge-exports/<job>.kb.tar.gz`）の下に作成され、そのプロジェクトのメンバーだけが
  ダウンロードできます。
- エクスポートされるのは、 reconciliation チェックで完全と判定された行だけです。
  除外されたものとその理由はマニフェストに記録されます。
- `--strict` を指定すると、エクスポートが部分的な場合にゼロ以外の終了コードで終了します。
- **原本データ（オプトイン）:** `r4 project export --with-raw` では原本ファイル
  （論文、コード、データ）も含まれるため、受け取ったインストール環境でソースから再抽出と
  再埋め込みを行えます。
  - 実行できるのはプロジェクトオーナーまたは管理者だけで、プロジェクトの Scientific Catalog に
    ライセンスが記載されている必要があります（`r4 catalog patch … --licence`）。
  - 機密プロジェクト（またはデータクラスが未設定のプロジェクト）では、さらに
    `--acknowledge-sensitive` が必要です。リリースは監査され、バンドルに記録されます。
  - 上限はファイルごとに 64 MiB、合計 1.5 GiB です。上限によってスキップされたファイル、
    読み取れないファイル、カタログの `raw` リダクションルールで除外されたファイルは、
    マニフェストの `raw` ブロックで集計されます。
- すべてのアーティファクト行には、ファイル名ではなくコンテンツから計算された
  **正準ドキュメント ID**（`document_id = kdoc-…`）が付きます。改行コード、BOM、Unicode 形式、
  末尾の空白だけが異なるテキストには、同じ ID が与えられます。

`r4 knowledge export`（`project` なし）も引き続き存在します。これは**クライアント側の投影**
（グラフとカタログのみ、署名なし）を書き出すもので、ローカルで手早く検査するためのものです。
完全なバンドルではありません。

### Scientific Catalog メタデータのエクスポートとインポート

`r4 catalog export <catalog-id>` を使用すると、1 つの Scientific Catalog について、決定論的な
JSON メタデータバンドルを書き出せます。デフォルトでは、JSON ドキュメントは標準出力に書き出されます。
`--out FILE` を指定すると、同じ JSON がそのファイルに書き出され、標準出力には何も書き出されません。
キーのソート、2 スペースのインデント、末尾の改行により、サーバーの応答が同一であれば
出力のバイト列は変わりません。

```bash
r4 catalog export <catalog-id>
r4 catalog export <catalog-id> --out catalog-metadata.json
```

バンドルには、トップレベルのフィールドが 4 つあります。

- `catalog` — サーバーが返した完全なカタログレコード。
- `versions` — カタログのバージョン履歴。
- `access` — カタログの現在の ADR-080 読み取りアクセススコープ。出力が決定論的になるように
  ソートされます。空のリスト（`[]`）は**所有プロジェクトのみ**を意味します。
- `pins` — 選択したカタログレコードの来歴ピン、または空のリスト。

以前の版のエクスポートでは、`pins` は `null` で、`pins_note` が付いていました。現在の
エクスポートにはピンが直接含まれます。

選択したレコードは `r4 catalog import BUNDLE` でリストアします。インポーターは、作成時の
メタデータを再作成し、エクスポートされたすべてのピンをリストアし、エクスポートされた
アクセススコープを適用します。所有プロジェクトを上書きするには `--project PROJECT` を
使用します。指定しない場合は、エクスポートされたレコードのプロジェクトが使われます。

```bash
r4 catalog import catalog-metadata.json
r4 catalog import catalog-metadata.json --project destination-project
```

再作成されるのは、選択した `catalog` レコードだけです。`versions` は履歴を確認するための
メタデータのままで、再適用されません。エクスポートとインポートの対象はメタデータだけです。
エクスポートには、グラフやベクトルのペイロードは含まれません。インポートはメンバーの識別子を
リストアしますが、その実体であるグラフ、ベクトル、スキル、MCP オブジェクトは転送しません。
したがって、これらのコマンドは、前述の署名付きプロジェクトナレッジバンドルの代わりにはなりません。

---

## 27.4 バンドルのインポート（`r4 knowledge import`）

```bash
r4 knowledge import <job-id>.kb.tar.gz                      # into your current project
r4 knowledge import other-site.kb.tar.gz --allow-unsigned   # a bundle this site cannot verify
r4 knowledge import <job-id>.kb.tar.gz --no-raw             # knowledge only, decline raw files
```

アーカイブはアップロードされ、**現在のプロジェクトへ**リストアされます（すべての行がその
プロジェクトへ振り替えられます）。出力例:

```
✓ Imported (verified) into project proteomics-v2
  node count      : 57
  edge count      : 41
  document count  : 38
  embedding count : 198
  Same document already present under another id: 1
    art-3f2a = local art-91c0 (kdoc-5e1d…)
```

信頼できる特性は次のとおりです。

- **検証済み、または明示的な許可。** 署名付きバンドルはこのサイトのキーに照らして検査されます。
  署名はマニフェストだけでなく、すべてのテーブルの内容を対象とします（2026-09-24 以降に
  エクスポートされたバンドル。それより古いものは "manifest verified; table contents not pinned" と
  表示されます）。署名のないバンドル、または別のインストール環境で署名されたバンドルには、
  `--allow-unsigned` が必要です。
- **敵対的な入力への安全性。** 展開されるのは通常ファイルとディレクトリーだけです。
  絶対パスや `..` パスは許可されず、メンバー数とサイズに上限があります。
- **冪等性。** 再インポートでは、すでに存在するものをスキップします（アーティファクトは
  プロジェクトごとにコンテンツで重複排除され、グラフ行は upsert されます）。同じ ID に異なる
  コンテンツがある場合は、上書きせず、決定論的な差分を示して中止します。
- **同一ドキュメントの報告。** 別の ID で受信側にすでにあるドキュメントが含まれている場合は、
  それを一覧表示します。マージは行われません。
- **信頼できるモデルの場合のみベクトルを取り込み。** ノードベクトルは、このサイトの
  ナレッジ埋め込みモデルがバンドルのモデルと一致する（名前と次元数）場合にのみインポートされます。
  それ以外は再埋め込み対象として集計されます。
- **カタログも移動。** マニフェスト内の Scientific Catalog レコードは、自分のプロジェクト用に
  再登録されます。
- **原本ファイルは検証後に取り込み。** バンドルに原本ファイルが含まれる場合、何かを書き込む前に
  すべてのファイルのハッシュを再計算します。1 つでも不一致またはリストにないファイルがあると、
  インポート全体が拒否されます。その後、各ファイルはこのインストール環境自身のストレージに
  保存され、そのアーティファクトにリンクされます。`--no-raw` を指定すると、ナレッジだけを取得し、
  ファイルは受け取りません。

### 管理者: サーバー側リストア（`r4 knowledge restore`）

**サーバー上にすでに存在するバンドルディレクトリー**をリストアする
`r4 knowledge restore /srv/kb/<bundle> [--retarget P] [--no-verify]` は、運用者／管理者の操作です。
ユーザーには `bundle.forbidden` が返されます。代わりに `r4 knowledge import` を使用してください。

---

## 27.5 レシピ

**プロジェクトを別のインストール環境へ移動する:**

```bash
r4 project export proteomics && r4 knowledge export-download <job-id>
# on the other installation, in the destination project:
r4 project switch proteomics && r4 knowledge import <job-id>.kb.tar.gz --allow-unsigned
r4 knowledge explore proteomics       # sanity-inspect
```

**研究レイヤーが自律運用に適しているかを確認する:**

```bash
r4 knowledge explore            # visual pass (3 findings open?)
r4 knowledge query "baseline claim X" --limit 5
r4 knowledge query "result" --scope catalog --json | jq '.query.results | length'
```

**共有バンドルからプロジェクトに取り込まれる内容を監査する:**
`r4 knowledge info bundle.kb.tar.gz` でテーブルごとの件数と宣言された形式バージョンを一覧し、
インポート前に公開済みの件数と比較します。
