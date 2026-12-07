<!-- r4-source-sha256: ec12b7f45a357e73d1c2afacfdad53900bdaf41b905986aad6c164c275232455 -->

# R4 + UMRS — 概要

> **対象読者:** 新規ユーザー、評価担当者、管理者、新規開発者
> **ステータス:** 設計基準 2026-09-22。個別の修正は 2026-12-03 に検証（[設計書](../R4-UMRS-DESIGN.md)から書き直し）

---

## R4 + UMRS とは

**R4 で作業し、UMRS で実行し、研究グループが得た知見を再利用する。**

<ol class="doc-step-flow" aria-label="R4 + UMRS in one view">
  <li data-owner="You">
    <span class="doc-step-flow__owner">You bring</span>
    <strong>Your science</strong>
    <span>Materials · tools · compute · goals</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · your workspace</span>
    <strong>Ask and supervise</strong>
    <span>Chat · agents · workflows · review</span>
  </li>
  <li data-owner="UMRS">
    <span class="doc-step-flow__owner">UMRS · infrastructure</span>
    <strong>Run the heavy work</strong>
    <span>Models · jobs · storage on your infrastructure</span>
  </li>
  <li data-owner="Catalog">
    <span class="doc-step-flow__owner">Scientific Catalog</span>
    <strong>Reuse the learning</strong>
    <span>Sources · knowledge graph · skills · provenance</span>
  </li>
</ol>

R4 + UMRS は、HPC、GPU、画像処理、ロボット工学、計測機器を使うワークフローに
取り組む科学者のためのプラットフォームです。AI 取り込みスタックを自ら構築する必要はありません。
研究データを機関のインフラ上で処理しながら、研究グループ自身の知識とツールを
AI エージェントから利用できるようにします。

## 解消する課題

汎用アシスタントは公開されている文献については知っていても、あなたの研究グループについては
何も知りません。研究グループには、そのようなアシスタントがアクセスできない 3 種類の知識があります。

| 知識の種類 | 例 | エージェントに必要なもの |
|---|---|---|
| 専門分野の資料 | 論文、学位論文、ラボノート、データセット、測定ログ、画像、動画 | 検索インデックス、ベクトルストア、ナレッジグラフへの取り込み |
| 暗黙のノウハウ | このグループでの実験の進め方、重要なパラメーター、失敗時の状態 | 手順と関係性を捉えるスキルとナレッジグラフ |
| 専用ツール | ロボットコントローラー、計測機器 API、HPC ジョブスクリプト、独自の解析コード | エージェントがそれらを安全に呼び出すためのカスタム MCP サーバー |

このパイプラインの構築は専門的なエンジニアリング業務であり、多くの研究グループでは
担当人員を確保できません。このプラットフォームは、それを製品として提供します。利用者は資料を
提供し、質問に答えます。プラットフォームはそれらを **Scientific Catalog**
に変換してエージェントが利用できるようにし、研究活動に伴ってカタログが成長し続けるようにします。

## 構成要素

| 構成要素 | 内容 | 実行場所 |
|---|---|---|
| **R4** | 利用者が作業する側の要素です。ターミナルコンソール、エージェントハーネス、スキル、コンテキスト制御、マルチエージェントチーム、ローカルおよびリモートセッション、プロジェクトとワークフロー、自律研究ループを備えています。 | 利用者のワークステーション。リモートセッションはクラスターのフロントエンドで実行されます。 |
| **UMRS** | その背後で動く基盤です。アカウント、安全なデータ転送、ジョブとセッションのスケジューリング、GPU クラスター上のサンドボックス内で自己デプロイされる LLM / Vision / VLM サーバー、S3 と Postgres + pgvector ストレージ、MCP レジストリーを提供します。 | クラスターのフロントエンドで実行され、Slurm / Kubernetes / Podman に処理を投入します。 |
| **Scientific Catalog** | ある専門分野またはプロジェクトが持つすべての知識をまとめた、移植可能なバンドルです。資料、検索インデックスとベクトル、ナレッジグラフ、スキル、MCP サーバー定義、メタデータを含みます。エクスポートして他の研究グループと共有できます。 | R4 と UMRS を通じて構築され、UMRS の背後に保存されます。 |
| **カスタム MCP サーバー** | 利用者のツールを Hatch で一度だけラップするための要素です。現在はローカル/Hatch とデフォルトのフロントエンドランタイムを利用できます。計測機器に接続された専用の信頼できるホストは、自由に選択できるランタイムではなく、依然として目標です。 | 現在はローカルまたはフロントエンド。専用の信頼できるホストは未実装です。 |

プロジェクトは**デフォルトで機密扱い**です。機密プロジェクトで利用できるのは、機関が運用するか
サイトの許可リストに登録された推論、およびループバックモデルに限定され、パブリックプロバイダーは拒否されます。
明示的に `non_sensitive` に分類されたプロジェクトでは、ユーザー自身の鍵によるローカル実行、または
UMRS 推論プロキシー経由でパブリックプロバイダーを利用できます。スタンドアロンデプロイメントでは、
新規作成プロジェクトのデフォルトが別途 `non_sensitive` であることが文書化されています。

## プロジェクトがプラットフォーム内で進む流れ

<ol class="doc-step-flow" aria-label="A research project in four stages">
  <li data-owner="R4">
    <span class="doc-step-flow__owner">Set up</span>
    <strong>Create and connect</strong>
    <span>Get an account → create a project → connect domain tools</span>
  </li>
  <li data-owner="UMRS">
    <span class="doc-step-flow__owner">Build knowledge</span>
    <strong>Import your material</strong>
    <span>Papers, protocols and data become searchable project knowledge</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">Research</span>
    <strong>Work, review, repeat</strong>
    <span>Agents run tasks; you review results and guide the research loop</span>
  </li>
  <li data-owner="Catalog">
    <span class="doc-step-flow__owner">Reuse and share</span>
    <strong>Carry knowledge forward</strong>
    <span>Review the output and export the catalog for another group</span>
  </li>
</ol>

**現在利用できるもの:** アカウントとプロジェクトのセットアップ、資料の取り込み、MCP ツール、
支援タスク、サーバーホスト型の研究ループ。**依然として目標設計のもの:** 完全に移植可能な
単一のカタログオブジェクト、科学者への確認に関するすべてのポリシー、カタログに基づく論文の草案作成。
各機能の正確な状態については[ギャップ分析](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)を参照してください。

## 試してみる

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
                                     # r4 and umrs from the newest release
                                     #   (macOS, Linux, Windows inside WSL2)
export PATH="$HOME/.local/bin:$PATH"
r4 auth login --api-key <TOKEN>      # token from your administrator
                                     #   …also adopts your server-visible
                                     #   projects (owned ∪ circle-affiliated)
                                     #   into this machine's registry
r4 tui install && r4 console         # the console
r4 project create mylab              # local project record
r4 project register mylab            # durable UMRS project
r4 project switch mylab              # do not inherit a token's old project
r4 project import ./papers           # ingest → understand → embed → verify
r4 knowledge ls                      # inspect the imported material
r4 chat "Summarise our standard defect-analysis protocol"
```

詳細な手順: [クイックスタート](../QUICKSTART.md)、[ユーザーガイド](user-guide.md)、
[ナレッジ管理](../user-manual/27-knowledge-management.md)、
[自律研究](../user-manual/26-autonomous-research.md)。

## 次に読むもの

- 設計の全体像: [R4-UMRS-DESIGN.md](../R4-UMRS-DESIGN.md)
- 現在動作するもの: [R4-UMRS-PLATFORM-OVERVIEW.md](../R4-UMRS-PLATFORM-OVERVIEW.md)
- デプロイメントの運用: [デプロイメント概要](../user-manual/16-deployment.md)、[スタンドアロンスタック](../../deploy/standalone/README.md)
- 開発への参加: [CONSTITUTION.md](../../CONSTITUTION.md)、[CONTRIBUTING.md](../../CONTRIBUTING.md)
