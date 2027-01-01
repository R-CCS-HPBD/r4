/**
 * pty-live journeys for the classic console's key hints, help, short
 * terminal and accessibility switches (UX review 2026-12-30, decisions D7,
 * D8; findings tui-classic-rubric-09, -10, -24, -28, -26). The real dev TUI
 * in a real PTY with the fixture bridge.
 *
 * What the review saw on the base, each pinned below:
 *  - at 80x24 the hint row ended "Esc Esc rewind ·": "F12 help" was cut off;
 *  - during a reply the hint row said "Esc Esc rewind" above a message box
 *    that said "press Esc Esc to stop";
 *  - help was one list, cut at the right edge, the same on every screen,
 *    and typing "/job" in it changed nothing;
 *  - of 24 rows, 5 showed the reply; "Thought:" stayed after the turn;
 *  - R4_TUI_REDUCED_MOTION=1 and R4_TUI_ASCII=1 changed nothing.
 *
 * R4_PTY_LIVE=1 bun test tests/pty-live/journeys-ux-classic-help.test.ts
 */

import { describe, it, expect } from "bun:test";
import { spawnTui, KEYS, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
const F12 = "\x1b[24~";

async function boot(cols: number, rows: number, extraEnv: Record<string, string> = {}): Promise<TuiProcess> {
  const tui = await spawnTui({ fixture: true, cols, rows, extraEnv });
  const first = await tui.waitFor("esc to skip", 20_000);
  if (first.includes("esc to skip")) tui.send(KEYS.esc);
  await tui.waitFor("F12 help", 20_000);
  await tui.waitFor("fixture-model", 20_000);
  return tui;
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

async function expectGone(tui: TuiProcess, text: string, timeoutMs = 8_000): Promise<string> {
  const until = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (frame.includes(text) && Date.now() < until) {
    await tui.pump(120);
    frame = tui.screen.dump();
  }
  if (frame.includes(text)) throw new Error(`"${text}" stayed on screen; last frame:\n${frame}`);
  return frame;
}

async function say(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, text, 5_000);
  await tui.pump(200);
  tui.send(KEYS.enter);
}

function rowWith(frame: string, text: string): string {
  return frame.split("\n").find((row) => row.includes(text)) ?? "";
}

async function journey(
  size: [number, number],
  name: string,
  steps: (tui: TuiProcess) => Promise<void>,
  extraEnv: Record<string, string> = {},
): Promise<void> {
  const tui = await boot(size[0], size[1], extraEnv);
  try {
    await steps(tui);
  } finally {
    await tui.snap(`ux-classic-help-${name}-${size[0]}x${size[1]}`);
    await tui.kill();
  }
}

suite("pty journeys: the classic console's hints, help and short terminal", () => {
  for (const size of [[80, 24], [60, 20]] as Array<[number, number]>) {
    it(
      `${size[0]}x${size[1]}: the hint row names help whole, and follows the reply`,
      () =>
        journey(size, "hints", async (tui) => {
          const idle = rowWith(tui.screen.dump(), "F12 help");
          expect(idle).toContain("F12 help");
          expect(idle.trimEnd().endsWith("·")).toBe(false);
          await say(tui, "fx slow");
          const running = await expectScreen(tui, "Esc Esc stop");
          expect(rowWith(running, "F12 help")).not.toContain("rewind");
          expect(running).not.toContain("press Esc Esc to stop");
          await expectScreen(tui, "SLOW-TURN-DONE", 30_000);
          const after = await expectGone(tui, "Esc Esc stop");
          expect(rowWith(after, "F12 help")).toContain("F12 help");
        }),
      JOURNEY_MS,
    );
  }

  it(
    "80x24 after a thinking turn: the rows are the conversation's",
    () =>
      journey([80, 24], "short", async (tui) => {
        await say(tui, "fx think");
        const done = await expectScreen(tui, "THOUGHT-TURN-DONE", 30_000);
        await tui.pump(1_500);
        const frame = tui.screen.dump();
        const rows = frame.split("\n");
        expect(done).not.toContain("Chat with R4");
        expect(frame).not.toContain("Thought:");
        expect(frame).not.toContain("first words after");
        // Tab strip, 20 rows of conversation, hint row, message box, status bar.
        expect(rows.findIndex((row) => row.includes("F12 help"))).toBe(21);
        expect(rows[22]).toContain("Message R4…");
      }),
    JOURNEY_MS,
  );

  for (const size of [[80, 24], [120, 40]] as Array<[number, number]>) {
    it(
      `${size[0]}x${size[1]}: help opens on this screen, whole, and typing searches it`,
      () =>
        journey(size, "help", async (tui) => {
          tui.send(F12);
          const open = await expectScreen(tui, "On this screen");
          expect(open).toContain("The message box is empty");
          expect(open).not.toContain("Main chords");
          tui.send("/job");
          const found = await expectScreen(tui, "Search: /job");
          await tui.pump(400);
          const shown = tui.screen.dump();
          expect(shown).toContain("/job ");
          expect(shown).not.toContain("On this screen");
          expect(found).not.toContain("›/job");
          // Esc clears the search, the next Esc closes help.
          tui.send(KEYS.esc);
          await expectScreen(tui, "On this screen");
          await tui.pump(400);
          tui.send(KEYS.esc);
          const closed = await expectGone(tui, "On this screen");
          // Nothing typed in help reached the message box.
          expect(closed).toContain("Message R4…");
        }),
      JOURNEY_MS,
    );
  }

  // Review of slice 6: "y" typed into help's search allowed the call behind
  // it, and "a" then Enter allowed the tool for the rest of the session.
  for (const size of [[80, 24], [80, 12]] as Array<[number, number]>) {
    it(
      `${size[0]}x${size[1]}: text typed into help over an approval card answers nothing`,
      () =>
        journey(size, "help-over-card", async (tui) => {
          await say(tui, "fx approve");
          await expectScreen(tui, "Tool approval required");
          // The way to help is on screen under the card, tight or not.
          await expectScreen(tui, "F12 help · answer the card above");
          await tui.pump(900); // past the card's guard: a key would answer now
          tui.send(F12);
          await expectScreen(tui, "On this screen");
          for (const key of ["s", "y", "n", "a"]) {
            tui.send(key);
            await tui.pump(150);
          }
          tui.send(KEYS.enter);
          const searching = await expectScreen(tui, "Search: syna");
          expect(searching).not.toContain("approved");
          tui.send(KEYS.esc);
          await expectScreen(tui, "Search: type a word");
          tui.send(KEYS.esc);
          const closed = await expectGone(tui, "Search: type a word");
          expect(closed).toContain("Tool approval required");
          expect(closed).toContain("awaiting approval");
          expect(closed).not.toContain("approved");
          expect(closed).not.toContain("rejected");
          // The card answers again once help is closed.
          tui.send("y");
          await expectScreen(tui, "approved once");
        }),
      JOURNEY_MS,
    );
  }

  it(
    "help opened while a reply runs says how to stop it",
    () =>
      journey([120, 40], "help-streaming", async (tui) => {
        await say(tui, "fx slow");
        await expectScreen(tui, "Esc Esc stop");
        tui.send(F12);
        const open = await expectScreen(tui, "R4 is replying");
        expect(open).toMatch(/Esc Esc\s+stop the reply/);
        tui.send(KEYS.esc);
        await expectGone(tui, "On this screen");
        await expectScreen(tui, "SLOW-TURN-DONE", 30_000);
      }),
    JOURNEY_MS,
  );

  it(
    "R4_TUI_REDUCED_MOTION=1: the work mark does not move",
    () =>
      journey(
        [120, 40],
        "reduced-motion",
        async (tui) => {
          await say(tui, "fx slow");
          await expectScreen(tui, "Esc Esc stop");
          const marks: string[] = [];
          for (let i = 0; i < 3; i++) {
            await tui.pump(400);
            const last = tui.screen.dump().split("\n").filter((row) => row.trim()).at(-1) ?? "";
            marks.push(last.trim().slice(0, 1));
          }
          expect(marks).toEqual(["●", "●", "●"]);
          await expectScreen(tui, "SLOW-TURN-DONE", 30_000);
        },
        { R4_TUI_REDUCED_MOTION: "1" },
      ),
    JOURNEY_MS,
  );

  it(
    "R4_TUI_ASCII=1: ASCII bars, prompt and mark, and the console says what is not",
    () =>
      journey(
        [120, 40],
        "ascii",
        async (tui) => {
          const frame = await expectScreen(tui, "ASCII mode:");
          expect(frame).toContain("--shell next --ascii");
          expect(frame).not.toContain("┃");
          expect(frame).toMatch(/\| >Message R4/);
          await say(tui, "fx slow");
          await expectScreen(tui, "Esc Esc stop");
          const last = tui.screen.dump().split("\n").filter((row) => row.trim()).at(-1) ?? "";
          expect(last.trim().slice(0, 1)).toMatch(/[|/\\-]/);
          await expectScreen(tui, "SLOW-TURN-DONE", 30_000);
        },
        { R4_TUI_ASCII: "1" },
      ),
    JOURNEY_MS,
  );
});
