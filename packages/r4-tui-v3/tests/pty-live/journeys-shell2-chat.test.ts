/**
 * shell2 chat parity in a real PTY against the fixture bridge (2026-12-04,
 * lane L3 of the shell2 parity plan): the remote turn, the remote Ask and
 * approval, the sandbox and sign-in exceptions, and a new session from the
 * Sessions page — what the classic chat did and shell2 did not.
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-chat.test.ts
 */

import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const CTRL_K = "\x0b";
const CTRL_N = "\x0e";
const FRONTEND = { R4_PTY_FIXTURE_VENUE: "frontend" };

function spawnShell2(cols: number, rows: number, env: Record<string, string> = {}): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env } });
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function idle(tui: TuiProcess): Promise<string> {
  await expectScreen(tui, "fixture-model via");
  return expectScreen(tui, "Message R4…");
}

async function send(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

const footer = (frame: string): string => frame.split("\n").at(-1) ?? "";

/** Wait for a trace line of the fixture bridge (R4_PTY_FIXTURE_LOG) holding `needle`. */
async function traced(log: string, needle: string, timeoutMs = 10_000): Promise<string> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    let text = "";
    try {
      text = readFileSync(log, "utf8");
    } catch {
      text = "";
    }
    const line = text.split("\n").find((one) => one.includes(needle));
    if (line) return line;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no trace line with ${needle}`);
}

async function withLog<T>(run: (log: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "r4-pty-shell2-chat-"));
  try {
    return await run(join(dir, "bridge.log"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const d = RUN ? describe : describe.skip;

d("shell2 chat parity (fixture bridge)", () => {
  for (const [cols, rows] of [
    [120, 40],
    [80, 24],
  ] as const) {
    it(
      `a remote turn is watched until the worker's reply lands at ${cols}x${rows} (C1)`,
      async () => {
        const tui = await spawnShell2(cols, rows, FRONTEND);
        try {
          await idle(tui);
          await send(tui, "fx remote");
          await expectScreen(tui, "› fx remote");
          await expectScreen(tui, "REMOTE-TURN-DONE");
        } finally {
          await tui.snap(`shell2-chat-remote-${cols}x${rows}`);
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }

  it(
    "a remote worker's question is a dock card; 1 answers it (C2)",
    async () => {
      const tui = await spawnShell2(120, 40, { ...FRONTEND, R4_PTY_FIXTURE_ASK: "remote" });
      try {
        await idle(tui);
        await expectScreen(tui, "Which fixture dataset should the remote worker use?");
        tui.send("1");
        await expectScreen(tui, "remote worker got the answer");
      } finally {
        await tui.snap("shell2-chat-remote-ask");
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a remote tool approval is a dock card; y sends venue_decide once (C3)",
    async () => {
      await withLog(async (log) => {
        const tui = await spawnShell2(120, 40, { ...FRONTEND, R4_PTY_FIXTURE_ASK: "remote-approval", R4_PTY_FIXTURE_LOG: log });
        try {
          await idle(tui);
          await expectScreen(tui, "write results/remote.csv on the remote worker");
          tui.send("y");
          const line = await traced(log, '"session.venue_decide"');
          expect(line).toContain('"decision":"once"');
          expect(line).toContain('"approval_id":"a-fx-1"');
        } finally {
          await tui.snap("shell2-chat-remote-approval");
          await tui.kill();
        }
      });
    },
    JOURNEY_MS,
  );

  it(
    "sandbox off is said in the Thread and on the footer (C7)",
    async () => {
      const tui = await spawnShell2(120, 40, { R4_PTY_FIXTURE_SANDBOX: "off" });
      try {
        // The note fills the Thread: the idle banner is not drawn.
        await expectScreen(tui, "Message R4…");
        const frame = await expectScreen(tui, "Sandbox off");
        expect(frame).toContain("Sandbox off: shell, Python and MCP servers run with your full permissions.");
        expect(footer(frame)).toContain("sandbox off");
      } finally {
        await tui.snap("shell2-chat-sandbox-off");
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a bridge with no credential says signed out on the footer (CN5)",
    async () => {
      const tui = await spawnShell2(120, 40, { R4_PTY_FIXTURE_AUTH: "none" });
      try {
        await idle(tui);
        const frame = await expectScreen(tui, "signed out");
        expect(footer(frame)).toContain("signed out");
      } finally {
        await tui.snap("shell2-chat-signed-out");
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "^N on the Sessions page starts a new session; the old one is listed (C4)",
    async () => {
      const tui = await spawnShell2(120, 40, { R4_PTY_FIXTURE_SESSIONS: "3" });
      try {
        await idle(tui);
        await send(tui, "hello");
        await expectScreen(tui, "FIXTURE-REPLY");
        tui.send(CTRL_K);
        await expectScreen(tui, "Sessions");
        tui.send(CTRL_N);
        const fresh = await expectScreen(tui, "new session started");
        const thread = await tui.waitFor("Message R4…", 10_000);
        expect(thread).not.toContain("› hello");
        expect(fresh).not.toContain("FIXTURE-REPLY");
        tui.send(CTRL_K);
        await expectScreen(tui, "fixture session");
      } finally {
        await tui.snap("shell2-chat-new-session");
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
