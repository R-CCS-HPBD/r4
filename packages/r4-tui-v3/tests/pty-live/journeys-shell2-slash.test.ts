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
  tui.send("/hlep");
  // The near matches, none highlighted: Enter would run none of them.
  const list = await tui.waitFor("not a command", 10_000);
  expect(list).toContain("› /hlep");
  expect(list).not.toContain("▸");
  expect(list).not.toContain("Enter run");
  tui.send(KEYS.enter);
  const frame = await tui.waitFor("no command /hlep", 15_000);
  expect(frame).toContain("did you mean /help? tab completes it");
  // Nothing ran and the draft is still there.
  expect(frame).toContain("› /hlep");
  for (const seen of await watch(tui, 1500)) {
    expect(seen).not.toContain("Unknown slash command");
    expect(seen).not.toContain("› Help");
  }
  // Tab completes the suggestion; Enter then runs it.
  tui.send(KEYS.tab);
  await tui.waitFor("› /help", 10_000);
  tui.send(KEYS.enter);
  expect(await tui.waitFor("› Help", 15_000)).toContain("› Help");
};

/** UX review 2026-12-30 (persona-17, rubric-09, rubric-10). */
const firstRowsJourney = async (tui: TuiProcess): Promise<void> => {
  tui.send("/");
  const bare = await tui.waitFor("▸ /run", 10_000);
  const rows = bare.split("\n").filter((line) => /^\s+(?:▸ )?\/[a-z]/u.test(line)).map((line) => (/\/[a-z-]+/u.exec(line) ?? [""])[0]);
  expect(rows).toEqual(["/run", "/workflows", "/tasks", "/compute", "/library", "/status"]);
  expect(bare).not.toContain("/acquisition");
  expect(bare).not.toContain("detail pane");
  tui.send("statu");
  // `/status` first and highlighted; `/statusline` was the row Enter ran.
  const typed = await tui.waitFor("▸ /status ", 10_000);
  expect(typed.indexOf("/status ")).toBeLessThan(typed.indexOf("/statusline"));
  tui.send(KEYS.enter);
  expect(await tui.waitFor("› Status", 15_000)).not.toContain("no status line set");
};

const workflowsTypoJourney = async (tui: TuiProcess): Promise<void> => {
  tui.send("/workflws");
  const list = await tui.waitFor("not a command", 10_000);
  expect(list).toContain("/workflows");
  expect(list).not.toContain("▸");
  expect(list).not.toContain("→ Tasks");
  tui.send(KEYS.enter);
  const frame = await tui.waitFor("no command /workflws", 15_000);
  expect(frame).toContain("did you mean /workflows?");
  expect(frame).toContain("› /workflws");
  tui.send(KEYS.tab);
  await tui.waitFor("› /workflows", 10_000);
  tui.send(KEYS.enter);
  // The word `workflows` leads to the list of workflows, not to Tasks.
  expect(await tui.waitFor("› Workflows", 15_000)).toContain("› Workflows");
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
    it(`1. a typo runs nothing: the nearest command is named, the draft stays, Tab completes it (${cols}x${rows})`, () => journey(cols, rows, typoJourney), JOURNEY_MS);
    it(`1b. bare / lists the first actions; /statu runs /status (${cols}x${rows})`, () => journey(cols, rows, firstRowsJourney), JOURNEY_MS);
    it(`1c. /workflws names /workflows, which opens the Workflows page (${cols}x${rows})`, () => journey(cols, rows, workflowsTypoJourney), JOURNEY_MS);
    it(`2. /model and /models open the same Models page; /model <x> is handled (${cols}x${rows})`, () => journey(cols, rows, aliasJourney), JOURNEY_MS);
    it(`3. a /login token is never on screen after Enter (${cols}x${rows})`, () => journey(cols, rows, tokenJourney), JOURNEY_MS);
  }

  it(
    "4. bare /login + Enter lists the ways to sign in; `/login ` waits for the token with a hint that fits",
    () =>
      journey(120, 40, async (tui) => {
        // 2026-12-30 (UX review, rubric-11): Enter put `/login ` in the
        // composer under one usage line, which named neither where a token
        // comes from nor the guided way.
        await run(tui, "/login");
        const steps = await tui.waitFor("To sign in you need a login token", 15_000);
        expect(steps.split("\n")[0]).toContain("› /login");
        expect(steps).toContain("/connect");
        expect(steps).toContain("/login <token>");
        tui.send("\x1b");
        await tui.waitFor("Message R4…", 10_000);
        tui.send("/login ");
        const hint = await tui.waitFor("/login <token> — your login token", 10_000);
        expect(hint.split("\n")[38]).toMatch(/^ › \/login ?$/u);
        expect(hint.split("\n")[0]).not.toContain("› /login");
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
        // The page's own crumb and list: the slash popup's hint for `/tab`
        // also says "Sessions" (2026-12-25), before the page is open.
        expect(await tui.waitFor("RECENT (", 10_000)).toContain(" › Sessions");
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
