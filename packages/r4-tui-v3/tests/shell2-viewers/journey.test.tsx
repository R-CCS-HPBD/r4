/**
 * Lane UX-S6b, the journey ported from `tests/pty-live/journeys-workflow-graph.test.ts`
 * (wave 72): the DAG of a workflow run in shell2, headless. The classic
 * journey types `/workflow graph <id>`; shell2's commands are lane UX-S6c's,
 * so this journey opens the run through the viewer controller the app
 * hands out (`onViewers`), as that command will. The bridge answers as the
 * fixture bridge does (`fixture-bridge/server.ts`: `fxwf-run-0001` of
 * `fx-pipeline`, five steps with a branch; any other id is not found).
 *
 * Sizes: 180 columns (Tasks on top, the DAG below in one column), 120 (the
 * drawer), 80 (a page).
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import type { ComposerProps } from "../../src/shell2/state/composer-seam";
import type { ViewerController } from "../../src/shell2/viewers";
import { FakeBridge, initResult } from "../shell2/helpers";

type Rec = Record<string, unknown>;

const RUN = "fxwf-run-0001";

function detail(params: Rec): unknown {
  if (params.execution_id !== RUN) throw new Error(`workflow.not_found: execution ${String(params.execution_id)} not found`);
  return {
    execution: {
      execution_id: RUN,
      workflow_name: "fx-pipeline",
      status: "running",
      steps: [
        { name: "fetch", status: "succeeded" },
        { name: "prep", status: "succeeded" },
        { name: "train", status: "running" },
      ],
    },
  };
}

function definition(params: Rec): unknown {
  if (params.workflow_name !== "fx-pipeline") throw new Error("workflow.not_found");
  return {
    workflow_name: "fx-pipeline",
    steps: [
      { name: "fetch" },
      { name: "prep", depends_on: ["fetch"] },
      { name: "train", depends_on: ["prep"] },
      { name: "report", depends_on: ["prep"] },
      { name: "eval", depends_on: ["train"] },
    ],
  };
}

class WorkflowBridge extends FakeBridge {
  override request(method: string, params: Rec = {}): Promise<unknown> {
    const answers: Record<string, (p: Rec) => unknown> = { "workflow.detail": detail, "workflow.package": definition };
    const answer = answers[method];
    if (!answer) return super.request(method, params);
    try {
      return Promise.resolve(answer(params));
    } catch (err) {
      return Promise.reject(err);
    }
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(width: number, height: number) {
  const bridge = new WorkflowBridge();
  bridge.initResult = initResult();
  let viewers: ViewerController | undefined;
  const seen: ComposerProps[] = [];
  const composer = (props: ComposerProps) => {
    seen.push(props);
    return <text height={1}>{" ¶ composer"}</text>;
  };
  const setup = await testRender(
    () => <Shell2App bridge={bridge} onQuit={() => undefined} onViewers={(made) => (viewers = made)} composer={composer as never} copy={() => undefined} />,
    { width, height, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string[]> => {
    await pause(40);
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").map((row) => row.trimEnd());
  };
  await frame();
  return { setup, viewers: viewers as ViewerController, frame, props: () => seen[0] as ComposerProps, done: () => setup.renderer.destroy() };
}

describe("journey: the DAG of a workflow run", () => {
  it("180 columns: an unknown id is named back; the run's DAG sits below Tasks; Esc closes it", async () => {
    const app = await mount(180, 50);
    app.viewers.openRun("nope-42");
    let screen = (await app.frame()).join("\n");
    expect(screen).toContain("▤ run nope-42");
    // The one state row. 2026-12-24: the viewer's column is 45 % of the
    // terminal (81 of 180; it was the dock's 44), so the reason is one row.
    expect(screen).toContain("│✗ could not load the run: workflow.not_found: execution nope-42 not found");

    app.viewers.openRun(RUN);
    const rows = await app.frame();
    screen = rows.join("\n");
    // Tasks keeps the top of the column, the viewer is below it in the same column.
    const tasksRow = rows.findIndex((row) => row.slice(99).startsWith("│ Tasks"));
    const viewerRow = rows.findIndex((row) => row.slice(99).includes("▤ run fxwf-run-0001"));
    expect(tasksRow).toBe(1);
    expect(viewerRow).toBeGreaterThan(tasksRow);
    expect(screen).toContain("│fx-pipeline · running · fxwf-run-0001");
    expect(screen).toContain("│5 steps · ✓ 2 ⠋ 1 ◦ 2");
    // One glyph table: the drawing's boxes and the list's rows carry the same glyphs.
    expect(screen).toContain("[ ✓ fetch ]");
    expect(screen).toContain("[ ⠋ train ]");
    expect(screen).toMatch(/│◦ report ← prep/u);
    expect(screen).toMatch(/│⠋ train ← prep/u);
    expect(rows[49]).toContain("esc close");
    expect(app.props().focused).toBe(false);

    app.setup.mockInput.pressEscape();
    screen = (await app.frame()).join("\n");
    expect(screen).not.toContain("▤ run fxwf-run-0001");
    expect(screen).toContain("│ Tasks");
    expect(app.props().focused).toBe(true);
    app.done();
  });

  it("120 columns: a column of 45; Ctrl+T shows the list over it at the same width and Esc gives the viewer back", async () => {
    const app = await mount(120, 40);
    app.viewers.openRun(RUN);
    let rows = await app.frame();
    expect(rows[1]?.indexOf("│")).toBe(75);
    expect(rows[1]?.slice(75)).toContain("▤ run fxwf-run-0001");
    expect(rows.join("\n")).toContain("[ ✓ fetch ]");
    // 2026-12-24: the head and the count are whole rows (the drawer of 40 cut
    // the old one-row summary with "…"; then it broke inside `✓ 2`).
    const column = rows.map((row) => row.slice(76).trimEnd());
    expect(column).toContain("fx-pipeline · running · fxwf-run-0001");
    expect(column).toContain("5 steps · ✓ 2 ⠋ 1 ◦ 2");
    expect(column.join(" ")).not.toContain("…");
    expect(rows[39]).toMatch(/\. actions · enter wide · esc close · f1 help$/u);

    app.setup.mockInput.pressKey("t", { ctrl: true });
    rows = await app.frame();
    expect(rows[1]?.indexOf("│")).toBe(75);
    expect(rows[1]?.slice(75)).toMatch(/│ Tasks/u);
    app.setup.mockInput.pressEscape();
    rows = await app.frame();
    expect(rows[1]?.slice(75)).toContain("▤ run fxwf-run-0001");
    app.done();
  });

  it("Enter gives the viewer the whole page and Enter again puts it back beside the chat", async () => {
    const app = await mount(140, 40);
    app.viewers.openRun(RUN);
    let rows = await app.frame();
    expect(rows[1]?.indexOf("│")).toBe(77);
    app.setup.mockInput.pressEnter();
    rows = await app.frame();
    expect(rows[1]).toMatch(/^ ▤ run fxwf-run-0001 +run · /u);
    expect(rows[0]).toMatch(/› Graph/u);
    expect(rows[2]).toBe("fx-pipeline · running · fxwf-run-0001");
    expect(rows[3]).toBe("5 steps · ✓ 2 ⠋ 1 ◦ 2");
    // The whole page is used: a step's detail is beside its name (it was two thirds empty).
    expect(rows.map((row) => row.trimEnd())).toContain("⠋ train ← prep   running");
    expect(rows[39]).toMatch(/\. actions · enter side · esc close · f1 help$/u);
    app.setup.mockInput.pressEnter();
    rows = await app.frame();
    expect(rows[1]?.indexOf("│")).toBe(77);
    expect(rows[39]).toMatch(/\. actions · enter wide · esc close · f1 help$/u);
    app.done();
  });

  it("`.` opens the viewer's verb menu; a verb runs; Esc closes the menu, then the viewer", async () => {
    const app = await mount(140, 40);
    app.viewers.openRun(RUN);
    await app.frame();
    app.setup.mockInput.pressKey(".");
    let rows = await app.frame();
    const column = (): string[] => rows.map((row) => row.slice(77).trimEnd());
    expect(column()).toContain("│ . run fxwf-run-0001");
    // 2026-12-24 (WJ-10): a run's own verbs, then the common ones.
    const menu = column().slice(column().indexOf("│ . run fxwf-run-0001") + 1, -2);
    expect(menu).toEqual(["│ ▸ l logs", "│   t traces", "│   r results", "│   f definition", "│   s stop", "│   c copy run id", "│   w wide: the whole page", "│   f5 read again"]);
    // A menu too long to name in the footer: the footer names Enter and Esc.
    expect(rows[39]).toMatch(/enter run · esc close · f1 help$/u);
    // `w` runs "whole page": the menu closes and the viewer has the page.
    app.setup.mockInput.pressKey("w");
    rows = await app.frame();
    expect(rows[1]).toMatch(/^ ▤ run fxwf-run-0001 +run · /u);
    expect(rows.join("\n")).not.toContain(" . run fxwf-run-0001");
    // Esc with the menu open closes the menu only.
    app.setup.mockInput.pressKey(".");
    rows = await app.frame();
    expect(rows.join("\n")).toContain(" . run fxwf-run-0001");
    app.setup.mockInput.pressEscape();
    rows = await app.frame();
    expect(rows.join("\n")).not.toContain(" . run fxwf-run-0001");
    expect(rows[1]).toMatch(/^ ▤ run fxwf-run-0001 /u);
    app.setup.mockInput.pressEscape();
    rows = await app.frame();
    expect(rows.join("\n")).not.toContain("▤ run fxwf-run-0001");
    app.done();
  });

  it("80 columns: a page in place of the Thread; End and Home move it; Esc goes back", async () => {
    const app = await mount(80, 24);
    app.viewers.openRun(RUN);
    let rows = await app.frame();
    expect(rows[1]).toMatch(/^ ▤ run fxwf-run-0001 +run · /u);
    // Lane ux (2026-12-04): a viewer page is a pane, as every page.
    expect(rows[0]).toMatch(/^ example › Graph/u);
    expect(rows[22]).toBe("   read-only");
    // 2026-12-24: the verb menu is named in F5's place (`read again` is one of its verbs).
    expect(rows[23]).toMatch(/\. actions · pgup pgdn scroll · esc close · f1 help$/u);
    expect(rows.join("\n")).toContain("fx-pipeline");
    // 2026-12-24: the body is longer than the page now, so End has to move
    // it (the key was sent as the letters `end`, which no viewer reads, and
    // the old body fitted the page: the step was never asserted).
    expect(rows.join("\n")).not.toContain("◦ eval ← train");
    app.setup.mockInput.pressKey("END");
    rows = await app.frame();
    expect(rows.join("\n")).toContain("◦ eval ← train");
    expect(rows.join("\n")).not.toContain("fx-pipeline · running");
    app.setup.mockInput.pressKey("HOME");
    rows = await app.frame();
    expect(rows[2]).toBe("fx-pipeline · running · fxwf-run-0001");
    app.setup.mockInput.pressEscape();
    rows = await app.frame();
    expect(rows.join("\n")).not.toContain("▤ run fxwf-run-0001");
    app.done();
  });
});
