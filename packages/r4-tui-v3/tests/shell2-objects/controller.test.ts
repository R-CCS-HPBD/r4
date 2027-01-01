import { describe, expect, test } from "bun:test";
import {
  type Row,
  type ThreadUi,
  line,
  makeCtx,
  placed,
  rowText,
  span,
  threadRows,
} from "../../../r4-console-core/src/render/index";
import { Log, T0, failedTurn, finished } from "../../../r4-console-core/tests/render/fixtures";
import { type SessionView, type Task, tableGet } from "../../../r4-console-core/src/view/index";
import { tablePut } from "../../../r4-console-core/src/view/state";
import {
  OBJECT_KEY_BINDINGS,
  activateObject,
  clearObjectState,
  discloseObject,
  discloseRow,
  discloseTurn,
  focusObject,
  initialObjectState,
  moveObjectFocus,
  objectAt,
  objectKey,
  objectMenu,
  objectTitle,
  rowObjectId,
  resolveObjectAction,
  updateObjectSelection,
} from "../../src/shell2/objects";
import type { ObjectAction, ObjectSelection } from "../../src/shell2/objects";
import type { VerbCommand } from "../../src/shell2/menu/types";

function screenOf(view: SessionView, ui: ThreadUi = {}, taskId?: string): { thread: readonly Row[] } {
  return { thread: threadRows(makeCtx(view, 100, { now: T0 + 30_000, ...ui, ...(taskId ? { taskId } : {}) })) };
}

function selectionOf(view: SessionView, ui: ThreadUi = {}, taskId?: string): ObjectSelection {
  return updateObjectSelection(initialObjectState(view.session.id), { view, taskId, detail: ui.detail, screen: screenOf(view, ui, taskId) });
}

function rerender(selection: ObjectSelection, view: SessionView, taskId?: string): ObjectSelection {
  return updateObjectSelection(selection.state, { view, taskId, detail: selection.detail, screen: screenOf(view, selection.ui, taskId) });
}

function commandOf(action: ObjectAction): VerbCommand {
  if (action.kind !== "run_verb") throw new Error(`expected an existing verb command, got ${action.kind}`);
  return action.command;
}

function taskView(): SessionView {
  return new Log()
    .turn(0, "t1", "run the work")
    .task(0, { id: "workflow:run-1", kind: "workflow", title: "fit", state: "running", external: { runId: "run-1" } })
    .add(0, "t1/wf", "task", { ref: { taskId: "workflow:run-1" } })
    .task(0, { id: "job:77", kind: "job", title: "77", state: "failed", external: { jobId: "77" } })
    .add(0, "t1/job", "task", { ref: { taskId: "job:77" } })
    .task(0, { id: "job:88", kind: "job", title: "88", state: "running", external: { jobId: "88" } })
    .add(0, "t1/live", "task", { ref: { taskId: "job:88" } })
    .task(0, { id: "future:9", kind: "hologram", title: "future", state: "running" })
    .add(0, "t1/future", "task", { ref: { taskId: "future:9" } })
    .endTurn(2_000, "t1", "done")
    .view();
}

function askView(kind = "question", state?: "answered"): SessionView {
  const log = new Log()
    .turn(0, "t1", "choose")
    .add(0, "t1/ask", "ask", { state: "waiting", ref: { askId: "q1" } })
    .op(0, "ask.open", {
      ask: {
        id: "q1",
        kind,
        prompt: kind === "plan" ? "Execute this plan?" : "Which model?",
        options: kind === "plan"
          ? [{ id: "execute_ask", label: "Execute with approval" }]
          : [{ id: "ak", label: "1-D ak135" }],
        allowNote: false,
      },
    });
  return (state ? log.op(500, "ask.resolve", { askId: "q1", state, answer: "ak" }) : log).view();
}

function artifactView(): SessionView {
  const specs = [
    ["file", "report.md"],
    ["table", "rows.csv"],
    ["diff", "src/a.py"],
    ["dag", "run-1"],
    ["log", "77"],
    ["citation", "S1"],
  ] as const;
  const log = new Log().turn(0, "t1", "artifacts").add(0, "t1/output", "tool", { body: "terminal output" });
  specs.forEach(([kind, ref], index) => {
    const id = `art-${kind}`;
    log.op(index + 1, "artifact.add", { artifact: { id, kind, title: ref, ref } });
    log.add(index + 1, `t1/${id}`, "artifact", { ref: { artifactId: id } });
  });
  log.op(10, "artifact.add", { artifact: { id: "art-terminal", kind: "terminal", title: "output", ref: "t1/output" } });
  log.add(10, "t1/art-terminal", "artifact", { ref: { artifactId: "art-terminal" } });
  return log.endTurn(20, "t1", "done").view();
}

function withSession(view: SessionView, sid: string): SessionView {
  return { ...view, session: { ...view.session, id: sid } };
}

function withTask(view: SessionView, id: string, patch: Partial<Task>): SessionView {
  const task = tableGet(view.tasks, id);
  if (!task) throw new Error(`missing task ${id}`);
  return { ...view, tasks: tablePut(view.tasks, id, { ...task, ...patch }) };
}

describe("semantic object selection and focus", () => {
  test("uses core semantic ids, ignores decorative/unknown rows, and accepts frozen arrays", () => {
    const view = finished().view;
    const ctx = makeCtx(view, 100, {});
    const decorative = placed([line(span("decorative"))], ctx)[0] as Row;
    const ghost = { ...decorative, id: "ghost", expandable: true };
    const rows = Object.freeze([decorative, ghost, ...screenOf(view).thread]);
    const selection = updateObjectSelection(initialObjectState("s1"), { view, screen: { thread: rows } });

    expect(selection.objects.length).toBeGreaterThan(4);
    expect(selection.objects.every((object) => object.id !== "ghost")).toBe(true);
    expect(selection.objects.every((object) => object.rowIndex >= 2)).toBe(true);
    expect(selection.objects.map((object) => object.id)).toContain("fold:t1/ls");
    expect(selection.objects.map((object) => object.id)).toContain("footer:t1");
    expect(Object.isFrozen(rows)).toBe(true);
  });

  test("focus works by id/index, survives inserted decoration, and clamps at both ends", () => {
    const view = finished().view;
    let selection = selectionOf(view);
    expect(selection.focusedIndex).toBe(-1);
    selection = moveObjectFocus(selection, "next");
    const first = selection.focused?.id;
    expect(first).toBeDefined();
    selection = moveObjectFocus(selection, "next");
    const current = selection.focused?.id as string;
    expect(current).not.toBe(first);

    const decorative = placed([line(span("new decoration"))], makeCtx(view, 100, {}))[0] as Row;
    selection = updateObjectSelection(selection.state, {
      view,
      screen: { thread: [decorative, ...screenOf(view, selection.ui).thread] },
    });
    expect(selection.focused?.id).toBe(current);
    expect(selection.focusedIndex).toBe(1);
    const focusedRow = screenOf(view, selection.ui).thread.find((row) => row.id === current) as Row;
    expect(rowText(focusedRow)).toStartWith("▌");

    selection = focusObject(selection, 10_000);
    const last = selection.focused?.id;
    expect(selection.focusedIndex).toBe(selection.objects.length - 1);
    expect(moveObjectFocus(selection, "next")).toBe(selection);
    expect(moveObjectFocus(selection, "last").focused?.id).toBe(last);
    expect(moveObjectFocus(selection, "first").focusedIndex).toBe(0);
    expect(moveObjectFocus(focusObject(selection, 0), "previous").focusedIndex).toBe(0);
    expect(focusObject(selection, "missing")).toBe(selection);
    expect(moveObjectFocus(selectionOf(view), "previous").focusedIndex).toBe(selectionOf(view).objects.length - 1);
  });

  test("when the focused row disappears its old index is clamped, not lost", () => {
    const view = finished().view;
    const before = moveObjectFocus(selectionOf(view), "last");
    const removed = before.focused?.id;
    const oldIndex = before.focusedIndex;
    const rows = screenOf(view).thread.filter((row) => row.id !== removed);
    const after = updateObjectSelection(before.state, { view, screen: { thread: rows } });

    expect(removed).toBe("footer:t1");
    expect(after.focused?.id).not.toBe(removed);
    expect(after.focusedIndex).toBe(Math.min(oldIndex, after.objects.length - 1));
    expect(after.ui.focus).toBe(after.focused?.id);
  });

  test("a click on a row opens and closes its block without taking the focus (QA 2026-12-14)", () => {
    const body = "one\ntwo";
    const tool = { name: "shell_exec", primaryArg: "make", args: "make fit" };
    const view = new Log().turn(0, "t1", "go").add(1, "t1/a", "tool", { tool, body }).close(2, "t1/a").done([3, 4], "t1/text", "text", { body: "answer" }).endTurn(5, "t1", "done").view();
    let selection = selectionOf(view);
    const rows = screenOf(view).thread;
    const head = rows.findIndex((row) => row.id === "t1/a");
    expect(rowObjectId(rows, head)).toBe("t1/a");
    expect(selection.state.expand["t1/a"]).toBeUndefined();

    selection = discloseRow(selection, rows, head);
    expect(selection.state.expand["t1/a"]).toBe(1);
    expect(selection.focused).toBeUndefined();

    // A click on a detail row under the head closes the same block.
    const open = screenOf(view, selection.ui).thread;
    expect(rowObjectId(open, head + 1)).toBe("t1/a");
    selection = discloseRow(rerender(selection, view), open, head + 1);
    expect(selection.state.expand["t1/a"]).toBe(0);

    // A text row has nothing to disclose; a row above every object has no owner.
    const text = rows.findIndex((row) => row.id === "t1/text");
    expect(discloseRow(selection, rows, text)).toBe(selection);
    expect(rowObjectId([{}, { id: "x" }], 0)).toBeUndefined();
  });

  test("a row id such as __proto__ has safe own-key disclosure state", () => {
    const view = finished().view;
    const turn = tableGet(view.turns, "t1");
    const block = turn?.blocks.find((candidate) => candidate.id === "t1/think");
    if (!turn || !block) throw new Error("missing shared thought fixture");
    const renamed = { ...block, id: "__proto__" };
    const changed = { ...view, turns: tablePut(view.turns, "t1", { ...turn, blocks: turn.blocks.map((one) => one.id === block.id ? renamed : one) }) };
    let selection = selectionOf(changed);
    selection = focusObject(selection, "__proto__");
    const opened = discloseObject(selection);

    expect(opened.selection.focused?.id).toBe("__proto__");
    expect(Object.hasOwn(opened.selection.state.expand, "__proto__")).toBe(true);
    expect(Object.hasOwn(opened.selection.state.expand, "toString")).toBe(false);
    expect(opened.selection.state.expand.__proto__).toBe(1);
  });

  test("one derivation and one linear traversal cover more than 200 turns", () => {
    const log = new Log();
    for (let index = 0; index < 210; index += 1) {
      const at = index * 10;
      log.turn(at, `t${index}`, `turn ${index}`)
        .done([at + 1, at + 2], `t${index}/text`, "text", { body: `answer ${index}` })
        .endTurn(at + 3, `t${index}`, "done");
    }
    const view = log.view();
    let selection = selectionOf(view);
    expect(selection.objects).toHaveLength(420);
    expect(new Set(selection.objects.map((object) => object.id)).size).toBe(420);

    selection = focusObject(selection, 0);
    for (let index = 1; index < selection.objects.length; index += 1) selection = moveObjectFocus(selection, "next");
    expect(selection.focusedIndex).toBe(419);
    expect(selection.focused?.id).toBe("footer:t209");
    expect(moveObjectFocus(selection, "next")).toBe(selection);
    expect(rerender(selection, view).focused?.id).toBe("footer:t209");
  });
});

describe("session-scoped disclosure", () => {
  test("Enter cycles capped detail, whole body and closed through the real core renderer", () => {
    const body = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`).join("\n");
    const view = new Log().turn(0, "t1", "long").add(0, "t1/tool", "tool", { body }).close(100, "t1/tool").view();
    let selection = focusObject(selectionOf(view), "t1/tool");

    selection = discloseObject(selection).selection;
    expect(selection.state.expand["t1/tool"]).toBe(1);
    let rendered = rerender(selection, view);
    let text = screenOf(view, rendered.ui).thread.map(rowText).join("\n");
    expect(text).toContain("line 1");
    expect(text).toContain("… 5 more lines");
    expect(text).not.toContain("line 25");

    selection = discloseObject(rendered).selection;
    expect(selection.state.expand["t1/tool"]).toBe(2);
    rendered = rerender(selection, view);
    text = screenOf(view, rendered.ui).thread.map(rowText).join("\n");
    expect(text).toContain("line 25");
    expect(text).not.toContain("more lines");

    selection = discloseObject(rendered).selection;
    expect(selection.state.expand["t1/tool"]).toBe(0);
    text = screenOf(view, selection.ui).thread.map(rowText).join("\n");
    expect(text).not.toContain("line 1");
  });

  test("fold expansion adds only real child block objects and collapse reconciles focus", () => {
    const view = finished().view;
    let selection = focusObject(selectionOf(view), "fold:t1/ls");
    expect(objectAt(selection, "t1/read1")).toBeUndefined();
    selection = discloseObject(selection).selection;
    selection = rerender(selection, view);
    expect(objectAt(selection, "t1/read1")?.kind).toBe("block");
    selection = focusObject(selection, "t1/read1");
    selection = discloseObject(selection, "fold:t1/ls").selection;
    selection = rerender(selection, view);

    expect(objectAt(selection, "t1/read1")).toBeUndefined();
    expect(selection.focused).toBeDefined();
    expect(objectAt(selection, selection.focused?.id)).toBeDefined();
  });

  test("per-id zero closes one object even while the host's global detail is on", () => {
    const view = finished().view;
    let selection = focusObject(selectionOf(view, { detail: true }), "t1/ctx");
    selection = discloseObject(selection).selection;
    expect(selection.state.expand["t1/ctx"]).toBe(0);
    let text = screenOf(view, { ...selection.ui, detail: selection.detail }).thread.map(rowText).join("\n");
    expect(text).not.toContain("passage 1: picks.md");

    selection = discloseObject(selection).selection;
    expect(selection.state.expand["t1/ctx"]).toBe(1);
    text = screenOf(view, { ...selection.ui, detail: selection.detail }).thread.map(rowText).join("\n");
    expect(text).toContain("passage 1: picks.md");
  });

  test("session changes and explicit clear drop expansion and focus", () => {
    const first = finished().view;
    const second = withSession(first, "s2");
    let selection = focusObject(selectionOf(first), "t1/think");
    selection = discloseObject(selection).selection;
    expect(Object.hasOwn(selection.state.expand, "t1/think")).toBe(true);

    selection = updateObjectSelection(selection.state, { view: second, screen: screenOf(second) });
    expect(selection.state.expand).toEqual({});
    expect(selection.focused).toBeUndefined();
    selection = updateObjectSelection(selection.state, { view: first, screen: screenOf(first) });
    expect(selection.state.expand).toEqual({});
    expect(clearObjectState()).toEqual({ sid: "", index: -1, expand: {} });
  });

  test("invalid ids and non-expandable objects fail without crashing", () => {
    const selection = selectionOf(finished().view);
    expect(discloseObject(selection, "missing").action).toMatchObject({ kind: "unavailable", verb: "disclose" });
    expect(discloseObject(selection, "t1/text").action).toMatchObject({ kind: "unavailable" });
  });
});

describe("actual-owner object actions", () => {
  test("every Artifact kind maps to its established ViewerTarget", () => {
    const selection = selectionOf(artifactView());
    const cases = [
      ["t1/art-file", { kind: "file", path: "report.md", artifactId: "art-file" }],
      ["t1/art-table", { kind: "file", path: "rows.csv", artifactId: "art-table" }],
      ["t1/art-diff", { kind: "diff", path: "src/a.py", artifactId: "art-diff" }],
      ["t1/art-dag", { kind: "dag", executionId: "run-1", artifactId: "art-dag" }],
      ["t1/art-log", { kind: "log", jobId: "77", artifactId: "art-log" }],
      ["t1/art-terminal", { kind: "terminal", blockId: "t1/output", artifactId: "art-terminal" }],
      ["t1/art-citation", { kind: "citation", citeSid: "S1", artifactId: "art-citation" }],
    ] as const;
    for (const [id, expected] of cases) {
      const action = activateObject(selection, id).action;
      expect(action).toMatchObject({ kind: "open_viewer", target: { sid: "s1", ...expected } });
    }
  });

  test("unsupported Artifact kinds name their refusal and stay non-dispatching", () => {
    const view = new Log().turn(0, "t1", "show")
      .op(0, "artifact.add", { artifact: { id: "a1", kind: "figure", title: "plot", ref: "plot.png" } })
      .add(0, "t1/figure", "artifact", { ref: { artifactId: "a1" } })
      .op(1, "artifact.add", { artifact: { id: "a2", kind: "hologram", title: "future", ref: "h" } })
      .add(1, "t1/future", "artifact", { ref: { artifactId: "a2" } })
      .view();
    const selection = selectionOf(view);

    expect(resolveObjectAction(selection, "open", "t1/figure")).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("not drawn") });
    expect(resolveObjectAction(selection, "open", "t1/future")).toMatchObject({ kind: "unavailable", reason: "no viewer for a hologram" });
    expect(objectMenu(selection, "t1/future")[0]).toMatchObject({ id: "open", available: false, reason: "no viewer for a hologram" });
  });

  test("Task Thread and viewer actions use existing task ids and targets", () => {
    const selection = selectionOf(taskView());
    expect(resolveObjectAction(selection, "open_thread", "t1/wf")).toEqual({ kind: "open_task", sid: "s1", taskId: "workflow:run-1" });
    expect(resolveObjectAction(selection, "logs", "t1/job")).toMatchObject({ kind: "open_viewer", target: { kind: "job", jobId: "77" } });
    expect(resolveObjectAction(selection, "dag", "t1/wf")).toMatchObject({ kind: "open_viewer", target: { kind: "dag", executionId: "run-1" } });
    expect(commandOf(resolveObjectAction(selection, "stop", "t1/wf"))).toMatchObject({ kind: "rpc", method: "workflow.cancel", params: { execution_id: "run-1" } });
    expect(commandOf(resolveObjectAction(selection, "traces", "t1/wf"))).toMatchObject({ kind: "view", view: "traces", taskId: "workflow:run-1" });

    const commands = objectMenu(selection, "t1/wf").map((item) => item.id);
    expect(commands).toContain("open_thread");
    expect(commands).toContain("dag");
    expect(commands).toContain("copy_id");
    // 2026-12-24 (lane runs, audit WJ-02): a run's `logs` is its log viewer
    // (`workflow.logs`), so it is offered beside `open Thread`. Until then it
    // had no viewer and was left out as a second way to open the Thread.
    expect(commands).toContain("logs");
    expect(resolveObjectAction(selection, "logs", "t1/wf")).toMatchObject({ kind: "open_viewer", target: { kind: "runlog", executionId: "run-1" } });
    expect(commandOf(resolveObjectAction(selection, "results", "t1/wf"))).toMatchObject({ kind: "view", view: "results", taskId: "workflow:run-1" });
  });

  test("supported job retry returns the existing adapter command; unsupported retry is explicit", () => {
    const selection = selectionOf(taskView());
    expect(commandOf(resolveObjectAction(selection, "retry", "t1/job"))).toMatchObject({ kind: "adapter", action: "retryJob", id: "77" });
    expect(resolveObjectAction(selection, "retry", "t1/live")).toMatchObject({ kind: "unavailable", reason: "retry is not available for this task" });
    expect(resolveObjectAction(selection, "stop", "t1/job")).toMatchObject({ kind: "unavailable" });
    expect(objectMenu(selection, "t1/job").some((item) => item.id === "stop")).toBe(false);
  });

  test("future Task kinds expose no invented thread or lifecycle action", () => {
    const selection = selectionOf(taskView());
    expect(resolveObjectAction(selection, "open_thread", "t1/future")).toMatchObject({ kind: "unavailable", reason: "a hologram has no thread to open" });
    expect(resolveObjectAction(selection, "stop", "t1/future")).toMatchObject({ kind: "unavailable" });
    expect(commandOf(resolveObjectAction(selection, "copy_id", "t1/future"))).toMatchObject({ kind: "copy", text: "9" });
    expect(objectMenu(selection, "t1/future")).toEqual([
      { id: "open_thread", label: "open Thread", available: false, reason: "a hologram has no thread to open" },
      { id: "copy_id", label: "copy id", available: true },
    ]);
  });

  // Lane L4 2026-12-04, plan M3: the text of a message, not only its id.
  test("copy text: an answer block copies its text; the menu offers it before copy id", () => {
    const view = new Log()
      .turn(0, "t1", "explain the residuals")
      .add(0, "t1/text", "text", { body: "ANSWER line one\nline two\u0007" })
      .endTurn(1_000, "t1", "done")
      .view();
    const selection = selectionOf(view);
    const block = selection.objects.find((object) => object.kind === "block" && object.block?.kind === "text");
    expect(block).toBeDefined();
    const menu = objectMenu(selection, block!.id);
    expect(menu.map((item) => item.id)).toEqual(["copy_text", "copy_id"]);
    expect(commandOf(resolveObjectAction(selection, "copy_text", block!.id))).toEqual({
      kind: "copy",
      text: "ANSWER line one\nline two",
      done: "copied 24 chars",
    });
  });

  test("copy text: a turn copies its user line and its answer", () => {
    const selection = selectionOf(failedTurn().view);
    const turn = selection.objects.find((object) => object.kind === "turn");
    expect(turn).toBeDefined();
    const action = resolveObjectAction(selection, "copy_text", turn!.id);
    const text = turn!.turn.user;
    expect(text).not.toBe("");
    expect(commandOf(action)).toMatchObject({ kind: "copy" });
    expect((commandOf(action) as Extract<VerbCommand, { kind: "copy" }>).text.startsWith(text)).toBe(true);
    expect(objectMenu(selection, turn!.id).some((item) => item.id === "copy_text" && item.label === "copy text")).toBe(true);
  });

  test("copy text: an object with no text says so and is not offered", () => {
    const selection = selectionOf(taskView());
    expect(resolveObjectAction(selection, "copy_text", "t1/future")).toMatchObject({ kind: "unavailable" });
  });

  test("turn/block copy_id copies only the exact raw id", () => {
    const selection = selectionOf(failedTurn().view);
    expect(commandOf(resolveObjectAction(selection, "copy_id", "footer:t1"))).toEqual({ kind: "copy", text: "t1", done: "copied the id of this turn: t1" });
    expect(commandOf(resolveObjectAction(selection, "copy_id", "t1/text"))).toEqual({ kind: "copy", text: "t1/text", done: "copied the id of this row: t1/text" });
  });

  test("an untrusted external id cannot smuggle controls into a copy action", () => {
    const changed = withTask(taskView(), "job:77", { external: { jobId: "77\ncopy_other" } });
    const action = resolveObjectAction(selectionOf(changed), "copy_id", "t1/job");
    expect(action).toMatchObject({ kind: "unavailable", reason: "that action has a control character in its target id" });
    expect(JSON.stringify(action)).not.toContain("copy_other");
  });

  test("turn verbs are target ids only when the core offers them", () => {
    const failed = selectionOf(failedTurn().view);
    expect(resolveObjectAction(failed, "retry", "footer:t1")).toEqual({ kind: "turn_verb", sid: "s1", turnId: "t1", verb: "retry" });
    expect(resolveObjectAction(failed, "details", "footer:t1")).toMatchObject({ kind: "turn_verb", verb: "details" });
    // 2026-12-24 (parity rows G21, G22, keys C10 to C13): a finished turn
    // has its verbs too; until then `retry` was refused on it.
    const done = selectionOf(finished().view);
    expect(resolveObjectAction(done, "retry", "footer:t1")).toEqual({ kind: "turn_verb", sid: "s1", turnId: "t1", verb: "retry" });
    expect(resolveObjectAction(done, "save", "footer:t1")).toEqual({ kind: "turn_verb", sid: "s1", turnId: "t1", verb: "save" });
    expect(resolveObjectAction(done, "fork", "footer:t1")).toMatchObject({ kind: "turn_verb", verb: "fork" });
    expect(resolveObjectAction(failed, "save", "footer:t1")).toMatchObject({ kind: "unavailable", reason: "save is not available for this turn" });
    expect(resolveObjectAction(done, "made_up", "footer:t1")).toMatchObject({ kind: "unavailable" });
    expect(objectMenu(done, "footer:t1").map((item) => item.label)).toEqual(["resend", "edit (rewinds to here)", "details", "save to knowledge", "fork session", "copy text", "copy id"]);
  });

  test("a turn's details open every block of it, and close them when all are open", () => {
    const selection = selectionOf(finished().view);
    const own = selection.objects.filter((object) => object.expandable);
    expect(own.length).toBeGreaterThan(1);
    const open = discloseTurn(selection, "t1");
    expect(own.every((object) => open.state.expand[object.id] === 1)).toBe(true);
    const closed = discloseTurn(rerender(open, finished().view), "t1");
    expect(own.every((object) => closed.state.expand[object.id] === 0)).toBe(true);
    expect(discloseTurn(selection, "no-such-turn")).toBe(selection);
  });

  test("a citation opens with what its row carried, and on the Knowledge page when it names an artifact", () => {
    const view = new Log()
      .turn(0, "t1", "cite")
      .op(1, "artifact.add", { artifact: { id: "cite:fx-art-1", kind: "citation", title: "[S1] picks.csv", ref: "S1" } })
      .add(1, "t1/c1", "artifact", { summary: "[S1] picks.csv", body: "station phase\nsource: fx-src-9\nproject: fx-project", ref: { artifactId: "cite:fx-art-1" } })
      .op(2, "artifact.add", { artifact: { id: "cite:S2", kind: "citation", title: "[S2] notes.md", ref: "S2" } })
      .add(2, "t1/c2", "artifact", { summary: "[S2] notes.md", ref: { artifactId: "cite:S2" } })
      .endTurn(20, "t1", "done")
      .view();
    const selection = selectionOf(view);
    expect(resolveObjectAction(selection, "open", "t1/c1")).toMatchObject({
      kind: "open_viewer",
      target: { kind: "citation", citeSid: "S1", sourceId: "fx-src-9", projectId: "fx-project", preview: "station phase" },
    });
    expect(resolveObjectAction(selection, "library", "t1/c1")).toEqual({ kind: "open_page", page: "knowledge", target: "fx-art-1", title: "[S1] picks.csv" });
    expect(objectMenu(selection, "t1/c1").map((item) => item.label)).toEqual(["open viewer", "open in Knowledge", "copy id"]);
    // A passage with no artifact of its own: the id is only its label.
    expect(resolveObjectAction(selection, "library", "t1/c2")).toMatchObject({ kind: "unavailable" });
    expect(objectMenu(selection, "t1/c2").some((item) => item.id === "library")).toBe(false);
    expect(resolveObjectAction(selection, "library", "footer:t1")).toMatchObject({ kind: "unavailable", reason: "only a citation opens in Knowledge" });
  });

  // 2026-12-24 (parity row G01): Enter on an edit row opens the diff viewer
  // on the file, with the diff the tool reported as its stand-in.
  test("an edit row opens the diff viewer on its file, with the diff it carries", () => {
    const diff = "@@ -1 +1 @@\n-x\n+y";
    const view = new Log()
      .turn(0, "t1", "edit")
      .op(1, "artifact.add", { artifact: { id: "diff:src/a.py", kind: "diff", title: "src/a.py", ref: "src/a.py" } })
      .add(1, "t1/edit", "artifact", { summary: "src/a.py", body: diff, ref: { artifactId: "diff:src/a.py" } })
      .op(2, "artifact.add", { artifact: { id: "diff:b.py", kind: "diff", title: "b.py", ref: "b.py" } })
      .add(2, "t1/bare", "artifact", { summary: "b.py", ref: { artifactId: "diff:b.py" } })
      .endTurn(20, "t1", "done")
      .view();
    const selection = selectionOf(view);
    expect(activateObject(selection, "t1/edit").action).toMatchObject({ kind: "open_viewer", target: { kind: "diff", path: "src/a.py", reported: diff } });
    const bare = activateObject(selection, "t1/bare").action;
    expect(bare).toMatchObject({ kind: "open_viewer", target: { kind: "diff", path: "b.py" } });
    expect(JSON.stringify(bare)).not.toContain("reported");
  });

  // 2026-12-24: the verb menu of a Thread row was titled by the row's id.
  test("a row's menu is titled by the words of the row, never by its id", () => {
    const view = new Log()
      .turn(0, "t1", "fit the picks\nper station")
      .add(1, "t1/tool", "tool", { tool: { name: "file_read", primaryArg: "data/picks.csv" } })
      .op(2, "artifact.add", { artifact: { id: "cite:S2", kind: "citation", title: "[S2] notes.md", ref: "S2" } })
      .add(2, "t1/c2", "artifact", { summary: "[S2] notes.md", ref: { artifactId: "cite:S2" } })
      .add(3, "t1/text", "text", { body: "an answer" })
      .endTurn(20, "t1", "done")
      .view();
    const selection = selectionOf(view);
    expect(objectTitle(selection, "footer:t1")).toBe("turn: fit the picks");
    expect(objectTitle(selection, "t1/tool")).toBe("file_read data/picks.csv");
    expect(objectTitle(selection, "t1/c2")).toBe("[S2] notes.md");
    expect(objectTitle(selection, "no-such-row")).toBe("");
    for (const object of selection.objects) expect(objectTitle(selection, object.id)).not.toBe(object.id);
  });

  test("an open Ask activates the native dock target, never a response", () => {
    const selection = focusObject(selectionOf(askView()), "t1/ask");
    const activation = activateObject(selection);
    expect(activation.action).toEqual({ kind: "focus_ask", sid: "s1", askId: "q1" });
    expect(activation.action?.kind).not.toBe("run_verb");
    expect(objectAt(selection, "t1/ask")?.ask?.state).toBe("open");

    const answered = selectionOf(askView("question", "answered"));
    expect(activateObject(answered, "t1/ask").action).toMatchObject({ kind: "unavailable", reason: "this Ask is already answered" });
  });

  test("a plan Ask retains owner answerability and never auto-approves", () => {
    const selection = selectionOf(askView("plan"));
    const object = objectAt(selection, "t1/ask");
    expect(object?.ask).toMatchObject({ id: "q1", kind: "plan", state: "open" });
    expect(activateObject(selection, "t1/ask").action).toEqual({ kind: "focus_ask", sid: "s1", askId: "q1" });
    expect(objectMenu(selection, "t1/ask").some((item) => item.id === "retry" || item.id === "stop")).toBe(false);
  });

  test("no unknown object id produces an AppAction-like dispatch", () => {
    const selection = selectionOf(finished().view);
    expect(resolveObjectAction(selection, "stop", "missing")).toMatchObject({ kind: "unavailable", verb: "stop" });
    expect(objectMenu(selection, "missing")).toEqual([]);
  });
});

describe("plain key mapping and no automatic pane opening", () => {
  test("one table gives arrows, disclosure, owner actions and an accessible way out", () => {
    const chords = OBJECT_KEY_BINDINGS.map((binding) => binding.chord);
    expect(chords).toEqual(["up", "down", "pageup", "pagedown", "home", "end", "enter", "right", ".", "escape", "tab", "left"]);
    expect(OBJECT_KEY_BINDINGS.every((binding) => binding.keys !== "" && binding.action !== "")).toBe(true);

    const view = finished().view;
    let selection = selectionOf(view);
    const down = objectKey(selection, "down");
    expect(down.used).toBe(true);
    expect(down.action).toBeUndefined();
    expect(down.selection.focusedIndex).toBe(0);
    selection = objectKey(down.selection, "end").selection;
    expect(selection.focusedIndex).toBe(selection.objects.length - 1);
    selection = objectKey(selection, "pageup", 3).selection;
    expect(selection.focusedIndex).toBe(selection.objects.length - 4);

    const menu = objectKey(selection, ".");
    expect(menu.menuObjectId).toBe(selection.focused?.id);
    expect(menu.action).toBeUndefined();
    const left = objectKey(selection, "left");
    expect(left.used).toBe(false);
    expect(left.action).toBeUndefined();
    const escape = objectKey(selection, "escape");
    expect(escape.leaveFocus).toBe(true);
    expect(escape.selection.focused).toBeUndefined();
  });

  test("ordinary disclosure and arrow navigation never open a viewer or Ask", () => {
    const view = new Log().turn(0, "t1", "quiet")
      .add(0, "t1/thought", "thinking", { body: "one line" })
      .close(10, "t1/thought")
      .view();
    let selection = objectKey(selectionOf(view), "down").selection;
    selection = focusObject(selection, "t1/thought");
    const result = objectKey(selection, "enter");

    expect(result.used).toBe(true);
    expect(result.action).toBeUndefined();
    expect(result.selection.state.expand["t1/thought"]).toBe(1);
    expect(objectKey(result.selection, "right").used).toBe(false);
  });

  test("Right on a Task requests only its Thread; Enter on an Artifact explicitly requests its viewer", () => {
    const tasks = focusObject(selectionOf(taskView()), "t1/job");
    const taskResult = objectKey(tasks, "right");
    expect(taskResult.action).toEqual({ kind: "open_task", sid: "s1", taskId: "job:77" });
    expect(taskResult.action?.kind).not.toBe("open_viewer");
    expect(objectKey(tasks, "enter").action).toEqual({ kind: "open_task", sid: "s1", taskId: "job:77" });

    const artifact = focusObject(selectionOf(artifactView()), "t1/art-file");
    const artifactResult = objectKey(artifact, "enter");
    expect(artifactResult.action).toMatchObject({ kind: "open_viewer", target: { kind: "file", path: "report.md" } });
  });
});
