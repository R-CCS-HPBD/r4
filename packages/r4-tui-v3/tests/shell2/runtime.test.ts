/**
 * The per-session runtime of shell2 (lane UX-S1): bridge client → wire tap
 * → project() → reducer. The recordings of lane UX-F1 are played through a
 * fake bridge client and must fold to the state a direct replay gives.
 */

import { describe, expect, it } from "bun:test";
import { createProjection, project } from "../../../r4-console-core/src/project/index";
import { renderText } from "../../../r4-console-core/src/render/index";
import { type SessionView, applyOps, emptyViewState, sessionView, turnsOf } from "../../../r4-console-core/src/view/index";
import { BridgeRequestError } from "../../src/bridge/wire";
import { BOOT_SID, SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, T0, clock, initResult, playRecording, recording, settle } from "./helpers";

/** The recording folded with no bridge client in between. */
function direct(name: string): SessionView {
  const projection = createProjection();
  const ops = recording(name).flatMap((entry) => project(projection, entry));
  return sessionView(applyOps(emptyViewState(), ops), "fx-frozen") as SessionView;
}

async function played(name: string) {
  const bridge = new FakeBridge();
  const time = clock();
  let changes = 0;
  const runtime = new SessionRuntime({ bridge, now: time.now, onChange: () => (changes += 1) });
  await runtime.start();
  await playRecording(recording(name), bridge, runtime, (ms) => (time.state.at = ms));
  return { bridge, runtime, time, changes: () => changes };
}

async function started(session = initResult()) {
  const bridge = new FakeBridge();
  bridge.initResult = session;
  const time = clock();
  const runtime = new SessionRuntime({ bridge, now: time.now });
  await runtime.start();
  return { bridge, runtime, time };
}

function lastBlocks(runtime: SessionRuntime) {
  return turnsOf(runtime.view()).at(-1)?.blocks ?? [];
}

describe("shell2 runtime: the recordings through the bridge client", () => {
  for (const name of ["fx-rich", "fx-fail", "fx-quota"]) {
    it(`${name}: the same state as a direct replay of the wire`, async () => {
      const { runtime, changes } = await played(name);
      const want = direct(name);
      expect(runtime.sessionId).toBe("fx-frozen");
      expect(runtime.view()).toEqual(want);
      expect(renderText(runtime.view(), 80, { now: T0 + 60_000 })).toBe(renderText(want, 80, { now: T0 + 60_000 }));
      expect(changes()).toBeGreaterThan(0);
      expect(runtime.busy()).toBe(false);
    });
  }

  it("fx-rich: the answers the console gave went to the bridge", async () => {
    const { bridge } = await played("fx-rich");
    expect(bridge.sent.map((line) => Object.keys(line)[0])).toEqual(["approval_response", "ask_user_response"]);
  });

  it("fx-fail: a 429 is a rate_limit error row and the bridge stays up", async () => {
    const { runtime } = await played("fx-fail");
    const error = lastBlocks(runtime).find((block) => block.kind === "error");
    expect(error?.error?.kind).toBe("rate_limit");
    expect(runtime.status).toBe("up");
    expect(runtime.exceptions()).toEqual([]);
  });
});

describe("shell2 runtime: sending, queueing, stopping", () => {
  it("sends through the bridge and is busy until the turn answers", async () => {
    const { bridge, runtime } = await started();
    expect(runtime.submit("hello")).toBe("sent");
    expect(bridge.last().method).toBe("send_message");
    expect(bridge.last().params).toEqual({ text: "hello" });
    expect(runtime.busy()).toBe(true);
    bridge.last().resolve({ response: "hi" });
    await settle();
    expect(runtime.busy()).toBe(false);
    expect(turnsOf(runtime.view()).at(-1)?.user).toBe("hello");
  });

  it("queues behind a running turn and sends the queue in order", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("first");
    expect(runtime.submit("second")).toBe("queued");
    expect(runtime.submit("third")).toBe("queued");
    expect(runtime.queued()).toEqual(["second", "third"]);
    expect(bridge.requests).toHaveLength(1);
    bridge.last().resolve({ response: "one" });
    await settle();
    expect(bridge.last().params).toEqual({ text: "second" });
    expect(runtime.queued()).toEqual(["third"]);
  });

  it("takes the last queued message back", async () => {
    const { runtime } = await started();
    runtime.submit("first");
    runtime.submit("second");
    expect(runtime.takeBack()).toBe("second");
    expect(runtime.takeBack()).toBeUndefined();
    expect(runtime.queued()).toEqual([]);
  });

  it("refuses an empty message and a message with no bridge up", async () => {
    const { runtime } = await started();
    expect(runtime.submit("   ")).toBe("refused");
    const offline = new SessionRuntime({ bridge: null });
    await offline.start();
    expect(offline.status).toBe("offline");
    expect(offline.submit("hello")).toBe("refused");
    expect(offline.exceptions()).toEqual(["offline: no bridge"]);
    await expect(offline.request("skills.list")).rejects.toThrow("no bridge");
  });

  it("stop writes cancel_turn only while a turn runs", async () => {
    const { bridge, runtime } = await started();
    expect(runtime.stop()).toBe(false);
    runtime.submit("long one");
    expect(runtime.stop()).toBe(true);
    expect(bridge.sent).toEqual([{ cancel_turn: true }]);
  });

  it("counts the running turn's tokens from the cost lines", async () => {
    const { bridge, runtime } = await started();
    const cost = (total: number) => bridge.deliver({ type: "cost", payload: { version: 1, session_id: "fx-1", total_tokens: total } });
    cost(1_000);
    expect(runtime.liveTokens()).toBeUndefined();
    runtime.submit("count");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    cost(5_100);
    expect(runtime.liveTokens()).toBe(4_100);
  });
});

describe("shell2 runtime: a bridge that is not there", () => {
  it("an exit in a turn is one bridge_exit row; the request it failed adds none", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("doomed");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    const request = bridge.last();
    bridge.emit("exit", new Error("bridge exited"));
    request.reject(new Error("bridge exited"));
    await settle();
    const errors = lastBlocks(runtime).filter((block) => block.kind === "error");
    expect(errors.map((block) => block.error?.kind)).toEqual(["bridge_exit"]);
    expect(runtime.status).toBe("down");
    expect(runtime.exceptions()).toEqual(["✗ bridge down"]);
    expect(runtime.busy()).toBe(false);
  });

  it("a message queued behind a turn the bridge died in is sent first after the restart", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("first");
    expect(runtime.submit("queued-one")).toBe("queued");
    const request = bridge.last();
    bridge.emit("exit", new Error("bridge exited"));
    request.reject(new Error("bridge exited"));
    await settle();
    expect(runtime.status).toBe("down");
    expect(runtime.queued()).toEqual(["queued-one"]);

    await runtime.restart();
    expect(runtime.submit("newer")).toBe("queued");
    expect(bridge.requests.map((made) => made.params.text)).toEqual(["first", "queued-one"]);
    expect(runtime.queued()).toEqual(["newer"]);
    bridge.last().resolve({ response: "one" });
    await settle();
    expect(bridge.requests.map((made) => made.params.text)).toEqual(["first", "queued-one", "newer"]);
    expect(runtime.queued()).toEqual([]);
  });

  it("a message sent to a bridge that is down restarts it and goes out when it is up", async () => {
    const { bridge, runtime } = await started();
    bridge.emit("exit", new Error("bridge exited"));
    expect(runtime.submit("typed-while-down")).toBe("queued");
    expect(runtime.status).toBe("starting");
    expect(runtime.queued()).toEqual(["typed-while-down"]);
    await settle();
    expect(bridge.starts).toBe(2);
    expect(runtime.status).toBe("up");
    expect(bridge.last().params).toEqual({ text: "typed-while-down" });
    expect(runtime.queued()).toEqual([]);
  });

  it("a message sent while the bridge starts waits in the queue; a start that fails keeps it", async () => {
    const bridge = new FakeBridge();
    bridge.startError = new Error("no python");
    const runtime = new SessionRuntime({ bridge, now: () => T0 });
    const starting = runtime.start();
    expect(runtime.status).toBe("starting");
    expect(runtime.submit("early")).toBe("queued");
    await starting;
    expect(runtime.status).toBe("down");
    expect(runtime.queued()).toEqual(["early"]);
    expect(bridge.requests).toHaveLength(0);
    bridge.startError = null;
    await runtime.restart();
    expect(bridge.last().params).toEqual({ text: "early" });
  });

  it("a message never overtakes the queue", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("first");
    runtime.submit("second");
    const request = bridge.last();
    bridge.emit("exit", new Error("bridge exited"));
    request.reject(new Error("bridge exited"));
    await settle();
    expect(runtime.submit("third")).toBe("queued");
    await settle();
    expect(bridge.last().params).toEqual({ text: "second" });
    expect(runtime.queued()).toEqual(["third"]);
  });

  it("restart brings the bridge back into the session", async () => {
    const { bridge, runtime } = await started();
    bridge.emit("exit", new Error("bridge exited"));
    expect(runtime.status).toBe("down");
    await runtime.restart();
    expect(bridge.starts).toBe(2);
    expect(runtime.status).toBe("up");
    expect(runtime.view().session.state).toBe("idle");
    expect(runtime.submit("back")).toBe("sent");
  });

  it("a bridge that never starts is an error row in the Thread, typed bridge_exit", async () => {
    const bridge = new FakeBridge();
    bridge.startError = new Error("Companion bridge preflight failed (python): r4\nFirst missing import: r4.");
    const runtime = new SessionRuntime({ bridge, now: () => T0 });
    await runtime.start();
    expect(runtime.status).toBe("down");
    expect(runtime.sessionId).toBe(BOOT_SID);
    const text = renderText(runtime.view(), 100, { now: T0 });
    expect(text).toContain("✗ R4 bridge did not start: Companion bridge preflight failed (python): r4");
    expect(text).not.toContain("First missing import");
    expect(runtime.view().session.state).toBe("error");
  });

  it("a failed turn keeps the server's error type for the typed row", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("limited");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    bridge.last().reject(new BridgeRequestError("Rate limit exceeded: 429", "check /quota", "RateLimitError"));
    await settle();
    const error = lastBlocks(runtime).find((block) => block.kind === "error");
    expect(error?.error?.kind).toBe("rate_limit");
    expect(runtime.status).toBe("up");
  });

  it("shutdown detaches from the bridge and stops it", async () => {
    const { bridge, runtime } = await started();
    await runtime.shutdown();
    expect(bridge.shutdowns).toBe(1);
    expect(bridge.listenerCount("event")).toBe(0);
    expect(bridge.listenerCount("exit")).toBe(0);
  });
});
