<!-- r4-source-sha256: a9fe2e2fc2fec62234c6038df425dc0f67d0e140a129a22fbff3ab90cba0d7dd -->

# ドキュメントマップ — R4 + UMRS

**ステータス:** LIVE — 2026-10-18 作成（プラットフォーム強化計画 H-11.2）。
このファイルは、リポジトリの**唯一の読書順序**を保持します。エントリーファイル
（[AGENTS.md](../AGENTS.md)、[CLAUDE.md](../CLAUDE.md)、
[GEMINI.md](../GEMINI.md)、[.github/copilot-instructions.md](../.github/copilot-instructions.md)、
[README.md](../README.md)、[CONTRIBUTING.md](../CONTRIBUTING.md)、
[docs/index.md](index.md)、[CANONICAL_MAP.md](CANONICAL_MAP.md)、
living-documentation ポリシー、[development/README.md](development/README.md)）
は、独自の順序を保持せず、ここを指します。順序を変更する場合はここだけを変更し、
他では変更しません。憲法改正
（[ADR-094](adr/094-constitution-amendment-numbered-principles.md)、Proposed）
が承認されるまで残る複写は、CONSTITUTION §4.3（文書一覧）、§9.2（wave 契約）、
§9.4（正準情報の所在）です。これらがこのファイルと異なる場合は、以下 §2 の規則が
適用されます。

## 1. 読書順序

| # | 読むもの | 理由 |
|---|---|---|
| 1 | エージェント: [AGENTS.md](../AGENTS.md)。人間: [onboarding/developer.md](onboarding/developer.md)、次に [CONTRIBUTING.md](../CONTRIBUTING.md) | 遵守が不可欠な規則、セットアップ、ワークフロー |
| 2 | [CONSTITUTION.md](../CONSTITUTION.md) | 譲歩できない不変条件、禁止パターン、バリデーター |
| 3 | [R4-UMRS-DESIGN.md](R4-UMRS-DESIGN.md) | 目標。これへの変更は ADR で行う |
| 4 | [R4-UMRS-GAP-ANALYSIS-2026-09-22.md](R4-UMRS-GAP-ANALYSIS-2026-09-22.md) | 設計とコードの対比を、ファイルパス付きで行（`D-nn`）ごとに示す |
| 5 | [R4-UMRS-PLATFORM-OVERVIEW.md](R4-UMRS-PLATFORM-OVERVIEW.md) | 日付のある実装スナップショット（2026-09-22）。コードレイアウト、永続プレーン、テストのベースラインを把握するのに有用ですが、現在の本番インベントリーの権威ある情報源ではありません。現在の状態は、実際のコード／バリデーター、日付の最も新しい ADR ロールアウト、プライベート運用プロファイルとデプロイレシートに従います |
| 6 | [../STATE.md](../STATE.md) + [../ROADMAP.md](../ROADMAP.md) | リリーストラックとエスカレーション。ギャップを解消する順序（ROADMAP の「Next up」は 2026-09-24 時点。現在の優先順位はステップ 8） |
| 7 | [adr/README.md](adr/README.md) | 決定事項。ADR 内の日付付きロールアウトブロックが現在の正準情報 |
| 8 | [development/README.md](development/README.md) | 現行かつ有効な計画。**現在の優先順位（2026-10-18）:** ACTIVE の[プラットフォーム強化計画](development/platform-hardening-onboarding-plan-2026-10-17.md)（メンテナー指示 2026-10-17）と[リポジトリクリーンアップ計画](development/repo-cleanup-plan-2026-10-16.md)。その後、自分の wave の対象となっている計画 |
| 9 | 領域別文書 | トピック → 文書: [CANONICAL_MAP.md](CANONICAL_MAP.md)。役割とディレクトリ別: [index.md](index.md)。コードマップ: [../ARCHITECTURE.md](../ARCHITECTURE.md) |

初めての方へ。人間は [onboarding/developer.md](onboarding/developer.md) から、
AI エージェントは [AGENTS.md](../AGENTS.md) と [onboarding/agent.md](onboarding/agent.md) から始めてください。

## 2. 各種の正準情報が存在する場所

| 正準情報 | 唯一の所在 |
|---|---|
| 強制されている内容 | コード、`tools/` のバリデーター、`scripts/ci-lint-local.sh` の出力 |
| 原則、不変条件、禁止パターン | [CONSTITUTION.md](../CONSTITUTION.md) |
| エージェントの入口、遵守が不可欠な規則 | [AGENTS.md](../AGENTS.md) |
| wave 契約 | 拘束力のある本文: ADR-094 が承認されるまでは CONSTITUTION §9.2。Report 行を含む短縮形: [AGENTS.md](../AGENTS.md) |
| セットアップ、ゲート、スイートのコマンド | [onboarding/developer.md](onboarding/developer.md) |
| 人間のワークフロー（ブランチ、所有権確認、文書、PR、リリース） | [CONTRIBUTING.md](../CONTRIBUTING.md) |
| 目標設計 | [R4-UMRS-DESIGN.md](R4-UMRS-DESIGN.md) |
| 設計との距離（行のステータス） | [R4-UMRS-GAP-ANALYSIS-2026-09-22.md](R4-UMRS-GAP-ANALYSIS-2026-09-22.md) |
| 現在の実装とデプロイ済みサイトの状態 | 実際のコードとバリデーターの出力、日付の最も新しい ADR ロールアウトブロック、プライベート運用プロファイルとデプロイレシート |
| 日付のある実装スナップショット（2026-09-22） | [R4-UMRS-PLATFORM-OVERVIEW.md](R4-UMRS-PLATFORM-OVERVIEW.md) — 後から追加された日付付き注記を含むコードレイアウト、永続プレーン、テストのベースライン。現在の本番インベントリーの権威ある情報源ではありません |
| 作業の順序 | [../ROADMAP.md](../ROADMAP.md) |
| リリーストラック、エスカレーション、自動化モード | [../STATE.md](../STATE.md) |
| 決定事項とそのロールアウト | [adr/](adr/README.md) |
| 運用設定、コードピン、デプロイ、ホスト情報 | プライベート `mnagaso/r4-ops`：`versions.yaml`、`sites/`、`fronts/`、`ansible/`、`runbooks/`、`ops/`、`STATE.md`（ADR-107）。O-3 では実サイトのプロファイル、ロースター、インベントリー、ベースライン、ライブ運用ワークフローをコードから除去し、汎用ロール／テンプレートと閉じたフィクスチャだけを残す。O-2（`r4-ops` からのデプロイ）はまだ実行されていない（2026-12-05 訂正：この欄は ledger 464 で完了したと書いていたが、464 は従来の converge を使っていた）。この O-3 lane では本番操作を行わず、ソースのマージを本番反映の証跡とはみなさない |
| 計画とその進捗表 | [development/](development/README.md) |
| 各 wave で行ったこと（追記専用） | [development/wave-ledger.md](development/wave-ledger.md) |
| 文書の鮮度に関する規則 | [living-documentation.instructions.md](../.github/instructions/living-documentation.instructions.md) |
| デプロイ規則（Ansible のみ） | [deployment-operations.instructions.md](../.github/instructions/deployment-operations.instructions.md) |
| パスごとの領域規則 | [.github/instructions/](../.github/instructions/) |
| R4 プロダクトエージェントに読み込まれるブリーフィング | [../R4.md](../R4.md)（AGENTS.md および CLAUDE.md とともに、`r4/src/r4/briefing.py`） |

**2つの情報源が状態について一致しない場合**（何が存在し、何が稼働しているか）:
コードとバリデーターの出力が優先されます。次に日付が最も新しい ADR のロールアウトブロックが
優先され、デプロイに関する主張はプライベート運用プロファイルとデプロイレシートで
判断します。次にギャップ分析の行、日付のある概要、最後に計画の順です。

**2つの情報源が規則について一致しない場合:** CONSTITUTION.md が拘束力を持ちます。
AGENTS.md、`.github/instructions/`、R4.md は、その短縮形またはパス限定の形であり、
CONSTITUTION.md に劣後します。例外が1つあります。憲法に記載された事実を後の
Accepted ADR が変更した場合（日付付きの正誤記録が該当箇所を特定します）、ADR が優先されます。

いずれの場合も、不一致は欠陥です。同じコミットで、日付付きの注記とともに劣後する側を
修正してください（living-documentation ポリシー §1）。

## 3. ステータス語彙

| 適用対象 | 値 | 定義場所 |
|---|---|---|
| 計画と参考文書 | LIVE · ACTIVE · DONE / STALE / SUPERSEDED（日付付きバナーを付けて `development/archive/` へ移動） | [living-documentation §2](../.github/instructions/living-documentation.instructions.md) |
| ADR | Draft · Proposed · Accepted · Superseded · Deprecated | [adr/README.md, "Status Values"](adr/README.md) |
| ギャップ行 | Implemented · Partial · Absent · Contradicts | [ギャップ分析、「凡例」](R4-UMRS-GAP-ANALYSIS-2026-09-22.md) |
| 計画の進捗行 | not started · in progress · done（コミットと日付を記載） | 各計画の進捗表 |

## 4. 現在の情報として引用してはいけないもの

- `docs/development/archive/` と `docs/history/`: 廃止済み。来歴を示すために保管されています。
- `docs/loop-engineering/`: cron-loop モデルは 2026-09-14 に廃止されました（バナーにも明記）。
- 設計リセット（2026-09-22）より前の日付のもので、コードとの照合を行っていないもの:
  以前の「Gateway-centred HPC inference platform」という構想を記述しており、
  その日付時点でのみ正確です。
- [STEADY_STATE_ENGINEERING_POLICY.md](architecture/governance/STEADY_STATE_ENGINEERING_POLICY.md)
  （2026-05、リセット前）: CONSTITUTION からまだリンクされていますが、その廃止は
  憲法改正待ちです（計画 H-11.3）。
- チャットの記録とエージェントメモリー（ベンダーを問わない）: 決定事項と学習した失敗パターンは、
  コミット済みファイルとして残らなければ、存在しなかったものとみなされます。

## 5. オンボーディング

| ガイド | 対象 |
|---|---|
| [onboarding/developer.md](onboarding/developer.md) | 人間の開発者の 1 日目: セットアップ、最初のグリーンゲート、最初の PR |
| [onboarding/agent.md](onboarding/agent.md) | ここで AI エージェントが作業する方法: 読書順序、worktree、wave 契約、検証方法、引き継ぎ |

## 変更履歴

- 2026-10-18: 作成（計画 H-11 ステップ 1、2、5）。CLAUDE.md、copilot 指示、
  以前のローカル AGENTS.md、living-documentation §3 および §4、
  development/README.md の「Maintenance rule」項目 2〜4、README の「Start here」、
  CANONICAL_MAP、docs/index.md にあった読書順序を置き換えます。
  CONSTITUTION §4.3、§9.2、§9.4 は ADR-094 が承認されるまで残ります（計画
  H-11.3）。（STATE.md のヘッダーが保持するのはモードと目的であり、読書順序ではありません。）
  同日のレビュー後: §2 に規則の優先順位を追加し、人間の開始地点を
  onboarding/developer.md に設定し、§1 ステップ 8 に現在の優先順位を明記しました。
