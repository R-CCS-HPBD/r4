/**
 * A viewer over a read that goes wrong or comes late (2026-12-25): the menu
 * acts on what it named, a failed poll keeps the content, a viewer left
 * before its first read is read on the way back, nothing is asked while
 * the bridge is down, and a file read outside the session's folder says so.
 */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { rowText } from "../../../r4-console-core/src/render/index";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { createSideController } from "../../src/shell2/tasks/controller";
import { createViewerController } from "../../src/shell2/viewers/controller";
import { knownRoot, sessionRoot } from "../../src/shell2/viewers/workspace-root";
import { NOW, runsState } from "../shell2-tasks/fixtures";
import { settle } from "../shell2/helpers";

const THAT_CHANGED = "that changed: open the menu again";

interface Call {
  method: string;
  params: Record<string, unknown>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};

function mount(extra: Record<string, unknown> = {}) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const calls: Call[] = [];
    const runtime = {
      sessionId: "s1",
      status: "up",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: (method: string, params: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => void calls.push({ method, params, resolve, reject })),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const toasts: string[] = [];
    const base = { runtime, toast: (text: string) => void toasts.push(text), width: () => 120, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController({ ...base, ...extra });
    const sides = viewers.wrap(createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }));
    const answerFrom = async (from: number, value: unknown): Promise<void> => {
      calls[from]!.resolve(value);
      await tick();
      for (const call of calls.slice(from + 1)) call.resolve({});
      await tick();
    };
    const choose = (id: string): void => {
      sides.key(".");
      sides.key(viewers.state()!.menu!.items.find((item) => item.id.startsWith(id))!.key);
    };
    const panel = (): string => sides.frame().panel.map((row) => rowText(row)).join("\n");
    return { viewers, sides, calls, toasts, runtime, dispose, answerFrom, choose, panel };
  });
}

const detail = (steps: readonly Record<string, string>[], status = "running"): unknown => ({ execution: { execution_id: "run-x", workflow_name: "", status, steps } });
const RUNNING = detail([{ name: "fit", status: "running" }]);
const gateAt = (step: string): unknown =>
  detail(
    ["check-data", "publish"].map((name) => ({ name, status: name === step ? "waiting_approval" : "completed" })),
    "waiting_approval",
  );

async function openRun(first: unknown) {
  const app = mount();
  app.viewers.openRun("run-x");
  await app.answerFrom(0, first);
  return app;
}

describe("the verb menu over a read that moves on", () => {
  test("approve, opened for one gate, never approves the next one", async () => {
    const app = await openRun(gateAt("check-data"));
    app.sides.key(".");
    const approve = app.viewers.state()!.menu!.items.find((item) => item.label.startsWith("approve gate"))!;
    expect(approve.label).toContain("check-data");
    const from = app.calls.length;
    app.sides.tick(3);
    await app.answerFrom(from, gateAt("publish"));
    app.sides.key(approve.key);
    await tick();
    expect(app.calls.some((call) => call.method === "workflow.approve_gate")).toBe(false);
    expect(app.toasts).toEqual([THAT_CHANGED]);
    app.dispose();
  });

  test("the question before a reject holds the same way", async () => {
    const app = await openRun(gateAt("check-data"));
    app.choose("reject");
    expect(app.viewers.state()!.menu!.title).toContain("reject the gate?");
    const from = app.calls.length;
    app.sides.tick(3);
    await app.answerFrom(from, gateAt("publish"));
    for (const key of ["down", "enter"]) app.sides.key(key);
    await tick();
    expect(app.calls.some((call) => call.method === "workflow.approve_gate")).toBe(false);
    expect(app.toasts).toEqual([THAT_CHANGED]);
    app.dispose();
  });
});

describe("a read that fails over content", () => {
  test("the content stays with the reason, and the beat asks again until one works", async () => {
    const app = await openRun(RUNNING);
    let from = app.calls.length;
    app.sides.tick(3);
    app.calls[from]!.reject(new Error("bridge request timed out"));
    await tick();
    expect(app.viewers.state()!.load).toMatchObject({ phase: "ready", content: { kind: "dag" }, stale: "bridge request timed out" });
    expect(app.panel()).toMatch(/stale: bridge request timed out · f5 retry/u);
    expect(app.panel()).toContain("fit");
    from = app.calls.length;
    app.sides.tick(6);
    expect(app.calls.length).toBeGreaterThan(from);
    await app.answerFrom(from, RUNNING);
    expect(app.panel()).not.toContain("stale");
    app.dispose();
  });

  test("nothing is asked while the bridge is not up; the first beat after it asks", async () => {
    const app = await openRun(RUNNING);
    const from = app.calls.length;
    app.runtime.status = "down";
    app.sides.tick(3);
    app.sides.tick(6);
    expect(app.calls).toHaveLength(from);
    app.runtime.status = "up";
    app.sides.tick(9);
    expect(app.calls.length).toBeGreaterThan(from);
    app.dispose();
  });

  test("Esc back to a viewer left before its first read answered reads it", async () => {
    const app = mount();
    app.viewers.openRun("run-x");
    app.choose("logs");
    expect(app.viewers.state()!.target.kind).toBe("runlog");
    app.calls[0]!.resolve(RUNNING);
    await tick();
    const from = app.calls.length;
    app.sides.key("escape");
    expect(app.viewers.state()!.target.kind).toBe("dag");
    expect(app.calls[from]?.method).toBe("workflow.detail");
    await app.answerFrom(from, RUNNING);
    expect(app.viewers.state()!.load.phase).toBe("ready");
    app.dispose();
  });
});

describe("the session's folder is not known", () => {
  const failing = { request: async () => Promise.reject(new Error("bridge request timed out")), launch: () => "/launch" };

  test("a read-only diff is shown, and says which folder it was read in", async () => {
    const app = mount({ workspaceRoot: () => sessionRoot(failing), readGit: async () => "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n" });
    app.viewers.open({ kind: "diff", sid: "s1", title: "x", path: "x", source: "git" });
    await tick();
    expect(app.viewers.state()!.load.phase).toBe("ready");
    expect(app.panel().replace(/[\s│]+/gu, " ")).toContain("the session's folder is not known (bridge request timed out): read in /launch");
    app.dispose();
  });

  test("a list to act on, or a write, is refused; a bridge without worktrees is in its one folder", async () => {
    expect(() => knownRoot({ root: "/launch", why: "timed out" })).toThrow("the session's folder is not known (timed out)");
    const old = await sessionRoot({ ...failing, request: async () => Promise.reject(new Error("unknown method: worktree.list")) });
    expect(knownRoot(old)).toBe("/launch");
  });
});
