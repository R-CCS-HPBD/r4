/**
 * shell2's panes beside the chat, in a real PTY against the fixture bridge
 * (lane L4 2026-12-04, plan P1–P11, M1–M3, C10): the maintainer's "pane
 * and slash commands are not working as former tui". A region beside the
 * Thread (Tasks, a viewer, a page) is drawn while open and has the keys
 * only while focused; Tab, `/` and a click move them; the wheel scrolls;
 * a drag copies.
 *
 * Fixture mode only (no backend, no `r4`, a scratch HOME):
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-panes.test.ts
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";
import { createFixtureHome } from "./fixture-bridge/fixture";
import { VtScreen } from "./screen";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const CTRL_T = "\x14";
const PAGES_ENV = { R4_PTY_FIXTURE_PAGES: "1" };

const d = RUN ? describe : describe.skip;

function spawnShell2(cols: number, rows: number, env: Record<string, string> = {}): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env } });
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function idle(tui: TuiProcess): Promise<string> {
  await expectScreen(tui, "fixture-model via local");
  return expectScreen(tui, "Message R4…");
}

async function send(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

/** Send `text` and wait for the fixture's reply to it (`prior turns: n`). */
async function turn(tui: TuiProcess, text: string, prior: number): Promise<string> {
  await send(tui, text);
  return expectScreen(tui, `FIXTURE-REPLY (prior turns: ${prior})`, 20_000);
}

const rowsOf = (frame: string): string[] => frame.split("\n");

/** The composer's row: `› <text>` at the left of the row above the footer. */
function composerRow(frame: string): string {
  const rows = rowsOf(frame);
  return rows[rows.length - 2] ?? "";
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

/** SGR mouse: a press, a release, a wheel notch (1-based column and row). */
const press = (x: number, y: number): string => `\x1b[<0;${x};${y}M`;
const release = (x: number, y: number): string => `\x1b[<0;${x};${y}m`;
const wheelUp = (x: number, y: number): string => `\x1b[<64;${x};${y}M`;

d("shell2: a region beside the composer has the keys only while focused (plan P2–P5)", () => {
  it(
    "120x40: /tasks, Tab, `hello`: the composer has `hello` and Tasks is still drawn",
    async () => {
      const tui = await spawnShell2(120, 40);
      try {
        await idle(tui);
        await send(tui, "/tasks");
        const open = await expectScreen(tui, "tab chat");
        expect(rowsOf(open)[1]).toMatch(/│ Tasks/u);
        tui.send(KEYS.tab);
        await expectScreen(tui, "tab tasks");
        tui.send("hello");
        const frame = await until(tui, (now) => composerRow(now).includes("› hello"));
        expect(composerRow(frame)).toMatch(/^ › hello/u);
        // 2026-12-30 (rubric-27): the filter has its own row, as on a page.
        expect(rowsOf(frame)[1]).toMatch(/│ Tasks$/u);
        expect(rowsOf(frame)[2]).toMatch(/│ › type to filter$/u);
        expect(frame).not.toContain("Tasks / hello");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "120x40: /tasks, then /settings with no Tab: `/` hands the keys to the composer and Settings opens",
    async () => {
      const tui = await spawnShell2(120, 40, PAGES_ENV);
      try {
        await idle(tui);
        await send(tui, "/tasks");
        await expectScreen(tui, "tab chat");
        tui.send("/settings");
        await until(tui, (now) => composerRow(now).includes("› /settings"));
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "Local sandbox");
        expect(frame).not.toContain("Tasks / /settings");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "110x30: /tasks draws the drawer beside the Thread (the drawer starts at 100, plan P6)",
    async () => {
      const tui = await spawnShell2(110, 30);
      try {
        await idle(tui);
        await send(tui, "/tasks");
        const frame = await expectScreen(tui, "type to filter");
        const rows = rowsOf(frame);
        expect(rows[0]).toMatch(/^ fixture session/u);
        expect(rows[0]).not.toContain("› Tasks");
        expect(rows[1]?.indexOf("│")).toBe(110 - 40);
        expect(rows[1]).toMatch(/│ Tasks/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "120x40: a click on the Thread while Tasks has the keys gives them to the composer",
    async () => {
      const tui = await spawnShell2(120, 40);
      try {
        await idle(tui);
        await send(tui, "/tasks");
        await expectScreen(tui, "tab chat");
        tui.send(press(10, 10) + release(10, 10));
        await expectScreen(tui, "tab tasks");
        tui.send("kk");
        const frame = await until(tui, (now) => composerRow(now).includes("› kk"));
        expect(composerRow(frame)).toMatch(/^ › kk/u);
        expect(rowsOf(frame)[1]).toMatch(/│ Tasks/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2: pages beside the chat (plan P1)", () => {
  for (const [cols, rows] of [
    [120, 40],
    [180, 50],
  ] as const) {
    it(
      `${cols}x${rows}: /log is drawn right of a Thread that still shows the turn; Tab, then \`abc\` is in the composer`,
      async () => {
        const tui = await spawnShell2(cols, rows, PAGES_ENV);
        try {
          await idle(tui);
          await turn(tui, "hello", 0);
          await send(tui, "/log");
          const frame = await expectScreen(tui, "session started");
          const lines = rowsOf(frame);
          // 2026-12-30 (UX review rubric-06): a page beside the chat is never
          // under 60 columns or half the terminal (`tasks/aside.ts` `ASIDE_MIN`);
          // at 120 it was 45, and showed less than a page at 80.
          const border = cols - Math.max(Math.floor(cols * (cols >= 140 ? 0.45 : 0.38)), Math.min(60, Math.floor(cols / 2)));
          const reply = lines.find((line) => line.includes("FIXTURE-REPLY"));
          expect(reply).toBeDefined();
          expect(reply?.indexOf("FIXTURE-REPLY")).toBeLessThan(border);
          expect(lines[1]?.indexOf("│")).toBe(border);
          expect(lines[1]?.slice(border)).toContain("Log");
          expect(lines.find((line) => line.includes("session started"))?.indexOf("session started")).toBeGreaterThan(border);
          tui.send(KEYS.tab);
          await expectScreen(tui, "tab pane");
          tui.send("abc");
          const typed = await until(tui, (now) => composerRow(now).includes("› abc"));
          expect(composerRow(typed)).toMatch(/^ › abc/u);
          expect(rowsOf(typed)[1]?.slice(border)).toContain("Log");
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});

d("shell2: Enter on a workflow run opens its DAG (plan P7)", () => {
  it(
    "the inventory fixture: Enter on the run row shows the graph, not an empty child Thread",
    async () => {
      const tui = await spawnShell2(120, 40, { R4_PTY_FIXTURE_INVENTORY: "1", ...PAGES_ENV });
      try {
        await idle(tui);
        tui.send(CTRL_T);
        await expectScreen(tui, "fx-alpha-residuals", 20_000);
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "alpha-fit", 20_000);
        expect(frame).toContain("alpha-report");
        expect(frame).not.toContain("read-only child");
      } finally {
        await tui.kill();
      }
    },
    90_000,
  );
});

d("shell2: the wheel, Home and End move the Thread (plans M1, P8)", () => {
  async function longThread(tui: TuiProcess): Promise<string> {
    await idle(tui);
    let last = "";
    for (let n = 0; n < 6; n += 1) last = await turn(tui, `turn number ${n}`, n);
    return last;
  }

  it(
    "a long Thread, then three wheel notches up: the top Thread row changes",
    async () => {
      const tui = await spawnShell2(80, 16);
      try {
        const tail = await longThread(tui);
        const top = rowsOf(tail)[1];
        for (let n = 0; n < 3; n += 1) tui.send(wheelUp(10, 8));
        const moved = await until(tui, (now) => rowsOf(now)[1] !== top);
        expect(rowsOf(moved)[1]).not.toBe(top);
      } finally {
        await tui.kill();
      }
    },
    90_000,
  );

  it(
    "PgUp three times, then End on an empty composer: the tail frame comes back",
    async () => {
      const tui = await spawnShell2(80, 16);
      try {
        const tail = await longThread(tui);
        for (let n = 0; n < 3; n += 1) tui.send(KEYS.pageUp);
        await until(tui, (now) => !now.includes("FIXTURE-REPLY (prior turns: 5)"));
        expect(tui.screen.dump()).not.toContain("FIXTURE-REPLY (prior turns: 5)");
        tui.send(KEYS.end);
        const back = await expectScreen(tui, "FIXTURE-REPLY (prior turns: 5)");
        expect(rowsOf(back)[1]).toBe(rowsOf(tail)[1]);
      } finally {
        await tui.kill();
      }
    },
    90_000,
  );

  it(
    "PgUp on a held stream counts rows below; End clears the pill and restores the latest tail",
    async () => {
      const tui = await spawnShell2(80, 16);
      try {
        await longThread(tui);
        await send(tui, "fx stream");
        await expectScreen(tui, "tok · esc esc stop");
        const running = await expectScreen(tui, "file_read data/picks.csv");
        expect(running).toContain("tok · esc esc stop");
        expect(running).not.toMatch(/\d+ new ↓/u);
        for (let n = 0; n < 3; n += 1) tui.send(KEYS.pageUp);
        const moved = await until(tui, (now) => /\d+ new ↓/u.test(now));
        const pill = moved.match(/(\d+) new ↓/u);
        expect(pill).not.toBeNull();
        expect(Number(pill?.[1])).toBeGreaterThan(0);
        expect(moved).not.toContain("FIXTURE-REPLY (prior turns: 5)");
        tui.send(KEYS.end);
        const back = await until(tui, (now) => now.includes("file_read data/picks.csv") && !/\d+ new ↓/u.test(now));
        expect(back).toContain("tok · esc esc stop");
        expect(back).not.toMatch(/\d+ new ↓/u);
        expect(rowsOf(back)[1]).toBe(rowsOf(running)[1]);
      } finally {
        await tui.kill();
      }
    },
    90_000,
  );
});

d("shell2: `!cmd` runs in the local shell (plan C10)", () => {
  it(
    "`!echo pty-bang` shows pty-bang, relayed as the next message",
    async () => {
      const tui = await spawnShell2(120, 40);
      try {
        await idle(tui);
        tui.send("!echo pty-bang");
        await until(tui, (now) => composerRow(now).includes("!echo pty-bang"));
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "FIXTURE-REPLY", 20_000);
        expect(frame).toContain("pty-bang");
        expect(frame).not.toContain("not in this preview");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

// ── the drag copy needs the raw output stream (OSC 52), which the driver does not keep ──

interface RawTui {
  screen: VtScreen;
  raw(): string;
  send(keys: string): void;
  kill(): Promise<void>;
}

/** The shell2 binary on the fixture bridge, as `spawnTui({ fixture: true })`
 * starts it, with every byte it wrote kept. */
function spawnRaw(cols: number, rows: number): RawTui {
  const bun = process.env.BUN_BIN ?? `${process.env.HOME}/.bun/bin/bun`;
  const fixture = createFixtureHome(bun);
  const screen = new VtScreen(rows, cols);
  let raw = "";
  const decoder = new TextDecoder();
  const env = { ...(process.env as Record<string, string>), TERM: "xterm-256color", R4_TUI_BACKEND: "offline", ...fixture.env, R4_TUI_SHELL: "next", TZ: "UTC" };
  const proc = Bun.spawn([bun, "--preload", "@opentui/solid/preload", "src/cli.tsx"], {
    cwd: new URL("../../", import.meta.url).pathname,
    env,
    terminal: {
      cols,
      rows,
      data: (_terminal, data) => {
        raw += decoder.decode(data, { stream: true });
        screen.feed(data);
      },
    },
  });
  return {
    screen,
    raw: () => raw,
    send: (keys) => proc.terminal?.write(keys),
    kill: async () => {
      proc.terminal?.close();
      proc.kill();
      await Promise.race([proc.exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      fixture.cleanup();
    },
  };
}

async function rawWait(tui: RawTui, text: string, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (!tui.screen.dump().includes(text) && Date.now() <= deadline) await new Promise((resolve) => setTimeout(resolve, 120));
  const frame = tui.screen.dump();
  expect(frame).toContain(text);
  return frame;
}

d("shell2: a mouse drag copies the selection (plan M2)", () => {
  it(
    "an SGR drag over the reply puts an OSC 52 copy in the raw output, and says so",
    async () => {
      const tui = spawnRaw(120, 40);
      try {
        await rawWait(tui, "Message R4…");
        tui.send("hello");
        await rawWait(tui, "› hello");
        tui.send(KEYS.enter);
        const frame = await rawWait(tui, "FIXTURE-REPLY");
        const y = rowsOf(frame).findIndex((line) => line.includes("FIXTURE-REPLY")) + 1;
        const x = (rowsOf(frame)[y - 1]?.indexOf("FIXTURE-REPLY") ?? 0) + 1;
        const mark = tui.raw().length;
        tui.send(`\x1b[<0;${x};${y}M`);
        tui.send(`\x1b[<32;${x + 12};${y}M`);
        tui.send(`\x1b[<0;${x + 12};${y}m`);
        await rawWait(tui, "copied");
        expect(tui.raw().slice(mark)).toContain("\x1b]52;");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
