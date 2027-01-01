/**
 * The per-session runtime of shell2 (lane UX-S1): bridge client → wire tap
 * → project() → reducer. The recordings of lane UX-F1 are played through a
 * fake bridge client and must fold to the state a direct replay gives.
 */

import { describe, expect, it } from "bun:test";
import { createProjection, project } from "../../../r4-console-core/src/project/index";
import { type Row, renderText, rowText } from "../../../r4-console-core/src/render/index";
import { type SessionView, applyOps, emptyViewState, sessionView, turnsOf } from "../../../r4-console-core/src/view/index";
import { BridgeRequestError } from "../../src/bridge/wire";
import { BOOT_SID, SessionRuntime } from "../../src/shell2/state/runtime";
import { activeAccount, setActiveAccount } from "../../src/shell2/state/account";
import { composeScreen } from "../../src/shell2/state/screen";
import { initialNav } from "../../src/shell2/state/nav";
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
    // 2026-12-30 (rubric-12): one word for the state, on every screen.
    expect(offline.exceptions()).toEqual(["offline"]);
    await expect(offline.request("skills.list")).rejects.toThrow("not available offline");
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
    // 2026-12-30 (rubric-13): plain words, not `bridge down`.
    expect(runtime.exceptions()).toEqual(["✗ agent stopped"]);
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

  // 2026-12-24 (parity row G17): the registry remediation of an error row,
  // asked for as the classic error card asks (`explain.match { message }`).
  it("an error row gets its registry remediation as one more hint line", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("limited");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    bridge.last().reject(new BridgeRequestError("Rate limit exceeded: 429 (R4-E-012)", "check /quota", "RateLimitError"));
    await settle();
    const lookup = bridge.last();
    expect(lookup.method).toBe("explain.match");
    expect(lookup.params).toEqual({ message: "Rate limit exceeded: 429 (R4-E-012) check /quota" });
    lookup.resolve({ found: true, error_id: "R4-E-012", remediation: "raise the quota in /settings" });
    await settle();
    const error = lastBlocks(runtime).find((block) => block.kind === "error");
    expect(error?.body).toBe("check /quota\n? R4-E-012: raise the quota in /settings (/explain)");
    expect(runtime.view().dropped).toBe(0);
    // The next line of the wire still folds: the added op took a number.
    expect(runtime.submit("again")).toBe("sent");
    bridge.last().resolve({ response: "ok" });
    await settle();
    expect(turnsOf(runtime.view()).at(-1)?.status).toBe("done");
    expect(runtime.view().dropped).toBe(0);
  });

  it("a lookup that fails, or matches nothing, leaves the error row as it is", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("limited");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    bridge.last().reject(new BridgeRequestError("boom", "try again", "APIError"));
    await settle();
    bridge.last().reject(new Error("unknown method explain.match"));
    await settle();
    expect(lastBlocks(runtime).find((block) => block.kind === "error")?.body).toBe("try again");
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

// ── shell2 parity (2026-12-04, lane L3) ─────────────────────────────────────

/** A bridge that answers by method; a method with no answer stays pending. */
class ScriptedBridge extends FakeBridge {
  answers = new Map<string, (params: Record<string, unknown>) => unknown>();

  override request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const answer = this.answers.get(method);
    if (answer === undefined) return super.request(method, params);
    this.requests.push({ method, params, resolve: () => undefined, reject: () => undefined });
    try {
      return Promise.resolve(answer(params));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  methods(): string[] {
    return this.requests.map((request) => request.method);
  }
}

async function scripted(session = initResult()) {
  const bridge = new ScriptedBridge();
  bridge.initResult = session;
  const time = clock();
  const runtime = new SessionRuntime({ bridge, now: time.now, remoteTiming: { turnMs: 1, idleMs: 1 }, env: {} });
  await runtime.start();
  return { bridge, runtime, time };
}

async function until(done: () => boolean): Promise<void> {
  for (let wait = 0; wait < 40 && !done(); wait += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** Two closed turns `t1` (`first`) and `t2` (`second`) through the runtime. */
async function twoTurns(bridge: FakeBridge, runtime: SessionRuntime): Promise<void> {
  for (const [id, text] of [
    ["t1", "first"],
    ["t2", "second"],
  ] as const) {
    runtime.submit(text);
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: id } } });
    bridge.last().resolve({ response: `answer to ${text}` });
    await settle();
  }
}

const CUT_STATE = {
  session: { id: "fx-1", name: "fixture session", model: "fixture-model", interaction_mode: "chat", venue: "local" },
  config: { project_id: "example" },
  messages: [
    { role: "user", content: "first", metadata: { turn_id: "t1" } },
    { role: "assistant", content: "answer to first" },
  ],
};

describe("shell2 runtime: rewind and undo (C5)", () => {
  it("rewindTo sends session.truncate with the turn id and drops the later turns", async () => {
    const { bridge, runtime } = await started();
    await twoTurns(bridge, runtime);
    expect(runtime.userTurns()).toEqual([
      { id: "t1", text: "first" },
      { id: "t2", text: "second" },
    ]);
    const prompt = runtime.rewindTo("t2");
    expect(bridge.last().method).toBe("session.truncate");
    expect(bridge.last().params).toEqual({ turn_id: "t2" });
    bridge.last().resolve({ ok: true, removed: 2, messages: 2, state: CUT_STATE });
    expect(await prompt).toBe("second");
    expect(runtime.userTurns()).toEqual([{ id: "t1", text: "first" }]);
  });

  it("2026-12-25: a rewind keeps the tools and the end of the turns before the cut", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("first");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    bridge.deliver({ event: { type: "tool_call", message: "", data: { name: "file_read", tool_call_id: "c1", primary_arg: "a.csv" } } });
    bridge.deliver({ event: { type: "tool_result", message: "", data: { name: "file_read", tool_call_id: "c1", result: "x" } } });
    bridge.last().reject(new Error("quota exceeded"));
    await settle();
    runtime.submit("second");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t2" } } });
    bridge.last().resolve({ response: "done" });
    await settle();
    const kept = turnsOf(runtime.view())[0];
    expect(kept?.blocks.some((block) => block.kind === "tool")).toBe(true);
    const cut = runtime.undoLast();
    bridge.last().resolve({ ok: true, removed: 2, messages: 1, state: { ...CUT_STATE, messages: CUT_STATE.messages.slice(0, 1) } });
    await cut;
    expect(turnsOf(runtime.view())).toEqual([kept!]);
  });

  it("undoLast cuts the last prompt; nothing to undo is undefined; an unknown turn rejects", async () => {
    const { bridge, runtime } = await started();
    expect(await runtime.undoLast()).toBeUndefined();
    await twoTurns(bridge, runtime);
    const undone = runtime.undoLast();
    expect(bridge.last().params).toEqual({ turn_id: "t2" });
    bridge.last().resolve({ ok: true, removed: 2, messages: 2, state: CUT_STATE });
    expect(await undone).toBe("second");
    await expect(runtime.rewindTo("t9")).rejects.toThrow("no prompt t9");
  });
});

describe("shell2 runtime: the submit gate (T1, C6)", () => {
  it("a holding gate keeps the text: held, nothing sent; release sends it", async () => {
    const { bridge, runtime } = await started();
    let release: ((text: string) => void) | undefined;
    runtime.setSubmitGate({
      check: (_text, give) => {
        release = give;
        return "held";
      },
      exception: () => "armed: team hpc",
    });
    const before = bridge.requests.length;
    expect(runtime.submit("find the bug")).toBe("held");
    expect(bridge.requests.length).toBe(before);
    expect(runtime.queued()).toEqual([]);
    expect(runtime.exceptions()).toContain("armed: team hpc");
    release?.("find the bug");
    expect(bridge.last().method).toBe("send_message");
    expect(bridge.last().params).toEqual({ text: "find the bug" });
    runtime.setSubmitGate(null);
    expect(runtime.exceptions()).not.toContain("armed: team hpc");
  });

  it("a passing gate sends as before", async () => {
    const { bridge, runtime } = await started();
    runtime.setSubmitGate({ check: () => "pass" });
    expect(runtime.submit("hello")).toBe("sent");
    expect(bridge.last().params).toEqual({ text: "hello" });
  });

  it("webChoiceNeeded: a session with web_access and no choice asks; a chosen one or an old bridge does not", async () => {
    const unchosen = await started(initResult({ web_access: { mode: "", domains: [], chosen_at: "", source: "" } }));
    expect(unchosen.runtime.webChoiceNeeded()).toBe(true);
    const chosen = await started(initResult({ web_access: { mode: "none", domains: [], chosen_at: "x", source: "prompt" } }));
    expect(chosen.runtime.webChoiceNeeded()).toBe(false);
    const old = await started();
    expect(old.runtime.webChoiceNeeded()).toBe(false);
  });
});

describe("shell2 runtime: the footer's exceptions (CN5, CN7, C7, G6)", () => {
  it("the account a snapshot names is the headers' account; a signed-out one clears it (QA 2026-12-14)", async () => {
    try {
      const { runtime } = await started(initResult({}, { credential: "jwt", username: "someone" }));
      expect(activeAccount()).toBe("someone");
      const screen = composeScreen({ view: runtime.view(), width: 80, height: 20, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
      expect(rowText(screen.header[0] as Row)).toMatch(/^ someone(@\S+)? · /u);
      await started(initResult({}, { credential: "none" }));
      expect(activeAccount()).toBe("");
    } finally {
      setActiveAccount();
    }
  });

  it("a snapshot with no credential says signed out", async () => {
    const { runtime } = await started(initResult({}, { credential: "none" }));
    expect(runtime.exceptions()).toContain("signed out");
    const keyed = await started(initResult({}, { credential: "api-key" }));
    expect(keyed.runtime.exceptions()).toEqual([]);
  });

  it("a local session with its sandbox off says so in the footer and in the Thread", async () => {
    const sandbox = { mode: "off", notice: "Sandbox off: shell runs with your full permissions." };
    const { runtime } = await started(initResult({ sandbox }));
    expect(runtime.exceptions()).toContain("sandbox off");
    expect(renderText(runtime.view(), 100, { now: T0 })).toContain("Sandbox off: shell runs with your full permissions.");
    const remote = await started(initResult({ venue: "frontend", sandbox: { mode: "off", notice: "" } }));
    expect(remote.runtime.exceptions()).not.toContain("sandbox off");
  });

  it("an armed workflow lane is an exception (G6), from a slash reply", async () => {
    const { bridge, runtime } = await started();
    expect(runtime.exceptions()).toEqual([]);
    const reply = runtime.request("dispatch_slash_command", { command: "/workflow arm" });
    bridge.last().resolve({ handled: true, output: [], state: { session: { id: "fx-1", workflow_armed: true } } });
    await reply;
    expect(runtime.exceptions()).toContain("workflow arm on");
  });

  it("three polls whose reads all fail say gateway unreachable; one answered read clears it", async () => {
    const { bridge, runtime, time } = await scripted();
    const down = (): never => {
      throw new Error("connection refused");
    };
    for (const method of ["teamup.list", "loops.list", "workflow.executions.list", "jobs.durable.list", "team.runs"]) bridge.answers.set(method, down);
    for (let poll = 0; poll < 3; poll += 1) await runtime.pollTasks();
    expect(runtime.exceptions()).toContain("gateway unreachable");
    // Backed off: a poll right away reads nothing.
    const reads = bridge.requests.length;
    expect(await runtime.pollTasks()).toBe(0);
    expect(bridge.requests.length).toBe(reads);
    time.state.at += 60_000;
    bridge.answers.set("teamup.list", () => ({ sessions: [] }));
    await runtime.pollTasks();
    expect(runtime.exceptions()).not.toContain("gateway unreachable");
  });

  it("a bridge without the poll methods is reachable: no exception", async () => {
    const { bridge, runtime } = await scripted();
    const unknown = (): never => {
      throw new Error("unknown method: teamup.list");
    };
    for (const method of ["teamup.list", "loops.list", "workflow.executions.list", "jobs.durable.list", "team.runs"]) bridge.answers.set(method, unknown);
    for (let poll = 0; poll < 4; poll += 1) await runtime.pollTasks();
    expect(runtime.exceptions()).toEqual([]);
  });
});

describe("shell2 runtime: the web-access answer (F11)", () => {
  it("the flat session.web_access_set reply ends the web question at once", async () => {
    const { bridge, runtime } = await started(initResult({ web_access: { mode: "", source: "default_off" } }));
    expect(runtime.webChoiceNeeded()).toBe(true);
    const set = runtime.request("session.web_access_set", { mode: "none" });
    bridge.last().resolve({ web_access: { mode: "none", domains: [], chosen_at: "2026-12-04T00:00:00Z", source: "user" } });
    await set;
    expect(runtime.webChoiceNeeded()).toBe(false);
  });
});

describe("shell2 runtime: a run read by id is a Task (D5)", () => {
  it("a workflow.detail reply through request adds a workflow Task", async () => {
    const { bridge, runtime } = await started();
    const read = runtime.request("workflow.detail", { execution_id: "fxwf-run-0004" });
    bridge.last().resolve({ execution: { execution_id: "fxwf-run-0004", workflow_name: "fx-residuals", status: "running", steps: [] } });
    await read;
    expect(runtime.view().tasks.order.some((id) => id.includes("fxwf-run-0004"))).toBe(true);
  });
});

describe("shell2 runtime: a remote session (C1–C3)", () => {
  const FRONTEND = initResult({ venue: "frontend", venue_runtime: { state: "running", phase: "idle" } });

  it("a queued remote turn shows the user line, is watched over venue_sync and lands", async () => {
    const { bridge, runtime } = await scripted(FRONTEND);
    let polls = 0;
    const messages = [
      { role: "user", content: "fx remote" },
      { role: "assistant", content: "REMOTE-TURN-DONE" },
    ];
    bridge.answers.set("session.venue_sync", () => {
      polls += 1;
      if (polls < 2) return { runtime: { phase: "running", partial: "REMOTE-" } };
      return { adopted: true, runtime: { phase: "idle" }, state: { total_messages: 2, messages } };
    });
    bridge.answers.set("send_message", () => ({ response: "", remote: true, queued: true, state: { total_messages: 0, messages: [] } }));
    expect(runtime.submit("fx remote")).toBe("sent");
    await settle();
    expect(turnsOf(runtime.view()).at(-1)?.user).toBe("fx remote");
    expect(runtime.busy()).toBe(true);
    await until(() => !runtime.busy());
    expect(runtime.busy()).toBe(false);
    expect(renderText(runtime.view(), 100, { now: T0 })).toContain("REMOTE-TURN-DONE");
    expect(bridge.methods().filter((method) => method === "session.venue_sync").length).toBe(2);
  });

  it("Esc Esc stops watching a remote turn: it is closed here, not cancelled", async () => {
    const { bridge, runtime } = await scripted(FRONTEND);
    bridge.answers.set("send_message", () => ({ response: "", remote: true, queued: true, state: { total_messages: 0 } }));
    runtime.submit("fx remote");
    await settle();
    expect(runtime.stop()).toBe(true);
    expect(runtime.busy()).toBe(false);
    expect(bridge.sent).toEqual([]);
    const turn = turnsOf(runtime.view()).at(-1);
    expect(turn?.status).toBe("stopped");
    expect(turn?.blocks.some((block) => (block.summary ?? "").startsWith("stopped watching"))).toBe(true);
  });

  it("a worker waiting on a question opens it; the answer goes to venue_answer", async () => {
    const waiting = initResult({ venue: "frontend", venue_runtime: { state: "running", phase: "awaiting_user" } });
    const { bridge, runtime } = await scripted(waiting);
    const question = { question_id: "q-fx-1", session_id: "fx-1", question: "Which dataset?", options: ["dataset A"], status: "pending" };
    const idle = { ...waiting, session: { ...(waiting.session as Record<string, unknown>), venue_runtime: { state: "running", phase: "idle" } } };
    bridge.answers.set("session.venue_questions", () => ({ questions: [question] }));
    bridge.answers.set("session.venue_answer", () => ({ question: { ...question, status: "answered" } }));
    bridge.answers.set("load_session", () => idle);
    await until(() => runtime.view().session.state === "needs_you");
    const ask = Object.values(runtime.view().asks.byId).find((one) => one.state === "open");
    expect(ask?.id).toBe("question:remote:q-fx-1");
    runtime.answerQuestion("remote:q-fx-1", "dataset A");
    await until(() => bridge.methods().includes("load_session"));
    const answer = bridge.requests.find((request) => request.method === "session.venue_answer");
    expect(answer?.params).toEqual({ question_id: "q-fx-1", answer: "dataset A", session_id: "fx-1" });
    expect(bridge.methods()).toContain("load_session");
    expect(runtime.view().session.state).toBe("idle");
  });

  it("a remote approval is answered with session.venue_decide", async () => {
    const waiting = initResult({ venue: "frontend", venue_runtime: { state: "running", phase: "awaiting_approval" } });
    const { bridge, runtime } = await scripted(waiting);
    bridge.answers.set("session.venue_approvals", () => ({ approvals: [{ approval_id: "a-1", status: "pending", action: { tool: "shell_exec" } }] }));
    bridge.answers.set("session.venue_decide", () => ({ ok: true }));
    await until(() => runtime.view().session.state === "needs_you");
    runtime.answerApproval("remote:a-1", "once");
    await settle();
    const decide = bridge.requests.find((request) => request.method === "session.venue_decide");
    expect(decide?.params).toEqual({ approval_id: "a-1", decision: "once" });
    expect(bridge.sent).toEqual([]);
  });
});

describe("shell2 runtime: another session's message (C8)", () => {
  const inbox = { session_inbox: { session_id: "fx-1", unread: 1, from: ["peer"], latest: "m-1" } };

  it("an idle session is woken once per arrival, and the Thread says why", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => T0, env: {} });
    await runtime.start();
    bridge.deliver(inbox);
    await settle();
    expect(bridge.last().method).toBe("send_message");
    expect(String(bridge.last().params.text)).toContain("session_inbox");
    expect(renderText(runtime.view(), 100, { now: T0 })).toContain("✉ 1 unread message from peer");
    bridge.last().resolve({ response: "read them" });
    await settle();
    const count = bridge.requests.length;
    bridge.deliver(inbox);
    await settle();
    expect(bridge.requests.length).toBe(count);
  });

  it("R4_SESSION_BUS_WAKE=0 keeps the note and wakes nothing", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => T0, env: { R4_SESSION_BUS_WAKE: "0" } });
    await runtime.start();
    bridge.deliver(inbox);
    await settle();
    expect(bridge.requests.length).toBe(0);
    expect(renderText(runtime.view(), 100, { now: T0 })).toContain("✉ 1 unread");
  });
});
