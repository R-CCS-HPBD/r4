<!-- r4-source-sha256: 5912acfd6480ca822e9e6d9711e74efb29cc8d9fa5f8a426b875af87cd19e4fe -->

# 20. ユーザーとアクセス管理

> **短い説明が必要ですか？** 管理者とユーザーの手順については、[ユーザー管理の概要](user-management-overview.md)を参照してください。

本章では、ユーザー登録、トークン管理、Slurm アカウントの関連付け、プロジェクトメンバーシップについて説明します。

> **ユーザー登録を初めて行いますか？** 管理者とユーザーの手順を 1 か所にまとめた段階的な説明については、[第 0 章 — アカウント作成とオンボーディング](00-onboarding.md)を参照してください。

## UMRS と R4 の所有範囲

UMRS は、ユーザー管理、プロジェクト、認可、クォータ、ストレージを所有します。以下の `umrs-server admin` の操作は、これらの UMRS 所有リソースを直接管理します。R4 は引き続きオプションのエージェントクライアントです。

R4 は、HPC アクセスモードが `user_account` のサイト向けに、支援付きの投入経路をすでに提供しています。署名付き実行インテントの場合、`r4 workflow trigger` に `--site SITE` を指定すると、インテントを準備して検証し、そのサマリーを表示し、端末での確認を求めてから、署名してユーザー自身の HPC アカウントで投入します。`hpcaccess.signature_required` を受け取った通常の R4 トリガーも同じフローに入り、必ず端末での確認を求めます。既存のワークフローと HPC アカウントの手順については、[ワークフローのトリガー](09-workflows-jobs.md#triggering-a-workflow)と[作業の実行](31-own-hpc-accounts.md#317-run-work)を参照してください。スタンドアロン UMRS の別の制限は残っています。スタンドアロンの `umrs workflow run` は、この R4 支援付きの署名済み投入経路ではなく、個人自身の HPC アカウントでの投入にはまだ対応していません。

## 管理者 CLI

すべての管理タスクでは、UMRS ホスト上で `umrs-server admin` を使用します。

```bash
umrs-server admin --help
```

開発リポジトリの全チェックアウトには Python 3.11 以降が必要です。インストール可能な r4
クライアントは Python 3.10 以降をサポートします。

## ユーザーライフサイクル

### ユーザーの追加

```bash
# Basic user creation
umrs-server admin user add alice --project team-alpha

# Create user with immediate token
umrs-server admin user add alice --project team-alpha --issue-token

# Create with specific role
umrs-server admin user add alice --project team-alpha --role admin
```

### ユーザーの一覧表示

```bash
umrs-server admin user list
umrs-server admin user show alice
```

### 無効化 / 有効化 / 削除

```bash
umrs-server admin user disable alice
umrs-server admin user enable alice
umrs-server admin user delete alice
```

**無効化すると、アカウントが保持するものは終了します（2026-10-22、RS-0 S-2）。**
`disable`、`delete`（ソフト削除、`--purge`、`--deprovision`）は、このサイトでのアカウントの作業を
1 つの監査イベント（`audit_events.event = 'account.cascade'`）として終了します。

- ユーザーがこのサイトで保持するすべてのリースが取り消され、推論プロキシーと
  ベニューレールはそのリースを直ちに拒否します。
- ユーザーのリモートセッションは、取り消されたリースを通じて、
  次回のステータス確認時（約 5 秒）に終了します。
- このサイトでユーザーが計画済み、キュー登録済み、実行中のジョブはキャンセルされます
  （永続キャンセル。実行中の Slurm ジョブ自体は強制終了されません）。
- ユーザーの CURVE/ZMQ セッションは、サーバーが次にキーストアをスイープする際（60 秒）に終了します。
- 管理者トークンを含むユーザーのトークンは、30 秒以内にゲートウェイで機能しなくなります
  （`GATEWAY_MEMBERSHIP_CACHE_TTL_SEC`）。管理者トークンを含め、すべてのリクエストは
  コード `account_disabled` 付きの 403 を受け取ります。これには
  `GATEWAY_PROJECT_MEMBERSHIP=live`（デプロイのデフォルト）または `enforce` が必要です。
  `token` の場合、ゲートウェイは何も照会せず、トークンは有効期限まで機能します。
  無効化された管理者の JWT は、UMRS の管理ルートでも拒否されます
  （`umrs-server admin endpoint|session`）。`enable` を実行すると、同じ 30 秒以内に
  両方が復元されます。IdP 経由でサインインするアカウントは照合されます。照合対象は
  `oidc_subject` です。`users` テーブルに到達できない間も無効化は維持されます
  （JSON レコードが先に読み取られます）。*（2026-10-23、ADR-097 Amendment D-8。）*

コマンドは、終了した内容を出力します。これにはサイトデータベースが必要です（サーバーが使用するのと同じ
`DATABASE_URL` / `DB_*` / `POSTGRES_*` 環境であるため、
サーバーコンテナー内で実行してください）。データベースがない場合はその旨が表示され、サーバーの
アカウントスイープ（後述）が 1 分以内に同じ処理を行います。

サイトで有効な唯一の管理者は、無効化または削除できません。先に別の
アカウントを管理者にしてください（`set-role <name> admin`）。

**アカウントスイープ。** 各 UMRS サーバーは、そのサイトで有効なリースの所有者を
`UMRS_ACCOUNT_SWEEP_SEC` 秒ごと（デフォルト 30、最大 60）に再確認します。
無効化されたアカウントには上記のカスケードが適用されます。
`UMRS_PROJECT_MEMBERSHIP=enforce` の場合（ゲートウェイの
`GATEWAY_PROJECT_MEMBERSHIP=enforce` と一緒に設定します）、所有者がメンバーではなくなった
プロジェクト内のリースにも、プロジェクトスコープのカスケードが適用されます。管理者アカウントとサービス
アカウントがプロジェクトからスイープで除外されることはありません。`UMRS_ACCOUNT_SWEEP_ENABLED=false`
でスイープを無効にできます。

### ロールの設定

```bash
umrs-server admin user set-role alice admin
umrs-server admin user set-role alice user
```

## 一度のログインですべてのサイトを使う

サイトにログイン発行サービス（login issuer）がある場合、ユーザーは所属機関の ID プロバイダーまたは
セキュリティキーでログインし、管理者からトークンを受け取る必要はありません。ただし、利用を許可するか
どうかは、各サイトが自身のユーザーレコードで判断します。ユーザーが作業するすべてのサイトで、次を実行します。

```bash
umrs-server admin user add alice --project team-alpha
umrs-server admin user set-oidc-subject alice SUBJECT   # without a subject: unlink
```

`SUBJECT` は、ID プロバイダーでの本人の識別子です。レコードがない、無効になっている、または関連付けられて
いない場合、そのサイトのトークンは発行されません。r4 は、3 つのうちどれに当たるかを本人に表示します。
サイトのトークンに入るのはレコードにあるプロジェクトだけなので、どのレコードにもプロジェクトを設定して
ください。関連付けやロールを変更した後は、本人が `r4 auth refresh` を実行します。実行しない場合、変更は
次のトークンから、1 時間以内に反映されます。

あるサイトでアカウントを無効にすると、そのサイトの新しいトークンはすぐに発行されなくなります。ユーザーの
すべてのログインを終了したり、セキュリティキーを追加・削除したりするには、発行サービス自身のコマンドを使います。
[管理者ガイド](../admin/admin-guide.md#login-issuer-one-login-for-every-site)を参照してください。

## トークン管理

### 管理者トークンの生成

UMRS への直接アクセス（umrs）では、`generate` にトークンの `NAME` が必要です。

```bash
umrs-server admin token generate ops-token
```

トークンコマンドは、`generate NAME`、`generate-jwt`、`list`、`revoke NAME` をサポートします。
`generate` で作成する不透明トークンは ZMQ 制御プレーン用です。
Gateway/r4 の HTTP 認証には `generate-jwt` を使用してください。

### JWT の生成

サイトにログイン発行サービスがない場合の Gateway/r4 認証用：

```bash
umrs-server admin token generate-jwt \
  --user alice \
  --project team-alpha \
  --days 30
```

出力には `sub`、`project_id`、`roles`、`gateway`、`expires` が表示されます。配布前に確認してください。

**トークン内のゲートウェイ URL（2026-10-03）。** `token generate-jwt` と
`user add --issue-token` はどちらも、公開ゲートウェイ URL を `gateway_url`
クレームとして埋め込みます。`--gateway-url URL` が指定されていればその値、なければ `UMRS_PUBLIC_GATEWAY_URL` を使用します。
後者はデプロイによって各サイトのサーバーコンテナーに設定されます（例：
`https://gateway.example.test/front`）。サイトのコンテナー内で発行してください。
`podman exec <server-container> umrs-server admin token generate-jwt ...` を実行すれば、
ユーザーは `r4 auth login --api-key TOKEN` だけを実行すればよくなり、出力されたログイン行にも
その旨が示されます。`--no-gateway-url` を指定するとクレームは含まれません。その場合、ログイン行には
`--gateway-url https://HOST/SITE` が含まれるため、値を入力します。同一の URL ルールが適用されるのは
`--gateway-url`、`UMRS_PUBLIC_GATEWAY_URL`、デプロイの `.env` 行です。
`http(s)://HOST[:PORT][/PATH]` は、英数字と `. _ ~ / -` だけで構成します（user:password、
クエリー、フラグメント、空白、シェル文字は不可）。末尾のスラッシュは削除されます。
このルールに反する明示的な `--gateway-url`、またはリテラル例
`https://HOST/SITE` では、何も作成される前に終了コード 2 で終了します。ルールに反する環境変数の値は、
警告付きで無視されます。`user add` で `--issue-token` を指定しない場合に出力されるのは、
`generate-jwt` という、同じトークンを発行するコマンドです（複数プロジェクトには `--projects P1 P2` を指定します）。
また、`--profile` も転送されます。すべての値はシェル用に引用符で囲まれます。

*2026-11-24（S-D47c、DEC-D47）：* 複数のベニュー向けに発行するサーバーでは、
`--venue VENUE` を両方のコマンドで指定できます。この場合、クレームは
`UMRS_<VENUE>_PUBLIC_GATEWAY_URL` から取得されます（VENUE は大文字化され、A～Z/0～9 以外の
すべての文字は `_` になるため、`octopus` は `UMRS_OCTOPUS_PUBLIC_GATEWAY_URL` を読み取ります）。
この変数は `UMRS_PUBLIC_GATEWAY_URL` より優先されます。ベニュー用の行が設定されているものの URL
ルールに違反している場合、トークンには URL が含まれません（他のベニューの URL が使われることは決してありません）。`--gateway-url`
と `--no-gateway-url` は依然として優先されます。`--venue` を指定しなければ動作は変わらないため、
URL を 1 つだけ持つスタンドアロン環境では従来どおり発行されます。
*2026-11-24 修正（S-D47c レビュー）：* ベニュー用の行が未設定の場合に
`UMRS_PUBLIC_GATEWAY_URL` へフォールバックするのは（注記が stderr に出力され）、他の
`UMRS_<VENUE>_PUBLIC_GATEWAY_URL` が 1 つも設定されていない場合、つまり真に URL が 1 つだけのサーバーの場合だけです。
他のベニューの行が設定されている環境では（すべての umrs-front コンテナーはそれらすべてを参照します。
設定は `env_file: .env` を通じて行われます。また、converge は URL ルールに違反する行を削除します）、
その 1 つの URL はいずれかのベニュー固有の URL であるため、トークンには URL が含まれません。
警告には設定済みの行が列挙され、`--gateway-url https://HOST/SITE`
（ベニューの URL に置き換えます）を指定するか、不足している行を設定するよう求められます。以前の記述では、
その 1 つの URL が常に使用されるとされていました。

### トークンの一覧表示と取り消し

```bash
umrs-server admin token list
umrs-server admin token revoke <token-name>
```

`revoke` は `generate NAME` で作成した不透明トークンを名前で指定します。これは、ステートレス JWT をその内容で取り消すものではありません。JWT は意図した有効期限を設定して配布し続け、アクセスを直ちに終了する必要がある場合は、アカウント／セッション制御を使用してください。

## Slurm アカウントの関連付け

エンドポイントをプロビジョニングするすべてのユーザーには、Slurm アカウントが必要です。

```bash
# Set user's Slurm account
umrs-server admin user set-slurm-account alice my-slurm-project

# List available Slurm accounts
umrs-server admin slurm accounts
```

> **重要：** Slurm アカウントが設定されていないユーザーは、エンドポイントをプロビジョニングできません。Gateway は `X-User-ID` を UMRS に転送し、UMRS はユーザーのアカウントを解決して `--account=` を sbatch に渡します。

> **注記（2026-11-08。許可ルールは 2026-12-02 に更新）：** Slurm アカウントは*帰属先*（どのアロケーションに課金されるか）です。ジョブを実行するログインを選択するものではありません。ログインは現在、サイトごとに `scheduler.hpc_access` で宣言します（[ADR-112](../adr/112-user-hpc-accounts-gated-delegation.md) D-1、D-2）。旧来のユーザーごとの SSH 委譲（`slurm_delegation: per_user_ssh`）は廃止されました。あるログインから別のログインへのフォールバックはありません。サイトで宣言されたアイデンティティでは実行できない作業は、`hpcaccess.*` コードで拒否されます。rccs／bdrt／octopus の個人サービスアカウントのフロントは、検証済みのすべてのプロジェクトとデフォルトバケットを許可します。AI4S では、メンテナー承認の名前付きプロジェクト demo-commons のみが、サイトのプラットフォームアイデンティティでの未リンク作業を許可します。その他の AI4S プロジェクトは、管理者を含めアクティブな個人アカウントとアロケーションリンクが必要で、サービスアカウントへのフォールバックはありません。アクティブな個人リンクは常に優先されます。
>
> ```yaml
> scheduler:
>   hpc_access:
>     modes_allowed: [service_account]
>     default_mode: service_account
>     service_account:
>       login: <operator-account>     # must equal extra.ssh_user
>       personal: true
>       consent_ref: ""               # empty = interim
>       allowed_projects: ["*", "default"]
> ```
>
> `*` は、後から作成されるものを含め、すべての検証済みプロジェクトを許可する予約項目です。
> 一般的なワイルドカードではありません。デフォルトバケットには、別項目として必ず
> `default` を指定します。consent_ref が空の場合、空のリストは従来どおり管理者のみを
> 許可します。この許可は、アップロードコードレーンの有効化や成果物の ACL の変更では
> ありません。プロジェクトの増加は、登録時に ADR-051 D-1a で制限します。上限は、共有
> レジストリ全体で **アカウントあたりアクティブ所有 30 件** です（2026-12-04 までは 5 件。第 5 章を参照）。
>
> 自分の HPC アカウントの登録、および UMRS がそのアカウントでできることとできないことについては、[第 31 章](31-own-hpc-accounts.md)を参照してください。サイトが `user_account` を提供している場合は、廃止されたユーザーごとの SSH 登録ではなく、ADR-112 のゲートフローを使用します。
>
> ```bash
> r4 hpc add <site>
> r4 hpc verify <site> --login <login>
> r4 hpc link --project <project> --site <site> --account <allocation>
> ```

## プロジェクトメンバーシップ

```bash
# Add user to a project
umrs-server admin user add-to-project alice team-beta

# Remove from project
umrs-server admin user remove-from-project alice team-beta
```

**新しいトークンは不要です（2026-10-22）。**
ゲートウェイは各リクエストのプロジェクトを、ユーザーの*現在の*
メンバーシップと照合します。対象は、このレコード内のプロジェクトと、ユーザーが所有するプロジェクトです。
変更は 30 秒以内に有効になり（`GATEWAY_MEMBERSHIP_CACHE_TTL_SEC`）、
新しいトークンは不要です。ユーザーが次に `r4 auth login` を実行すると新しいプロジェクトが一覧表示され、
`r4 project switch <id>` でそのプロジェクト内の操作を行えるようになります。

設定は、ゲートウェイサイドカーの `GATEWAY_PROJECT_MEMBERSHIP` です。

| 値 | 動作 |
|---|---|
| `token` | 旧動作：トークン内のプロジェクトのみ。照会を行わないため、無効化されたアカウントのトークンは有効期限まで機能します。 |
| `live` | デプロイのデフォルト。現在有効な任意のメンバーシップを選択できます。 |
| `enforce` | トークン自体のプロジェクトも、現在有効なメンバーシップでなければなりません。 |

モードが `live` の場合、削除されたユーザーはトークンの有効期限まで、トークン自体の
プロジェクトだけを保持します。`enforce` の場合、削除が直ちに有効になります。

**削除すると、そのプロジェクトでのユーザーの作業は終了します（2026-10-22、RS-0 S-2）。**
`remove-from-project` は、そのプロジェクト内のユーザーのリースを取り消し、そこでの
リモートセッションを終了し、ジョブをキャンセルします。これらは 1 つの監査イベントとして処理されます。
ユーザーの他のプロジェクトには影響しません。ユーザーが引き続きそのプロジェクトへのアクセス権を持つ場合、
つまり管理者アカウントまたはサービスアカウントである場合、あるいはプロジェクトの所有者である場合は、何も終了しません。

*修正（2026-10-22）：* RS-0 より前では、管理者 CLI はユーザーの JSON
ファイルだけを書き込んでいましたが、サーバーは `users` 行を先に読み取ります。そのため、CLI で行った
無効化やメンバーシップ変更がサーバーに反映されるのは次回の再起動時であり、
30 秒以内ではありませんでした。現在は、CLI もその行を書き込みます。
`UMRS_ADMIN_CLI_DB=off` を指定すると、JSON のみの旧動作に戻ります。

拒否は JSON 形式の 403 としてクライアントに返されます。
- `project_not_member`：要求されたプロジェクトは、ユーザーのメンバーシップのいずれでもありません。
- `project_membership_revoked`：`enforce` のみ。トークン自体のプロジェクトは、もはやメンバーシップではありません。

UMRS に照会できない場合、クライアントは 503 `membership_unavailable` を受け取ります。

**ZMQ レール（2026-10-22、ADR-097 Amendment D-7）。** r4 の DIRECT モードと
HPC_LOCAL モードは、ゲートウェイを経由せず、ZMQ 経由でコマンドを送信します。UMRS は
コマンドディスパッチャーで、そこにも同じルールを適用します。設定は UMRS サーバーの
`UMRS_ZMQ_PROJECT_MEMBERSHIP` で、同じ 3 つの値を取ります。
デフォルトは `live` です。セッションのトークンプロジェクトが、
トークンのプロジェクトの代わりに使用されます。拒否は、同じコードを持つ JSON エラー応答です。
管理者は任意のプロジェクトで操作できます。

## サークル（2026-10-05 — 2026-10-03 のグループを置き換え）

サークルは、**プロジェクトスコープ**のセルです。1 つのプロジェクト内で作業のコンテキストを
隔離する境界であり、共有可能なリソースのアクセスリストにおいて、アドレス指定可能な最小の
共有対象（`circle:<project>/<id>`）でもあります。対象リソースは、エンドポイント、ナレッジグラフ、
サイエンティフィックカタログ、ワークフロー、バケット、RAG コーパスです
（§06、§09、§13 を参照）。置き換えられた
`group:<id>` エントリーは誰も許可せず、書き込み時には拒否されます。

```bash
r4 circle enter proj-a                      # join a project: your personal cell
r4 circle mine                              # my circles + derived project list
r4 circle list proj-a                       # circles of one project
r4 circle create proj-a team-x              # named cell (needs affiliation)
r4 circle members proj-a team-x
r4 circle member-add proj-a team-x bob      # owner / circle-admin / project-owner / admin
r4 circle member-add proj-a team-x cleo --role admin
r4 circle member-remove proj-a team-x bob
r4 circle retire proj-a team-x              # owner-or-admin tombstone
```

同じ読み取りと名簿書き込みは、コンソールからも実行できます。`/circles [project]`
は一覧表示し、`/circles <project> <id>`（または `/circles members <p> <id>`）は
サークルのアカウントを表示します。`/circles enter|create|add|remove …` はセルを作成し、
アカウントを追加・削除します（2026-10-19。retire は CLI のみのままです）。

モデルのルール（UMRS が `/umrs/circles` で適用）：

- **個人セル**：`circle_id == your user id` は、そのプロジェクトにおけるプライベートコンテキストです。
  これを作成することが、プロジェクトに参加することになります（簡易参加。すべての認証済みユーザーが可能）。
  他のメンバーが追加されることはありません。
- **名簿の権限階層**（4 段階、ADR-086、2026-10-19 修正）：サークルの
  所有者、任意の `role=admin` メンバー、包含する**プロジェクトの所有者**、または
  プラットフォーム管理者が、メンバーを追加・削除できます。retire は引き続き
  サークル所有者またはプラットフォーム管理者に限定されます。プロジェクト所有者の権限は
  名簿だけを対象とし、ライフサイクルには及びません。メンバーシップは存在だけで判断されます（有効期限、
  ネスト、上限はありません）。
- **複数メンバーシップ**：ユーザーは任意の数のサークルに参加できます。
  アクセスエントリー `circle:<proj>/<id>` の確認時には、すべてのメンバーシップが考慮されます。
- **retire は削除ではなく Tombstone**：retire されたサークルの解決は直ちに停止します。
  そのサークルを指定したすべてのアクセスリストは、通知なく許可を停止します（行は監査用に保持されます）。
  retire されたサークルにメンバーを追加することはできません。
- 反映は即時です。メンバーシップの変更は次回のアクセス判定時に有効になります
  （LLM ルーティングキャッシュでは最悪でも 1 分）。converge は不要です。
- **管理者**だけが、別のユーザーのためにサークルを作成できます（`--for-user`）。

## デモアカウント（2026-12-04）

各フロント（rccs、ai4s、bdrt、octopus）は、デモンストレーション用、および通常の
ユーザーから見えるとおりにプラットフォームを確認するための共有アカウント `demo_user` を 1 つ保持します。
このアカウントは converge が作成します。手作業で追加する人はいません。

**このアカウントの性質。**

- ロールは `user` で、`admin` になることはありません。converge は、保存されている他のロールを
  `user` に戻し、ロールを上書きしたトークンを発行することはありません。
- 専用のプロジェクト `demo-commons`（`umrs_front_demo_user_project`）1 つのメンバーであり、
  `default` のメンバーではありません。converge は projects テーブルに行を作成しません。
  ユーザーレコードに記載されたプロジェクト ID は、行がなくても現在有効なメンバーシップです。
  そのため、誰かが登録するまで ID は所有者不在のままです。後述の「デモプロジェクトの限界」を参照してください。
- レコードはフロントごとに 1 つです。4 つのレコードは互いに独立しており、1 つを無効化しても
  他は無効化されません。

**できること。** ロール user の任意のアカウントが自分のプロジェクトでできることと同じです。

- システムワークフローの一覧表示と実行。
- 自分のワークフローのアップロード（ユーザースコープ）と、サイトのアップロードコードレーンが
  有効な場所での実行（現在は rccs、ai4s、bdrt。octopus は対象外）。AI4S では、
  メンテナー承認の名前付き例外である demo-commons を除き、個人の HPC アカウントと
  アクティブなプロジェクトリンクが必要で、管理者を含めサービスアカウントへのフォールバックは
  ありません。アクティブな個人リンクは常に優先されます。
- `demo_user.demo-commons.<alias>` という名前のバケットの作成。
- 自分の推論エンドポイントの起動（システム層のエンドポイントには管理者が必要）。

ユーザーの管理やシステムスコープのワークフローの公開はできず、converge が他のメンバーシップを
与えることもありません。自分の新しいプロジェクトは登録できます（次の段落）。

**デモプロジェクトの限界。** `demo-commons` はアカウントの作業をまとめるものであり、
セキュリティ境界ではありません。

- ID は誰かが登録するまで所有者不在です。サインイン済みの任意のアカウントは空いている ID を
  登録でき（`r4 project register`、`POST /umrs/projects`）、その所有者になります。デモトークンの
  保持者も例外ではありません。`demo-commons` の所有者はこれを retire でき、そうすると
  すべてのフロントで `demo_user` のメンバーシップが終了します（4 つのフロントは 1 つの projects テーブルを
  共有します）。また、データクラスも変更できます。
- `demo_user` は、アカウントあたりの上限（`umrs_front_active_projects_per_user_max`、umrs-front では 30）まで
  さらにプロジェクトを登録し、所有し、その中で操作できます。
- converge が読み取るのはユーザーレコードだけです。projects テーブルは参照しないため、行が存在する場合
  （所有者が誰であっても）や、行が retire された場合でも、converge は成功します。

1 点目の穴を塞ぐには、最初のトークンを配布する前に、メンテナーが管理者アカウントから ID を一度
登録します。1 回の登録で 4 つのフロントすべてが対象になります。

```bash
r4 project register demo-commons --name "Demo commons"
```

同じ管理者アカウントから再度実行すると、コマンドは既存のプロジェクトを返します。所有者でも
メンバーでも管理者でもないアカウントには "already taken" が返されます。この行は登録したアカウントの
プロジェクト上限に数えられ、デプロイのデフォルトデータクラス（`sensitive`。
`UMRS_PROJECT_DEFAULT_DATA_CLASS` で別の値を指定した場合はその値）になります。converge はこの手順を実行しません。実行には API 用の管理者
認証情報が必要ですが、converge はそれを発行しないためです。

**リスク — トークンを配布する前に読んでください。** トークンは共有されるため、使った人を特定できません。
トークンを保持する人は誰でも、次のことができます。

- rccs／bdrt／octopus では、コードをアップロードし、サイトのサービスアカウント
  （rccs ではオペレーター自身のログイン）でクラスター上で実行させること。これらの
  サービスアカウントは、検証済みのすべてのプロジェクトを許可するためです。AI4S では、
  メンテナー承認の名前付き例外である `demo-commons` を除き、個人アカウントとアクティブな
  リンクなしにコードを実行することはできず、管理者にもサービスアカウントへのフォールバックは
  ありません。アクティブな個人リンクは常に優先されます。その作業はサイトの
  プラットフォームログインで実行され、サイトの Slurm アカウントに課金されます（2026-12-04 以降）。
- GPU エンドポイントを起動すること。エンドポイントや GPU にユーザーごとの上限はありません。

したがって、トークンの有効期間は短くし（デフォルトは 7 日、converge は 30 日を超える値を拒否します）、
特定の個人にだけ渡し、デモンストレーションを行っていないときはアカウントを無効化してください。
`demo-commons` にガバナンスクォータを設定すると、そのワークフローとエンドポイントを制限できます。
デフォルトでは何も設定されていません。

**converge による維持**（`deploy/ansible/roles/front_end/tasks/demo-user.yaml`）。
converge のたびに、`umrs_front_clusters` の各フロントについて、アカウントを読み取り（`user show`）、
存在しない場合だけ作成し、ロールを `user` に戻し、`demo-commons` が記載されていなければ追加します。
チェックモードでは読み取りと報告だけを行います。converge がトークンを発行することはなく、
無効化されたアカウントを再び有効化することもありません。

| 変数 | umrs-front の値 | 意味 |
|---|---|---|
| `umrs_front_demo_user_enabled` | `true`（ロールのデフォルトは `false`） | `false` にすると、converge はアカウントに触れなくなります。アカウントの削除や無効化は行いません。 |
| `umrs_front_demo_user_project` | `demo-commons` | アカウントのプロジェクト。`default` は拒否されます。 |
| `umrs_front_demo_user_token_days` | `7` | 発行するトークンの有効期間（1～30 日）。 |
| `umrs_front_demo_user_fronts` | 未設定（= `umrs_front_clusters`） | アカウントを置くフロント。 |

**短期トークンの発行（オペレーターが明示的に実行）。** タグと変数の両方が必要です。
通常の converge ではこれらのタスクはスキップされます。

```bash
cd deploy/ansible
./bootstrap.sh --profile umrs-front --tags demo_user_token \
  -e umrs_front_demo_user_mint_token=true
# a shorter one:
./bootstrap.sh --profile umrs-front --tags demo_user_token \
  -e umrs_front_demo_user_mint_token=true -e umrs_front_demo_user_token_days=1
```

これにより、フロントエンドホスト上の `~/.config/umrs/gateway/demo-user/<front>.token` に
フロントごとに 1 つのトークンが書き込まれます（モード 0600、ディレクトリ 0700）。トークンが出力されることは
ありません。ホスト上でファイルを読み、プライベートなチャネルでトークンを渡してください。アカウントが
存在しない、無効化されている、ロールが `user` ではない、または `demo-commons` に属していない場合、
トークンの発行は拒否されます。再度発行するとファイルは置き換えられますが、以前のトークンは有効期限まで
有効なままです。

1 つのフロントのコンテナー内で、同じことを手作業で行う場合：

```bash
podman exec umrs-server-rccs umrs-server admin token generate-jwt \
  --user demo_user --project demo-commons --days 7
```

`--roles` は決して追加しないでください。追加すると、トークンは保存されているロールではなく、そのロールを持つことになります。

受け取った人は `r4 auth login --api-key <token>` でログインします。トークンにはそのフロントの
ゲートウェイ URL が含まれています。

**無効化。** フロントごとに、フロントエンドホスト上で次を実行します。

```bash
podman exec umrs-server-rccs umrs-server admin user disable demo_user
```

これにより、そのフロントでのアカウントのリース、セッション、ジョブが終了し
（[無効化 / 有効化 / 削除](#disable--enable--delete)を参照）、デプロイのデフォルトである
`GATEWAY_PROJECT_MEMBERSHIP=live` では、30 秒以内にトークンがゲートウェイで機能しなくなります。
`token` の場合は有効期限まで機能します。これが、有効期間を短くすべき 2 つ目の理由です。次回の
converge ではアカウントは無効化されたままです。`user enable demo_user` で再び有効化できます。
converge によるアカウントの管理を完全に止めるには、インベントリーで
`umrs_front_demo_user_enabled: false` を設定します。

## ユーザー設定テンプレート

新しいユーザー向けの設定テンプレートを生成します。

```bash
umrs-server admin user generate-template alice
```

これにより、ユーザーが保存する必要がある設定が出力されます。

## ユーザーオンボーディングフロー

### 管理者側

```bash
# USERNAME, PROJECT_ID, ACCOUNT: your values
# 1. Create user
umrs-server admin user add USERNAME --project PROJECT_ID

# 2. Set Slurm account (HPC deployments)
umrs-server admin user set-slurm-account USERNAME ACCOUNT

# 3. Generate token (embeds the site's gateway URL when run in its container)
umrs-server admin token generate-jwt \
  --user USERNAME \
  --project PROJECT_ID \
  --days 90

# 4. Give the user the token and the login line the command printed
```

### ユーザー側

```bash
# 1. Install client (Python 3.10+; from the repository checkout)
./scripts/setup_r4_client.sh

# 2. Authenticate. With a login issuer:
#   r4 auth login --gateway-url "https://HOST/SITE"
# With a token (it carries the gateway URL and project):
r4 auth login --api-key TOKEN
# A token without a gateway URL needs it named:
#   r4 auth login --gateway-url "https://HOST/SITE" --api-key TOKEN

# 3. Verify
r4 health
r4 model list
```

## サーバー設定

### 設定の再読み込み

```bash
umrs-server admin config show
umrs-server admin reload
```

### ブート（1 回限り）

```bash
umrs-server admin boot
```

## マルチユーザー分離

各ユーザーには、以下が提供されます。
- ファイルストレージ用の**独立した S3 バケット**
- 共有リソースへの**プロジェクトスコープのアクセス**
- リソース追跡用の**ユーザーごとの Slurm アカウンティング**
- **エンドポイント階層の分離**（system/project/user）

## 次のステップ

- [第 21 章 — UMRS 運用](21-umrs-operations.md)
- [第 22 章 — デモスイート](22-demos.md)
