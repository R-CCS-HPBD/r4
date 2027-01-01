/** The project scope of Tasks (2026-12-25, audits WJ-13, WORK-1, keys C25)
 * and what a poll reads first (WJ-22). */

import { describe, expect, test } from "bun:test";
import { rowText, spansWidth } from "../../../r4-console-core/src/render/index";
import { type TaskSources, taskIds } from "../../../r4-console-core/src/tasks/index";
import { detailRequests } from "../../src/shell2/tasks/poll";
import { type TaskScope, noteOrigins, splitScope } from "../../src/shell2/tasks/scope";
import { type SideState, initialSide, openSide, pollFocus, selectTask, sideFrame } from "../../src/shell2/tasks/side";
import { shellScreen } from "../../src/shell2/tasks/side-screen";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { initialNav } from "../../src/shell2/state/nav";
import { FakeBridge, initResult, settle } from "../shell2/helpers";
import { Log, MIN, NOW, fold, ids, viewOf } from "./fixtures";

const HERE = "teamup:here";
const THERE = "teamup:there";
const LOOP = "loop:far";
const UNKNOWN = "loop:unknown";

function log(): Log {
  const live = { state: "running", startedAt: NOW - MIN };
  return new Log("s1")
    .task({ id: HERE, kind: "teamup", title: "here", ...live })
    .task({ id: THERE, kind: "teamup", title: "there", ...live })
    .task({ id: "role:there:pm", parentId: THERE, kind: "role", title: "pm", state: "done", endedAt: NOW - 1000 })
    .task({ id: LOOP, kind: "loop", title: "far loop", state: "done", endedAt: NOW - 1000 })
    .task({ id: UNKNOWN, kind: "loop", title: "unknown", ...live });
}

const origins = new Map([
  [HERE, { project: "a", own: false }],
  [THERE, { project: "b", own: false }],
  [LOOP, { project: "b", own: false }],
]);
const SCOPE: TaskScope = { project: "a", origins };

function listed(over: Partial<{ filter: string; scope: TaskScope; state: ReturnType<typeof fold>; width: number }> = {}) {
  const side: SideState = { ...openSide(initialSide()), list: { cursor: null, filter: over.filter ?? "", folds: {} } };
  const input = { state: over.state ?? fold(log()), sid: "s1", width: over.width ?? 80, height: 20, now: NOW, scope: over.scope ?? SCOPE };
  const frame = sideFrame(side, input);
  return { side, frame, ids: ids(frame.rows), text: frame.panel.map(rowText).join("\n") };
}

describe("what the list leaves out", () => {
  test("another project's work, with the children, the counts and how many", () => {
    const { ids: shown, frame } = listed();
    expect(shown).toEqual([HERE, UNKNOWN]);
    expect(frame.sections.counts).toEqual({ needs: 0, running: 2, done: 0 });
    expect(frame.scope).toEqual({ all: false, hidden: 2 });
  });

  test("all: brings it back, alone or beside a filter word", () => {
    expect(listed({ filter: "all:" }).ids).toHaveLength(5);
    expect(listed({ filter: "all: there" }).ids).toContain(THERE);
    expect(listed({ filter: "all: there" }).ids).not.toContain(HERE);
    expect(splitScope("small: x")).toEqual({ all: false, words: "small: x" });
    expect(splitScope("mouse all:")).toEqual({ all: true, words: "mouse" });
  });

  test("never work that waits for the user, nor work this console started", () => {
    const asked = fold(log().ask("q1", NOW - 1000, "role:there:pm"));
    expect(listed({ state: asked }).ids).toContain(THERE);
    const waiting = fold(log().task({ id: LOOP, kind: "loop", title: "far loop", state: "waiting" }));
    expect(listed({ state: waiting }).ids).toContain(LOOP);
    const own = { project: "a", origins: new Map([...origins, [THERE, { project: "b", own: true }]]) };
    expect(listed({ scope: own }).ids).toContain(THERE);
  });

  test("a session without a project leaves nothing out and names no scope", () => {
    const { ids: shown, frame } = listed({ scope: { project: "", origins } });
    expect(shown).toHaveLength(5);
    expect(frame.scope).toBeUndefined();
  });
});

describe("how the list says it", () => {
  test("a drawer: the scope in the head, the count and the word below it", () => {
    for (const width of [100, 120, 180]) {
      const { frame, text } = listed({ width });
      expect(text).toContain("Tasks · this project");
      expect(text).toContain("type to filter");
      expect(text).toContain("2 from other projects: type all:");
      expect(frame.panel).toHaveLength(20);
      expect(frame.panel.every((row) => spansWidth(row.spans) <= frame.placement.sideWidth)).toBe(true);
    }
    expect(listed({ width: 120, filter: "all:" }).text).toContain("runs and jobs: this project only");
  });

  test("a page: on the prompt row", () => {
    const state = fold(log());
    const prompt = (filter: string): string => {
      const { side, frame } = listed({ filter });
      const base = { view: viewOf(state, "s1"), width: 80, height: 24, now: NOW, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] };
      return shellScreen(base, side, frame).composer.map(rowText).join("");
    };
    expect(prompt("")).toContain("this project · 2 from other projects: type all:");
    expect(prompt("all:")).toContain("all projects · runs and jobs: this project only");
  });

  test("an empty list says where it looked", () => {
    const only = fold(new Log("s1").task({ id: THERE, kind: "teamup", title: "there", state: "running" }));
    expect(listed({ state: only }).text).toContain("no tasks in this project");
    expect(listed({ state: only, filter: "all: zzz" }).text).toContain('no task matches "zzz"');
  });

  test("a Task selected by its id is on the list, whatever its project", () => {
    const side = selectTask(initialSide(), { state: fold(log()), sid: "s1", scope: SCOPE }, THERE);
    expect(side?.list).toMatchObject({ cursor: `task:s1:${THERE}`, filter: "all:" });
    expect(selectTask(initialSide(), { state: fold(log()), sid: "s1", scope: SCOPE }, HERE)?.list.filter).toBe("");
  });
});

describe("where the project comes from", () => {
  const SOURCES = {
    teams: [{ session_id: "t", project_id: "b" }, { session_id: "old", project_id: null }, { session_id: "mine", project_id: "b", fromEvents: {} }],
    loops: [{ loop_id: "l", project_id: "b", companion_session_id: "s1" }, { loop_id: "m", project_id: "b", companion_session_id: "s9" }],
    plans: [{ run_id: "p", project_id: "b" }],
    workflows: [{ execution_id: "w", status: "running" }],
  } as unknown as TaskSources;

  test("team-ups, loops and plan runs; a null project is unknown; own work is known", () => {
    const map = noteOrigins(new Map(), SOURCES, "s1");
    expect(Object.fromEntries(map)).toEqual({
      "teamup:t": { project: "b", own: false },
      "teamup:mine": { project: "b", own: true },
      "loop:l": { project: "b", own: true },
      "loop:m": { project: "b", own: false },
      "teamrun:p": { project: "b", own: false },
    });
    expect(noteOrigins(map, SOURCES, "s1")).toBe(map);
    // Own work stays own when a later list no longer says it.
    expect(noteOrigins(map, { teams: [{ session_id: "mine", project_id: "b" }] } as unknown as TaskSources, "s2").get("teamup:mine")?.own).toBe(true);
  });

  test("the runtime keeps it from its own poll", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => NOW });
    await runtime.start();
    const polling = runtime.pollTasks();
    const replies: Record<string, unknown> = { "teamup.list": { sessions: [{ session_id: "t", name: "t", status: "completed", iteration: 1, project_id: "elsewhere" }] } };
    for (let n = 0; n < 12; n += 1) {
      for (const made of bridge.requests) made.resolve(replies[made.method] ?? {});
      await settle();
    }
    await polling;
    expect(runtime.taskScope().project).toBe("example");
    expect(runtime.taskScope().origins.get("teamup:t")).toEqual({ project: "elsewhere", own: false });
  });
});

describe("what a poll reads first", () => {
  const RUNS = Array.from({ length: 12 }, (_, n) => ({ execution_id: `w${n}`, workflow_name: "fit", status: "running" }));
  const JOBS = Array.from({ length: 12 }, (_, n) => ({ id: `j${n}`, status: "running" }));
  const read = (focus: string[], method: string, key: string): unknown[] =>
    detailRequests({ workflows: RUNS, jobs: JOBS } as unknown as TaskSources, focus).filter((one) => one.method === method).map((one) => one.params[key]);

  test("the Tasks on screen, then the order of the list, still at most eight", () => {
    expect(read([taskIds.workflow("w11"), taskIds.workflow("w9")], "workflow.detail", "execution_id")).toEqual(["w11", "w9", "w0", "w1", "w2", "w3", "w4", "w5"]);
    expect(read([taskIds.job("j10")], "get_job", "job_id")[0]).toBe("j10");
    expect(read([], "workflow.detail", "execution_id")[0]).toBe("w0");
  });

  test("the focus is the selected row, then the rows drawn, each with its parents", () => {
    const many = new Log("s1");
    for (let n = 0; n < 40; n += 1) many.task({ id: `workflow:w${n}`, kind: "workflow", title: `w${n}`, state: "running" });
    many.task({ id: "step:w30:fit", parentId: "workflow:w30", kind: "step", title: "fit", state: "running" });
    const state = fold(many);
    const side: SideState = { ...openSide(initialSide()), list: { cursor: "task:s1:step:w30:fit", filter: "", folds: {} } };
    const frame = sideFrame(side, { state, sid: "s1", width: 80, height: 10, now: NOW });
    const focus = pollFocus(side, frame, state);
    expect(focus.slice(0, 2)).toEqual(["step:w30:fit", "workflow:w30"]);
    expect(focus).toContain("workflow:w29");
    expect(focus).not.toContain("workflow:w0");
    const closed = initialSide();
    expect(pollFocus(closed, sideFrame(closed, { state, sid: "s1", width: 80, height: 10, now: NOW }), state)).toEqual([]);
  });
});
