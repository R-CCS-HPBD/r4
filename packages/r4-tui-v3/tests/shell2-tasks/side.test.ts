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
  initialSide,
  leaveChild,
  menuTitle,
  nextAskSide,
  openSide,
  sideFrame,
  sideHasKeys,
  sideKey,
} from "../../src/shell2/tasks/side";
import { Log, MIN, NOW, TEAM, fold, scenario } from "./fixtures";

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
    expect(rowText(drawer.panel[0]!)).toMatch(/^│ Tasks\s+type to filter$/u);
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

  test("Enter on a child enters its Thread and closes the list; Esc in it goes back up", () => {
    const entered = press(openSide(initialSide()), "down", "down", "enter").side;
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

  test("`.` opens the verb menu of the focused Task; a letter runs its command", () => {
    const menu = press(openSide(initialSide()), "down", "down", "down", ".");
    expect(menu.side.menu?.title).toBe("468124");
    expect(sideHasKeys({ ...menu.side, open: false })).toBe(true);
    const run = sideKey(menu.side, "s", ctxOf(menu.side));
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

  test("`.` on the plan row does nothing; on a Task the view no longer has: a toast", () => {
    const side = openSide(initialSide());
    const plan = press(side, "end", "up", ".");
    expect(plan.side.menu).toBeNull();
    expect(plan.action).toBeUndefined();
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
