/**
 * shell2's one frame, in a real PTY against the fixture bridge (UX review
 * 2026-12-30, slice "help, footers and overlays"):
 *
 * - persona-20, rubric-27: F1 opens Help on Sessions, and its footer names
 *   the key; the Tasks drawer has the filter row every list has.
 * - rubric-20: Help starts with the keys of the place the user came from,
 *   the card's keys are on it with no card up, and what changed from the
 *   previous console is its last section.
 * - persona-23: a letter typed on `/status` gets a line that names the keys.
 * - rubric-07, rubric-08: under the palette the footer names Esc alone and
 *   the composer does not invite; the palette lists neither itself nor
 *   `Open Compute (/infra)`.
 * - rubric-25: the standing grant of an approval names what the tool does.
 *
 * Fixture mode only (no backend, no `r4`, a scratch HOME):
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-ux-frame.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 90_000;
const CTRL_K = "\x0b";
const CTRL_P = "\x10";
const CTRL_T = "\x14";
const F1 = "\x1bOP";

const d = RUN ? describe : describe.skip;

function spawn(cols: number, rows: number): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", R4_PTY_FIXTURE_PAGES: "1" } });
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function idle(tui: TuiProcess): Promise<void> {
  await expectScreen(tui, "fixture-model via local");
  await expectScreen(tui, "Message R4…");
}

/** Poll until `check` holds on the frame; the last frame either way. */
async function until(tui: TuiProcess, check: (frame: string) => boolean, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (!check(frame) && Date.now() <= deadline) {
    await tui.pump(100);
    frame = tui.screen.dump();
  }
  return frame;
}

const footerOf = (frame: string): string => frame.split("\n").at(-1) ?? "";

d("shell2: help opens with the same key everywhere (fixture bridge)", () => {
  it(
    "80x24: F1 on Sessions opens Help with the Sessions keys first; Esc gives the inbox back",
    async () => {
      const tui = await spawn(80, 24);
      try {
        await idle(tui);
        tui.send(CTRL_K);
        const inbox = await expectScreen(tui, "› Sessions");
        expect(footerOf(await until(tui, (frame) => footerOf(frame).includes("f1 help")))).toMatch(/esc close · f1 help\s*$/u);
        expect(inbox).toContain("type to filter");
        tui.send(F1);
        const help = await expectScreen(tui, "› Help");
        const rows = help.split("\n");
        expect(rows[2]?.trim()).toBe("SESSIONS");
        expect(help).toContain("switch to the session");
        expect(footerOf(help)).toMatch(/↑↓ scroll · esc close\s*$/u);
        // The card's keys are on the page with no card up.
        tui.send("approval card");
        const card = await expectScreen(tui, "A QUESTION OR APPROVAL CARD");
        expect(card).toContain("answer with that option");
        tui.send(KEYS.esc);
        await until(tui, (frame) => frame.includes("type to filter"));
        // What changed from the previous console is apart, and last.
        tui.send(KEYS.end);
        const end = await expectScreen(tui, "CHANGES FROM THE PREVIOUS CONSOLE");
        expect(end).toContain("the activity tabs are gone");
        tui.send(KEYS.esc);
        const back = await until(tui, (frame) => (frame.split("\n")[0] ?? "").includes("Sessions"));
        expect(back.split("\n")[0]).toContain("› Sessions");
        expect(footerOf(back)).toMatch(/f1 help\s*$/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "120x40: Help from the chat is in a researcher's words; the Tasks drawer has a filter row; a letter on /status is answered",
    async () => {
      const tui = await spawn(120, 40);
      try {
        await idle(tui);
        tui.send("?");
        const help = await expectScreen(tui, "› Help");
        expect(help.split("\n")[2]?.trim()).toBe("THE COMPOSER");
        expect(help).toContain("go to the last item in the conversation");
        expect(help).toContain("the graph of your newest run");
        for (const word of ["Thread object", "no longer", "DAG", "WHERE THINGS MOVED"]) expect(help).not.toContain(word);
        tui.send(KEYS.esc);
        await until(tui, (frame) => frame.includes("Message R4…"));

        tui.send(CTRL_T);
        const drawer = await expectScreen(tui, "│ › type to filter");
        expect(drawer).toMatch(/│ Tasks(?: · [a-z ]+)?\s*\n/u);
        expect(drawer).not.toMatch(/│ Tasks.*type to filter/u);
        expect(footerOf(drawer)).toMatch(/esc close · f1 help\s*$/u);
        tui.send(KEYS.esc);
        await until(tui, (frame) => !frame.includes("│ Tasks"));

        tui.send("/status");
        await expectScreen(tui, "› /status");
        tui.send(KEYS.enter);
        await expectScreen(tui, "session mode");
        const before = await expectScreen(tui, "read-only");
        expect(before).toMatch(/runs on\s+\S/u);
        expect(before).not.toMatch(/^\W*venue\s/mu);
        tui.send("j");
        const said = await expectScreen(tui, "this page scrolls with ↑↓ PgUp PgDn · esc closes");
        expect(said).toContain("read-only");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2: one legend under an overlay; the researcher's words (fixture bridge)", () => {
  it(
    "80x24: under the palette the footer names Esc alone; the palette lists actions under the names used elsewhere",
    async () => {
      const tui = await spawn(80, 24);
      try {
        await idle(tui);
        tui.send(CTRL_P);
        const open = await expectScreen(tui, "Type a command");
        const palette = await until(tui, (frame) => frame.includes("Open Compute"));
        expect(palette).toContain("Open Compute (/compute)");
        expect(palette).not.toContain("/infra");
        expect(palette).not.toContain("Open command palette");
        expect(palette).not.toContain("Open slash command");
        expect(palette).not.toMatch(/\)\s+ui\s*$/mu);
        const shown = await until(tui, (frame) => footerOf(frame).includes("esc close"));
        expect(footerOf(shown)).toMatch(/esc close\s*$/u);
        expect(footerOf(shown)).not.toContain("help");
        expect(footerOf(shown)).not.toContain("sessions");
        expect(shown).not.toContain("Message R4…");
        expect(open).toContain("Type a command");
        tui.send(KEYS.esc);
        const closed = await until(tui, (frame) => frame.includes("Message R4…"));
        expect(footerOf(closed)).toMatch(/\? help\s*$/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "120x40: the standing grant names what the tool does, and the usage of /job is not cut",
    async () => {
      const tui = await spawn(120, 40);
      try {
        await idle(tui);
        tui.send("/job ");
        const hint = await expectScreen(tui, "list|describe|cancel|retry run on the companion");
        expect(hint).not.toMatch(/history; l…/u);
        for (let erased = 0; erased < 5; erased += 1) tui.send(KEYS.backspace);
        await until(tui, (frame) => frame.includes("Message R4…"));
        tui.send("fx approve");
        await expectScreen(tui, "› fx approve");
        tui.send(KEYS.enter);
        const card = await expectScreen(tui, "Yes, once", 20_000);
        const whole = await until(tui, (frame) => frame.includes("do not ask again"));
        expect(whole).toContain("2 Yes, and do not ask again for shell commands this session");
        expect(whole).not.toContain("shell_exec this session");
        expect(card).toContain("Yes, once");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
