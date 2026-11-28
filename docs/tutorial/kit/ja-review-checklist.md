# Japanese review checklist — the tutorial's `ja/` pages and deck

Dated 2026-11-23 · for a native Japanese reviewer · findings to
`<CONTACT>` by `<REVIEW_BY>`.

The Japanese pages mirror the English ones. The English pages win where
the two differ in substance (`docs/tutorial/README.md`); your job is the
Japanese itself, plus spotting places where it no longer says what the
English says. You do not need to run anything.

## 1. Scope

| What | Path | Lines (2026-11-23) | Priority |
|---|---|---|---|
| Pre-work (sent to every attendee) | `docs/tutorial/ja/00-prework.md` | 178 | **1** |
| Pre-work e-mail | `docs/tutorial/kit/prework-email.ja.md` | — | **1** |
| Part 1 labs (attendees read it on the day) | `docs/tutorial/ja/01-part1-labs.md` | 726 | **1** |
| Part 2 labs | `docs/tutorial/ja/02-part2-labs.md` | 437 | 2 |
| Deck: slide text and speaker notes | `docs/tutorial/slides/tutorial-r4-umrs.ja.pptx` (55 slides) | — | 2 |
| Facilitator guide (staff only) | `docs/tutorial/ja/03-facilitator-guide.md` | 338 | 3 |
| Background reading | `docs/tutorial/ja/04-background-model-agent-harness.md` | 852 | 3 |

The English counterparts have the same file names under
`docs/tutorial/en/`. Line numbers in this checklist are for the commit you
were given; if they have moved, search for the quoted text.

**About the deck.** Review the built `.pptx` (slide body and the speaker
notes under each slide) and report by slide number. The source is the
second element of each `("English", "日本語")` pair in
`docs/tutorial/slides/slides_*.py`, and the `# comments` inside code
panels come from `docs/tutorial/slides/code_comments_ja.py`. The build
turns half-width `:` `(` `)` in Japanese text into full-width ones, so
judge the punctuation in the `.pptx`, not in the source.

## 2. What to check

1. **Terms.** One Japanese term per concept, across all files and the
   deck. Section 3 lists the terms the text uses now, with the places
   where it wavers. Tell us which form to keep; we apply it everywhere.
2. **Register.** Attendee pages (`00`, `01`, `02`, `04`, the e-mail) are in
   です・ます; the facilitator guide (`03`) is in plain form (である / 体言止め)
   for staff, like its terse English. Flag plain-form sentences inside the
   です・ます pages (for example `04-background-model-agent-harness.md:478`,
   `:644–646`, `:700`, `:716`, `:783`) where they read as a slip rather
   than a list item.
3. **Machine-like phrasing.** Literal word order from English, long noun
   chains with の…の…の, stacked parentheses (the text often explains a term
   in （…） inside another （…）), katakana where a plain Japanese word
   exists, and sentences a reader must parse twice. Suggest a rewrite; do
   not worry about keeping the English sentence boundaries.
4. **Code stays byte-identical.** Inside fenced blocks and `inline code`:
   commands, flags, paths, file names, model names, numbers and output
   lines must be exactly the English text. Only these may differ, and do so
   now on purpose: `#` comments in code blocks, the labels in the two
   illustrative blocks of `04-background-model-agent-harness.md` (`:261`,
   `:321`), the chat prompts the
   attendee types (Japanese prompts in `01-part1-labs.md:397`, `:460–462`), and
   the Japanese knowledge pack path `knowledge-pack/ja`
   (`01-part1-labs.md:405`, `:415`). A check on 2026-11-23 found every
   other block identical; report any change you notice.
5. **Numbers, dates, units match the English.** Station counts (25, 30),
   distances (268 km, 275 km, ~130 km), residuals (−1.12 s, 1.32 s,
   +0.04 s, 0.46 s), window and budget (32,768 / 25,395), timings, slide
   numbers, dates (2026-11-23 …), versions (`1.0.0` → `1.0.1`). The minus
   sign is `−` (U+2212) in prose where the English uses it.
6. **Meaning drift.** A sentence that says more, less or something else
   than the English. Especially: what is optional vs required, what to type
   vs what to expect, and the warnings ("never `!` for this", "answer
   **n**").
7. **Fixed names stay in English**: console keys (Ctrl+O, F9, Shift+Tab,
   Alt+W), mode names `chat` / `plan` / `autopilot`, the `/web` choices
   `off` / `allowlist` / `public`, the approval keys **y** / **a** / **n**,
   UI labels quoted in English ("Open pane: Settings"), status words
   PASS / WARN / FAIL. The ISC citation stays in English.

## 3. Terms used now

Drawn from the current `ja/` text. "Wavers" lists places where another form
appears for the same idea.

| English | Japanese in the text | Example | Wavers / question |
|---|---|---|---|
| pick (arrival-time reading) | 読み取り値 | `01-part1-labs.md:73` (defined with ピック once) | — |
| taint fence | 汚染フェンス | `01-part1-labs.md:187`, `04-…harness.md:488` | — |
| harness | ハーネス | `01-part1-labs.md:56`, `04-…harness.md:1` | — |
| travel time / travel-time curve | 走時 / 走時曲線 | `01-part1-labs.md:67` | — |
| residual | 残差 | `01-part1-labs.md:10` | — |
| station | 観測点 | `01-part1-labs.md:50` | — |
| first arrival | 初動 | `01-part1-labs.md:65` | — |
| origin time / hypocentre | 発震時刻 / 震源 | `01-part1-labs.md:196`, `02-part2-labs.md:434` | — |
| Moho | モホ面 | `01-part1-labs.md:202` | — |
| crossover (distance) | クロスオーバー | `01-part1-labs.md:220` | 交差距離 would be the textbook term; keep the katakana? |
| solver | ソルバ | `01-part1-labs.md:11` | ソルバ (no ー) everywhere; keep? |
| eikonal | アイコナール | `00-prework.md:146`, `01-part1-labs.md` (once) | — |
| synthetic (fallback event) | 合成データ | `00-prework.md:173`, `01-part1-labs.md:79` | — |
| approval card | 承認カード | `01-part1-labs.md:402` | 確認カード in `03-facilitator-guide.md:308` |
| allow rule | 許可のルール | `01-part1-labs.md:3`, `:39`; `04-…harness.md:26`, `:810` | 許可ルール in `03-facilitator-guide.md:114`, `:284` |
| always-ask tools | 毎回確認が必要なツール | `01-part1-labs.md:30` | 常に確認が必要 in `04-…harness.md:544`, `:833` |
| context window | コンテキストウィンドウ (short: ウィンドウ) | `01-part1-labs.md:144`, `04-…harness.md:102`, `:201` | コンテキスト長 in `00-prework.md:147` |
| context budget / working budget | コンテキスト予算 / 作業用の予算 | `01-part1-labs.md:145` / `00-prework.md:148`, `01-part1-labs.md:36` | The English also uses both ("working budget", "context budget"); one term in Japanese? |
| instruction file | 指示ファイル | `01-part1-labs.md:148` | — |
| tool schema | ツールのスキーマ | `01-part1-labs.md:63` | — |
| tool call | ツール呼び出し | `01-part1-labs.md:29` | — |
| tool trace / Activity tray | ツールトレース / アクティビティ・トレイ | `01-part1-labs.md:29` | — |
| terminal pane | ターミナルのペイン | `01-part1-labs.md:34`, `:346`, `:615` | ターミナルペイン in `02-part2-labs.md:167` |
| Work pane | Work ペイン | `02-part2-labs.md:227` | — |
| knowledge pack | ナレッジパック | `01-part1-labs.md:254` | — |
| embedding / chunk / re-ranking | 埋め込み / チャンク / 再ランキング | `01-part1-labs.md:427`, `:425`; `04-…harness.md:716` | — |
| skill | スキル | `01-part1-labs.md:26` | — |
| step / bundle / bucket | ステップ / バンドル / バケット | `02-part2-labs.md:10`, `03-facilitator-guide.md:78`, `02-part2-labs.md:63` | — |
| fan out / gather | ファンアウト / 集約 | `02-part2-labs.md:11`, `:13` | — |
| bump the version | バージョンを上げる | `02-part2-labs.md` (5 places) | — |
| model tier (16 GB tier, 7B tier) | 段（16 GB の段、7B の段） | `01-part1-labs.md:46` | Does 段 read naturally for a hardware/model class? |
| 7B prompt | 7B 向けの指示 | `01-part1-labs.md:126` | — |
| reference script | 参照用のスクリプト | `01-part1-labs.md:52` | — |
| answer key | 解答例 | `01-part1-labs.md:53` | 正解 also appears (`01`, `04`, 2 each) — is the difference intended? |
| dry run | ドライラン | `01-part1-labs.md:46` | 試し実行（ドライラン） in `02-part2-labs.md:165` (a different sense: a local test run) |
| fallback | 代替手段 | `01-part1-labs.md:55`, `:701`; `03-facilitator-guide.md:32`, `:49` | 代わりの方法 in `00-prework.md:156`, `02-part2-labs.md:251` |
| source (r4 platform source) | 接続先 | `00-prework.md:68` | — |
| workspace | ワークスペース（作業フォルダ） | `00-prework.md:109` | — |
| rehearsal / ledger / (image) pin | リハーサル / 台帳 / ピン | `03-facilitator-guide.md:29`, `:18`, `:25` | staff-only terms |

## 4. How to report

One row per finding, in a reply e-mail or a spreadsheet with these
columns. Short is fine; a suggested wording is the most useful part.

| Where | Now | Suggestion | Kind | Must fix? |
|---|---|---|---|---|
| `ja/01-part1-labs.md:126` (or "slide 33, notes") | quote the current Japanese | your wording | term / register / phrasing / mismatch with EN / typo | yes / nice to have |

For a term choice that applies everywhere, one row is enough: "allow rule
→ 許可ルール everywhere".

## 5. Passages most likely to need attention

The longest and densest blocks of the current text, where machine-like
phrasing and parentheses pile up. Start here if time is short.

1. `ja/01-part1-labs.md:23–42` — the console cheat sheet. Attendees use it
   all day; every cell should read at a glance.
2. `ja/01-part1-labs.md:46–63` — "on a small model": a long paragraph that
   explains why the 7B prompts exist; it sets the tone for Part 1.
3. `ja/00-prework.md:145–150` — what the self-check table shows, the
   context window and the budget in one sentence (and the コンテキスト長
   term of section 3).
4. `ja/02-part2-labs.md:39–79` — Concepts: step, `workflow.json`,
   versions, name, bucket, keys, fan-out; dense definitions with inline
   code.
5. `ja/04-background-model-agent-harness.md:343–355` — the agent-loop
   table: long cells mixing code names and explanation.
6. `ja/04-background-model-agent-harness.md:514–575` — permission modes and
   the approval ladder, the longest prose block of the background reading.
7. `ja/04-background-model-agent-harness.md:602–628` — keyword activation
   of skills.
8. `ja/03-facilitator-guide.md:63–144` — the "before the event" checklist
   (staff; plain form): very long items.
9. `ja/03-facilitator-guide.md:195–236` — expected answers: check every
   number against `en/03-facilitator-guide.md:197–239`.
10. `ja/03-facilitator-guide.md:276–313` — the console mapping and sharp
    edges tables, the densest text in the set (`:308` has the 確認カード
    variant).
