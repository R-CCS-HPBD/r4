/**
 * shell2's runtime on the real bridge client (lane UX-S1): a
 * `CompanionBridgeClient` whose bridge process is the fixture bridge of the
 * pty-live tier (tests/pty-live/fixture-bridge/server.ts), so the lines
 * cross a real pipe, the client's router and its request promises. No PTY:
 * this runs in the default suite.
 *
 * Hermetic: the interpreter is the fixture's shim in a scratch home; the
 * environment is put back afterwards.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { renderText } from "../../../r4-console-core/src/render/index";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { CompanionBridgeClient } from "../../src/bridge/jsonl-client";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { type FixtureHome, createFixtureHome } from "../pty-live/fixture-bridge/fixture";

/** The fixture's variables this test sets. PATH and HOME stay the run's own. */
const NAMES = ["R4_TUI_PYTHON", "R4_TUI_WORKSPACE"] as const;
const saved = new Map<string, string | undefined>();
let home: FixtureHome | null = null;

beforeAll(() => {
  home = createFixtureHome(process.execPath);
  for (const name of NAMES) {
    saved.set(name, process.env[name]);
    process.env[name] = home.env[name];
  }
});

afterAll(() => {
  for (const name of NAMES) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  home?.cleanup();
});

async function until(done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  if (!done()) throw new Error("timed out waiting for the fixture bridge");
}

describe("shell2 runtime on CompanionBridgeClient and the fixture bridge", () => {
  it(
    "boots into the bridge's session, streams a turn and shows a typed 429",
    async () => {
      const bridge = new CompanionBridgeClient();
      const runtime = new SessionRuntime({ bridge });
      try {
        await runtime.start();
        expect(runtime.status).toBe("up");
        expect(runtime.sessionId).toMatch(/^fx-\d+$/);
        expect(runtime.view().session.model).toBe("fixture-model");
        expect(runtime.view().stale).toBe(false);

        expect(runtime.submit("fx fail")).toBe("sent");
        expect(runtime.busy()).toBe(true);
        await until(() => !runtime.busy());

        const turn = turnsOf(runtime.view()).at(-1);
        expect(turn?.user).toBe("fx fail");
        expect(turn?.status).toBe("failed");
        expect(turn?.blocks.map((block) => block.kind)).toEqual(["context", "text", "tool", "error"]);
        expect(turn?.blocks.at(-1)?.error?.kind).toBe("rate_limit");
        expect(runtime.status).toBe("up");
        expect(runtime.view().dropped).toBe(0);
        const text = renderText(runtime.view(), 80, { now: Date.now() });
        expect(text).toContain("✓ file_read data/picks.csv · 40 lines");
        expect(text).toContain("R4 and your session are fine");
      } finally {
        await runtime.shutdown();
      }
    },
    30_000,
  );

  it(
    "Esc Esc on the wire: a stopped turn closes, and what was queued comes back unsent (rubric-22)",
    async () => {
      const bridge = new CompanionBridgeClient();
      const stops: string[][] = [];
      const runtime = new SessionRuntime({ bridge, onStopped: (_end, returned) => stops.push([...returned]) });
      try {
        await runtime.start();
        runtime.submit("fx slow");
        await until(() => turnsOf(runtime.view()).at(-1)?.blocks.some((block) => block.kind === "text") ?? false);
        expect(runtime.submit("after the stop")).toBe("queued");
        expect(runtime.stop()).toBe(true);
        await until(() => !runtime.busy());
        expect(turnsOf(runtime.view()).map((turn) => turn.status)).toEqual(["stopped"]);
        expect(stops).toEqual([["after the stop"]]);
        expect(runtime.queued()).toEqual([]);
        // Ctrl+Enter still means: stop, then send what is queued.
        runtime.submit("fx slow");
        await until(() => turnsOf(runtime.view()).at(-1)?.blocks.some((block) => block.kind === "text") ?? false);
        runtime.submit("sent now");
        expect(runtime.sendQueuedNow()).toBe(true);
        await until(() => turnsOf(runtime.view()).length === 3 && !runtime.busy());
        expect(turnsOf(runtime.view()).at(-1)?.user).toBe("sent now");
        expect(stops.length).toBe(1);
      } finally {
        await runtime.shutdown();
      }
    },
    30_000,
  );
});
