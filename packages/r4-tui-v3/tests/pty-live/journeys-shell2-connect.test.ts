/**
 * shell2 connection, auth and sources parity in a real PTY (plan
 * 2026-12-04, lane L1): `/connect`, the guided login, log out, `/source`,
 * `/job <id>`, `/clear`, `/btw`, `/fork`, the palette rows, `/changes` and
 * `/status`. The maintainer: "connection command is not working as well".
 *
 * Fixture mode only (`spawnTui({ fixture: true })`): the fixture bridge and
 * the fixture `r4` shim (`fixture-bridge/fixture.ts`: `auth status|login|
 * logout`, `source list|use`), a scratch HOME, no live front. Every `r4`
 * call is appended to `R4_PTY_FIXTURE_CLI_LOG`, so a journey asserts the
 * argv; the pages' reads (`get_status`, `get_job`, `session.side_question`)
 * are on with `R4_PTY_FIXTURE_PAGES=1`. Opt-in like the rest of the tier:
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-connect.test.ts
 *   R4_PTY_LIVE=1 R4_UPDATE_GOLDENS=1 bun test tests/pty-live/journeys-shell2-connect.test.ts
 */

import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goldenText } from "../shell2/golden-file";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const UPDATE = process.env.R4_UPDATE_GOLDENS === "1";
const GOLDEN_DIR = join(import.meta.dir, "..", "shell2", "golden", "pty");
const JOURNEY_MS = 60_000;
const CTRL_P = "\x10";
const TOKEN = "eyJfake123";

const d = RUN ? describe : describe.skip;

interface Run {
  tui: TuiProcess;
  /** The `r4` calls so far, one argv per line (`r4 auth status`). */
  calls(): string[];
  /** Every frame seen so far, joined (a secret must never be in any). */
  frames(): string;
  done(): Promise<void>;
}

async function start(cols = 120, rows = 40, env: Record<string, string> = {}): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "r4-pty-connect-"));
  const log = join(dir, "r4-calls.log");
  const tui = await spawnTui({
    fixture: true,
    cols,
    rows,
    extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", R4_PTY_FIXTURE_PAGES: "1", R4_PTY_FIXTURE_CLI_LOG: log, ...env },
  });
  const seen: string[] = [];
  const watch = setInterval(() => seen.push(tui.screen.dump()), 40);
  return {
    tui,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
    frames: () => [...seen, tui.screen.dump()].join("\n"),
    done: async () => {
      clearInterval(watch);
      await tui.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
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

/** Type a line into the composer and press Enter once it shows. */
async function type(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

async function until(test: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!test() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  return test();
}

function checkGolden(name: string, frame: string): void {
  const text = `${frame}\n`;
  expect(text).toBe(goldenText(join(GOLDEN_DIR, `${name}.txt`), text, UPDATE));
}

d("shell2 /connect (fixture bridge, fixture r4)", () => {
  for (const [cols, rows] of [
    [120, 40],
    [80, 24],
  ] as const) {
    it(
      `/connect: the menu, the masked guided login, the token never on screen (${cols}x${rows})`,
      async () => {
        const run = await start(cols, rows);
        try {
          await idle(run.tui);
          await type(run.tui, "/connect");
          // 2027-01-01 (UX review, tui-classic-rubric-15): the menu, shared with the
          // classic shell, says "Sign in" and "Sign out".
          await expectScreen(run.tui, "Sign in with a");
          await expectScreen(run.tui, "Sign out of the active profile");
          const menu = await expectScreen(run.tui, "Sign-in: signed in as probe-user");
          if (cols === 120) checkGolden("connect-menu.120x40", menu);
          expect(run.calls()).toContain("r4 auth status");
          run.tui.send(KEYS.enter);
          await expectScreen(run.tui, "Paste your JWT");
          run.tui.send(TOKEN);
          await expectScreen(run.tui, "(10 chars)");
          run.tui.send(KEYS.enter);
          expect(await until(() => run.calls().includes("r4 auth login --api-key-stdin"))).toBe(true);
          await run.tui.pump(1500);
          expect(run.frames()).not.toContain(TOKEN);
        } finally {
          await run.done();
        }
      },
      JOURNEY_MS,
    );

    it(
      `/connect → Sign out: r4 auth logout runs and a receipt is shown (${cols}x${rows})`,
      async () => {
        const run = await start(cols, rows);
        try {
          await idle(run.tui);
          await type(run.tui, "/connect");
          await expectScreen(run.tui, "Sign out of the active profile");
          run.tui.send(`${KEYS.down}${KEYS.down}${KEYS.down}`);
          await run.tui.pump(300);
          run.tui.send(KEYS.enter);
          expect(await until(() => run.calls().includes("r4 auth logout"))).toBe(true);
          await expectScreen(run.tui, "Logged out");
        } finally {
          await run.done();
        }
      },
      JOURNEY_MS,
    );
  }

  it(
    "/source: both sources, Enter switches with a reconnect, h rechecks",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "/source");
        await expectScreen(run.tui, "sources — active gateway switch");
        await expectScreen(run.tui, "rccs · platform ✗");
        const frame = await expectScreen(run.tui, "ai4s · platform ✗");
        // The keyless health probe of a `.invalid` address: its words and time vary by host.
        checkGolden("connect-sources.120x40", frame.replace(/✗ \([^)]*\)/gu, "✗ (…)"));
        run.tui.send(KEYS.down);
        await run.tui.pump(300);
        run.tui.send(KEYS.enter);
        expect(await until(() => run.calls().includes("r4 source use ai4s"))).toBe(true);
        await expectScreen(run.tui, "reconnecting");
        const lists = (): number => run.calls().filter((line) => line === "r4 source list --json --remote").length;
        expect(await until(() => lists() >= 2)).toBe(true);
        const before = lists();
        run.tui.send("h");
        expect(await until(() => lists() > before)).toBe(true);
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/job <id>: the job's viewer (2026-12-24, lane runs: it was the classic attempt timeline overlay)",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "/job fx-job-1");
        await expectScreen(run.tui, "▤ job fx-job-1");
        const frame = await expectScreen(run.tui, "attempts (1)");
        expect(frame).not.toContain("attempt timeline");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/clear empties the Thread",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "hello there");
        await expectScreen(run.tui, "FIXTURE-REPLY");
        await type(run.tui, "/clear");
        const gone = await until(() => !run.tui.screen.dump().includes("hello there"));
        expect(gone).toBe(true);
        expect(run.tui.screen.dump()).not.toContain("FIXTURE-REPLY");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/btw: the side question's answer on a page, and no new Thread turn",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "/btw what is 2+2");
        await expectScreen(run.tui, "FIXTURE-BTW-ANSWER: 4");
        await expectScreen(run.tui, "not recorded");
        // 2026-12-25: a viewer beside the chat; Esc closes it, bare /btw shows it again.
        run.tui.send(KEYS.esc);
        expect(await until(() => !run.tui.screen.dump().includes("FIXTURE-BTW-ANSWER: 4"))).toBe(true);
        await type(run.tui, "/btw");
        await expectScreen(run.tui, "FIXTURE-BTW-ANSWER: 4");
        expect(run.tui.screen.dump()).not.toContain("FIXTURE-REPLY");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/fork reaches the bridge with shell2's session (never 'no active session')",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "hello");
        await expectScreen(run.tui, "FIXTURE-REPLY");
        await type(run.tui, "/fork");
        // The fixture has no session.fork: its refusal proves the RPC was made.
        await expectScreen(run.tui, "fork failed");
        expect(run.frames()).not.toContain("no active session");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "Ctrl+P: no removed key, no Research pane",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        run.tui.send(CTRL_P);
        const frame = await expectScreen(run.tui, "Type a command");
        await run.tui.pump(800);
        const shown = run.tui.screen.dump();
        for (const text of ["[ctrl+q]", "F12", "Open pane: Research"]) expect(shown).not.toContain(text);
        expect(frame).toContain("Open");
        run.tui.send("cancel job");
        await run.tui.pump(800);
        expect(run.tui.screen.dump()).not.toContain("Cancel job (selected");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/changes: the Changes page (session edits and the working tree)",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "/changes");
        // Lane knowledge, 2026-12-24 (audit D1): a page of the next shell,
        // no longer the classic list overlay titled "session changes".
        await expectScreen(run.tui, "› Changes");
        await expectScreen(run.tui, "SESSION EDITS (1)");
        expect(run.tui.screen.dump()).not.toContain("› Library");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/status: who is signed in, the endpoints, the operations",
    async () => {
      const run = await start();
      try {
        await idle(run.tui);
        await type(run.tui, "/status");
        await expectScreen(run.tui, "probe-user");
        await expectScreen(run.tui, "endpoints ready");
        const frame = await expectScreen(run.tui, "platform check");
        expect(frame).toContain("umrs");
      } finally {
        await run.done();
      }
    },
    JOURNEY_MS,
  );
});
