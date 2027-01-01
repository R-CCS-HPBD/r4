/**
 * Lane UX-S6b review (2026-11-27): the mount (`controller.ts`) with lane
 * UX-S4's real side controller. Each test fails on the code before the
 * review:
 * - a Tasks verb that opens a viewer left the list holding the keys, so the
 *   viewer was not drawn until a second Esc;
 * - a followed log polled every 3 s even while the last read was still on
 *   its way, and the newer read dropped the older reply: a bridge slower
 *   than the poll never showed a line;
 * - a viewer stayed open, with the old session's content, after the
 *   runtime moved to another session.
 */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { createViewerController } from "../../src/shell2/viewers/controller";
import { KEY } from "../../src/shell2/keys-vocab";
import { NOT_LIVE_NOTE, NO_EXECUTIONS_MESSAGE, pickRun } from "../../src/shell2/viewers/run-pick";
import { CONFIRM_PREFIX, KEEP_ID } from "../../src/shell2/viewers/verbs";
import { Log, MIN, NOW, fold, runsState } from "../shell2-tasks/fixtures";

/** Session `s1` with one run, which ended. */
function endedRunsState() {
  return fold(new Log("s1").task({ id: "workflow:old", kind: "workflow", title: "old", state: "done", startedAt: NOW - 20 * MIN, endedAt: NOW - 5 * MIN, external: { runId: "old" } }));
}

interface Call {
  method: string;
  resolve(value: unknown): void;
}

function mount(width = 120) {
  return createRoot((dispose) => {
    const [version, setVersion] = createSignal(0);
    const calls: Call[] = [];
    const runtime: SideRuntime & { sessionId: string } = {
      sessionId: "s1",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: (method) => new Promise((resolve) => calls.push({ method, resolve })),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const toasts: string[] = [];
    const copied: string[] = [];
    const lines: string[] = [];
    const base = { runtime, toast: (text: string) => void toasts.push(text), width: () => width, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController({ ...base, copy: (text) => void copied.push(text), runCommand: (line) => void lines.push(line), openPages: () => void lines.push("<pages>") });
    const sides = viewers.wrap(
      createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }),
    );
    const bump = (): void => void setVersion((n) => n + 1);
    return { viewers, sides, runtime, calls, bump, dispose, toasts, copied, lines };
  });
}

type App = ReturnType<typeof mount>;

/** Move the list's cursor onto `taskId` (at most 20 rows down). */
function cursorTo(app: App, taskId: string): void {
  for (let i = 0; i < 20 && !(app.sides.side().list.cursor ?? "").endsWith(taskId); i += 1) app.sides.key("down");
  expect(app.sides.side().list.cursor ?? "").toEndWith(taskId);
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// 2026-12-25 (UX review, finding 6): Esc closed every viewer to the Thread,
// wherever it was opened from.
describe("Esc goes back to where the viewer was opened from", () => {
  test("from the Tasks list: the list again, on the same row", async () => {
    const app = mount();
    app.sides.globalKey("ctrl+t");
    cursorTo(app, "workflow:old");
    const cursor = app.sides.side().list.cursor;
    app.sides.key("enter");
    await settle();
    expect(app.viewers.state()?.target.kind).toBe("dag");
    expect(app.sides.side().open).toBe(false);
    expect(app.sides.ui().keys?.at(-1)).toBe("esc back");
    app.sides.key("escape");
    expect(app.viewers.state()).toBeNull();
    expect(app.sides.side()).toMatchObject({ open: true, focused: true });
    expect(app.sides.side().list.cursor).toBe(cursor);
    app.dispose();
  });

  test("a verb's viewer goes back to the first one, and that one to the list", async () => {
    const app = mount();
    app.sides.globalKey("ctrl+t");
    cursorTo(app, "workflow:old");
    app.sides.key("enter");
    app.sides.key(".");
    app.sides.key(app.viewers.state()!.menu!.items.find((one) => one.id === "logs")!.key);
    expect(app.viewers.state()?.target.kind).toBe("runlog");
    app.sides.key("escape");
    expect(app.viewers.state()?.target.kind).toBe("dag");
    app.sides.key("escape");
    expect(app.sides.side().focused).toBe(true);
    app.dispose();
  });

  test("from a page: the page again; a viewer that did not open leaves the page", () => {
    const app = mount();
    app.viewers.fromPage(() => app.viewers.openRun("job:fx-1"));
    expect(app.sides.ui().keys?.at(-1)).toBe("esc back");
    expect(app.lines).toEqual([]);
    app.sides.key("escape");
    expect(app.viewers.state()).toBeNull();
    expect(app.lines).toEqual(["<pages>"]);
    app.viewers.fromPage(() => app.viewers.openRun("job:"));
    expect(app.lines).toEqual(["<pages>", "<pages>"]);
    app.dispose();
  });

  test("from the Thread: it closes", () => {
    const app = mount();
    app.viewers.openRun("r1");
    expect(app.sides.ui().keys?.at(-1)).toBe("esc close");
    app.sides.key("escape");
    expect(app.viewers.state()).toBeNull();
    expect(app.sides.hasKeys()).toBe(false);
    app.dispose();
  });
});

// 2026-12-24 (lane teams; audit LOOP-3, TEAM-11): what the typed routes
// (`/loops detail <id>`, `/teamup status <id>`) call. Neither existed.
describe("open a team-up, a loop or a plan run by id; select a Task", () => {
  test("openWork reads the work by the id as typed, whether or not it is a Task here", async () => {
    const app = mount();
    app.viewers.openWork("loop", "fxloop-9", "loop fxloop-9");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "loop", loopId: "fxloop-9", sid: "s1", title: "loop fxloop-9" });
    expect(app.calls.map((call) => call.method)).toEqual(["research_loop.status"]);
    app.calls[0]!.resolve({ found: false, message: "No research loop found: fxloop-9" });
    await settle();
    expect(app.viewers.state()?.load).toEqual({ phase: "error", message: "No research loop found: fxloop-9" });
    app.viewers.openWork("team", "fxteam-9");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "team", teamId: "fxteam-9", title: "fxteam-9" });
    app.viewers.openWork("planrun", "fxplan-9");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "planrun", runId: "fxplan-9" });
    expect(app.calls.map((call) => call.method)).toEqual(["research_loop.status", "teamup.status", "team.plan_result"]);
    app.dispose();
  });

  test("selectTask (through the viewers' wrap) opens Tasks on that row; an unknown Task changes nothing", () => {
    const app = mount();
    expect(app.sides.selectTask("workflow:nobody")).toBe(false);
    expect(app.sides.isOpen()).toBe(false);
    expect(app.sides.selectTask("workflow:old")).toBe(true);
    expect(app.sides.isOpen()).toBe(true);
    expect(app.sides.side().list.cursor).toBe("task:s1:workflow:old");
    app.dispose();
  });
});

describe("the viewer controller in the side region", () => {
  test("open DAG from the Tasks menu: the viewer has the keys and is drawn", () => {
    const app = mount();
    app.sides.globalKey("ctrl+t");
    cursorTo(app, "workflow:old");
    app.sides.key(".");
    const dag = app.sides.side().menu?.items.find((item) => item.id === "dag");
    expect(dag).toBeDefined();
    app.sides.key(dag!.key);
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "old" });
    expect(app.sides.side().open).toBe(false);
    // 2026-12-24: beside the chat the footer offers the whole page (Enter); F5 still reloads.
    expect(app.sides.ui().keys).toEqual([KEY.actions, KEY.wide, KEY.back]);
    expect(app.sides.frame().panel.some((row) => row.spans.map((s) => s.text).join("").includes("▤ old"))).toBe(true);
    app.dispose();
  });

  test("the verb menu (2026-12-24): `.` opens it, a verb copies and says so, Esc closes the menu before the viewer", () => {
    const app = mount();
    app.viewers.open({ kind: "dag", sid: "s1", title: "run old", executionId: "old" });
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.map((item) => item.label)).toEqual(["logs", "traces", "results", "copy run id", "wide: the whole page", "read again"]);
    // A menu of more verbs than a footer names: the footer names Enter and Esc.
    expect(app.sides.ui().keys).toEqual([KEY.run, KEY.close]);
    // Esc closes the menu; the viewer stays and has the keys.
    expect(app.sides.escape()).toBe(true);
    expect(app.viewers.state()?.menu).toBeUndefined();
    expect(app.viewers.state()?.target).toMatchObject({ executionId: "old" });
    app.sides.key(".");
    app.sides.key("c");
    expect(app.copied).toEqual(["old"]);
    expect(app.toasts).toContain("copied old");
    expect(app.viewers.state()?.menu).toBeUndefined();
    // `read again` asks the bridge once more.
    const before = app.calls.length;
    app.sides.key(".");
    app.sides.key(String(app.viewers.state()!.menu!.items.findIndex((item) => item.id === "reload") + 1));
    expect(app.calls.length).toBe(before + 1);
    expect(app.sides.escape()).toBe(true);
    expect(app.viewers.state()).toBeNull();
    app.dispose();
  });

  test("a followed log does not poll again while its read is on the way", async () => {
    const app = mount();
    app.viewers.open({ kind: "log", sid: "s1", title: "job 77", jobId: "77" });
    app.calls[0]!.resolve({ log: "one" });
    await settle();
    app.sides.tick(3);
    expect(app.calls).toHaveLength(2);
    app.sides.tick(6);
    app.sides.tick(9);
    expect(app.calls).toHaveLength(2);
    app.calls[1]!.resolve({ log: "one\ntwo" });
    await settle();
    expect(app.viewers.state()?.load).toEqual({ phase: "ready", content: { kind: "text", text: "one\ntwo" } });
    app.sides.tick(12);
    expect(app.calls).toHaveLength(3);
    app.dispose();
  });

  test("the session on screen changes: the viewer of the old one closes", () => {
    const app = mount();
    app.viewers.openRun("new");
    expect(app.viewers.state()).not.toBeNull();
    app.bump();
    expect(app.viewers.state()).not.toBeNull();
    app.runtime.sessionId = "s2";
    app.bump();
    expect(app.viewers.state()).toBeNull();
    expect(app.sides.hasKeys()).toBe(false);
    app.dispose();
  });

  test("a viewer opened before the first snapshot survives it", () => {
    const app = mount();
    app.runtime.sessionId = "";
    app.viewers.openRun("new");
    app.runtime.sessionId = "s1";
    app.bump();
    expect(app.viewers.state()).not.toBeNull();
    app.runtime.sessionId = "s2";
    app.bump();
    expect(app.viewers.state()).toBeNull();
    app.dispose();
  });
});

/** A viewer controller over a bridge that answers each method from `replies`
 * (called with the call count) and records every call and toast. */
function answering(replies: Record<string, (n: number, params?: Record<string, unknown>) => unknown>, viewState: () => ReturnType<typeof runsState> = runsState, jobRow?: (jobId: string) => unknown) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const toasts: string[] = [];
    const counts = new Map<string, number>();
    const runtime: SideRuntime & { sessionId: string; jobRow?: (jobId: string) => unknown } = {
      sessionId: "s1",
      view: () => sessionView(viewState(), "s1")!,
      viewState,
      ...(jobRow === undefined ? {} : { jobRow }),
      request: (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params });
        const n = (counts.get(method) ?? 0) + 1;
        counts.set(method, n);
        const reply = replies[method];
        return reply ? Promise.resolve(reply(n, params)) : Promise.reject(new Error(`no ${method}`));
      },
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const lines: string[] = [];
    const host = { runtime, toast: (text: string) => void toasts.push(text), width: () => 120, height: () => 30, version, spinnerFrame: () => 0, runCommand: (line: string) => void lines.push(line), now: () => NOW, utcOffsetMin: () => 0 };
    const viewers = createViewerController(host);
    const sides = viewers.wrap(createSideController({ ...host, copy: () => undefined, now: () => NOW, openView: viewers.openTask }));
    /** Open the viewer's menu and choose the verb `id`. */
    const verb = (id: string): void => {
      sides.key(".");
      const item = viewers.state()?.menu?.items.find((one) => one.id === id);
      if (item === undefined) throw new Error(`no verb ${id} in ${viewers.state()?.menu?.items.map((one) => one.id).join(",")}`);
      sides.key(item.key || String(viewers.state()!.menu!.items.indexOf(item) + 1));
    };
    return { viewers, sides, calls, toasts, lines, verb, dispose };
  });
}

const execution = (status: string) => ({
  execution: { execution_id: "new", workflow_name: "fx", status, results: { steps: { fetch: { status } } } },
});

describe("following a run and picking it (shell2 parity D2, D3, D4; 2026-12-04)", () => {
  test("a running graph is read again every poll and stops once the run ended", async () => {
    const app = answering({ "workflow.detail": (n) => execution(n < 2 ? "running" : "completed"), "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    expect(reads()).toBe(1);
    app.sides.tick(3);
    await settle();
    expect(reads()).toBe(2);
    app.sides.tick(6);
    await settle();
    expect(reads()).toBe(2);
    app.dispose();
  });

  test("completed run with live keep:window row is re-read; stops when it stops (ADR-123 slice 5e)", async () => {
    const row = (status: string) => ({ key: "e1", model: "m", origin: "started", visibility: "full", status, keep: "window", steps: ["fetch"] });
    const serving = (status: string) => ({ v: 1, run_terminal: true, endpoints: [row(status)], steps: { fetch: { endpoint: "e1", phase: "routed" } } });
    const detail = (n: number) => ({ execution: { ...execution("completed").execution, serving: serving(n < 3 ? "ready" : "expired") } });
    const app = answering({ "workflow.detail": detail, "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    for (const [tick, expected] of [[3, 2], [6, 3], [9, 3]] as const) {
      app.sides.tick(tick);
      await settle();
      expect(reads()).toBe(expected);
    }
    app.dispose();
  });

  test("release pending keeps one more read", async () => {
    const pending = { v: 1, run_terminal: true, endpoints: [{ key: "e1", model: "m", origin: "started", visibility: "full", status: "ready", keep: "run", release: "pending", steps: [] }], steps: {} };
    const released = { ...pending, endpoints: [{ ...pending.endpoints[0], status: "terminated", release: undefined }] };
    const detail = (n: number) => ({ execution: { ...execution("completed").execution, serving: n < 2 ? pending : released } });
    const app = answering({ "workflow.detail": detail, "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    app.sides.tick(3);
    await settle();
    expect(reads()).toBe(2);
    app.sides.tick(6);
    await settle();
    expect(reads()).toBe(2);
    app.dispose();
  });

  test("a planned keep:window row holds no endpoint: the ended run is not read again (review 2026-12-05)", async () => {
    const planned = { key: "e1", model: "m", origin: "planned", visibility: "full", keep: "window", keep_source: "policy", steps: ["late"] };
    const serving = { v: 1, run_terminal: true, endpoints: [planned], steps: { late: { endpoint: "e1", phase: "planned" } } };
    const app = answering({ "workflow.detail": () => ({ execution: { ...execution("failed").execution, serving } }), "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    app.sides.tick(3);
    await settle();
    expect(reads()).toBe(1);
    app.dispose();
  });

  test("a releasing row keeps the ended run read until it reports stopped (review 2026-12-05)", async () => {
    const row = (status: string, release?: string) => ({ key: "e1", model: "m", origin: "started", visibility: "full", status, keep: "run", release, steps: [] });
    const serving = (n: number) => ({ v: 1, run_terminal: true, endpoints: [n < 3 ? row("ready", "releasing") : row("terminated")], steps: {} });
    const detail = (n: number) => ({ execution: { ...execution("completed").execution, serving: serving(n) } });
    const app = answering({ "workflow.detail": detail, "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    for (const [tick, expected] of [[3, 2], [6, 3], [9, 3]] as const) {
      app.sides.tick(tick);
      await settle();
      expect(reads()).toBe(expected);
    }
    app.dispose();
  });

  test("no id opens the newest live run; a unique prefix opens its run", () => {
    const app = answering({});
    app.viewers.openRun("");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "new" });
    app.viewers.openRun("ol");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "old" });
    app.dispose();
  });

  test("2026-12-24: the hint when no run is tracked names what works in this shell", () => {
    // It was the classic shell's, word for word: `/work lists workflows (t
    // triggers one)`. Here `/work` opens Tasks and there is no `t`.
    expect(NO_EXECUTIONS_MESSAGE).not.toContain("/work ");
    expect(NO_EXECUTIONS_MESSAGE).not.toContain("t triggers");
    expect(NO_EXECUTIONS_MESSAGE).toContain("/workflows lists them");
    expect(NO_EXECUTIONS_MESSAGE).toContain("/run <name>");
  });

  test("WJ-20 (2026-12-24): no id and no live run opens the newest one and says it has ended", () => {
    const ended = answering({}, () => {
      const state = runsState();
      return { ...state, sessions: Object.fromEntries(Object.entries(state.sessions)) };
    });
    ended.viewers.openRun("");
    // The fixture has a live run: no note.
    expect(ended.toasts).toEqual([]);
    expect(pickRun(sessionView(endedRunsState(), "s1")!, "")).toEqual({ id: "old", title: "old", note: NOT_LIVE_NOTE });
    expect(pickRun(sessionView(runsState(), "s1")!, "")).toEqual({ id: "new", title: "new" });
    ended.dispose();
  });

  test("a durable job reads its record then its traces", async () => {
    const app = answering({
      get_job: () => ({ job: { job_id: "77", status: "running", attempts: [{ attempt_no: 1, status: "running", backend: "slurm" }] } }),
      "traces.job": () => ({ traces: [{ step_name: "train", status: "ok", duration_ms: 4000 }] }),
    });
    app.viewers.open({ kind: "job", sid: "s1", title: "job 77", jobId: "77" });
    await settle();
    await settle();
    expect(app.calls.map((call) => call.method)).toEqual(["get_job", "traces.job"]);
    expect(app.viewers.state()?.load).toMatchObject({
      phase: "ready",
      content: { kind: "job", job: { jobId: "77", status: "running", traces: ["train · ok 4s"] } },
    });
    app.dispose();
  });
});

describe("a run's verbs, its other viewers and the way back (lane runs, 2026-12-24)", () => {
  const gateRun = (waiting: boolean) => ({
    execution: {
      execution_id: "new",
      workflow_name: "fx",
      workflow_version: "1.2.0",
      status: waiting ? "waiting_approval" : "running",
      durable_job_id: "77",
      steps: [{ name: "fetch", status: "succeeded" }, { name: "train", status: waiting ? "waiting_approval" : "running" }],
    },
  });
  const pkg = () => ({ workflow_name: "fx", steps: [{ name: "fetch" }, { name: "train", depends_on: ["fetch"] }] });

  test("WJ-11: the definition asked for is the version the run pinned", async () => {
    const app = answering({ "workflow.detail": () => gateRun(false), "workflow.package": pkg });
    app.viewers.openRun("new");
    await settle();
    expect(app.calls.find((call) => call.method === "workflow.package")?.params).toEqual({ workflow_name: "fx", version: "1.2.0" });
    app.dispose();
  });

  test("WJ-21: a definition that cannot be read is said on the graph, with the reason", async () => {
    const app = answering({ "workflow.detail": () => gateRun(false) });
    app.viewers.openRun("new");
    await settle();
    await settle();
    const load = app.viewers.state()?.load;
    expect(load).toMatchObject({ phase: "ready", content: { kind: "dag", model: { topology: "record", note: "drawn from the run's record, in its order: the definition could not be read (no workflow.package)" } } });
    app.dispose();
  });

  test("WJ-04: approve gate sends workflow.approve_gate with a boolean and reads the run again; the verbs go once it is answered", async () => {
    let waiting = true;
    const app = answering({
      "workflow.detail": () => gateRun(waiting),
      "workflow.package": pkg,
      "workflow.approve_gate": () => {
        waiting = false;
        return { execution_id: "new", status: "running" };
      },
    });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.slice(0, 2).map((item) => item.label)).toEqual(["approve gate train", "reject gate train"]);
    app.sides.key("escape");
    app.verb("approve:train");
    await settle();
    await settle();
    await settle();
    expect(app.calls.find((call) => call.method === "workflow.approve_gate")?.params).toEqual({ execution_id: "new", step_name: "train", approved: true });
    expect(app.toasts).toContain("approved train: the run goes on");
    // The run was read again, and no gate waits any more.
    expect(app.calls.filter((call) => call.method === "workflow.detail")).toHaveLength(2);
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.map((item) => item.id)).not.toContain("approve:train");
    app.dispose();
  });

  test("WJ-04: reject asks first; `no, leave it` sends nothing; the confirmed choice sends approved: false", async () => {
    const app = answering({ "workflow.detail": () => gateRun(true), "workflow.package": pkg, "workflow.approve_gate": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.verb("reject:train");
    expect(app.viewers.state()?.menu?.title).toBe("reject the gate? the run fails there");
    expect(app.viewers.state()?.menu?.items.map((item) => item.id)).toEqual([KEEP_ID, `${CONFIRM_PREFIX}reject:train`]);
    app.sides.key("enter");
    expect(app.viewers.state()?.menu).toBeUndefined();
    expect(app.calls.some((call) => call.method === "workflow.approve_gate")).toBe(false);
    app.verb("reject:train");
    for (const key of ["down", "enter"]) app.sides.key(key);
    await settle();
    expect(app.calls.find((call) => call.method === "workflow.approve_gate")?.params).toEqual({ execution_id: "new", step_name: "train", approved: false });
    app.dispose();
  });

  test("WJ-10: stop asks first, then sends workflow.cancel; an ended run has no stop", async () => {
    let status = "running";
    const app = answering({ "workflow.detail": () => ({ execution: { ...gateRun(false).execution, status } }), "workflow.package": pkg, "workflow.cancel": () => ({ status: "cancel_requested" }) });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.verb("stop");
    expect(app.calls.some((call) => call.method === "workflow.cancel")).toBe(false);
    expect(app.viewers.state()?.menu?.title).toBe("stop this run? it cannot be resumed");
    app.sides.key("enter");
    await settle();
    expect(app.calls.some((call) => call.method === "workflow.cancel")).toBe(false);
    app.verb("stop");
    app.sides.key(app.viewers.state()!.menu!.items[1]!.key);
    await settle();
    expect(app.calls.find((call) => call.method === "workflow.cancel")?.params).toEqual({ execution_id: "new" });
    expect(app.toasts).toContain("stop requested: the run ends at its next step boundary");
    status = "cancelled";
    app.verb("reload");
    await settle();
    await settle();
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.map((item) => item.id)).not.toContain("stop");
    app.dispose();
  });

  test("WJ-01, WJ-10: traces opens the traces of the run in the viewer's place; Esc goes back to the graph as it was, then closes", async () => {
    const app = answering({
      "workflow.detail": () => gateRun(false),
      "workflow.package": pkg,
      "traces.execution": () => ({ traces: [{ step_name: "fetch", status: "succeeded", duration_ms: 42_000 }], count: 1 }),
    });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.verb("traces");
    await settle();
    expect(app.calls.find((call) => call.method === "traces.execution")?.params).toEqual({ execution_id: "new" });
    expect(app.viewers.state()?.target).toMatchObject({ kind: "traces", scope: "execution", id: "new" });
    expect(app.viewers.state()?.load).toMatchObject({ phase: "ready", content: { kind: "traces", traces: { of: "run new", total: 1 } } });
    expect(app.sides.ui().keys?.at(-1)).toBe(KEY.back);
    expect(app.sides.escape()).toBe(true);
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "new" });
    expect(app.viewers.state()?.load.phase).toBe("ready");
    expect(app.sides.ui().keys?.at(-1)).toBe(KEY.close);
    expect(app.sides.escape()).toBe(true);
    expect(app.viewers.state()).toBeNull();
    app.dispose();
  });

  test("WJ-02: logs of the run is its log (workflow.logs), followed while the run lives", async () => {
    const app = answering({
      "workflow.detail": () => gateRun(false),
      "workflow.package": pkg,
      "workflow.logs": (n) => ({ lines: Array.from({ length: n }, (_, i) => ({ kind: "log", text: `line ${i + 1}` })), empty: false, notice: "" }),
    });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.verb("logs");
    await settle();
    expect(app.calls.find((call) => call.method === "workflow.logs")?.params).toEqual({ execution_id: "new", tail: 200 });
    expect(app.viewers.state()).toMatchObject({ follow: true, load: { phase: "ready", content: { kind: "text", text: "line 1" } } });
    // The run `new` is live in Tasks: the log is read again at the poll.
    app.sides.tick(3);
    await settle();
    expect(app.viewers.state()?.load).toMatchObject({ content: { text: "line 1\nline 2" } });
    app.dispose();
  });

  test("WJ-02: the log of a run that ended opens at its first line and is not polled", async () => {
    const app = answering({ "workflow.logs": () => ({ lines: [{ kind: "log", text: "a" }], empty: false, notice: "" }) });
    app.viewers.open({ kind: "runlog", sid: "s1", title: "old", executionId: "old" });
    await settle();
    expect(app.viewers.state()?.follow).toBe(false);
    app.sides.tick(3);
    await settle();
    expect(app.calls.filter((call) => call.method === "workflow.logs")).toHaveLength(1);
    app.dispose();
  });

  test("WJ-02: `logs` in the Tasks menu of a run opens its log viewer, not an empty Thread", async () => {
    const app = answering({ "workflow.logs": () => ({ lines: [{ kind: "log", text: "a" }], empty: false, notice: "" }) });
    app.sides.globalKey("ctrl+t");
    for (let i = 0; i < 20 && !(app.sides.side().list.cursor ?? "").endsWith("workflow:old"); i += 1) app.sides.key("down");
    expect(app.sides.side().list.cursor ?? "").toEndWith("workflow:old");
    app.sides.key(".");
    const logs = app.sides.side().menu?.items.find((item) => item.id === "logs");
    expect(logs).toBeDefined();
    app.sides.key(logs!.key);
    await settle();
    expect(app.viewers.state()?.target).toMatchObject({ kind: "runlog", executionId: "old", taskId: "workflow:old" });
    // The list did not enter the run's (empty) child Thread: its menu is closed and the viewer is drawn.
    expect(app.sides.side().menu).toBeNull();
    expect(app.sides.side().open).toBe(false);
    expect(app.calls.map((call) => call.method)).toContain("workflow.logs");
    app.dispose();
  });

  test("WJ-03: results lists the outputs; save asks the bridge to download and the files it wrote can be opened", async () => {
    const manifest = { schema_version: "1", outputs: [{ bucket: "b", key: "report/summary.md", step: "report", size_bytes: 10 }, { bucket: "b", key: "train/model.ckpt", step: "train", size_bytes: 20 }], outputs_total: 2 };
    const app = answering({
      "workflow.detail": () => gateRun(false),
      "workflow.package": pkg,
      "workflow.results": (_n, params) => (params?.destination === undefined ? manifest : { ...manifest, downloaded_files: ["results/new/report/summary.md", "results/new/train/model.ckpt"] }),
    });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.verb("results");
    await settle();
    expect(app.calls.find((call) => call.method === "workflow.results")?.params).toEqual({ execution_id: "new", native: true });
    expect(app.viewers.state()?.load).toMatchObject({ phase: "ready", content: { kind: "results", results: { total: 2 } } });
    app.verb("save");
    await settle();
    expect(app.calls.filter((call) => call.method === "workflow.results")[1]?.params).toEqual({ execution_id: "new", native: true, destination: "results/new" });
    expect(app.toasts).toContain("saving the outputs to results/new…");
    expect(app.toasts.at(-1)).toBe("saved 2 files to results/new");
    expect(app.viewers.state()?.load).toMatchObject({ content: { kind: "results", results: { downloaded: ["results/new/report/summary.md", "results/new/train/model.ckpt"], destination: "results/new" } } });
    // Only the text file is offered to the file viewer.
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.filter((item) => item.id.startsWith("open:")).map((item) => item.label)).toEqual(["open summary.md"]);
    app.sides.key("escape");
    app.verb("open:results/new/report/summary.md");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "file", path: "results/new/report/summary.md" });
    app.dispose();
  });

  test("a verb's reply for a viewer that is no longer shown changes nothing on screen", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const app = answering({
      "workflow.results": (n) => (n === 1 ? { schema_version: "1", outputs: [{ bucket: "b", key: "a.md" }], outputs_total: 1 } : new Promise((resolve) => (answer = resolve))),
      "workflow.logs": () => ({ lines: [], empty: true, notice: "" }),
    });
    app.viewers.open({ kind: "results", sid: "s1", title: "old", executionId: "old" });
    await settle();
    app.verb("save");
    app.viewers.open({ kind: "runlog", sid: "s1", title: "old", executionId: "old" });
    await settle();
    answer({ schema_version: "1", outputs: [], outputs_total: 0, downloaded_files: ["results/old/a.md"] });
    await settle();
    expect(app.viewers.state()?.target.kind).toBe("runlog");
    expect(app.viewers.state()?.load).toMatchObject({ content: { kind: "text" } });
    app.dispose();
  });

  test("WJ-10: definition sends /workflow show of the version that ran; job opens the run's job and comes back", async () => {
    const app = answering({ "workflow.detail": () => gateRun(false), "workflow.package": pkg, get_job: () => ({ job: { job_id: "77", status: "running", execution_id: "new" } }), "traces.job": () => ({ traces: [] }) });
    app.viewers.openRun("new");
    await settle();
    await settle();
    app.verb("definition");
    expect(app.lines).toEqual(["/workflow show fx@1.2.0"]);
    app.verb("job");
    await settle();
    await settle();
    expect(app.viewers.state()?.target).toMatchObject({ kind: "job", jobId: "77" });
    // WJ-08: from the job back to its run.
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.map((item) => item.label)).toContain("graph");
    app.sides.key("escape");
    expect(app.sides.escape()).toBe(true);
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "new" });
    app.dispose();
  });

  test("WJ-08: the job viewer shows what the Tasks poll knows of the job beside what get_job answers", async () => {
    const listed = { job_id: "77", project_id: "fx", venue: "fx-hpc", desired_max_attempts: 3, execution_id: "new" };
    const app = answering({ get_job: () => ({ job: { job_id: "77", status: "running", attempts: [{ attempt_no: 1, status: "running", backend: "slurm" }] } }), "traces.job": () => ({ traces: [] }) }, runsState, (id) => (id === "77" ? listed : undefined));
    app.viewers.openRun("job:77");
    await settle();
    await settle();
    expect(app.viewers.state()?.target).toEqual({ kind: "job", sid: "s1", title: "job 77", jobId: "77" });
    expect(app.viewers.state()?.load).toMatchObject({
      phase: "ready",
      content: { kind: "job", job: { executionId: "new", facts: [{ label: "project", value: "fx" }, { label: "runs on", value: "fx-hpc" }, { label: "attempts", value: "1/3" }] } },
    });
    app.dispose();
  });

  // 2026-12-31 (review of persona-12): the page's stop was `/job cancel`.
  test("a job of this session: no traces are asked for, and its page stops it through stop_job, asked once", async () => {
    let status = "running";
    const app = answering({
      get_job: () => ({ job: { id: "job-1", pid: 7, status, task_description: "train the picker" } }),
      stop_job: () => {
        status = "stopped";
        return { stopped: true, job_id: "job-1" };
      },
    });
    app.viewers.openRun("job:job-1");
    await settle();
    await settle();
    expect(app.calls.map((call) => call.method)).toEqual(["get_job"]);
    expect(app.viewers.state()?.load).toMatchObject({ phase: "ready", content: { kind: "job", job: { session: true, description: "train the picker" } } });
    app.verb("stop");
    // Asked first: nothing is sent, and the harmless answer is the first row.
    expect(app.viewers.state()?.menu?.title).toBe("stop this job? its process is ended");
    expect(app.viewers.state()?.menu?.items[0]?.label).toBe("no, leave it");
    expect(app.calls.map((call) => call.method)).not.toContain("stop_job");
    app.sides.key("down");
    app.sides.key("enter");
    await settle();
    await settle();
    expect(app.calls.find((call) => call.method === "stop_job")?.params).toEqual({ job_id: "job-1" });
    expect(app.lines).toEqual([]);
    expect(app.toasts).toEqual(["job job-1 stopped"]);
    expect(app.viewers.state()?.load).toMatchObject({ phase: "ready", content: { kind: "job", job: { status: "stopped" } } });
    // The log is a verb of the page.
    app.verb("log");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "log", jobId: "job-1" });
    app.dispose();
  });

  test("`job:` with no id names the command; it opens nothing", () => {
    const app = answering({});
    app.viewers.openRun("job:");
    expect(app.viewers.state()).toBeNull();
    expect(app.toasts).toEqual(["name a job: /job <id>"]);
    app.dispose();
  });
});
