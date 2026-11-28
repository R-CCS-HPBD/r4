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
import { VIEWER_KEYS } from "../../src/shell2/viewers/frame";
import { NOW, runsState } from "../shell2-tasks/fixtures";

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
    const base = { runtime, toast: () => undefined, width: () => width, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController(base);
    const sides = viewers.wrap(
      createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }),
    );
    const bump = (): void => void setVersion((n) => n + 1);
    return { viewers, sides, runtime, calls, bump, dispose };
  });
}

type App = ReturnType<typeof mount>;

/** Move the list's cursor onto `taskId` (at most 20 rows down). */
function cursorTo(app: App, taskId: string): void {
  for (let i = 0; i < 20 && !(app.sides.side().list.cursor ?? "").endsWith(taskId); i += 1) app.sides.key("down");
  expect(app.sides.side().list.cursor ?? "").toEndWith(taskId);
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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
    expect(app.sides.ui().keys).toEqual(VIEWER_KEYS);
    expect(app.sides.frame().panel.some((row) => row.spans.some((s) => s.text.includes("▤ old")))).toBe(true);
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
