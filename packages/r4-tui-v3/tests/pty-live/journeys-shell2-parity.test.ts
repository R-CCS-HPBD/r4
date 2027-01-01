/**
 * shell2 parity, the integrator's journeys (plan 2026-12-04 §4): the INT
 * acceptance rows the lanes could not test alone (CN6, S2, C4, C5, S13,
 * T1, C6, D3, P10, O5, O1) and the review findings of the combined stack
 * (R3 Esc Esc after a pane, R4 typing on a page at 80 columns, R6 a
 * team-up that fails to start). Each failed on the stacked lanes before
 * the integration.
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-parity.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const CTRL_K = "\x0b";
const CTRL_N = "\x0e";
const ALT_W = "\x1bw";
const PAUSE_MS = 400;

function spawnShell2(cols: number, rows: number, env: Record<string, string> = {}): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env } });
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

/** Poll until `text` is off the screen; the last frame either way. */
async function gone(tui: TuiProcess, text: string, timeoutMs = 8_000): Promise<string> {
  const until = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (frame.includes(text) && Date.now() < until) {
    await tui.pump(100);
    frame = tui.screen.dump();
  }
  expect(frame).not.toContain(text);
  return frame;
}

async function idle(tui: TuiProcess): Promise<string> {
  await expectScreen(tui, "fixture-model via");
  return expectScreen(tui, "Message R4…");
}

/** Type a line, see it in the composer, press Enter. */
async function send(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

/** One answered chat turn. */
async function hello(tui: TuiProcess): Promise<void> {
  await send(tui, "hello");
  await expectScreen(tui, "FIXTURE-REPLY");
}

async function settle(tui: TuiProcess): Promise<void> {
  await tui.pump(PAUSE_MS);
}

const footer = (frame: string): string => frame.split("\n").at(-1) ?? "";

/** Spawn, run, snap, kill. */
async function journey(name: string, cols: number, rows: number, env: Record<string, string>, run: (tui: TuiProcess) => Promise<void>): Promise<void> {
  const tui = await spawnShell2(cols, rows, env);
  try {
    await idle(tui);
    await run(tui);
  } finally {
    await tui.snap(`shell2-parity-${name}`);
    await tui.kill();
  }
}

const d = RUN ? describe : describe.skip;

d("shell2 parity: the integrator's journeys (fixture bridge)", () => {
  it(
    "C5 /undo: the last prompt comes back to the composer and its reply is gone",
    () =>
      journey("undo", 120, 40, {}, async (tui) => {
        await hello(tui);
        await send(tui, "/undo");
        await gone(tui, "FIXTURE-REPLY");
        await expectScreen(tui, "› hello");
      }),
    JOURNEY_MS,
  );

  it(
    "C5 /rewind lists the prompt; Esc Esc on an empty idle composer opens the same card",
    () =>
      journey("rewind", 120, 40, {}, async (tui) => {
        await hello(tui);
        await send(tui, "/rewind");
        await expectScreen(tui, "Rewind to which prompt?");
        await expectScreen(tui, "hello");
        tui.send(KEYS.esc);
        await gone(tui, "Rewind to which prompt?");
        await settle(tui);
        tui.send(KEYS.esc);
        await tui.pump(150);
        tui.send(KEYS.esc);
        await expectScreen(tui, "Rewind to which prompt?");
      }),
    JOURNEY_MS,
  );

  it(
    "R3: /log, Tab, Esc, Esc closes the pane and opens no rewind card; /tasks then works",
    () =>
      journey("esc-pane", 120, 40, {}, async (tui) => {
        await send(tui, "/log");
        await expectScreen(tui, "› Log");
        tui.send(KEYS.tab);
        await expectScreen(tui, "tab pane");
        tui.send(KEYS.esc);
        await gone(tui, "› Log");
        tui.send(KEYS.esc);
        await settle(tui);
        expect(tui.screen.dump()).not.toContain("Rewind");
        await send(tui, "/tasks");
        await expectScreen(tui, "Tasks");
        expect(tui.screen.dump()).not.toContain("Rewind");
      }),
    JOURNEY_MS,
  );

  it(
    // 2026-12-25 (parity wave, compute IC-29): the Log page has a filter, so a
    // typed key narrows it (it closed the page and landed in the composer).
    "R4: at 80x24 a key typed on the Log page filters it; Esc clears, Esc again closes",
    () =>
      journey("log80-type", 80, 24, {}, async (tui) => {
        await send(tui, "/log");
        await expectScreen(tui, "› Log");
        tui.send("abc");
        const filtered = await expectScreen(tui, "› abc");
        expect(filtered).toContain("› Log");
        expect(filtered).toContain("esc clear");
        tui.send(KEYS.esc);
        await gone(tui, "› abc");
        expect(tui.screen.dump()).toContain("› Log");
        tui.send(KEYS.esc);
        await gone(tui, "› Log");
      }),
    JOURNEY_MS,
  );

  it(
    "C4: Ctrl+N starts a new session; the old one is in Sessions",
    () =>
      journey("new-session", 120, 40, {}, async (tui) => {
        await hello(tui);
        tui.send(CTRL_N);
        await expectScreen(tui, "new session started");
        await gone(tui, "FIXTURE-REPLY");
        tui.send(CTRL_K);
        await expectScreen(tui, "fixture session");
      }),
    JOURNEY_MS,
  );

  it(
    "S13: /resume <id> loads that session in shell2's view",
    () =>
      journey("resume", 120, 40, { R4_PTY_FIXTURE_SESSIONS: "3" }, async (tui) => {
        await send(tui, "/resume fxsess01-0000-0000-0000-000000000000");
        await expectScreen(tui, "fixture session 1 with");
      }),
    JOURNEY_MS,
  );

  it(
    "S2: /mode autopilot changes the footer chip",
    () =>
      journey("mode", 120, 40, {}, async (tui) => {
        await send(tui, "/mode autopilot");
        const frame = await expectScreen(tui, "autopilot");
        expect(footer(await tui.waitFor("· autopilot ·", 5_000))).toContain("autopilot");
        expect(frame).not.toContain("FIXTURE-REPLY");
      }),
    JOURNEY_MS,
  );

  it(
    "CN6: /health opens Status, with no `connecting` row",
    () =>
      journey("health", 120, 40, { R4_PTY_FIXTURE_PAGES: "1" }, async (tui) => {
        await send(tui, "/health");
        await expectScreen(tui, "› Status");
        const frame = await expectScreen(tui, "gateway");
        expect(frame).not.toContain("connecting");
      }),
    JOURNEY_MS,
  );

  it(
    "T1 + R6: an armed team-up takes the next message; a start that fails says why and gives it back",
    () =>
      journey("teamup", 120, 40, {}, async (tui) => {
        await send(tui, "/teamup on hpc");
        await expectScreen(tui, "armed: team hpc");
        tui.send(KEYS.esc);
        await settle(tui);
        await send(tui, "find the bug");
        await expectScreen(tui, "team start failed");
        await expectScreen(tui, "› find the bug");
        expect(tui.screen.dump()).not.toContain("FIXTURE-REPLY");
        expect(tui.screen.dump()).not.toContain("see the notice above");
      }),
    JOURNEY_MS,
  );

  it(
    "C6: the first message waits for the web-access answer, then goes out",
    () =>
      journey("web", 120, 40, { R4_PTY_FIXTURE_WEB: "ask" }, async (tui) => {
        await send(tui, "hello web");
        await expectScreen(tui, "web access for the agent");
        expect(tui.screen.dump()).not.toContain("FIXTURE-REPLY");
        tui.send(KEYS.enter);
        await expectScreen(tui, "FIXTURE-REPLY");
        await gone(tui, "web: not chosen");
      }),
    JOURNEY_MS,
  );

  it(
    "D3: Alt+W opens the newest run's DAG",
    () =>
      journey("alt-w", 120, 40, { R4_PTY_FIXTURE_INVENTORY: "1" }, async (tui) => {
        await settle(tui);
        tui.send(ALT_W);
        await expectScreen(tui, "fx-alpha-residuals", 20_000);
      }),
    JOURNEY_MS,
  );

  it(
    "P10: a toast is in /log's Console notices",
    () =>
      journey("notices", 120, 40, {}, async (tui) => {
        await send(tui, "/hlep");
        // 2026-12-30: a mistyped name is not run; the draft stays (Ctrl+U clears it).
        await expectScreen(tui, "no command /hlep");
        tui.send("\x15");
        await settle(tui);
        await send(tui, "/log");
        await expectScreen(tui, "Console notices");
        await expectScreen(tui, "no command /hlep");
      }),
    JOURNEY_MS,
  );

  it(
    "O5: Settings has the Theme row, and Enter on it runs /theme",
    () =>
      journey("settings-theme", 120, 40, { R4_PTY_FIXTURE_PAGES: "1" }, async (tui) => {
        await send(tui, "/settings");
        await expectScreen(tui, "Theme");
        tui.send("theme");
        await settle(tui);
        tui.send(KEYS.enter);
        await expectScreen(tui, "high-contrast");
      }),
    JOURNEY_MS,
  );

  it(
    "O1/PG1: at 80x24 Enter on a Compute job row opens its viewer",
    () =>
      journey("compute-job", 80, 24, { R4_PTY_FIXTURE_WORK: "1" }, async (tui) => {
        await send(tui, "/compute");
        await expectScreen(tui, "fx-job-1", 20_000);
        tui.send("fx-job-1");
        await settle(tui);
        tui.send(KEYS.enter);
        await expectScreen(tui, "attempt", 20_000);
      }),
    JOURNEY_MS,
  );
});
