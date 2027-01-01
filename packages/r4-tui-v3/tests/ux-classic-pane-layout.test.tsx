/**
 * Classic console, narrow panes (UX review 2026-12-30, decision D7; finding
 * tui-classic-rubric-08 with tui-classic-persona-20).
 *
 * What the review saw at 120x40 (the docked pane is about 44 columns):
 *  - Infrastructure: title " nfrastructure", counters "Endpoin1   Job1
 *    Model0   Load1", key line "Endpoint · ready · [s] stop · Tab → Jo…",
 *    third column "Mo", rows "✔ fx-" and "◐ fx-train-";
 *  - Sessions: "[n] new  [s] state: all  [v] venue: all  [A" and the footer
 *    "Tab in · ↵ resume · n new · r rename · p".
 */
import { describe, expect, it } from "bun:test";
import { fitHints, packRows } from "../src/lib/fit-hints";
import { INFRA_WIDE_COLS, endpointRowText, infraHeadRows, jobRowText, listRowLines } from "../src/routes/infrastructure";
import { sessionFooterHints } from "../src/routes/sessions";
import { actions, setWorkspace, workspace } from "../src/stores";
import type { UiEndpoint, UiJob } from "../src/types";
import { installStabHarness, mountApp, settle, type Setup } from "./helpers/stab-focus-harness";

installStabHarness();

const ENDPOINT: UiEndpoint = {
  id: "fx-ep-1",
  model: "fx-endpoint-model",
  servedModelName: "fx-endpoint-model",
  sourceName: "src-a",
  status: "ready",
  url: "http://x",
  tier: "project",
  backend: "vllm",
  host: "h",
  port: 1,
  createdAt: "2026-12-30T00:00:00Z",
};
const JOB: UiJob = { id: "fx-job-1", type: "fx-train-job", status: "running" };

const SESSION = {
  id: "fxsess01",
  name: "fixture session 1",
  model: "fixture-model",
  created_at: "2026-10-21T11:01:00Z",
  updated_at: "2026-10-21T11:01:00Z",
  pinned: false,
  archived_at: "",
  venue: "local",
  state: "",
  sync: "",
};

/** The pane's columns of a frame: right of the chat column's divider. */
function paneLines(setup: Setup): string[] {
  return setup
    .captureCharFrame()
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("┃ ") + 2).trimEnd());
}

describe("fitHints: wrap, never clip (D7)", () => {
  it("keeps every part, whole, in as many rows as the width needs", () => {
    const parts = ["Tab in", "↵ resume", "n new", "r rename", "p pin", "d archive", "x export"];
    const rows = fitHints(parts, 24);
    expect(rows.join(" · ")).toBe(parts.join(" · "));
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(24);
    expect(fitHints(parts, 200)).toEqual([parts.join(" · ")]);
  });

  it("gives a part wider than the room a row of its own", () => {
    expect(packRows([3, 50, 3], 10, 1)).toEqual([[0], [1], [2]]);
  });
});

describe("Infrastructure pane at 120x40 (rubric-08)", () => {
  async function infra(focus: boolean): Promise<Setup> {
    const setup = await mountApp(120, 40);
    setWorkspace("endpoints", [ENDPOINT]);
    setWorkspace("jobs", [JOB]);
    setWorkspace("models", []);
    actions.openPane("infrastructure");
    await settle(setup, 150);
    if (focus) {
      setup.mockInput.pressTab();
      await settle(setup);
    }
    return setup;
  }

  for (const focus of [false, true]) {
    it(`names, states, counters and keys are whole (${focus ? "focused" : "not focused"})`, async () => {
      const setup = await infra(focus);
      const lines = paneLines(setup);
      const text = lines.join("\n");
      expect(text).toContain("fx-endpoint-model · ready · project");
      expect(text).toContain("fx-train-job · running · fx-job-1");
      expect(text).toContain("Endpoints 1   Jobs 1   Models 0");
      expect(text).toContain("Load ");
      expect(text).toContain("Endpoint · ready · [s] stop · Tab → Jobs");
      expect(text).toContain("Models 0 · /models lists them");
      // No cut marks, no half words, no row that lost its first cell.
      expect(text).not.toContain("…");
      expect(text).not.toContain("nfrastructure\n nfra");
      expect(lines.some((l) => /^\s?nfrastructure/.test(l))).toBe(false);
      expect(lines.some((l) => l.startsWith("Endpoints and jobs on the platform"))).toBe(true);
      // The pane header is the only title: no second "Infrastructure" row.
      expect(lines.filter((l) => l.trim() === "Infrastructure").length).toBe(0);
      expect(lines.filter((l) => l.startsWith("Infrastructure")).length).toBe(1);
      if (focus) expect(text).toContain("Infrastructure [keys here] · F8: chat");
      setup.renderer.destroy();
    });
  }

  it("Tab moves to Jobs and the key line names its keys in full", async () => {
    const setup = await infra(true);
    setup.mockInput.pressTab();
    await settle(setup);
    const text = paneLines(setup).join("\n");
    // Wrapped onto a second row when the pane is narrower than the line.
    expect(text.replace(/\n/g, " · ")).toContain("Job · running · [c] cancel · [Enter] details");
    setup.renderer.destroy();
  });

  it("head rows wrap to any width and keep every word", () => {
    setWorkspace("endpoints", [ENDPOINT]);
    setWorkspace("jobs", [JOB]);
    actions.selectObject("fx-ep-1");
    for (const cols of [36, 44, 76, 120]) {
      const head = infraHeadRows(cols, 1);
      for (const row of [...head.intro, ...head.counters, ...head.keys]) expect(row.length).toBeLessThanOrEqual(cols);
      expect(head.counters.join("   ")).toBe("Endpoints 1   Jobs 1   Models 0   Load 1 active");
      expect(head.keys.join(" · ")).toBe("Endpoint · ready · [s] stop · Tab → Jobs");
    }
    expect(INFRA_WIDE_COLS).toBeGreaterThan(90); // a 200-column terminal's pane (90) stacks too
    expect(jobRowText(JOB, true)).toBe("▸ ◐ fx-train-job · running · fx-job-1");
  });
});

// Review round 2: at 100x30 the pane is about 36 columns and the rows read
// "✔ fx-endpoint-model · ready ·…" and "◐ fx-train-job · running · fx…":
// the job id, which the cancel question and the messages use, was cut.
describe("Infrastructure list rows at 100x30 (rubric-08)", () => {
  it("a row wider than the list wraps its fields whole; nothing is cut", async () => {
    const setup = await mountApp(100, 30);
    setWorkspace("endpoints", [ENDPOINT]);
    setWorkspace("jobs", [JOB]);
    setWorkspace("models", []);
    actions.openPane("infrastructure");
    await settle(setup, 150);
    const lines = paneLines(setup);
    // The pane's rows (the last line of the frame is the status bar).
    const text = lines.slice(0, -2).join("\n");
    expect(text).not.toContain("…");
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain("fx-endpoint-model · ready project");
    expect(flat).toContain("fx-train-job · running fx-job-1");
    setup.renderer.destroy();
  });

  it("listRowLines keeps a row that fits on one line and indents what wraps", () => {
    const job = jobRowText(JOB, true);
    expect(listRowLines(job, 60)).toEqual([job]);
    expect(listRowLines(job, 30)).toEqual(["▸ ◐ fx-train-job · running", "    fx-job-1"]);
    expect(listRowLines(endpointRowText(ENDPOINT, false), 30)).toEqual(["  ✔ fx-endpoint-model · ready", "    project"]);
    // Only a field wider than the row alone is cut.
    expect(listRowLines(`▸ ◐ ${"x".repeat(40)} · running`, 20)).toEqual([`▸ ◐ ${"x".repeat(15)}…`, "    running"]);
  });
});

describe("Sessions pane at 120x40 (persona-20)", () => {
  it("filter chips and footer hints are whole", async () => {
    const setup = await mountApp(120, 40);
    actions.openPane("sessions");
    await settle(setup);
    setWorkspace("sessionsList", [SESSION] as never);
    setWorkspace("sessionsCursor", 0);
    await settle(setup, 150);
    const text = paneLines(setup).join("\n");
    expect(text).toContain("[A] archives: off");
    expect(text).toContain("[v] venue: all");
    const footer = sessionFooterHints(SESSION as never);
    for (const hint of footer) expect(text).toContain(hint);
    expect(workspace.paneView).toBe("sessions");
    setup.renderer.destroy();
  });
});
