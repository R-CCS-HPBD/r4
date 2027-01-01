/**
 * Next-shell parity 2026-12-24, lane chrome: the facts behind the frame's
 * exceptions (audit G07–G13, G27, G29, slash A10, A11, A25), what the
 * console says about a one-way line (G11, G12, WJ-14, WJ-15), and the
 * runtime's side of Ctrl+Enter (G20), Ctrl+B (keys row 2) and a running
 * `!command` (G18). Every case fails on the code of 2026-12-23: the facts,
 * the notices and the calls did not exist.
 */

import { describe, expect, it } from "bun:test";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { BACKGROUND_DONE, STATUS_POLL_MS, SessionRuntime } from "../../src/shell2/state/runtime";
import {
  LEASE_SHORT_MS,
  NO_SEARCH,
  type SessionFacts,
  absorbCall,
  absorbEvent,
  absorbReply,
  emptyFacts,
  factExceptions,
  leaseText,
  modeNote,
  searchMatters,
} from "../../src/shell2/state/session-facts";
import { type WireNotice, wireNotice } from "../../src/shell2/state/wire-notices";
import { FakeBridge, type Rec, T0, clock, initResult, settle } from "./helpers";

const SID = "fx-1";

function facts(session: Rec = {}, extra: Rec = {}): SessionFacts {
  return absorbReply(emptyFacts(), { ...initResult(session), ...extra }, SID, T0);
}

describe("session facts → footer exceptions", () => {
  it("a session with nothing wrong has none", () => {
    expect(factExceptions(facts({ sandbox: { mode: "on", available: true } }), T0)).toEqual([]);
  });

  it("G29: a sandbox with no backend is `sandbox unavailable`, on or off; off with one is `sandbox off`", () => {
    expect(factExceptions(facts({ sandbox: { mode: "off", available: false } }), T0)).toEqual(["sandbox unavailable"]);
    expect(factExceptions(facts({ sandbox: { mode: "on", available: false } }), T0)).toEqual(["sandbox unavailable"]);
    expect(factExceptions(facts({ sandbox: { mode: "off", available: true } }), T0)).toEqual(["sandbox off"]);
    expect(factExceptions(facts({ sandbox: { mode: "off" } }), T0)).toEqual(["sandbox off"]);
    // The flat answer of `session.sandbox_set` says it too.
    const flat = absorbReply(facts(), { sandbox: { mode: "on", available: false } }, SID, T0);
    expect(factExceptions(flat, T0)).toEqual(["sandbox unavailable"]);
    // A remote session's sandbox is the worker's.
    expect(factExceptions(facts({ venue: "fx-venue", sandbox: { mode: "off", available: false } }), T0)).toEqual([]);
  });

  it("G10: a remote runtime shows only when paused, failed, or its lease runs out", () => {
    const lease = (leftMs: number, state = "running") =>
      facts({ venue: "fx-venue", venue_runtime: { state, phase: "ready", lease_expires_at: new Date(T0 + leftMs).toISOString() } });
    expect(factExceptions(lease(LEASE_SHORT_MS + 60_000), T0)).toEqual([]);
    expect(factExceptions(lease(4 * 60_000 + 30_000), T0)).toEqual(["lease 4m"]);
    expect(factExceptions(lease(45_000), T0)).toEqual(["lease 45s"]);
    expect(factExceptions(lease(-1), T0)).toEqual(["lease over"]);
    expect(factExceptions(lease(10 * 60_000, "paused"), T0)).toEqual(["venue paused"]);
    expect(factExceptions(lease(10 * 60_000, "failed"), T0)).toEqual(["venue failed"]);
    // The clock moves, not the fact: the same facts count down.
    expect(factExceptions(lease(6 * 60_000), T0 + 2 * 60_000)).toEqual(["lease 4m"]);
    expect(leaseText(59_001)).toBe("lease 60s");
  });

  it("G10: `session.venue_sync` gives the lease in seconds; a bad stamp is no lease", () => {
    const remote = facts({ venue: "fx-venue", venue_runtime: { state: "running", lease_expires_at: "not a time" } });
    expect(remote.leaseUntil).toBeNull();
    const synced = absorbReply(remote, { lease_remaining_sec: 120 }, SID, T0);
    expect(synced.leaseUntil).toBe(T0 + 120_000);
    expect(factExceptions(synced, T0)).toEqual(["lease 2m"]);
  });

  it("G09: `get_status` names UMRS or HPC down by the gateway's own check words", () => {
    const read = (checks: Rec) => absorbCall(facts(), "get_status", {}, { readiness: { ready: false, checks }, state: {} });
    expect(factExceptions(read({ gateway: "ok", auth_sidecar: "ok", umrs: "unreachable" }), T0)).toEqual(["umrs down"]);
    expect(factExceptions(read({ umrs: "not ready: postgres" }), T0)).toEqual(["umrs down"]);
    expect(factExceptions(read({ umrs: "http 503", "hpc-slurm": { status: "down" } }), T0)).toEqual(["umrs down", "hpc down"]);
    expect(factExceptions(read({ umrs: "ok", slurm: { ok: true } }), T0)).toEqual([]);
    // A word that says nothing either way is not `down`.
    expect(factExceptions(read({ umrs: "skipped", hpc: "disabled" }), T0)).toEqual([]);
    // The next read that answers `ok` clears it.
    const back = absorbCall(read({ umrs: "unreachable" }), "get_status", {}, { readiness: { ready: true, checks: { umrs: "ok" } } });
    expect(factExceptions(back, T0)).toEqual([]);
    // A reply with no readiness keeps what was known.
    const kept = absorbCall(read({ umrs: "unreachable" }), "get_status", {}, { state: {} });
    expect(factExceptions(kept, T0)).toEqual(["umrs down"]);
  });

  it("G08: public web access with no search backend says so; any other state is quiet", () => {
    const open = facts({ web_access: { mode: "public", domains: [], chosen_at: "2026-12-24T00:00:00Z", source: "user" } });
    expect(searchMatters(open)).toBe(true);
    expect(factExceptions(open, T0)).toEqual([]);
    const status = (reply: Rec) => absorbCall(open, "search_server.status", {}, { state: "none", url: "", engine: "podman", starting: false, external_url: "", ...reply });
    expect(factExceptions(status({}), T0)).toEqual([NO_SEARCH]);
    expect(factExceptions(status({ state: "down", url: "http://127.0.0.1:8888" }), T0)).toEqual([NO_SEARCH]);
    expect(factExceptions(status({ state: "running", url: "http://127.0.0.1:8888" }), T0)).toEqual([]);
    expect(factExceptions(status({ starting: true }), T0)).toEqual([]);
    expect(factExceptions(status({ external_url: "https://search.example.org" }), T0)).toEqual([]);
    // A session that did not choose Public, and a remote one, never ask.
    expect(searchMatters(facts({ web_access: { mode: "allowlist", domains: ["example.org"] } }))).toBe(false);
    expect(searchMatters(facts({ venue: "fx-venue", web_access: { mode: "public" } }))).toBe(false);
  });

  it("slash A10: a search server's start is `starting`, then up or down", () => {
    const open = absorbCall(facts({ web_access: { mode: "public" } }), "search_server.status", {}, { state: "none", url: "", engine: "podman", starting: false, external_url: "" });
    const starting = absorbEvent(open, { search_server_event: { phase: "progress", message: "pulling the image" } });
    expect(starting.searchBackend).toBe("starting");
    expect(factExceptions(starting, T0)).toEqual([]);
    expect(absorbEvent(starting, { search_server_event: { phase: "done", url: "http://127.0.0.1:8888" } }).searchBackend).toBe("up");
    const failed = absorbEvent(starting, { search_server_event: { phase: "failed", reason: "no podman" } });
    expect(factExceptions(failed, T0)).toEqual([NO_SEARCH]);
  });

  it("G13 / slash A11: the worktree the session writes into, from the verbs and from the agent's own moves", () => {
    const row = { id: "fx-fit", branch: "wt/fx-fit", path: "/tmp/fx/wt/fx-fit" };
    const entered = absorbCall(facts(), "worktree.enter", { name: "fx-fit" }, { ok: true, worktree: row, workspace_root: "/tmp/fx" });
    expect(factExceptions(entered, T0)).toEqual(["wt:fx-fit"]);
    expect(factExceptions(absorbCall(entered, "worktree.exit", {}, { ok: true, worktree_id: "fx-fit" }), T0)).toEqual([]);
    expect(absorbCall(facts(), "worktree.enter", {}, { ok: false, message: "not a repository" }).worktree).toBe("");
    const byAgent = absorbEvent(facts(), { worktree_event: { ok: true, action: "enter", source: "agent", worktree: row } });
    expect(byAgent.worktree).toBe("fx-fit");
    expect(absorbEvent(byAgent, { worktree_event: { ok: true, action: "exit", source: "auto" } }).worktree).toBe("");
    expect(absorbEvent(byAgent, { worktree_event: { ok: false, action: "exit" } }).worktree).toBe("fx-fit");
    // A session started inside one: `current` must be one of the rows.
    expect(absorbCall(facts(), "worktree.list", {}, { worktrees: [row], current: "fx-fit" }).worktree).toBe("fx-fit");
    expect(absorbCall(byAgent, "worktree.list", {}, { worktrees: [row], current: "" }).worktree).toBe("");
  });

  it("slash A25: coding mode is on after `/code on` answered, off after `/code off`", () => {
    const on = absorbCall(facts(), "dispatch_slash_command", { command: "/skills on code" }, { handled: true, output: [] });
    expect(factExceptions(on, T0)).toEqual(["coding"]);
    expect(factExceptions(absorbCall(on, "dispatch_slash_command", { command: "/skills off code" }, { handled: true }), T0)).toEqual([]);
    expect(absorbCall(facts(), "dispatch_slash_command", { command: "/skills on fx-other" }, { handled: true }).coding).toBe(false);
  });

  it("G27: autopilot says who granted it, and only autopilot", () => {
    const policy = facts({ interaction_mode: "autopilot", trust_source: "server" });
    expect(modeNote(policy, "autopilot")).toBe("(policy)");
    expect(modeNote(policy, "chat")).toBe("");
    expect(modeNote(facts({ trust_source: "user" }), "autopilot")).toBe("");
    // Leaving autopilot clears the grant.
    expect(modeNote(absorbReply(policy, initResult({ trust_source: "" }), SID, T0), "autopilot")).toBe("");
  });

  it("another session starts its own facts; the connection and the search backend are the process's", () => {
    let known = absorbCall(facts({ sandbox: { mode: "off" }, web_access: { mode: "public" } }), "get_status", {}, { readiness: { checks: { umrs: "unreachable" } } });
    known = absorbCall(known, "search_server.status", {}, { state: "running", url: "http://127.0.0.1:8888", engine: "podman", starting: false, external_url: "" });
    known = absorbCall(known, "worktree.enter", {}, { ok: true, worktree: { id: "fx-fit" } });
    const other = absorbReply(known, initResult({ id: "fx-2" }), "fx-2", T0);
    expect(other.worktree).toBe("");
    expect(other.sandboxMode).toBe("");
    expect(other.down).toEqual(["umrs"]);
    expect(other.searchBackend).toBe("up");
  });
});

describe("what the console says about a one-way line", () => {
  const say = (line: Rec): WireNotice | undefined => wireNotice(line, SID);

  it("G11 / WJ-14: a job or a run that ended, with its severity and its note key", () => {
    expect(say({ job_notification: { session_id: SID, job_id: "468124", status: "succeeded" } })).toEqual({ severity: "success", text: "✓ job 468124 succeeded", note: "job:468124" });
    expect(say({ job_notification: { execution_id: "fx-run-7", status: "failed" } })).toEqual({ severity: "error", text: "✗ run fx-run-7 failed", note: "run:fx-run-7" });
    expect(say({ job_notification: { job_id: "j2", status: "cancelled" } })?.severity).toBe("warning");
    expect(say({ job_notification: { job_id: "j3", status: "lost" } })?.text).toBe("✗ job j3 failed: lost");
  });

  it("only the id and the end state are read; another session's job, a state that is not an end, no id: nothing", () => {
    expect(say({ job_notification: { job_id: "j1", status: "succeeded", result: { stdout: "fx secret body" } } })?.text).toBe("✓ job j1 succeeded");
    expect(say({ job_notification: { session_id: "fx-other", job_id: "j1", status: "failed" } })).toBeUndefined();
    expect(say({ job_notification: { job_id: "j1", status: "running" } })).toBeUndefined();
    expect(say({ job_notification: { status: "failed" } })).toBeUndefined();
    expect(say({ job_notification: { job_id: "x".repeat(300), status: "failed" } })?.text).toBe(`✗ job ${"x".repeat(128)} failed`);
  });

  it("WJ-15: a project job's start and end; its progress is not said", () => {
    expect(say({ project_job_event: { jobId: "p1", operation: "import", phase: "started", message: "reading 12 files" } })).toEqual({ severity: "info", text: "· project import: reading 12 files", note: "project:p1" });
    expect(say({ project_job_event: { jobId: "p1", operation: "import", phase: "done", message: "12 files indexed" } })?.text).toBe("✓ project import: 12 files indexed");
    expect(say({ project_job_event: { jobId: "p2", operation: "plan", phase: "error", message: "planning", error: "no findings yet" } })).toEqual({ severity: "error", text: "✗ project plan failed: no findings yet", note: "project:p2" });
    expect(say({ project_job_event: { jobId: "p1", operation: "import", phase: "progress", message: "3 of 12" } })).toBeUndefined();
    expect(say({ project_job_event: { phase: "done" } })).toBeUndefined();
    // 2026-12-25 (teams RES-2): a started loop is named, with what opens it.
    expect(say({ project_job_event: { jobId: "p3", operation: "run", phase: "done", message: "run done", result: { loop_id: "fx-loop" } } })?.text).toBe("✓ project run: loop fx-loop started · /loop status fx-loop opens it");
  });

  it("slash A10: a search server's start, in three kinds of line", () => {
    expect(say({ search_server_event: { phase: "progress", message: "pulling the image" } })).toEqual({ severity: "info", text: "search server: pulling the image" });
    expect(say({ search_server_event: { phase: "done", url: "http://127.0.0.1:8888" } })?.text).toBe("✓ search server ready at http://127.0.0.1:8888 · web_search works with public web access");
    expect(say({ search_server_event: { phase: "failed", reason: "no podman or docker", hint: "install one" } })).toEqual({ severity: "error", text: "✗ search server not started: no podman or docker; install one" });
  });

  it("slash A11: a worktree the agent or auto mode entered is said; the user's own `/worktree` is not said twice", () => {
    const worktree = { id: "fx-fit" };
    expect(say({ worktree_event: { ok: true, action: "enter", source: "agent", worktree } })).toEqual({ severity: "warning", text: "the agent entered worktree fx-fit · /worktree exit leaves it" });
    expect(say({ worktree_event: { ok: true, action: "exit", source: "auto" } })?.text).toBe("auto mode left the worktree");
    expect(say({ worktree_event: { ok: true, action: "enter", source: "user", worktree } })).toBeUndefined();
    expect(say({ worktree_event: { ok: false, action: "enter", source: "agent" } })).toBeUndefined();
  });

  it("any other line is none", () => {
    expect(say({ session_title: { session_id: SID, name: "x" } })).toBeUndefined();
    expect(wireNotice(null, SID)).toBeUndefined();
  });
});

async function started(session: Rec = {}) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(session);
  const time = clock();
  const said: WireNotice[] = [];
  const runtime = new SessionRuntime({ bridge, now: time.now, onNotice: (notice) => said.push(notice) });
  await runtime.start();
  return { bridge, runtime, time, said };
}

function notes(runtime: SessionRuntime): string[] {
  return turnsOf(runtime.view()).flatMap((turn) => turn.blocks.filter((block) => block.kind === "notice").map((block) => block.summary ?? ""));
}

describe("the runtime: notices, notes and the frame's facts", () => {
  it("G11: a finished job is a Thread note and a notice; a repeat changes the row it has", async () => {
    const { bridge, runtime, said } = await started();
    bridge.deliver({ job_notification: { session_id: SID, job_id: "468124", status: "succeeded" } });
    bridge.deliver({ project_job_event: { jobId: "p1", operation: "import", phase: "started", message: "reading 12 files" } });
    bridge.deliver({ project_job_event: { jobId: "p1", operation: "import", phase: "done", message: "12 files indexed" } });
    expect(notes(runtime)).toEqual(["✓ job 468124 succeeded", "✓ project import: 12 files indexed"]);
    expect(said.map((one) => one.text)).toEqual(["✓ job 468124 succeeded", "· project import: reading 12 files", "✓ project import: 12 files indexed"]);
    expect(runtime.busy()).toBe(false);
    // The wire goes on after the console's own ops: a later line is not "old".
    bridge.deliver({ session_title: { session_id: SID, name: "fx renamed" } });
    expect(runtime.view().session.title).toBe("fx renamed");
  });

  it("a search server's start and the agent's worktree change the footer and are said, with no note", async () => {
    const { bridge, runtime, said } = await started({ web_access: { mode: "public" } });
    bridge.deliver({ search_server_event: { phase: "failed", reason: "no podman" } });
    bridge.deliver({ worktree_event: { ok: true, action: "enter", source: "agent", worktree: { id: "fx-fit" } } });
    expect(runtime.exceptions()).toEqual([NO_SEARCH, "wt:fx-fit"]);
    expect(said.map((one) => one.severity)).toEqual(["error", "warning"]);
    expect(notes(runtime)).toEqual([]);
  });

  it("G07, G27: the context's tokens of the last cost line, and who granted autopilot", async () => {
    const { bridge, runtime } = await started({ interaction_mode: "autopilot", trust_source: "server" });
    expect(runtime.chrome()).toEqual({ modeNote: "(policy)" });
    bridge.deliver({ type: "cost", payload: { total_tokens: 900, turn_tokens: 900, context_used_tokens: 12_345, context_limit_tokens: 100_000 } });
    expect(runtime.chrome()).toEqual({ ctxTokens: 12_345, modeNote: "(policy)" });
    // Another session's context is not this one's.
    bridge.emit("init_state", initResult({ id: "fx-2" }));
    expect(runtime.chrome()).toEqual({});
  });

  it("G18: a running `!command` is a fact of the frame until it ends", async () => {
    const { runtime, time } = await started();
    expect(runtime.shellRunning()).toBe(false);
    const shell = runtime.shellStarted("make test");
    expect(runtime.chrome()).toEqual({ shell: { command: "make test", startedAt: time.state.at } });
    expect(runtime.shellRunning()).toBe(true);
    runtime.shellEnded(shell);
    expect(runtime.chrome()).toEqual({});
  });

  it("G08, G09: the slow status reads are spaced, one at a time, and feed the footer", async () => {
    const { bridge, runtime, time } = await started({ web_access: { mode: "public" } });
    const first = runtime.pollStatus();
    expect(bridge.requests.map((one) => one.method)).toEqual(["get_status"]);
    // A second tick while the read is out asks nothing.
    void runtime.pollStatus();
    expect(bridge.requests).toHaveLength(1);
    bridge.last().resolve({ readiness: { ready: false, checks: { umrs: "unreachable" } }, state: {} });
    await settle();
    expect(bridge.last().method).toBe("search_server.status");
    bridge.last().resolve({ state: "none", url: "", engine: "", starting: false, external_url: "" });
    await settle();
    // Once per session: is the session inside a worktree.
    expect(bridge.last().method).toBe("worktree.list");
    bridge.last().resolve({ worktrees: [{ id: "fx-fit" }], current: "fx-fit" });
    await first;
    expect(runtime.exceptions()).toEqual(["umrs down", NO_SEARCH, "wt:fx-fit"]);
    // Not again before STATUS_POLL_MS, whatever the task poll's tick.
    time.state.at += STATUS_POLL_MS - 1;
    void runtime.pollStatus();
    expect(bridge.requests).toHaveLength(3);
    time.state.at += 1;
    const second = runtime.pollStatus();
    expect(bridge.last().method).toBe("get_status");
    bridge.last().reject(new Error("timed out"));
    await settle();
    bridge.last().resolve({ state: "running", url: "http://127.0.0.1:8888", engine: "podman", starting: false, external_url: "" });
    await second;
    // A failed status read keeps the last word; the search server is up now.
    expect(runtime.exceptions()).toEqual(["umrs down", "wt:fx-fit"]);
    expect(bridge.requests.filter((one) => one.method === "worktree.list")).toHaveLength(1);
  });

  it("the status reads stop while the bridge is down, and never start offline or before a session", async () => {
    const { bridge, runtime, time } = await started();
    bridge.emit("exit", 1);
    time.state.at += STATUS_POLL_MS;
    await runtime.pollStatus();
    expect(bridge.requests).toHaveLength(0);
    const offline = new SessionRuntime({ bridge: null });
    await offline.pollStatus();
    const unborn = new FakeBridge();
    const early = new SessionRuntime({ bridge: unborn });
    await early.start();
    await early.pollStatus();
    expect(unborn.requests).toHaveLength(0);
  });

  it("a session that is not Public is not asked about the search server", async () => {
    const { bridge, runtime } = await started();
    const read = runtime.pollStatus();
    bridge.last().resolve({ readiness: { ready: true, checks: { umrs: "ok" } }, state: {} });
    await settle();
    expect(bridge.last().method).toBe("worktree.list");
    bridge.last().reject(new Error("unknown method"));
    await read;
    expect(bridge.requests.map((one) => one.method)).toEqual(["get_status", "worktree.list"]);
    expect(runtime.exceptions()).toEqual([]);
  });

  it("G20: Ctrl+Enter stops the turn and the queued messages go next, as one", async () => {
    const { bridge, runtime } = await started();
    expect(runtime.sendQueuedNow()).toBe(false);
    runtime.submit("first");
    runtime.submit("second ");
    runtime.submit("third");
    expect(runtime.queued()).toEqual(["second ", "third"]);
    expect(runtime.sendQueuedNow()).toBe(true);
    expect(bridge.sent).toEqual([{ cancel_turn: true }]);
    expect(runtime.queued()).toEqual(["second\n\nthird"]);
    // The stopped turn answers: the joined message leaves.
    bridge.requests[0]?.resolve({ text: "", stopped: true });
    await settle();
    expect(bridge.last().params).toEqual({ text: "second\n\nthird" });
    expect(runtime.queued()).toEqual([]);
  });

  it("keys row 2: a backgrounded turn says so when it ends, once", async () => {
    const { bridge, runtime, said } = await started();
    expect(runtime.background()).toBe(false);
    runtime.submit("a long one");
    expect(runtime.background()).toBe(true);
    bridge.last().resolve({ text: "done" });
    await settle();
    expect(said).toEqual([{ severity: "success", text: BACKGROUND_DONE }]);
    runtime.submit("another");
    bridge.last().resolve({ text: "done" });
    await settle();
    expect(said).toHaveLength(1);
  });
});
