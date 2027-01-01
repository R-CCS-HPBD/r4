/**
 * pty-live journeys for the classic console's status and first run (UX
 * review 2026-12-30, decisions D3, D4, D6, D9; findings tui-classic-
 * rubric-07, -14, -15, -16, -17 and persona-12). The real dev TUI in a real
 * PTY, at 80x24 and 120x40.
 *
 * What the review saw on the base, each pinned below:
 *  - the demo adapter: "gw:connected umrs:connected" in the status bar, the
 *    live title, sample endpoints with no mark, and a reply that quoted the
 *    app's own "[Project context] …" preamble;
 *  - the first live screen: jargon on the title, no first task in the chat;
 *  - signed out: only "? · signed-out" in the status bar;
 *  - /connect: "connect — probe-user", Login and Log out together;
 *  - "fx fail": "✓ done (1 action)" under a 429, header "chat down", status
 *    bar stuck on "● companion: last: file_read";
 *  - a killed bridge: a "!" in the tab strip, nothing said, and the next
 *    reply came from a process that did not know the conversation.
 *
 * R4_PTY_LIVE=1 bun test tests/pty-live/journeys-ux-classic-status.test.ts
 */

import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { spawnTui, KEYS, type SpawnOptions, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
const F5 = "\x1b[15~";
const SIZES: Array<[number, number]> = [
  [80, 24],
  [120, 40],
];

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

/** The status bar: the last painted row. */
function statusBar(frame: string): string {
  return frame.split("\n").filter((line) => line.trim()).at(-1) ?? "";
}

/** Spawn, read the title screen, leave it. Returns the title frame. */
async function boot(opts: SpawnOptions): Promise<{ tui: TuiProcess; title: string }> {
  const tui = await spawnTui(opts);
  const title = await expectScreen(tui, "esc to skip this title screen", 20_000);
  tui.send(KEYS.esc);
  await expectScreen(tui, "F12 help", 20_000);
  return { tui, title };
}

async function submit(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, text.replace(/^\//, ""), 5_000);
  await tui.pump(200);
  tui.send(KEYS.enter);
}

async function journey(
  name: string,
  opts: SpawnOptions,
  steps: (tui: TuiProcess, title: string) => Promise<void>,
): Promise<void> {
  const { tui, title } = await boot(opts);
  try {
    await steps(tui, title);
  } finally {
    await tui.snap(`ux-classic-${name}-${opts.cols}x${opts.rows}`);
    await tui.kill();
  }
}

/** The environment of a process: `/proc` on Linux (procps prints none
 * with `-o`: the CI runner found no bridge to kill, 2027-01-01), else
 * the `ps eww` line of macOS. */
function processEnv(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf8");
  } catch {
    return Bun.spawnSync(["ps", "eww", "-o", "command=", "-p", String(pid)]).stdout.toString();
  }
}

/** Kill the fixture bridge of the TUI that carries `mark` in its env. */
function killBridge(mark: string): number {
  const ps = Bun.spawnSync(["ps", "-ax", "-o", "pid=,command="]).stdout.toString();
  const pids = ps
    .split("\n")
    .filter((line) => line.includes("fixture-bridge/server.ts"))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => pid > 0 && processEnv(pid).includes(`UX_CLASSIC_MARK=${mark}`));
  for (const pid of pids) process.kill(pid);
  return pids.length;
}

suite("classic console: honest status and first run (UX review 2026-12-30)", () => {
  it(
    "60x20 title: fewer words, no command or key cut mid-word",
    async () => {
      const tui = await spawnTui({ fixture: true, cols: 60, rows: 20 });
      try {
        const title = await expectScreen(tui, "esc to skip the title · /help", 20_000);
        expect(title).toContain("/project list · /workflow · /job list");
        expect(title).toContain("Ctrl+P all commands");
        expect(title).toContain("enter to send or begin");
      } finally {
        await tui.snap("ux-classic-title-60x20");
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  for (const [cols, rows] of SIZES) {
    it(
      `${cols}x${rows} demo adapter: labelled on the title, the status bar, the pane and in the reply`,
      () =>
        journey("demo", { cols, rows }, async (tui, title) => {
          expect(title).toContain("DEMO: sample data");
          // First steps that work on sample data: /project, /workflow and
          // /job all answer "requires a live backend" here.
          expect(title).toContain("/endpoints");
          expect(title).not.toMatch(/\/project|\/workflow|\/job/);
          const chat = await expectScreen(tui, "DEMO DATA");
          expect(statusBar(chat)).toContain("not connected");
          expect(chat).not.toMatch(/:connected|gw:|umrs:/);
          await submit(tui, "hello offline");
          const reply = await expectScreen(tui, "was not sent");
          expect(reply).toContain("no model is connected");
          expect(reply).not.toContain("[Project context]");
          expect(reply).not.toContain("cannot upload");
          tui.send(F5);
          const pane = await expectScreen(tui, "Sample data");
          expect(statusBar(pane)).toContain("DEMO DATA");
          tui.send(KEYS.esc);
          await tui.pump(400);
          // The advertised command does something here.
          await submit(tui, "/endpoints");
          const listed = await expectScreen(tui, "Jobs, endpoints and workflows");
          expect(listed).toContain("endpoints (2)");
          expect(listed).not.toMatch(/requires? a live backend/);
        }),
      JOURNEY_MS,
    );

    it(
      `${cols}x${rows} first live screen: plain first steps, the account in words, /connect says who`,
      () =>
        journey("first", { fixture: true, cols, rows }, async (tui, title) => {
          expect(title).toContain("Type a question and press Enter");
          expect(title).not.toMatch(/pane verbs|selectable overlays|IS the help/);
          const chat = await expectScreen(tui, "First steps: Type a question");
          expect(chat).toContain("/tour");
          await expectScreen(tui, "API key only (fixture)");
          expect(statusBar(tui.screen.dump())).not.toMatch(/key-only|\? ·|srch|gw:/);
          await submit(tui, "/connect");
          const menu = await expectScreen(tui, "Sign-in: signed in as probe-user");
          expect(menu).toContain("Sign out of the active profile");
          expect(menu).toContain("Check again who is signed in");
        }),
      JOURNEY_MS,
    );

    it(
      `${cols}x${rows} signed out: the transcript says so with the command; /connect offers no Sign out`,
      () =>
        journey("signed-out", { fixture: true, cols, rows, extraEnv: { R4_PTY_FIXTURE_AUTH: "none" } }, async (tui) => {
          // The greeting row is on screen at every size; the transcript row
          // too where the transcript has the room.
          const chat = await expectScreen(tui, "Not signed in: type /connect to sign in");
          if (rows >= 40) expect(chat).toContain("You are not signed in. Type /connect to sign in, or /login <token>.");
          expect(statusBar(await expectScreen(tui, "not signed in"))).toContain("not signed in");
          await submit(tui, "/connect");
          const menu = await expectScreen(tui, "Sign-in: not signed in");
          expect(menu).toContain("Sign in with a token");
          expect(menu).not.toContain("Sign out");
        }),
      JOURNEY_MS,
    );
  }

  it(
    "fx fail: the turn is marked failed, the label says rate limited, the status bar returns to the account",
    () =>
      journey("fail", { fixture: true, cols: 120, rows: 40 }, async (tui) => {
        await expectScreen(tui, "fixture-model", 20_000);
        await submit(tui, "fx fail");
        const failed = await expectScreen(tui, "✗ turn failed (1 action)");
        expect(failed).toContain("✗ rate limited");
        expect(failed).toContain("see your quota with /quota, or pick another model with /models");
        expect(failed).not.toMatch(/✓ done|chat down|owner-scoped/);
        const bar = statusBar(await expectScreen(tui, "API key only (fixture)"));
        expect(bar).not.toContain("last: file_read");
      }),
    JOURNEY_MS,
  );

  it(
    "a killed backend: a row says it stopped; the next message restarts it and a row says what was lost",
    () => {
      const mark = `m${process.pid}x${Date.now()}`;
      return journey("bridge-exit", { fixture: true, cols: 120, rows: 40, extraEnv: { UX_CLASSIC_MARK: mark } }, async (tui) => {
        await expectScreen(tui, "fixture-model", 20_000);
        await submit(tui, "hello");
        await expectScreen(tui, "FIXTURE-REPLY (prior turns: 0)");
        expect(killBridge(mark)).toBeGreaterThan(0);
        const stopped = await expectScreen(tui, "The R4 backend process stopped.");
        expect(stopped).toContain("your next message starts it again");
        expect(stopped.split("\n")[0]).toContain("!");
        await submit(tui, "hello after kill");
        const back = await expectScreen(tui, "R4 backend restarted with a new session");
        expect(back.replace(/\s+/g, " ")).toContain("does not know the earlier messages of this tab");
        await expectScreen(tui, "hello after kill");
        await tui.pump(1_500);
        expect(tui.screen.dump().split("\n")[0]).not.toContain("!");
      });
    },
    JOURNEY_MS,
  );
});
