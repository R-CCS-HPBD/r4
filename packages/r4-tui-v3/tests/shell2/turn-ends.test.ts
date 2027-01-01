/**
 * How the runtime ends things (2026-12-25): a backgrounded turn says how it
 * ended, a remote turn sends what waited behind it, two `!command`s are
 * two, and a reply for a session that was left changes no fact.
 */

import { describe, expect, test } from "bun:test";
import { runLocalShell, stopNewestLocalShell } from "../../src/lib/local-shell";
import { BackgroundWork } from "../../src/shell2/commands/background";
import { BACKGROUND_DONE, BACKGROUND_FAILED, BACKGROUND_STOPPED, SessionRuntime } from "../../src/shell2/state/runtime";
import { AGENT_STOPPED_NOTICE } from "../../src/shell2/state/status-words";
import type { WireNotice } from "../../src/shell2/state/wire-notices";
import { FakeBridge, initResult, settle } from "./helpers";

const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};

async function rig(session: Record<string, unknown> = {}) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(session);
  const notices: WireNotice[] = [];
  const clock = { at: 1_000_000 };
  const runtime = new SessionRuntime({ bridge, now: () => clock.at, onNotice: (notice) => void notices.push(notice), remoteTiming: { turnMs: 5, idleMs: 5 } });
  await runtime.start();
  await tick();
  const last = (method: string) => bridge.requests.findLast((made) => made.method === method)!;
  const sends = (): unknown[] => bridge.requests.filter((made) => made.method === "send_message").map((made) => made.params.text);
  const said = (): string[] => notices.map((notice) => notice.text);
  return { bridge, runtime, clock, last, sends, said };
}

describe("a turn sent to the background", () => {
  test("finished: said as before", async () => {
    const r = await rig();
    r.runtime.submit("go");
    r.runtime.background();
    r.last("send_message").resolve({ response: "ok" });
    await tick();
    expect(r.said()).toEqual([BACKGROUND_DONE]);
  });

  test("failed, or cut by a bridge that ended: not said to have finished", async () => {
    const failed = await rig();
    failed.runtime.submit("go");
    failed.runtime.background();
    failed.last("send_message").reject(new Error("model failed"));
    await tick();
    expect(failed.said()).toEqual([BACKGROUND_FAILED]);

    const cut = await rig();
    cut.runtime.submit("go");
    cut.runtime.background();
    cut.bridge.emit("exit", new Error("fx"));
    cut.last("send_message").reject(new Error("bridge exited"));
    await tick();
    // 2026-12-30 (rubric-13): that the agent stopped is said first, once.
    expect(cut.said()).toEqual([AGENT_STOPPED_NOTICE, BACKGROUND_FAILED]);
  });

  // Keys C2: `/bg` answered "no background work" while such a turn ran.
  test("`/bg` lists it once while it runs, and how it ended", async () => {
    const work = new BackgroundWork();
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const clock = { at: 1_000_000 };
    const runtime = new SessionRuntime({ bridge, now: () => clock.at, onBackground: (message) => work.turn(message, clock.at, () => clock.at) });
    await runtime.start();
    await tick();
    runtime.submit("fit the residuals");
    runtime.background();
    runtime.background();
    expect(work.list().map((task) => [task.kind, task.label, task.status])).toEqual([["turn", "fit the residuals", "running"]]);
    clock.at += 7_000;
    bridge.requests.findLast((made) => made.method === "send_message")!.reject(new Error("model failed"));
    await tick();
    expect(work.list()).toMatchObject([{ status: "failed", endedAt: 1_007_000 }]);
  });

  test("stopped: said so", async () => {
    const r = await rig();
    r.runtime.submit("go");
    r.runtime.background();
    r.runtime.stop();
    r.last("send_message").resolve({ response: "", cancelled: true });
    await tick();
    expect(r.said()).toEqual([BACKGROUND_STOPPED]);
  });
});

test("a remote turn: nothing is said when it is only queued; when it ends the waiting message goes out", async () => {
  const r = await rig({ venue: "umrs", web_access: { mode: "off" } });
  r.runtime.submit("go");
  r.runtime.background();
  r.last("send_message").resolve({ remote: true, queued: true, state: { session: { id: r.runtime.sessionId, venue: "umrs" }, messages: [] } });
  await tick();
  expect(r.said()).toEqual([]);
  r.runtime.submit("second");
  expect(r.sends()).toEqual(["go"]);
  await Bun.sleep(20);
  const messages = [{ role: "user", content: "go" }, { role: "assistant", content: "ok" }];
  r.last("session.venue_sync").resolve({ adopted: true, runtime: { phase: "idle" }, venue_state: "running", state: { session: { id: r.runtime.sessionId, venue: "umrs" }, total_messages: 2, messages } });
  await tick();
  expect(r.said()).toEqual([BACKGROUND_DONE]);
  expect(r.sends()).toEqual(["go", "second"]);
  expect(r.runtime.queued()).toEqual([]);
  await r.runtime.shutdown();
});

describe("two `!command`s at once", () => {
  test("the end of one leaves the other on the live line; the newest is named", async () => {
    const { runtime } = await rig();
    const first = runtime.shellStarted("make test");
    const second = runtime.shellStarted("sleep 5");
    expect(runtime.chrome().shell?.command).toBe("sleep 5");
    runtime.shellEnded(second);
    expect(runtime.shellRunning()).toBe(true);
    expect(runtime.chrome().shell?.command).toBe("make test");
    runtime.shellEnded(first);
    expect(runtime.shellRunning()).toBe(false);
  });

  test("Ctrl+C stops the newest alone; again, the one before it", async () => {
    const older = runLocalShell("sleep 30");
    const newer = runLocalShell("sleep 30");
    await Bun.sleep(100);
    expect(stopNewestLocalShell()).toBe(true);
    expect((await newer).interrupted).toBe(true);
    expect(await Promise.race([older.then(() => "ended"), Bun.sleep(150).then(() => "runs")])).toBe("runs");
    expect(stopNewestLocalShell()).toBe(true);
    expect((await older).interrupted).toBe(true);
    expect(stopNewestLocalShell()).toBe(false);
  });
});

describe("the worktree in the footer", () => {
  const inside = { worktrees: [{ id: "fx-fit" }], current: "fx-fit" };

  test("a reply for the session that was left is not the next one's", async () => {
    const r = await rig();
    void r.runtime.request("worktree.list");
    const late = r.last("worktree.list");
    r.bridge.emit("init_state", initResult({ id: "fx-2" }));
    expect(r.runtime.sessionId).toBe("fx-2");
    late.resolve(inside);
    await tick();
    expect(r.runtime.exceptions()).toEqual([]);
  });

  test("a read that failed is asked again by the next status poll, one that worked is not", async () => {
    const r = await rig();
    const poll = async (settleRead: (made: FakeBridge["requests"][number]) => void): Promise<void> => {
      r.clock.at += 31_000;
      void r.runtime.pollStatus();
      await tick();
      r.last("get_status").resolve({});
      await tick();
      settleRead(r.last("worktree.list"));
      await tick();
    };
    const reads = (): number => r.bridge.requests.filter((made) => made.method === "worktree.list").length;
    await poll((made) => made.reject(new Error("bridge request timed out")));
    await poll((made) => made.resolve(inside));
    expect(reads()).toBe(2);
    expect(r.runtime.exceptions()).toEqual(["wt:fx-fit"]);
    await poll(() => undefined);
    expect(reads()).toBe(2);
  });
});
