<!-- r4-source-sha256: 0e4fef201dbb22a3200c9633509782c65ae34df2d401ca43f388268a70bc47a0 -->

# Frontend-Venue セッション（リモートコンパニオンセッション）

**ステータス:** 2026-09-10 以降利用可能。venue システムが有効な UMRS フロントエンドが必要です
（`UMRS_VENUE_ENABLED`、マイグレーション 0085〜0087 が適用済みであること）。

Frontend-venue（「リモート」）セッションでは、コンパニオンエージェントをノート PC 上ではなく
プラットフォームホスト上で実行します。切断した後もエージェントは作業を継続し、
**自分自身のプロバイダー認証情報**を使用できますが、鍵を
保有することはありません。

オプションのサーバー拡張は、R4 セッションアドオン（パッケージ `umrs-r4`）です。
リモートの R4 エージェントセッションをサーバー上でホストします。UMRS は、これがなくてもモデル、ワークフロー、ジョブを実行します。

## ワーカーにできることとできないこと

| できること | できないこと |
|---|---|
| プッシュしたソースに対してプロバイダーの推論を呼び出す（ストリーミング、大きなボディ、長い生成） | プロバイダーの鍵を読み取る（鍵がサンドボックスに届くことはない） |
| 80/443 番ポートの Web プロキシーを介して、ツール（`pip`、`git`、`curl`、`uv`）のためにパブリックインターネットに到達する | インフラストラクチャー（UMRS API/Postgres/minio/メタデータ）に到達する。squid の拒否セットと内部ネットワークによって、これらの経路は遮断される |
| マウントされた自身のセッショントークンファイルを読み取る（ランタイムがサイドカープロキシーを呼び出すために使用） | そのトークンを自身の送信元 IP 以外で使用する（リースは IP にバインドされ、他の場所からのリプレイは 401 `ip_mismatch` となる） |
| 自身のリースを更新する（デフォルトでは 15 分ごとのハートビート） | リースの厳密な有効期間上限を超える、より高い権限またはより長い期間への更新を行う |

**Web プロキシー経由では動作しないことが判明しているもの:** 設定を無視する raw-TCP/UDP ツール（無視される設定は
`HTTPS_PROXY`）、SSH の git リモート（`git@host:...`）、QUIC/HTTP-3（クライアントは TCP に
フォールバック）。
**サンドボックス内にないもの:** GPU、vLLM、モデル重みのマウント（Amendment 1。
ワーカーは CPU のみ）。

## リモートで使用するソースのプッシュ

ソースごとに 1 回、明示的に実行します。

```bash
r4 source list                      # see what's local
r4 source push openai-main          # asks confirmation; prints fingerprint
r4 source push openai-main --yes    # scripted form
r4 source list --remote             # badges: pushed / stale / tombstoned / - / ?
```

`stale` は、サーバーのフィンガープリントがローカル鍵と異なることを意味します。再度プッシュしてください
（封印されたコピーがローテーションされます）。`?` はプラットフォームに到達できなかったことを意味します
（バッジにはその状態名が表示され、通知なしで省略されることはありません）。

ローテーション／失効:

```bash
r4 source unpush openai-main        # tombstones + revokes referencing leases
                                 # (live sessions deny on the next request)
r4 source remove openai-main        # local removal ALSO removes the
                                 # UMRS profile/token artifacts (G-2) and
                                 # attempts a remote unpush
```

ローカル認証情報は `~/.config/r4/sources.json`（0600）に保存されたままです。追加時のフラグは
`--api-key-env VAR` / `--api-key-stdin` です（推奨。平文の
`--api-key KEY` フラグは、シェル履歴やプロセス
リストに漏洩するため警告が表示されます）。認証情報を持つ `http://` ソースは、意図を明示する
`--allow-insecure-http` を指定して追加しない限り拒否され、プッシュされることはありません。

## リモートセッションの開始

**2026-09-21 以降。**

TUI:

1. `/sessions new`（または sessions ペインで `n`）→ **Server (frontend)**。
   セッションジャーナルに
   到達できない間は、この行は理由とともに無効化されます。
2. **リモートソースピッカー**には、鍵を持つ
   公開ソースと、サーバーからのバッジ（`pushed (47m)` · `stale` · `not pushed`
   · `server unreachable`）が一覧表示されます。`w` で Web ポリシーを切り替えます
   （public → allowlist → none）。プッシュ済みの行で Enter を押すとサンドボックスが開始します。
   プッシュされていない行で Enter を押すと、1 回だけ確認され、プッシュ（サーバー側で
   封印。鍵がサンドボックスに届くことはありません）が実行されてから開始します。
3. 通常どおりチャットします。リモートターンはサーバーのキューに入れられ（所有者スコープの
   キュー）、サンドボックスワーカーがそれを実行します。ワーカーから報告された部分テキストが
   吹き出しにストリーミング表示され、最終的なアシスタント行は
   ジャーナルから取り込まれます。ステータスバーには `remote:running/idle · lease 47m` と表示されます。
4. ワーカーが必要とするツール承認は通常の承認カードに表示され、
   永続的な受信トレイを通じて応答します（自分のどのクライアントからでも応答可能。
   15 分間応答がない場合は拒否）。
5. `/venue` はランタイム状態とリースを表示します。`/venue stop` はランタイムを停止します
   （リースは失効）。`/venue sources` は開始せずにプッシュ／アンプッシュします。
   `/venue approvals` は保留中の承認を再表示します。sessions ペインでは、
   `t` で Server 行のリモートランタイムを停止します。
6. `/venue pause [<id>]` はターンとターンの間でワーカーを一時停止します。サンドボックスと
   そのリースは起動したままで、キューに入れたターンは待機します。チップには
   `remote:paused · lease …` が警告色で表示され、更新され続けます。そのため、別のクライアント
   （CLI、VS Code）から再開した場合も、1 回のポーリング以内に表示されます。
   `/venue resume [<id>]` は実行状態に戻します。一時停止していない
   セッションを再開しようとすると、サーバーからの理由とともに拒否されます。VS Code のチャットビューに
   も同じ 2 つの動詞があります。

*2026-11-24（SH-V1、decisions-2026-11-24 SH-D7）:* この日付より前は、一時停止と
再開は `r4 session pause|resume` としてのみ存在し、コンソールの `/venue pause` は使用法の行を表示していました。
一時停止は venue（ジョブレベル）の動詞です
（[ADR-065](../adr/065-entry-point-console-surface-ladder.md)）。ローカルセッションには一時停止がなく、
ローカルセッションに対する `/venue pause` はその旨を示して拒否されます。

拒否はサーバーの文言で再度伝えられます。`source_not_pushed`（ピッカーが
プッシュを提案）、`unavailable`（そのサーバーで venue が
未設定）、`already_running`、`provision_failed`（失敗したステップ）。

CLI:

```bash
r4 session start <id> --source openai-main [--web public|allowlist|none] [--json]
r4 session venue <id> [--json]      # state, sources, lease expiry, worker phase
r4 session stop <id>
r4 session pause <id>               # the worker waits between turns; the sandbox and its lease stay up
r4 session resume <id>              # paused → running
```

サンドボックスがプロバイダー鍵や JWT を保持することはありません。保持するのは、
送信元 IP にバインドされ、ハートビートで更新されるセッショントークンで、停止／アンプッシュ時に
失効します。`frontend` セッションのターンがノート PC 上で実行されることはありません。ランタイムが
停止している場合は、再起動するか、ローカルで実行するためにセッションを
フォークしてください。

## Web ポリシー

セッション開始時に 3 つのモードを利用できます。**`public` は現在のデフォルトではありません**。

- `public` — 80/443 番ポート上の任意のパブリックインターネットホスト。インフラストラクチャーは常に拒否。
- `allowlist` — セッションごとのドメインリストを追加で適用（より厳格なプロジェクト向け）。
- `none` — Web への外部通信を一切行わない（研究入力は `KNOWLEDGE_INGEST` ジョブ経由で取得）。

対話型ユーザーには選択を求めます（`R4_WEB_ACCESS` と以前の選択は、質問の
初期選択に使われるだけです）。非対話型のリモート起動には、`--web`、`R4_WEB_ACCESS`、
セッション自体の以前の選択、またはプロファイルに記憶された選択のいずれかによる
明示的な選択が必要です。いずれもない場合は `sessionpolicy.web_choice_required` で拒否されます。

レガシー互換パスだけが `public` にフォールバックでき、それもオペレーターが
`UMRS_SESSION_WEB_CHOICE_REQUIRED=false` を設定して選択要件を意図的に無効化した場合に限られます。
この場合、レガシーの `UMRS_VENUE_WEB_POLICY_DEFAULT` はサイトのポリシー上限内に切り詰められます。

## 監査記録の場所

- プッシュ／アンプッシュイベント: `user_source_audit`（所有者スコープ。`r4 source audit <name>`）。
- リクエストごとの推論結果（理由コード付きの拒否を含む）: ブローカー監査（`/umrs/secrets/audit`）。
- リースのライフサイクル（セッションジョブによる発行／更新／失効／アイドル停止）: 同じ監査証跡。
