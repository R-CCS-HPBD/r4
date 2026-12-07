/**
 * shell2 slash commands in a real PTY (shell2 parity, lane L2, 2026-12-04).
 * The maintainer: "pane and slash commands are not working as former tui".
 * Each journey here failed on the code before this lane (measured in the
 * lane report): a typo ran an unrelated command, `/model` and `/models`
 * went different ways, a `/login` token showed in the output title, the
 * completion list stopped at 24 rows, `/help` had no command catalog, `/?`
 * went to the model, `/endpoint` named a pane shell2 has not got, the
 * output page cut long lines and swallowed typing, `/tab` emptied the
 * Thread, and Ctrl+C mid-turn armed quit instead of stopping.
 *
 * Fixture mode only (`spawnTui({ fixture: true })`): the cli backend whose
 * `python`/`r4` shims are the fixture bridge, a scratch HOME. Opt-in:
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-slash.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const CTRL_C = "\x03";

const d = RUN ? describe : describe.skip;

function spawnShell2(cols: number, rows: number): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC" } });
}

async function idle(tui: TuiProcess): Promise<void> {
  await tui.waitFor("fixture-model via local", 15_000);
  await tui.waitFor("Message R4…", 15_000);
}

/** Every frame for `ms` (one every 50 ms): what was ever on screen. */
async function watch(tui: TuiProcess, ms: number): Promise<string[]> {
  const frames: string[] = [];
  for (let spent = 0; spent < ms; spent += 50) {
    await tui.pump(50);
    frames.push(tui.screen.dump());
  }
  return frames;
}

/** Type a line, wait until the composer shows it, press Enter. */
async function run(tui: TuiProcess, line: string): Promise<void> {
  tui.send(line);
  await tui.waitFor(`› ${line}`, 10_000);
  tui.send(KEYS.enter);
}

/** Back to the composer: Esc until the header has no crumb. */
async function back(tui: TuiProcess): Promise<void> {
  for (let tries = 0; tries < 4; tries += 1) {
    const top = tui.screen.dump().split("\n")[0] ?? "";
    if (!top.includes("›")) return;
    tui.send(KEYS.esc);
    await tui.pump(400);
  }
}

async function journey(cols: number, rows: number, body: (tui: TuiProcess) => Promise<void>): Promise<void> {
  const tui = await spawnShell2(cols, rows);
  try {
    await idle(tui);
    await body(tui);
  } finally {
    await tui.kill();
  }
}

/** The three journeys repeated at 80x24. */
const typoJourney = async (tui: TuiProcess): Promise<void> => {
  await run(tui, "/hlep");
  const frame = await tui.waitFor("Unknown slash command: /hlep", 15_000);
  expect(frame).toContain("Unknown slash command: /hlep");
  for (const seen of await watch(tui, 1500)) expect(seen.toLowerCase()).not.toContain("sweep");
};

const aliasJourney = async (tui: TuiProcess): Promise<void> => {
  await run(tui, "/model");
  expect(await tui.waitFor("› Models", 15_000)).toContain("› Models");
  await back(tui);
  await run(tui, "/models");
  expect(await tui.waitFor("› Models", 15_000)).toContain("› Models");
  await back(tui);
  await run(tui, "/model fixture-model");
  for (const seen of await watch(tui, 3000)) expect(seen).not.toContain("Command not handled");
};

const tokenJourney = async (tui: TuiProcess): Promise<void> => {
  await run(tui, "/login aaaa.bbbbSECRET.cccc");
  for (const seen of await watch(tui, 4000)) expect(seen).not.toContain("SECRET");
};

d("shell2 slash commands (fixture bridge, lane L2)", () => {
  for (const [cols, rows] of [
    [120, 40],
    [80, 24],
  ] as const) {
    it(`1. a typo runs as typed: Unknown slash command, never /sweep (${cols}x${rows})`, () => journey(cols, rows, typoJourney), JOURNEY_MS);
    it(`2. /model and /models open the same Models page; /model <x> is handled (${cols}x${rows})`, () => journey(cols, rows, aliasJourney), JOURNEY_MS);
    it(`3. a /login token is never on screen after Enter (${cols}x${rows})`, () => journey(cols, rows, tokenJourney), JOURNEY_MS);
  }

  it(
    "4. /login + Enter asks for the token in the composer: no output page",
    () =>
      journey(120, 40, async (tui) => {
        await run(tui, "/login");
        const frames = await watch(tui, 2500);
        const last = (frames.at(-1) ?? "").split("\n");
        expect(last[38]).toMatch(/^ › \/login ?$/u);
        for (const seen of frames) expect(seen.split("\n")[0]).not.toContain("› /login");
      }),
    JOURNEY_MS,
  );

  it(
    "5. the completion list keeps every command: End reaches /worktree, the counter says `of N` (N > 24), PgUp moves",
    () =>
      journey(120, 40, async (tui) => {
        tui.send("/");
        await tui.waitFor("Tab complete · Enter run", 15_000);
        tui.send(KEYS.end);
        const end = await tui.waitFor("/worktree", 10_000);
        const counter = /(\d+) of (\d+) ·/u.exec(end);
        expect(counter).not.toBeNull();
        const total = Number(counter?.[2]);
        expect(total).toBeGreaterThan(24);
        expect(Number(counter?.[1])).toBe(total);
        tui.send(KEYS.pageUp);
        await tui.pump(400);
        const moved = /(\d+) of (\d+) ·/u.exec(tui.screen.dump());
        expect(Number(moved?.[1])).toBeLessThan(total);
        expect(tui.screen.dump()).not.toContain("/worktree");
      }),
    JOURNEY_MS,
  );

  it(
    "6. /help lists every command: All commands, /theme, /undo, and the version",
    () =>
      journey(120, 40, async (tui) => {
        await run(tui, "/help");
        const seen = [await tui.waitFor("› Help", 15_000)];
        expect(seen[0]).toContain("v0.");
        await tui.waitFor("ALL COMMANDS", 1).catch(() => undefined);
        for (let pages = 0; pages < 12; pages += 1) {
          tui.send(KEYS.pageDown);
          await tui.pump(250);
          seen.push(tui.screen.dump());
        }
        const all = seen.join("\n");
        for (const text of ["ALL COMMANDS", "/theme", "/undo", "/worktree"]) expect(all).toContain(text);
      }),
    JOURNEY_MS,
  );

  it(
    "7. /? is the help page, never a message to the model",
    () =>
      journey(120, 40, async (tui) => {
        await run(tui, "/?");
        expect(await tui.waitFor("› Help", 15_000)).toContain("› Help");
        for (const seen of await watch(tui, 1500)) expect(seen).not.toContain("FIXTURE-REPLY");
      }),
    JOURNEY_MS,
  );

  it(
    "8. /endpoint opens Compute, not a pane shell2 has not got",
    () =>
      journey(120, 40, async (tui) => {
        await run(tui, "/endpoint");
        expect(await tui.waitFor("› Compute", 15_000)).toContain("› Compute");
        for (const seen of await watch(tui, 1000)) expect(seen).not.toContain("work pane");
      }),
    JOURNEY_MS,
  );

  it(
    "9. 80x24: /theme list wraps (the last theme whole); typing /usage over the output runs it",
    () =>
      journey(80, 24, async (tui) => {
        await run(tui, "/theme list");
        const page = await tui.waitFor("session › /theme list", 15_000);
        expect(page).not.toMatch(/[a-z]…\s*$/mu);
        // Wrapped, not cut: no body row ends in the cut mark.
        const body = page.split("\n").slice(1, 22);
        for (const line of body) expect(line).not.toMatch(/\w…$/u);
        tui.send("/usage");
        await tui.waitFor("› /usage", 10_000);
        tui.send(KEYS.enter);
        const after = await watch(tui, 2500);
        expect(after.some((seen) => !seen.split("\n")[0]?.includes("/theme list"))).toBe(true);
      }),
    JOURNEY_MS,
  );

  it(
    "10. /tab opens Sessions and leaves the Thread alone",
    () =>
      journey(120, 40, async (tui) => {
        await run(tui, "hello");
        await tui.waitFor("FIXTURE-REPLY", 15_000);
        await tui.pump(500);
        await run(tui, "/tab");
        expect(await tui.waitFor("Sessions", 10_000)).toContain("Sessions");
        await back(tui);
        await tui.pump(500);
        const thread = tui.screen.dump();
        expect(thread).toContain("› hello");
        expect(thread).toContain("FIXTURE-REPLY");
      }),
    JOURNEY_MS,
  );

  it(
    "11. Ctrl+C during a running turn stops it and never arms quit",
    () =>
      journey(120, 40, async (tui) => {
        await run(tui, "fx stream");
        await tui.waitFor("esc esc stop", 15_000);
        tui.send(CTRL_C);
        const frames = await watch(tui, 2000);
        expect(frames.some((seen) => /stopping|stopped/u.test(seen))).toBe(true);
        for (const seen of frames) expect(seen).not.toContain("press Ctrl+C again to quit");
      }),
    JOURNEY_MS,
  );
});
