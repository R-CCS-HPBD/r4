/**
 * Workflow-execution mission overlay pins (2026-09-27): steps from the real
 * record, slurm cost = measured truth only (ADR-067 never-approximate),
 * unmeasured steps counted separately, absent steps honest.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { WorkflowExecOverlay, mapExecutionSteps, costSummary, servingLines, withServe } from "../src/components/workflow-exec-overlay";
import { parseServing } from "../src/lib/workflow-serving";
import { displayWidth } from "../src/lib/markdown-wrap";
import { actions, resetWorkspace } from "../src/stores";
import { umrsWorkflowStore, setUmrsWorkflowStore } from "../src/stores/umrs-workflow";

describe("mapExecutionSteps / costSummary", () => {
  it("reads the map form with extra.slurm stamps", () => {
    const rows = mapExecutionSteps({
      results: {
        steps: {
          prep: { status: "completed", extra: { slurm: { job_id: "51", elapsed_seconds: 61, gpus: 1, gpu_seconds: 61 } } },
          train: { status: "running" },
        },
      },
    });
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ name: "prep", status: "completed", gpuSeconds: 61, jobId: "51" });
    expect(rows[1]).toMatchObject({ name: "train", status: "running" });
    expect(rows[1].gpuSeconds).toBeUndefined(); // honest absence
  });

  it("reads the list form and clips to 32", () => {
    const steps = Array.from({ length: 40 }, (_, i) => ({ name: `s${i}`, status: "completed" }));
    const rows = mapExecutionSteps({ results: { steps } });
    expect(rows.length).toBe(32);
  });

  it("cost sums only measured rows and counts unmeasured completions", () => {
    const cost = costSummary([
      { name: "a", status: "completed", gpuSeconds: 10.5 },
      { name: "b", status: "completed" },
      { name: "c", status: "running" },
    ]);
    expect(cost.measuredGpuSeconds).toBe(10.5);
    expect(cost.unmeasured).toBe(1); // running is not unmeasured-completed
  });

  it("absent steps stay empty — no fabricated rows", () => {
    expect(mapExecutionSteps({})).toEqual([]);
    expect(mapExecutionSteps({ results: {} })).toEqual([]);
  });
});

describe("WorkflowExecOverlay render", () => {
  beforeEach(() => {
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 120));
    actions.setExecDetailId(null);
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    setUmrsWorkflowStore("definitions", {});
  });

  it("closed without an id; renders steps + cost when open", async () => {
    setUmrsWorkflowStore("activeExecutions", {
      "exec-1": {
        execution_id: "exec-1",
        workflow_name: "defect-ai",
        status: "running",
        progress: "2/3",
        results: {
          steps: {
            prep: { status: "completed", extra: { slurm: { job_id: "9", elapsed_seconds: 30, gpus: 2, gpu_seconds: 60 } } },
            train: { status: "running" },
          },
        },
      } as never,
    });
    actions.setExecDetailId("exec-1");
    const setup = await testRender(() => <WorkflowExecOverlay />, { width: 90, height: 30 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("defect-ai");
    expect(frame).toContain("prep · completed");
    expect(frame).toContain("train · running");
    expect(frame).toContain("gpu 60.0s");
    setup.renderer.destroy();
  });

  it("execution without results shows the honest empty note", async () => {
    setUmrsWorkflowStore("activeExecutions", {
      "exec-2": { execution_id: "exec-2", workflow_name: "w", status: "queued" } as never,
    });
    actions.setExecDetailId("exec-2");
    const setup = await testRender(() => <WorkflowExecOverlay />, { width: 90, height: 30 });
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("no step rows on this execution yet");
    setup.renderer.destroy();
  });

  it("live DAG: definition topology drawn with glyph-per-node status + counts", async () => {
    setUmrsWorkflowStore("activeExecutions", {
      "exec-9": {
        execution_id: "exec-9",
        workflow_name: "pipe",
        status: "running",
        results: { steps: { collect: { status: "completed" }, review: { status: "running" } } },
      } as never,
    });
    setUmrsWorkflowStore("definitions", "pipe", {
      workflow_name: "pipe",
      steps: [
        { name: "collect" },
        { name: "review", depends_on: ["collect"] },
        { name: "merge", depends_on: ["review"] },
      ],
    } as never);
    actions.setExecDetailId("exec-9");
    const setup = await testRender(() => <WorkflowExecOverlay />, { width: 90, height: 30 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("graph (3 steps · ✔ 1 ◐ 1 ○ 1)");
    expect(frame).toContain("[ ✔ collect ]");
    expect(frame).toContain("[ ◐ review ]");
    expect(frame).toContain("[ ○ merge ]"); // not yet reported → pending, never fabricated
    expect(frame).toContain("▼");
    expect(frame).toContain("review · running"); // step detail rows still land
    setup.renderer.destroy();
  });

  it("live DAG without a cached definition: linear chain, honestly labeled", async () => {
    setUmrsWorkflowStore("activeExecutions", {
      "exec-10": {
        execution_id: "exec-10",
        workflow_name: "plain",
        status: "running",
        results: { steps: { prep: { status: "completed" }, train: { status: "running" } } },
      } as never,
    });
    actions.setExecDetailId("exec-10");
    const setup = await testRender(() => <WorkflowExecOverlay />, { width: 90, height: 30 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("graph (2 steps · ✔ 1 ◐ 1 · linear (no definition))");
    expect(frame).toContain("[ ✔ prep ]");
    expect(frame).toContain("[ ◐ train ]");
    setup.renderer.destroy();
  });
});

/** ADR-123 slice 5d (2026-12-05): the run's serving block in the overlay.
 * The serving records are the shared wording fixture's views. */
const SERVING_CASES = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../contracts/workflow-serving/v1/cases.json"), "utf8"),
) as { views: Record<string, Record<string, unknown>> };

function servingRun(id: string, view: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    execution_id: id,
    workflow_name: "cell-seg",
    status: "running",
    results: { steps: { segment: { status: "running" }, measure: { status: "running" }, fetch: { status: "completed" } } },
    ...SERVING_CASES.views[view],
    ...extra,
  };
}

async function overlayFrame(record: Record<string, unknown>, width = 120): Promise<string> {
  const id = String(record.execution_id);
  setUmrsWorkflowStore("activeExecutions", { [id]: record as never });
  actions.setExecDetailId(id);
  const setup = await testRender(() => <WorkflowExecOverlay />, { width, height: 50 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

describe("WorkflowExecOverlay: serving (ADR-123 slice 5d)", () => {
  const savedNoColor = process.env.NO_COLOR;
  beforeEach(() => {
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    delete process.env.NO_COLOR;
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 120));
    actions.setExecDetailId(null);
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    if (savedNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = savedNoColor;
  });

  it("serving section lists endpoints", async () => {
    const frame = await overlayFrame(servingRun("sv-1", "mock", { execution_id: "sv-1" }));
    expect(frame).toContain("serving (1/2 ready)");
    expect(frame).toContain("● READY sam3.1/fp16 1h12m left · keep:run");
    expect(frame).toContain("◦ PROVISIONING qwen3-32b window@ready · keep:run (default)");
    expect(frame).toContain("graph (3 steps · ✔ 1 ◐ 2 · serving 1/2 ready · linear (no definition))");
  });

  it("step tail starts with serve badge", async () => {
    const frame = await overlayFrame(servingRun("sv-2", "mock", { execution_id: "sv-2" }));
    expect(frame).toContain("segment · running · ● READY sam3.1/fp16 1h12m left");
    expect(frame).toContain("measure · running · ◦ WAITING qwen3-32b · PROVISIONING · gives up in 40m");
    expect(frame).toContain("fetch · completed");
    expect(frame).not.toContain("fetch · completed ·");
  });

  it("no serving key renders no section", async () => {
    const frame = await overlayFrame(servingRun("sv-3", "absent", { execution_id: "sv-3" }));
    expect(frame).not.toContain("serving");
    expect(frame).toContain("segment · running");
    expect(frame).not.toContain("segment · running ·");
  });

  it("an empty block renders no section", async () => {
    const frame = await overlayFrame(servingRun("sv-3b", "empty", { execution_id: "sv-3b" }));
    expect(frame).not.toContain("serving");
  });

  it("unavailable renders one notice line", async () => {
    const frame = await overlayFrame(servingRun("sv-4", "not_in_memory", { execution_id: "sv-4" }));
    expect(frame).toContain("serving: detail unavailable (run record not in memory)");
    expect(frame).not.toContain("serving (");
  });

  it("ESC in model/error stripped", async () => {
    const serving = {
      v: 1,
      run_terminal: false,
      endpoints: [
        { key: "e1", model: "sam\x1b[31m3.1", origin: "started", visibility: "full", status: "failed", error: "boom\x1b]0;x\x07", steps: ["segment"] },
      ],
      steps: { segment: { endpoint: "e1", phase: "routed" } },
    };
    const frame = await overlayFrame(servingRun("sv-5", "absent", { execution_id: "sv-5", serving }));
    expect(frame).toContain("✗ FAILED sam[31m3.1");
    expect(frame).not.toContain("\x1b");
  });

  it("as of run end label on terminal run", async () => {
    const frame = await overlayFrame(servingRun("sv-6", "terminal", { execution_id: "sv-6", status: "completed" }));
    expect(frame).toContain("serving (1/2 ready) (as of run end)");
    expect(frame).toContain("● READY sam3.1 idle 10m · keep:window (kept)");
  });

  it("ascii glyphs under NO_COLOR", async () => {
    process.env.NO_COLOR = "1";
    const frame = await overlayFrame(servingRun("sv-7", "mock", { execution_id: "sv-7" }));
    expect(frame).toContain("* READY sam3.1/fp16 1h12m left · keep:run");
    expect(frame).toContain("o WAITING qwen3-32b · PROVISIONING");
    expect(frame).not.toContain("● READY");
  });
});

/** Review of slice 5d (2026-12-05): steps the serving block names before
 * they start, and endpoint lines cut by display cells. */
describe("WorkflowExecOverlay: serving review fixes (2026-12-05)", () => {
  const savedNoColor = process.env.NO_COLOR;
  beforeEach(() => {
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    delete process.env.NO_COLOR;
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 120));
    actions.setExecDetailId(null);
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    if (savedNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = savedNoColor;
  });

  it("a planned step with no record row shows its badge", async () => {
    const frame = await overlayFrame(servingRun("sv-8", "mock", { execution_id: "sv-8" }));
    expect(frame).toContain("report · pending · ◦ PLANNED any llm model");
    expect(frame).toContain("annotate · pending · ◦ DEFERRED glm-5.3 · after review, qa");
  });

  it("unrecorded steps follow the definition order, then the block's", () => {
    const view = parseServing((SERVING_CASES.views.mock as { serving: unknown }).serving);
    if (view === null) throw new Error("no view");
    const rows = withServe([{ name: "segment", status: "running" }], view, false, ["plot", "segment", "report"]);
    expect(rows.map((row) => row.name).slice(0, 4)).toEqual(["segment", "plot", "report", "measure"]);
    expect(rows[2]).toEqual({ name: "report", status: "pending", serve: "◦ PLANNED any llm model" });
    expect(new Set(rows.map((row) => row.name)).size).toBe(rows.length);
  });

  it("a planned keep:window row has no endpoint and marks nothing as of run end; a releasing one does", () => {
    const planned = { key: "e1", model: "m", origin: "planned", visibility: "full", keep: "window", keep_source: "policy", steps: ["late"] };
    const stopped = { key: "e2", model: "n", origin: "started", visibility: "full", status: "terminated", keep: "run", steps: ["early"] };
    const view = (rows: unknown[]) => parseServing({ v: 1, run_terminal: true, endpoints: rows, steps: {} });
    expect(servingLines(view([planned, stopped]), 80)[0]).toBe("serving (0/2 ready)");
    expect(servingLines(view([{ ...planned, origin: "refused" }]), 80)[0]).toBe("serving (0/1 ready)");
    expect(servingLines(view([{ ...stopped, status: "ready", release: "releasing" }]), 80)[0]).toBe("serving (1/1 ready) (as of run end)");
  });

  it("endpoint lines are cut by display cells, not code points", () => {
    const view = parseServing({
      v: 1,
      endpoints: [{ key: "e1", model: "日本語の大きなモデル", variant: "全精度", origin: "started", visibility: "full", status: "ready", keep: "run", steps: [] }],
      steps: {},
    });
    if (view === null) throw new Error("no view");
    const line = servingLines(view, 30)[1] ?? "";
    expect(displayWidth(line)).toBeLessThanOrEqual(30);
    expect(line.endsWith("…")).toBe(true);
  });
});
