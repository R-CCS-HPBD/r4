/** Mounted Thread objects: the pure controller over the real core frame and owner routes. */
import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { Log } from "../../../r4-console-core/tests/render/fixtures";
import type { SessionView, ViewState } from "../../../r4-console-core/src/view/index";
import { putSessionView } from "../../../r4-console-core/src/view/state";
import { Shell2App } from "../../src/shell2/app";
import { Composer } from "../../src/shell2/composer";
import type { ComposerProps } from "../../src/shell2/state/composer-seam";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import type { ViewerController } from "../../src/shell2/viewers";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const LONG_BODY = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`).join("\n");

interface Mounted {
  setup: Setup;
  bridge: FakeBridge;
  runtime: SessionRuntime;
  viewers: ViewerController;
  copied: string[];
  props: () => ComposerProps;
  show: (view: SessionView) => Promise<void>;
  frame: () => Promise<string[]>;
  done: () => void;
}

async function mount(width = 80, height = 24): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult({ id: "s1" });
  let runtime: SessionRuntime | undefined;
  let viewers: ViewerController | undefined;
  const copied: string[] = [];
  const seen: ComposerProps[] = [];
  const composer = (props: ComposerProps) => {
    seen.push(props);
    return <Composer {...props} />;
  };
  const setup = await testRender(
    () => (
      <Shell2App
        bridge={bridge}
        onQuit={() => undefined}
        onRuntime={(made) => (runtime = made)}
        onViewers={(made) => (viewers = made)}
        composer={composer as never}
        copy={(text) => copied.push(text)}
      />
    ),
    { width, height, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string[]> => {
    await pause(45);
    await setup.renderOnce();
    return setup.captureCharFrame().replace(/\n$/u, "").split("\n").map((row) => row.trimEnd());
  };
  await frame();
  const rt = runtime as SessionRuntime;
  const show = async (view: SessionView): Promise<void> => {
    // Feed the reducer-built fixture through the mounted runtime's one ViewState.
    // The production surface has no test-only object store or alternate renderer.
    const internal = rt as unknown as { state: ViewState; onChange: () => void };
    internal.state = putSessionView(internal.state, "s1", view);
    internal.onChange();
    await frame();
  };
  return {
    setup,
    bridge,
    runtime: rt,
    viewers: viewers as ViewerController,
    copied,
    props: () => seen[0] as ComposerProps,
    show,
    frame,
    done: () => setup.renderer.destroy(),
  };
}

function longTool(): SessionView {
  return new Log()
    .turn(0, "t1", "long output")
    .add(0, "t1/tool", "tool", { body: LONG_BODY })
    .close(10, "t1/tool")
    .endTurn(20, "t1", "done")
    .view();
}

function taskThread(): SessionView {
  return new Log()
    .turn(0, "t1", "delegate")
    .task(0, { id: "agent-1", kind: "agent", title: "reviewer", state: "running" })
    .add(0, "t1/agent", "task", { ref: { taskId: "agent-1" } })
    .turn(10, "child-turn", "", { taskId: "agent-1" })
    .done([10, 20], "child-turn/text", "text", { body: "child answer" })
    .endTurn(30, "child-turn", "done")
    .endTurn(40, "t1", "done")
    .view();
}

function terminalArtifact(): SessionView {
  return new Log()
    .turn(0, "t1", "artifact")
    .done([0, 1], "t1/output", "tool", { body: "terminal output" })
    .op(2, "artifact.add", { artifact: { id: "art-terminal", kind: "terminal", title: "output", ref: "t1/output" } })
    .add(3, "t1/artifact", "artifact", { ref: { artifactId: "art-terminal" } })
    .endTurn(4, "t1", "done")
    .view();
}

function openAsk(): SessionView {
  return new Log()
    .turn(0, "t1", "choose")
    .add(0, "t1/ask", "ask", { state: "waiting", ref: { askId: "question:original" } })
    .op(0, "ask.open", {
      ask: {
        id: "question:original",
        kind: "question",
        prompt: "Which model?",
        options: [{ id: "ak", label: "1-D ak135" }],
        allowNote: false,
      },
    })
    .view();
}

function runningWorkflow(): SessionView {
  return new Log()
    .turn(0, "t1", "run")
    .task(0, { id: "workflow:run-1", kind: "workflow", title: "fit", state: "running", external: { runId: "run-1" } })
    .add(0, "t1/workflow", "task", { ref: { taskId: "workflow:run-1" } })
    .endTurn(1, "t1", "done")
    .view();
}

function unsupportedTask(): SessionView {
  return new Log()
    .turn(0, "t1", "future")
    .task(0, { id: "future:9", kind: "hologram", title: "future", state: "running" })
    .add(0, "t1/future", "task", { ref: { taskId: "future:9" } })
    .endTurn(1, "t1", "done")
    .view();
}

describe("Thread objects mounted in Shell2App", () => {
  it("empty-composer Tab focuses the last semantic row; arrows and expansion redraw the actual core frame", async () => {
    const app = await mount();
    try {
      await app.show(longTool());
      expect(app.props().focused).toBe(true);
      app.setup.mockInput.pressTab();
      let rows = await app.frame();
      expect(rows.some((row) => row.startsWith("▌"))).toBe(true);
      expect(app.props().focused).toBe(false);

      app.setup.mockInput.pressKey("HOME");
      app.setup.mockInput.pressEnter();
      rows = await app.frame();
      expect(rows.join("\n")).toContain("line 1");
      expect(rows.join("\n")).not.toContain("line 25");
      app.setup.mockInput.pressEnter();
      app.setup.mockInput.pressKey("END");
      rows = await app.frame();
      expect(rows.join("\n")).toContain("line 25");
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressEnter();
      rows = await app.frame();
      expect(rows.join("\n")).not.toContain("line 1");
      app.setup.mockInput.pressKey("o", { ctrl: true });
      rows = await app.frame();
      expect(rows.join("\n")).toContain("detail on: every fold open");
      // This id was explicitly cycled to 0, so the global fold does not override it.
      expect(rows.join("\n")).not.toContain("line 1");
      app.setup.mockInput.pressEnter();
      expect((await app.frame()).join("\n")).toContain("line 1");
      expect(app.props().focused).toBe(false);

      app.setup.mockInput.pressTab();
      await app.frame();
      expect(app.props().focused).toBe(true);
      expect((await app.frame()).some((row) => row.startsWith("▌"))).toBe(false);
    } finally {
      app.done();
    }
  });

  it("typing never enters object focus accidentally; deliberate empty Tab does", async () => {
    const app = await mount();
    try {
      await app.show(longTool());
      await app.setup.mockInput.typeText("draft");
      app.setup.mockInput.pressTab();
      expect((await app.frame()).some((row) => row.startsWith("▌"))).toBe(false);
      expect(app.props().focused).toBe(true);

      app.setup.mockInput.pressCtrlC();
      app.setup.mockInput.pressTab();
      expect((await app.frame()).some((row) => row.startsWith("▌"))).toBe(true);
      expect(app.props().focused).toBe(false);
    } finally {
      app.done();
    }
  });

  it("Right and Enter enter only the real Task Thread, and Left returns without stale object state", async () => {
    const app = await mount();
    try {
      await app.show(taskThread());
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressArrow("right");
      let text = (await app.frame()).join("\n");
      expect(text).toContain("child answer");
      expect(text).toContain("reviewer");
      expect(app.props().host.readOnly?.()).not.toBeNull();
      expect(app.viewers.state()).toBeNull();

      app.setup.mockInput.pressArrow("left");
      text = (await app.frame()).join("\n");
      expect(text).not.toContain("child answer");
      expect(text).not.toContain("▌");
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressEnter();
      expect((await app.frame()).join("\n")).toContain("child answer");
      expect(app.bridge.requests.filter((request) => request.method !== "list_sessions")).toEqual([]);
    } finally {
      app.done();
    }
  });

  it("an Artifact Enter opens its exact existing viewer target, not a Task", async () => {
    const app = await mount();
    try {
      await app.show(terminalArtifact());
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressEnter();
      await settle();
      expect(app.viewers.state()?.target).toMatchObject({ kind: "terminal", blockId: "t1/output", artifactId: "art-terminal" });
      expect(app.props().host.readOnly?.()).toBeNull();
      expect(app.bridge.requests.filter((request) => request.method !== "list_sessions")).toEqual([]);
    } finally {
      app.done();
    }
  });

  it("an open Ask Enter focuses its original card and never answers until a card key arrives", async () => {
    const app = await mount();
    try {
      await app.setup.mockInput.typeText("hold the composer");
      await app.show(openAsk());
      app.setup.mockInput.pressCtrlC();
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressEnter();
      const card = (await app.frame()).join("\n");
      expect(card).toContain("Which model?");
      expect(card).toContain("1-D ak135");
      expect(app.bridge.sent).toEqual([]);
      app.setup.mockInput.pressKey("1");
      await app.frame();
      expect(app.bridge.sent).toEqual([{ ask_user_response: { id: "original", answer: "ak" } }]);
    } finally {
      app.done();
    }
  });

  it("a supported Task verb goes through the existing runVerb port exactly once", async () => {
    const app = await mount();
    try {
      await app.show(runningWorkflow());
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressKey(".");
      expect((await app.frame()).join("\n")).toContain("stop");
      // 2026-12-25: what reads comes first; the workflow's stop is by its letter.
      app.setup.mockInput.pressKey("s");
      await app.frame();
      const cancellations = app.bridge.requests.filter((request) => request.method === "workflow.cancel");
      expect(cancellations.map((request) => request.params)).toEqual([{ execution_id: "run-1" }]);
      expect(cancellations).toHaveLength(1);
      expect(app.viewers.state()).toBeNull();
      expect(app.props().host.readOnly?.()).toBeNull();
      cancellations[0]?.resolve({ ok: true });
      await settle();
      expect((await app.frame()).join("\n")).toContain("stopping the run");
    } finally {
      app.done();
    }
  });

  it("the object menu omits unsupported actions; numeric copy uses the actual target and makes no RPC", async () => {
    const app = await mount();
    try {
      await app.show(unsupportedTask());
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressArrow("up");
      app.setup.mockInput.pressEnter();
      expect((await app.frame()).join("\n")).toContain("has no thread to open");
      expect(app.viewers.state()).toBeNull();

      app.setup.mockInput.pressKey(".");
      const menu = (await app.frame()).join("\n");
      expect(menu).toContain("copy id");
      expect(menu).not.toContain("open Thread");
      app.setup.mockInput.pressKey("1");
      await app.frame();
      expect(app.copied).toEqual(["9"]);
      expect(app.bridge.requests.filter((request) => request.method !== "list_sessions")).toEqual([]);
      expect(app.viewers.state()).toBeNull();
    } finally {
      app.done();
    }
  });

  it("a SID change clears focus and per-object disclosure before the next frame", async () => {
    const app = await mount();
    try {
      await app.show(longTool());
      app.setup.mockInput.pressTab();
      app.setup.mockInput.pressKey("HOME");
      app.setup.mockInput.pressEnter();
      expect((await app.frame()).join("\n")).toContain("line 1");
      app.bridge.emit("init_state", initResult({ id: "s2", name: "second" }));
      await settle();
      const rows = await app.frame();
      expect(app.runtime.sessionId).toBe("s2");
      expect(rows.some((row) => row.startsWith("▌"))).toBe(false);
      expect(rows.join("\n")).not.toContain("line 1");
      expect(app.props().focused).toBe(true);
    } finally {
      app.done();
    }
  });

  it("80x24, 120x40 and 180x50 keep stable row counts and no horizontal overflow", async () => {
    for (const [width, height] of [[80, 24], [120, 40], [180, 50]] as const) {
      const app = await mount(width, height);
      try {
        await app.show(longTool());
        app.setup.mockInput.pressTab();
        app.setup.mockInput.pressKey("HOME");
        app.setup.mockInput.pressEnter();
        app.setup.mockInput.pressKey(".");
        const rows = await app.frame();
        expect(rows.join("\n")).toContain("copy id");
        expect(rows).toHaveLength(height);
        expect(rows.every((row) => displayWidth(row) <= width)).toBe(true);
        expect(rows[height - 1]).toBeDefined();
      } finally {
        app.done();
      }
    }
  });

});
