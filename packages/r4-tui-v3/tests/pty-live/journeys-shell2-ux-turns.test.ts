/**
 * shell2 in a real PTY against the fixture bridge: turn control and modes
 * (UX review 2026-12-30, findings tui-next persona-07, rubric-22,
 * rubric-23, persona-05, persona-15; decisions D3, D4, D5, D8).
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-ux-turns.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const ESC = "\x1b";
const SHIFT_TAB = "\x1b[Z";
const CTRL_C = "\x03";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

d("shell2 turn control at 80x24 (fixture bridge)", () => {
  it(
    "Esc Esc with a message queued: it is not sent, it is back in the composer (rubric-22)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx slow what is a protein");
        await expectScreen(tui, "slow-part-1");
        tui.send("queued while streaming");
        await expectScreen(tui, "› queued while streaming");
        tui.send(KEYS.enter);
        await expectScreen(tui, "(queued · ↑ to edit)");
        tui.send(ESC);
        await pause(200);
        tui.send(ESC);
        const stopped = await expectScreen(tui, "stopped · your queued message is back in the composer");
        expect(stopped).toContain("■ stopped");
        expect(stopped).toContain("› queued while streaming");
        expect(stopped).not.toContain("(queued");
        expect(stopped).not.toContain("FIXTURE-REPLY");
        expect(stopped).not.toContain("stopping the turn");
        // Still unsent a moment later; Enter sends it.
        await pause(1_500);
        expect(tui.screen.dump()).not.toContain("FIXTURE-REPLY");
        tui.send(KEYS.enter);
        await expectScreen(tui, "FIXTURE-REPLY");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "stop keys just after the answer ended do nothing: no rewind card, no quit (persona-07)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "what is a protein");
        await expectScreen(tui, "└ ✓");
        tui.send(ESC);
        await pause(250);
        tui.send(ESC);
        const late = await expectScreen(tui, "the turn had already ended");
        expect(late).not.toContain("Rewind to which prompt?");
        // Ctrl+C the same, after a turn of its own (the moment is 1.5 s).
        await pause(1_600);
        await send(tui, "and a lipid");
        await expectScreen(tui, "FIXTURE-REPLY (prior turns: 1)");
        await pause(300);
        tui.send(CTRL_C);
        await pause(100);
        tui.send(CTRL_C);
        await pause(400);
        const after = tui.screen.dump();
        expect(after).not.toContain("press Ctrl+C again to quit");
        expect(after).toContain("Message R4…");
        // The console is still there, and the deliberate chord still works.
        await pause(1_600);
        tui.send(ESC);
        await pause(150);
        tui.send(ESC);
        await expectScreen(tui, "Rewind to which prompt?");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2 modes at 80x24 (fixture bridge)", () => {
  it(
    "Shift+Tab and /mode say the same line; autopilot stays marked (rubric-23)",
    async () => {
      const tui = await spawn();
      try {
        // The bridge is up (a switch before that is refused by name).
        await expectScreen(tui, "fixture-model via local");
        await expectScreen(tui, "Message R4…");
        const line = "mode → plan · read-only tools · the first reply is a plan to accept or";
        tui.send(SHIFT_TAB);
        await expectScreen(tui, line);
        tui.send(SHIFT_TAB);
        await expectScreen(tui, "autopilot: tools run without asking");
        tui.send("x");
        // The warning goes with the key; the footer keeps the mark.
        await expectScreen(tui, "› x");
        await pause(300);
        const marked = tui.screen.dump();
        expect(marked).not.toContain("autopilot: tools run without asking");
        // At 80 columns the short mark, apart from `ctx 0%`, and the help key stays.
        expect(marked).toMatch(/· autopilot · ctx 0% {2,}no asking · .*\? help/u);
        tui.send(KEYS.backspace);
        tui.send(SHIFT_TAB);
        const chat = await expectScreen(tui, "mode → chat · tools that change something ask first");
        expect(chat).not.toContain("tools run without asking");
        expect(chat).not.toContain("no asking");
        await pause(2_200);
        await send(tui, "/mode plan");
        await expectScreen(tui, line);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a plan asked for in chat mode says where it can be accepted (persona-05)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "fx plan my analysis");
        await expectScreen(tui, "PLAN-PROPOSED");
        await expectScreen(tui, "a plan you can accept or revise needs plan mode: shift+tab to plan");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "the tour's first command shows a result and the tour says where it comes back (persona-15)",
    async () => {
      const tui = await spawn();
      try {
        await send(tui, "/tour");
        await expectScreen(tui, "tour · step 1 of");
        tui.send("n");
        await expectScreen(tui, "tour · step 2 of");
        tui.send(KEYS.enter);
        await expectScreen(tui, 'tour: "/mode" is in the composer · enter runs it · /tour comes back at step 3');
        tui.send(KEYS.enter);
        const page = await expectScreen(tui, "/tour continues the tour (step 3 of");
        expect(page).toContain("mode: chat");
        expect(page).toContain("› chat       tools that change something ask first");
        expect(page).toContain("shift+tab changes mode, or /mode <name>");
        tui.send(ESC);
        await send(tui, "/tour");
        await expectScreen(tui, "tour · step 3 of");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
