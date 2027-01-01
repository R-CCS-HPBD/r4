/**
 * shell2 in a real PTY against the fixture bridge: honest status (UX
 * review 2026-12-30, findings tui-next persona-16, rubric-26, rubric-11,
 * rubric-12, rubric-13, rubric-14, rubric-18; decisions D3, D4, D6, D8).
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-ux-status.test.ts
 */

import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const ESC = "\x1b";
const CTRL_C = "\x03";
const CTRL_U = "\x15";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function spawn(env: Record<string, string> = {}, cols = 80, rows = 24): Promise<TuiProcess> {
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

/** The frame as one line: a sentence the screen wraps is still found. */
function flat(frame: string): string {
  return frame.replace(/\s+/gu, " ");
}

function out(command: string, args: string[]): string {
  return spawnSync(command, args, { encoding: "utf8" }).stdout ?? "";
}

/** The fixture bridge processes this test started: descendants of this
 * process only, so a journey of another run is never touched. */
function fixtureBridges(): number[] {
  const found: number[] = [];
  const queue = [process.pid];
  for (let at = 0; at < queue.length && at < 200; at += 1) {
    for (const pid of out("pgrep", ["-P", String(queue[at])]).split("\n").filter(Boolean).map(Number)) {
      queue.push(pid);
      if (out("ps", ["-o", "command=", "-p", String(pid)]).includes("fixture-bridge/server.ts")) found.push(pid);
    }
  }
  return found;
}

const d = RUN ? describe : describe.skip;

d("shell2 honest status at 80x24 (fixture bridge)", () => {
  it(
    "signed in: the first screen says so, and the header keeps the account in every frame (persona-16, rubric-26)",
    async () => {
      // Every snapshot names the account, as a real bridge's do (`ux-shell2-identity.ts`).
      const tui = await spawn({ R4_PTY_FIXTURE_PAGES: "1", R4_PTY_FIXTURE_ACCOUNT: "probe-user" }, 120, 30);
      try {
        const first = await expectScreen(tui, "signed in as probe-user");
        expect(first.split("\n")[0]).toContain("probe-user");
        await run(tui, "hello");
        await expectScreen(tui, "FIXTURE-REPLY");
        const seen: string[] = [];
        for (let beat = 0; beat < 40; beat += 1) {
          seen.push(tui.screen.dump().split("\n")[0] ?? "");
          await pause(200);
        }
        for (const header of seen) expect(header).toContain("probe-user");
        await run(tui, "/status");
        const status = await expectScreen(tui, "session mode");
        // One row per thing: the page had two rows named `mode`.
        expect(status).toMatch(/connection\s+fixture/u);
        expect(status).toMatch(/session mode\s+chat/u);
        expect(status).not.toMatch(/^\W*mode\s+(?:chat|fixture)/mu);
        expect(status).toMatch(/local agent\s+running/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "signed out: the first screen says so; bare /login lists the ways to sign in, whole at 80 columns (rubric-11)",
    async () => {
      const tui = await spawn({ R4_PTY_FIXTURE_AUTH: "none" });
      try {
        const first = flat(await expectScreen(tui, "signed out: the platform's models"));
        expect(first).toContain("Type /connect to sign in, or /login for the steps");
        await run(tui, "/login");
        const steps = await expectScreen(tui, "You are signed out");
        expect(flat(steps)).toContain("the administrator of your R4 platform issues it");
        expect(steps).toContain("/connect");
        expect(steps).toContain("/login <token>");
        expect(steps).toContain("r4 auth login --api-key-stdin");
        expect(steps).not.toContain("--api-key <token>");
        expect(steps).not.toContain("…");
        tui.send(ESC);
        await expectScreen(tui, "Message R4…");
        // With a space the command still waits for the token, and its hint fits.
        tui.send("/login ");
        const hint = await expectScreen(tui, "/login <token> — your login token");
        expect(hint).toContain("bare /login lists the ways to sign in");
        expect(hint).not.toContain("toke…");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "offline: one word, no invitation to chat, and a refused send leaves a line that stays (rubric-12)",
    async () => {
      const tui = await spawn({ R4_TUI_BACKEND: "offline" });
      try {
        const first = await expectScreen(tui, "offline: no backend.");
        expect(flat(first)).toContain("To chat, quit and start r4 again with a backend");
        expect(first).not.toContain("Type to chat");
        expect(first).not.toContain("demo");
        expect(first).not.toContain("no bridge");
        expect(first.split("\n").at(-1) ?? first).not.toContain("bridge");
        await run(tui, "hello offline");
        const refused = await expectScreen(tui, "offline: not sent");
        expect(flat(refused)).toContain("your text is kept. To chat, quit and start r4 again with a backend");
        expect(refused).toContain("› hello offline");
        // Still there seconds later: it goes with the next key, not by itself.
        await pause(4_000);
        const later = tui.screen.dump();
        expect(later).toContain("offline: not sent");
        expect(later).toContain("› hello offline");
        tui.send(CTRL_U);
        await pause(300);
        await run(tui, "/run");
        const page = await expectScreen(tui, "not available offline");
        expect(page).not.toContain("f5 retry");
        expect(page).not.toContain("no bridge");
        expect(page).toContain("esc close");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "the agent ends: plain words and the key that restarts; Enter starts it again (rubric-13)",
    async () => {
      const tui = await spawn({}, 100, 30);
      try {
        await expectScreen(tui, "Message R4…");
        await run(tui, "hello");
        await expectScreen(tui, "FIXTURE-REPLY");
        const bridges = fixtureBridges();
        expect(bridges.length).toBeGreaterThan(0);
        for (const pid of bridges) process.kill(pid);
        const down = await expectScreen(tui, "✗ agent stopped");
        expect(flat(down)).toContain("the local agent stopped · press Enter on an empty line to start it again");
        expect(down).not.toContain("bridge down");
        expect(down).not.toContain("enter retry");
        tui.send(KEYS.enter);
        await expectScreen(tui, "starting the agent again");
        await pause(1_500);
        const up = tui.screen.dump();
        expect(up).not.toContain("✗ agent stopped");
        await run(tui, "after the restart");
        await expectScreen(tui, "FIXTURE-REPLY");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "unread notices name the command that lists them (rubric-14)",
    async () => {
      const tui = await spawn();
      try {
        await expectScreen(tui, "Message R4…");
        await run(tui, "/nosuchcommand arg");
        await pause(800);
        // Any key: the error toast goes, the count stays.
        tui.send(CTRL_U);
        const counted = await expectScreen(tui, "/log: 1 notice");
        expect(counted.split("\n").at(-1) ?? "").toContain("/log: 1 notice");
        await run(tui, "/log");
        await expectScreen(tui, "Console notices");
        tui.send(ESC);
        await pause(1_300);
        expect(tui.screen.dump()).not.toContain("notice");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("plain mode status and help (fixture bridge)", () => {
  it(
    "the start names model, mode and sign-in and how to use the mode; /help answers; lines are printed once (rubric-18)",
    async () => {
      const tui = await spawn({ R4_TUI_PLAIN: "1" }, 100, 40);
      try {
        const start = await expectScreen(tui, "type a message and press Enter to send it");
        expect(start).toMatch(/^fixture-model · chat · signed in/mu);
        expect(start).toContain("/help: these lines");
        tui.send(`hello${KEYS.enter}`);
        const replied = await expectScreen(tui, "FIXTURE-REPLY");
        // The terminal echoed the line: no second ` › hello` row.
        expect(replied.match(/hello/gu)).toHaveLength(1);
        tui.send(`/help${KEYS.enter}`);
        await pause(800);
        const helped = tui.screen.dump();
        expect(helped.match(/type a message and press Enter to send it/gu)).toHaveLength(2);
        expect(helped).not.toContain("not in plain mode");
        tui.send(`fx approve${KEYS.enter}`);
        const asking = await expectScreen(tui, "or /reject");
        expect(asking.match(/Run shell command: echo fixture-approval-probe/gu)).toHaveLength(1);
        tui.send(`3${KEYS.enter}`);
        await expectScreen(tui, "APPROVAL-TURN-END");
        tui.send(`/status${KEYS.enter}`);
        await expectScreen(tui, "that command is not in plain mode. It has /help, /stop, /reject and /quit");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "Ctrl+C in a reply: no key or command plain mode lacks is named, and the next message is answered (rubric-18)",
    async () => {
      const tui = await spawn({ R4_TUI_PLAIN: "1" }, 100, 40);
      try {
        await expectScreen(tui, "type a message and press Enter to send it");
        tui.send(`fx slow${KEYS.enter}`);
        await pause(1_500);
        tui.send(CTRL_C);
        await pause(2_000);
        const stopped = tui.screen.dump();
        expect(stopped).not.toContain("/log");
        expect(stopped).not.toContain("enter restarts");
        // One name per thing: `the local agent`, as on the full screen.
        expect(stopped).toContain("the local agent stopped");
        expect(stopped).not.toContain("bridge");
        tui.send(`again${KEYS.enter}`);
        const answered = await expectScreen(tui, "FIXTURE-REPLY");
        expect(answered).not.toContain("/log");
        // The terminal echoed the line: it is not printed again when its turn starts.
        expect(answered).not.toContain("› again");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
