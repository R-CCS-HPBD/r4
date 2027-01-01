/**
 * shell2 in a real PTY against the fixture bridge: runs and jobs (UX
 * review 2026-12-30, findings tui-next rubric-05, persona-11, rubric-17,
 * persona-12, rubric-06, rubric-28; decisions D3 to D7).
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-ux-runs.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const ESC = "\x1b";
const CTRL_T = "\x14";
const CTRL_W = "\x17";
const PGUP = "\x1b[5~";
const PGDN = "\x1b[6~";
const F5 = "\x1b[15~";
const PAGES = { R4_PTY_FIXTURE_PAGES: "1" };
const RICH = { R4_PTY_FIXTURE_RICH: "1", R4_PTY_FIXTURE_SESSIONS: "3", R4_PTY_FIXTURE_PAGES: "1", R4_PTY_FIXTURE_WORK: "1", R4_PTY_FIXTURE_INVENTORY: "1" };

async function spawn(env: Record<string, string>, cols: number, rows: number): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env } });
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function run(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

const d = RUN ? describe : describe.skip;

d("shell2 runs and jobs (fixture bridge)", () => {
  it(
    "the run form at 80x24: Enter reviews and starts nothing, Esc keeps the values, the started run is a line in the Thread and its failed read is not a failed run",
    async () => {
      const tui = await spawn(PAGES, 80, 24);
      try {
        await expectScreen(tui, "Message R4");
        await run(tui, "/run fit-residuals");
        await expectScreen(tui, "type to edit · field 1 of 2");
        await expectScreen(tui, "tab next · enter review");
        tui.send("/data/long/path/picks.csv");
        tui.send(KEYS.tab);
        await expectScreen(tui, "type to replace the default · field 2 of 2");
        // persona-11: `1` then `2` was `12`.
        tui.send("2");
        const edited = await expectScreen(tui, "type to edit · field 2 of 2");
        expect(edited).toMatch(/order\s+2\s/u);
        expect(edited).not.toMatch(/order\s+12/u);
        // rubric-05: Enter shows what would start.
        tui.send(KEYS.enter);
        const review = await expectScreen(tui, "Start fit-residuals @1.2.0?");
        expect(review).toContain("/data/long/path/picks.csv");
        expect(review).toMatch(/project\s+not set: your configured project is used/u);
        expect(review).toContain("this starts a run of the workflow: it uses compute time");
        expect(review).toContain("enter start · esc back");
        expect(review).not.toContain("wf-fixture-01");
        // Esc: back at the fields. Esc again: the form closes, the values are kept.
        tui.send(ESC);
        await expectScreen(tui, "tab next · enter review");
        await tui.pump(1300);
        tui.send(ESC);
        await expectScreen(tui, "your values are kept for the next time it opens");
        await run(tui, "/run fit-residuals");
        const back = await expectScreen(tui, "your earlier values are back");
        expect(back).toContain("/data/long/path/picks.csv");
        expect(back).toMatch(/order\s+2\s/u);
        tui.send(KEYS.enter);
        await expectScreen(tui, "Start fit-residuals @1.2.0?");
        tui.send(KEYS.enter);
        // rubric-17: the fixture cannot read the run it started; the head says so of the read.
        const viewer = await expectScreen(tui, "could not load the run");
        expect(viewer).toMatch(/run · could not load/u);
        expect(viewer).not.toMatch(/run · failed/u);
        expect(viewer).not.toMatch(/wf-f\s*\n[^\n]*ixture-01/u);
        // Not in the header either: `Graph ✗ failed` read as a failed run.
        expect(viewer.split("\n")[0]).not.toContain("failed");
        tui.send(ESC);
        const thread = await expectScreen(tui, "Message R4");
        expect(thread).toContain("started fit-residuals · wf-fixture-01 · submitted");
        // The line stays when the toast is long gone.
        await tui.pump(4000);
        await expectScreen(tui, "started fit-residuals · wf-fixture-01 · submitted");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "Compute at 120x40: job rows are whole and tell apart, ^W gives the page the whole width and back, a session job opens (rubric-06, persona-12)",
    async () => {
      const tui = await spawn({ ...RICH, R4_PTY_FIXTURE_SESSION_JOB: "1" }, 120, 40);
      try {
        await expectScreen(tui, "Message R4");
        await run(tui, "/compute");
        const side = await expectScreen(tui, "fx-alpha-standalone-002");
        expect(side).toContain("fx-alpha-standalone-001");
        expect(side).not.toContain("fx-alpha-stan…");
        expect(side).toContain("^W wide");
        expect(side).toContain("Message R4");
        tui.send(CTRL_W);
        const wide = await expectScreen(tui, "^W side");
        expect(wide).toMatch(/fx-alpha-standalone-001\s+completed_fixture_step · compose\s+completed/u);
        expect(wide).not.toContain("Message R4");
        tui.send(CTRL_W);
        await expectScreen(tui, "^W wide");
        // persona-12: the session's job answered neither Enter nor `.`.
        tui.send("job-1");
        const row = await expectScreen(tui, "BACKGROUND JOBS (THIS SESSION) (1)");
        expect(row).toContain("train the picker");
        await expectScreen(tui, "enter open · . actions · esc clear");
        tui.send(KEYS.enter);
        const job = await expectScreen(tui, "job-1 · running");
        expect(job).toContain("▤ job job-1");
        tui.send(ESC);
        await expectScreen(tui, "enter open · . actions · esc clear");
        tui.send(".");
        await expectScreen(tui, "job job-1: the end of its output");
        tui.send(KEYS.down);
        tui.send(KEYS.enter);
        const log = await expectScreen(tui, "epoch 3 · loss 0.27");
        expect(log).toMatch(/job job-1\s+log · 3 lines/u);
        tui.send(ESC);
        await expectScreen(tui, "enter open · . actions · esc clear");
        // Stop asks once, the harmless answer first, and says what it ends.
        tui.send(".");
        await expectScreen(tui, "asks first");
        tui.send(KEYS.down);
        tui.send(KEYS.down);
        tui.send(KEYS.enter);
        const asked = await expectScreen(tui, "enter confirms");
        // The sentence wraps in the column: nothing of it is cut.
        expect(asked).toContain("job job-1: its process is");
        expect(asked).toMatch(/│\s+ended\s/u);
        expect(asked).not.toContain("its process is…");
        expect(asked).toContain("▌ no, leave it");
        tui.send(KEYS.down);
        tui.send(KEYS.enter);
        await expectScreen(tui, "job job-1 stopped");
        const after = await expectScreen(tui, "BACKGROUND JOBS (THIS SESSION) (1)");
        expect(after).toMatch(/job-1\s+stopped/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  // 2026-12-31 (review of slice 6): the page Enter opens had the durable
  // stop (`/job cancel`, refused by the backend) and no log.
  it(
    "the page of a session job at 120x40: what it is for, no failed traces read, its log, and a stop that stops it; Tab on a widened page keeps the page (persona-12, rubric-06)",
    async () => {
      const tui = await spawn({ ...PAGES, R4_PTY_FIXTURE_SESSION_JOB: "1" }, 120, 40);
      try {
        await expectScreen(tui, "Message R4");
        await run(tui, "/compute");
        await expectScreen(tui, "BACKGROUND JOBS (THIS SESSION) (1)");
        // rubric-06: Tab on the widened page closed it.
        tui.send(CTRL_W);
        await expectScreen(tui, "^W side");
        tui.send(KEYS.tab);
        const beside = await expectScreen(tui, "tab pane");
        expect(beside).toContain("› Compute");
        expect(beside).toContain("Message R4");
        tui.send(KEYS.tab);
        await expectScreen(tui, "^W wide");
        tui.send("job-1");
        await expectScreen(tui, "enter open · . actions · esc clear");
        tui.send(KEYS.enter);
        const page = await expectScreen(tui, "job-1 · running");
        expect(page).toContain("train the picker");
        expect(page).toContain("a job the agent started in this session");
        expect(page).not.toContain("traces could not be read");
        expect(page).not.toContain("no attempt yet");
        tui.send(".");
        const menu = await expectScreen(tui, "c copy job id");
        expect(menu).toContain("l log");
        expect(menu).toContain("s stop");
        expect(menu).not.toContain("retry");
        tui.send("l");
        const log = await expectScreen(tui, "epoch 3 · loss 0.27");
        expect(log).toMatch(/job job-1\s+log · 3 lines/u);
        tui.send(ESC);
        await expectScreen(tui, "job-1 · running");
        // Stop asks once, the harmless answer first; then the job is stopped.
        tui.send(".");
        await expectScreen(tui, "c copy job id");
        tui.send("s");
        const asked = await expectScreen(tui, "stop this job? its process is ended");
        expect(asked).toContain("▸ n no, leave it");
        tui.send("s");
        const stopped = await expectScreen(tui, "job job-1 stopped");
        expect(stopped).not.toContain("was not run");
        await expectScreen(tui, "job-1 · stopped");
        tui.send(".");
        const ended = await expectScreen(tui, "c copy job id");
        expect(ended).toContain("l log");
        expect(ended).not.toContain("s stop");
        // 2026-12-31: the job read for its page is not a Task. Tasks listed
        // it, and its stop there sent the durable /job cancel: nothing stopped.
        tui.send(ESC);
        await tui.pump(400);
        tui.send(ESC);
        await tui.pump(400);
        tui.send(CTRL_T);
        const tasks = await expectScreen(tui, "▌ · no tasks");
        // No section of Tasks (`RUNNING (1)`, `DONE (1)`) holds the job.
        expect(tasks).not.toMatch(/│ [A-Z ]+ \(\d+\)/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "the review at 40x8 shows the values and scrolls to the rest; Enter on the started run's line opens the run (rubric-05, rubric-17)",
    async () => {
      const tui = await spawn(PAGES, 40, 8);
      try {
        await expectScreen(tui, "Message R4");
        await run(tui, "/run fit-residuals");
        // 2026-12-31: Enter, the way to the review, is named at 40 columns too.
        await expectScreen(tui, "enter review · esc close");
        await expectScreen(tui, "field 1 of 2");
        tui.send("/data/p.csv");
        tui.send(KEYS.enter);
        const top = await expectScreen(tui, "up/down shows the rest · 1-3 of 7");
        expect(top).toContain("Start fit-residuals @1.2.0?");
        expect(top).toMatch(/picks\*\s+\/data\/p\.csv/u);
        expect(top).toMatch(/order\s+1/u);
        tui.send(PGDN);
        tui.send(PGDN);
        const end = await expectScreen(tui, "5-7 of 7");
        expect(end).toContain("uses compute time");
        tui.send(PGUP);
        tui.send(PGUP);
        await expectScreen(tui, "1-3 of 7");
        tui.send(KEYS.enter);
        await expectScreen(tui, "could not load the run");
        tui.send(ESC);
        await expectScreen(tui, "Message R4");
        await tui.pump(4500);
        tui.send(KEYS.tab);
        // The line is selected (its mark); at 40 columns the footer has room for the help key alone.
        await expectScreen(tui, "▌  · started fit-residuals");
        tui.send(KEYS.enter);
        const opened = await expectScreen(tui, "could not load the run");
        expect(opened).not.toContain("disclose");
        expect(opened).not.toContain("local:note");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/bg lists the session's job; the Tasks menu opens in the Tasks column, and an empty focused list is marked (persona-12, rubric-28)",
    async () => {
      const tui = await spawn(RICH, 120, 40);
      try {
        await expectScreen(tui, "Message R4");
        await run(tui, "/bg");
        const bg = await expectScreen(tui, "jobs of this session (1)");
        expect(bg).toContain("/compute lists them: enter opens one");
        expect(bg).toMatch(/running\s+job\s+job-1\s+train the picker/u);
        expect(bg).not.toContain("no background work");
        tui.send(ESC);
        await expectScreen(tui, "Message R4");
        tui.send(CTRL_T);
        await expectScreen(tui, "RUNNING (2)");
        tui.send(KEYS.down);
        tui.send(".");
        const menu = await expectScreen(tui, "▸ l logs");
        const line = menu.split("\n").find((one) => one.includes("▸ l logs")) ?? "";
        // In the column at the right, behind its border, not at the left over the Thread.
        expect(line.indexOf("│")).toBeGreaterThan(60);
        expect(line.indexOf("▸")).toBeGreaterThan(line.indexOf("│"));
        // 2026-12-31: F5 on that menu is the menu's key (it does nothing
        // there); it toasted `F5 (Infrastructure) is removed`.
        tui.send(F5);
        await tui.pump(600);
        const after = await expectScreen(tui, "▸ l logs");
        expect(after).not.toContain("is removed");
      } finally {
        await tui.kill();
      }
      const empty = await spawn(PAGES, 120, 40);
      try {
        await expectScreen(empty, "Message R4");
        empty.send(CTRL_T);
        await expectScreen(empty, "▌ · no tasks");
      } finally {
        await empty.kill();
      }
    },
    JOURNEY_MS,
  );
});
