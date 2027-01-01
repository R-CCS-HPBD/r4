/** Lane UX-S4, the mount: the side region as one state (page, drawer, dock,
 * keys, the child Thread, the verb menu, Ctrl+G). */

import { describe, expect, test } from "bun:test";

import { rowText } from "../../../r4-console-core/src/render/index";
import {
  type SideContext,
  type SideState,
  NO_VERBS,
  OTHER_SESSION,
  askReply,
  blurSide,
  enterSide,
  enterView,
  hasDetail,
  selectTask,
  focusSide,
  initialSide,
  leaveChild,
  menuTitle,
  nextAskSide,
  openSide,
  sideFrame,
  sideHasKeys,
  sideKey,
  sideShown,
} from "../../src/shell2/tasks/side";
import { Log, MIN, NOW, TEAM, fold, runsState, scenario } from "./fixtures";

const STATE = scenario();

function frameOf(side: SideState, width: number, height = 20) {
  return sideFrame(side, { state: STATE, sid: "s1", width, height, now: NOW });
}

function ctxOf(side: SideState, state = STATE): SideContext {
  return { state, sid: "s1", rows: sideFrame(side, { state, sid: "s1", width: 80, height: 20, now: NOW }).rows, page: 5 };
}

/** Keys in order; the last result. */
function press(side: SideState, ...chords: string[]) {
  let result = { side } as ReturnType<typeof sideKey>;
  for (const chord of chords) result = sideKey(result.side, chord, ctxOf(result.side));
  return result;
}

describe("sideFrame", () => {
  test("closed under 160 columns: no region", () => {
    for (const width of [80, 120, 159]) {
      const frame = frameOf(initialSide(), width);
      expect(frame.placement.mode).toBe("none");
      expect(frame.panel).toEqual([]);
    }
  });

  test("Ctrl+T: a page under 120, a drawer of 40 from 120; exactly the height", () => {
    const open = openSide(initialSide());
    const page = frameOf(open, 80);
    expect(page.placement).toEqual({ mode: "page", sideWidth: 80, threadWidth: 0 });
    expect(page.panel).toHaveLength(20);
    expect(rowText(page.panel[0]!)).toContain("NEEDS YOU (1)");
    const drawer = frameOf(open, 120);
    expect(drawer.placement).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 80 });
    expect(drawer.panel).toHaveLength(20);
    expect(rowText(drawer.panel[0]!)).toBe("│ Tasks");
    expect(rowText(drawer.panel[1]!)).toBe("│ › type to filter");
  });

  test("a dock from 160 with tasks: auto, drawn without a focus bar while the composer has the keys", () => {
    const frame = frameOf(initialSide("auto"), 180);
    expect(frame.placement.mode).toBe("dock");
    expect(frame.panel.map(rowText).join("\n")).not.toContain("▌");
    expect(frameOf(initialSide("off"), 180).placement.mode).toBe("none");
    const focused = frameOf(openSide(initialSide("off")), 180);
    expect(focused.panel.map(rowText).join("\n")).toContain("▌");
  });

  test("200 nodes: the cursor walk keeps the focused row on screen, nothing is capped", () => {
    const log = new Log("s1");
    for (let n = 0; n < 200; n += 1) {
      log.task({ id: `agent:a${n}`, kind: "agent", title: `agent ${String(n).padStart(3, "0")}`, state: "running", startedAt: NOW - MIN });
    }
    const state = fold(log);
    let side = openSide(initialSide());
    for (let step = 0; step < 199; step += 1) {
      const frame = sideFrame(side, { state, sid: "s1", width: 80, height: 10, now: NOW });
      expect(frame.rows).toHaveLength(200);
      expect(frame.panel.map(rowText).join("\n")).toContain("▌");
      side = sideKey({ ...side, start: frame.start }, "down", { state, sid: "s1", rows: frame.rows, page: 9 }).side;
    }
    const last = sideFrame(side, { state, sid: "s1", width: 80, height: 10, now: NOW });
    expect(last.panel.map(rowText).at(-1)).toContain("agent 199");
  });
});

describe("sideKey", () => {
  test("the list has the keys while open; Esc and Ctrl+T close it", () => {
    const open = openSide(initialSide());
    expect(sideHasKeys(initialSide())).toBe(false);
    expect(sideHasKeys(open)).toBe(true);
    expect(openSide(open)).toBe(open);
    expect(press(open, "escape").side.open).toBe(false);
    expect(press(open, "ctrl+t").side.open).toBe(false);
  });

  test("a digit on the Needs you row answers the child's Ask from the parent", () => {
    const result = press(openSide(initialSide()), "1");
    expect(result.action).toEqual({ kind: "answer", sid: "s1", askId: "a1", optionId: "y" });
  });

  // 2026-12-30 (UX review, decision D1): `always` is never one digit away.
  test("the digit of `always` opens the Ask's card instead of answering; once and no still answer", () => {
    const options = ["once", "always", "reject"].map((id) => ({ id, label: id }));
    const ask = { id: "approval:7", kind: "approval", prompt: "run this?", options, allowNote: false };
    const state = fold(new Log("s1", "x").push("ask.open", NOW - 1000, { ask }));
    const open = openSide(initialSide());
    const key = (chord: string) => sideKey(open, chord, ctxOf(open, state));
    expect(key("1").action).toEqual({ kind: "answer", sid: "s1", askId: "approval:7", optionId: "once" });
    expect(key("3").action).toEqual({ kind: "answer", sid: "s1", askId: "approval:7", optionId: "reject" });
    const always = key("2");
    expect(always.action).toBeUndefined();
    // The card opens on the grant's own question, not on the choices with
    // `once` preselected and no word of why nothing was sent.
    expect(always.side).toMatchObject({ open: false, answering: "approval:7", granting: "always" });
    expect(key("1").side.granting).toBeUndefined();
  });

  // 2026-12-24 (audit TEAM-1): Enter on a role entered a child Thread, and a
  // role has no turns: an empty page. It asks for the role's detail viewer.
  test("Enter on a role asks for its detail viewer; the list and the Thread stay as they are", () => {
    const side = openSide(initialSide());
    const result = press(side, "down", "down", "enter");
    expect(result.action).toEqual({ kind: "detail", taskId: "role:experiment" });
    expect(result.side.path.taskIds).toEqual([]);
    expect(result.side.open).toBe(true);
  });

  test("a child Thread closes the list; Esc in it goes back up (the mount's path when a Task has no viewer)", () => {
    const entered = enterSide(openSide(initialSide()), { state: STATE, sid: "s1" }, "s1", "role:experiment").side;
    expect(entered.open).toBe(false);
    expect(entered.path.taskIds).toEqual([TEAM, "role:experiment"]);
    const up = leaveChild(entered);
    expect(up?.path.taskIds).toEqual([TEAM]);
    expect(leaveChild(leaveChild(up!)!)).toBeUndefined();
  });

  test("Enter on the Needs you row enters the asking Task with its card open", () => {
    const side = press(openSide(initialSide()), "enter").side;
    expect(side.path.taskIds).toEqual([TEAM, "role:reviewer"]);
    expect(side.answering).toBe("a1");
  });

  test("a Task of another session is not entered here", () => {
    const result = press(openSide(initialSide()), "down", "down", "down", "down", "down", "down", "enter");
    expect(result.action).toEqual({ kind: "toast", text: OTHER_SESSION });
    expect(result.side.path.taskIds).toEqual([]);
  });

  test("`.` opens the verb menu of the focused Task; a letter runs its command, a stop once it is confirmed", () => {
    const menu = press(openSide(initialSide()), "down", "down", "down", ".");
    expect(menu.side.menu?.title).toBe("468124");
    expect(sideHasKeys({ ...menu.side, open: false })).toBe(true);
    const ask = sideKey(menu.side, "s", ctxOf(menu.side));
    expect(ask.action).toBeUndefined();
    expect(ask.side.menu?.title).toBe("stop this job?");
    const run = sideKey(ask.side, "s", ctxOf(ask.side));
    expect(run.side.menu).toBeNull();
    expect(run.side.menuTask).toBeNull();
    expect(run.action).toEqual({ kind: "run", command: { kind: "adapter", action: "cancelJob", id: "468124", done: "stopping job 468124" } });
  });

  test("Esc closes the menu, not the list", () => {
    const menu = press(openSide(initialSide()), "down", ".").side;
    const closed = sideKey(menu, "escape", ctxOf(menu));
    expect(closed.side.menu).toBeNull();
    expect(closed.side.open).toBe(true);
    expect(closed.action).toBeUndefined();
  });

  test("`.` on the plan row says so; on a Task the view no longer has: a toast", () => {
    const side = openSide(initialSide());
    const plan = press(side, "end", "up", ".");
    expect(plan.side.menu).toBeNull();
    expect(plan.action).toEqual({ kind: "toast", text: NO_VERBS });
    const gone = sideKey(side, ".", { ...ctxOf(side), state: fold(new Log("s1")) });
    expect(gone.side.menu).toBeNull();
    expect(gone.action).toEqual({ kind: "toast", text: NO_VERBS });
  });
});

describe("Ctrl+G and answers", () => {
  test("the Ask on screen opens its card; none: a toast", () => {
    const result = nextAskSide(initialSide(), STATE, "s1");
    expect(result.side.answering).toBe("a1");
    const none = nextAskSide(initialSide(), fold(new Log("s1")), "s1");
    expect(none.action).toEqual({ kind: "toast", text: "nothing is waiting for you" });
  });

  test("an Ask of another session: a toast that names it", () => {
    const result = nextAskSide(initialSide(), STATE, "s9");
    expect(result.side.answering).toBeUndefined();
    expect(result.action?.kind).toBe("toast");
  });

  test("askReply: approvals by decision, questions by text, anything else refused", () => {
    expect(askReply("approval:7", "once")).toEqual({ kind: "approval", id: "7", decision: "once" });
    expect(askReply("approval:7", "y")).toBeUndefined();
    expect(askReply("question:q:1", "blue")).toEqual({ kind: "question", id: "q:1", answer: "blue" });
    expect(askReply("plan:1", "ok")).toBeUndefined();
    expect(askReply("a1", "y")).toBeUndefined();
  });

  test("menuTitle: the title, else kind and id", () => {
    expect(menuTitle({ kind: "job", id: "job:468124", title: "" })).toBe("job 468124");
    expect(menuTitle({ kind: "role", id: "role:x", title: "experiment" })).toBe("experiment");
  });
});

// ── lane L4 2026-12-04: drawn is not "has the keys" (plan P2, P3, P7) ───────

describe("focus: the list is drawn while open, has the keys while focused", () => {
  test("Ctrl+T opens it focused; blur keeps the drawer drawn, the composer gets the keys", () => {
    const open = openSide(initialSide());
    expect(open).toMatchObject({ open: true, focused: true });
    expect(sideHasKeys(open)).toBe(true);
    const blurred = blurSide(open, 120);
    expect(blurred).toMatchObject({ open: true, focused: false });
    expect(sideHasKeys(blurred)).toBe(false);
    // Still drawn: a drawer at 120, no focus bar (the composer has the keys).
    const frame = frameOf(blurred, 120);
    expect(frame.placement.mode).toBe("drawer");
    expect(frame.panel.map((row) => rowText(row)).join("\n")).not.toContain("▌");
    expect(sideShown(blurred, 120)).toBe(true);
  });

  test("focusSide gives the keys back; Ctrl+T on a drawn list takes them too", () => {
    const blurred = blurSide(openSide(initialSide()), 130);
    expect(sideHasKeys(focusSide(blurred))).toBe(true);
    expect(openSide(blurred)).toMatchObject({ open: true, focused: true });
    // A closed list is not focused by focusSide: the same object comes back.
    const closed = initialSide();
    expect(focusSide(closed)).toBe(closed);
    expect(sideHasKeys(focusSide(closed))).toBe(false);
  });

  test("under 100 columns a page cannot sit under the composer: blur closes it", () => {
    const blurred = blurSide(openSide(initialSide()), 80);
    expect(blurred).toMatchObject({ open: false, focused: false });
    expect(frameOf(blurred, 80).placement.mode).toBe("none");
  });

  test("a list that lost the keys is not a page after a resize below 100", () => {
    const blurred = blurSide(openSide(initialSide()), 120);
    expect(sideShown(blurred, 90)).toBe(false);
    expect(frameOf(blurred, 90).placement.mode).toBe("none");
    expect(frameOf(blurred, 110).placement.mode).toBe("drawer");
  });

  test("blur closes an open verb menu: the menu never waits without the keys", () => {
    const menu = press(openSide(initialSide()), "down", ".").side;
    expect(menu.menu).not.toBeNull();
    const blurred = blurSide(menu, 140);
    expect(blurred.menu).toBeNull();
    expect(sideHasKeys(blurred)).toBe(false);
  });

  test("Esc and Ctrl+T close the list: closed is never focused", () => {
    expect(press(openSide(initialSide()), "escape").side).toMatchObject({ open: false, focused: false });
    expect(press(openSide(initialSide()), "ctrl+t").side).toMatchObject({ open: false, focused: false });
  });
});

describe("Enter on a run, a step or a job opens its viewer (plan P7)", () => {
  const RUNS = runsState();
  const ctx = (side: SideState): SideContext => ({
    state: RUNS,
    sid: "s1",
    rows: sideFrame(side, { state: RUNS, sid: "s1", width: 80, height: 40, now: NOW }).rows,
    page: 5,
  });
  const enterOn = (taskId: string) => {
    const side = openSide(initialSide());
    const rows = ctx(side).rows;
    const index = rows.findIndex((ref) => ref.section !== "needs" && ref.node.task.id === taskId);
    expect(index).toBeGreaterThanOrEqual(0);
    let result = { side } as ReturnType<typeof sideKey>;
    for (let n = 0; n < index; n += 1) result = sideKey(result.side, "down", ctx(result.side));
    return sideKey(result.side, "enter", ctx(result.side));
  };

  test("a workflow run: its DAG, not an empty child Thread", () => {
    const result = enterOn("workflow:new");
    expect(result.action).toEqual({ kind: "run", command: { kind: "view", view: "dag", taskId: "workflow:new" } });
    expect(result.side.path.taskIds).toEqual([]);
  });

  test("a step of a run: the run's DAG", () => {
    const result = enterOn("step:new:train");
    expect(result.action).toEqual({ kind: "run", command: { kind: "view", view: "dag", taskId: "step:new:train" } });
  });

  test("enterView: workflow and step → dag, job → logs, anything else → its Thread", () => {
    expect(enterView({ kind: "workflow" })).toBe("dag");
    expect(enterView({ kind: "step", external: { runId: "r1" } })).toBe("dag");
    expect(enterView({ kind: "step", parentId: "workflow:r1" })).toBe("dag");
    expect(enterView({ kind: "step", parentId: "teamup:t" })).toBeUndefined();
    expect(enterView({ kind: "job", external: { jobId: "77" } })).toBe("logs");
    expect(enterView({ kind: "teamup" })).toBeUndefined();
  });

  // 2026-12-24 (audit TEAM-11): a typed `/teamup status <id>` opened Tasks
  // with nothing selected.
  test("selectTask opens the list on that Task, clears the filter and unfolds what is above it", () => {
    const folded = { ...initialSide(), list: { cursor: null, filter: "zzz", folds: { [`task:s1:${TEAM}`]: true } } };
    const next = selectTask(folded, { state: STATE, sid: "s1" }, "role:experiment");
    expect(next).toMatchObject({ open: true, focused: true, list: { cursor: "task:s1:role:experiment", filter: "", folds: { [`task:s1:${TEAM}`]: false } } });
    expect(selectTask(initialSide(), { state: STATE, sid: "s1" }, "teamup:nobody")).toBeUndefined();
    expect(selectTask(initialSide(), { state: STATE, sid: "s9" }, TEAM)).toBeUndefined();
  });

  test("hasDetail: a team-up, a role, a loop, an iteration and a plan run's agent; not a sub-agent, a run or a job", () => {
    for (const kind of ["teamup", "role", "loop", "iteration"]) expect(hasDetail({ kind, id: `${kind}:x` })).toBe(true);
    expect(hasDetail({ kind: "agent", id: "planagent:r1:fit#1" })).toBe(true);
    for (const kind of ["agent", "workflow", "step", "job", "plan"]) expect(hasDetail({ kind, id: `${kind}:x` })).toBe(false);
  });
});
