/**
 * shell2 in a real PTY against the fixture bridge: what a card shows, what
 * Esc means under it, and what the Thread keeps (UX review 2026-12-30,
 * findings tui-next rubric-03, rubric-21, persona-06, rubric-15; decisions
 * D1, D7, D8).
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-ux-thread.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const PGDN = "\x1b[6~";
const ESC = "\x1b";

async function spawn(cols = 80, rows = 24): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC" } });
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function send(tui: TuiProcess, text: string): Promise<void> {
  await expectScreen(tui, "Message R4…");
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

const d = RUN ? describe : describe.skip;

d("shell2 card evidence at 80x24 (fixture bridge)", () => {
  it(
    "the diff card shows the changed lines and the fence reason with the answers (rubric-03)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx approval diff");
        const card = await expectScreen(tui, "fenced: protected path: per-call policy approval required");
        expect(card).toContain('-let gate = "old";');
        expect(card).toContain("DIFF-TAIL-91c2");
        expect(card).toContain("▸ 1 Yes, once");
        expect(card).toContain("2 No");
        expect(card).not.toContain("more lines ↓");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a command of 18 lines shows 11, and one PgDn shows the rest (rubric-03)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx approve long");
        const card = await expectScreen(tui, "7 more lines ↓");
        expect(card).toContain("echo long-cmd-line-11");
        expect(card).toContain("▸ 1 Yes, once");
        tui.send(PGDN);
        const paged = await expectScreen(tui, "echo long-cmd-line-18");
        expect(paged).toContain("7 lines above ↑");
        expect(paged).toContain("▸ 1 Yes, once");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2: Esc under a card, and what the Thread keeps (fixture bridge)", () => {
  it(
    "the live line under a card names Ctrl+C; Esc Esc stops nothing; a refusal is a row (rubric-21, persona-06)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx approve");
        const card = await expectScreen(tui, "esc reject");
        expect(card).toContain("^C stop");
        expect(card).not.toContain("esc esc stop");
        tui.send(ESC);
        await expectScreen(tui, "reject? enter confirms");
        tui.send(ESC);
        const back = await expectScreen(tui, "▸ 1 Yes, once");
        expect(back).not.toContain("APPROVAL-TURN-END");
        tui.send("3");
        const after = await expectScreen(tui, "APPROVAL-TURN-END");
        expect(after).toContain("you refused: Run shell command: echo fixture-approval-probe");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "an approval is a row that reads differently from a refusal (persona-06)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx approve");
        await expectScreen(tui, "esc reject");
        tui.send("1");
        const after = await expectScreen(tui, "APPROVAL-TURN-END");
        expect(after).toContain("you approved once: Run shell command: echo fixture-approval-probe");
        expect(after).not.toContain("you refused");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a question's card says dismiss, not reject (rubric-21)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx ask");
        const card = await expectScreen(tui, "esc dismiss");
        expect(card).toContain("Which velocity model?");
        expect(card).not.toContain("esc reject");
        tui.send(ESC);
        await expectScreen(tui, "dismiss this question? enter confirms");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "`!ls /nonexistent` is a shell result, not the user's words (rubric-15)",
    async () => {
      const tui = await spawn();
      try {
        await expectScreen(tui, "Message R4…");
        // 2027-01-01: on the CI runner the keys were once sent before the
        // composer read them (the screen stayed on the welcome). The line
        // is on screen before Enter is sent.
        tui.send("!ls /nonexistent");
        await expectScreen(tui, "ls /nonexistent");
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "FIXTURE-REPLY");
        expect(frame).toContain("› !ls /nonexistent");
        expect(frame).toMatch(/shell result · exit [1-9]\d* · \d+(?:ms|\.\ds) · sent to R4/u);
        expect(frame).toContain("│ ls: ");
        expect(frame).not.toContain("I ran");
        expect(frame).not.toContain("tool history");
        expect(frame).not.toContain("--- stdout ---");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
