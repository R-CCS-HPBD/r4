/**
 * Classic console, job details (UX review 2026-12-30, findings
 * tui-classic-rubric-19 and tui-classic-rubric-23).
 *
 * What the review saw on the base, each pinned below:
 *  - `l` on a job printed "Loaded job details … — Activity Terminal (F9)"
 *    although `r4 job describe` had failed: the CLI adapter returned the
 *    error text as if it were the details;
 *  - the details went to the F9 tray, not where the job is; Enter on the
 *    job row did nothing, while the Work pane's Enter opens the job overlay;
 *  - the overlay's Enter printed "trigger 0: press [t]…" under the overlay,
 *    and a failed load was a selectable row beside "0 attempts";
 *  - the tray's newest line was printed over the one below it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { R4CliDataSource } from "../src/adapters/r4-cli";
import { ActivityConsole } from "../src/layout/activity-console";
import { ACTIVITY_LOG_NAME, ACTIVITY_TAB_LABELS } from "../src/lib/activity-tabs";
import {
  emptyJobOverlay,
  jobOverlayFailed,
  jobOverlayFailureText,
  jobOverlayFooter,
  jobOverlayRows,
  jobOverlayTitle,
  loadJobDetails,
} from "../src/lib/job-overlay";
import { paneTitle } from "../src/lib/pane-title";
import { resetResolvedPythonCache } from "../src/lib/resolve-python";
import { actions, activeTab, setWorkspace, workspace } from "../src/stores";
import type { UiJob } from "../src/types";
import { installStabHarness, mountApp, recordingBridge, settle } from "./helpers/stab-focus-harness";

installStabHarness();

const JOB: UiJob = { id: "fx-job-1", type: "fx-train-job", status: "running" };

const savedPython = process.env["R4_TUI_PYTHON"];
let dir = "";

/** A fake interpreter: `r4 job describe` answers as FAKE_DESCRIBE says. */
const SCRIPT = `#!/bin/sh
shift 2
case "$1 $2" in
  "job describe") eval "$FAKE_DESCRIBE" ;;
  *) echo "[]" ;;
esac
`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ux-classic-job-"));
  const fake = join(dir, "fake-python");
  writeFileSync(fake, SCRIPT);
  chmodSync(fake, 0o755);
  process.env["R4_TUI_PYTHON"] = fake;
  resetResolvedPythonCache();
});

afterAll(() => {
  if (savedPython === undefined) delete process.env["R4_TUI_PYTHON"];
  else process.env["R4_TUI_PYTHON"] = savedPython;
  delete process.env["FAKE_DESCRIBE"];
  resetResolvedPythonCache();
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  delete process.env["FAKE_DESCRIBE"];
});

describe("r4 job describe: a failed call fails (rubric-19)", () => {
  it("throws the CLI's error instead of returning it as the details", async () => {
    process.env["FAKE_DESCRIBE"] = `echo "pty fixture: 'r4 job describe fx-job-1' is not scripted" >&2; exit 1`;
    const source = new R4CliDataSource();
    await expect(source.getJobLogs("fx-job-1")).rejects.toThrow("is not scripted");
  });

  it("returns the description when the call works", async () => {
    process.env["FAKE_DESCRIBE"] = `printf '%s\\n' "job_id: fx-job-1" "status: running"`;
    const text = await new R4CliDataSource().getJobLogs("fx-job-1");
    expect(text).toBe("job_id: fx-job-1\nstatus: running");
  });

  it("the details load says it failed, in plain words, and never 'loaded'", async () => {
    process.env["FAKE_DESCRIBE"] = `echo "boom" >&2; exit 1`;
    actions.setDataSource(new R4CliDataSource());
    const loaded = await loadJobDetails("fx-job-1");
    expect(loaded.details).toEqual([]);
    expect(loaded.detailsError).toContain("Loading this job's details failed.");
    expect(loaded.detailsError).toContain("details: boom");
    expect(workspace.terminalLines.join("\n")).not.toMatch(/loaded/i);
    expect(workspace.spaceFeedback ?? "").not.toMatch(/loaded/i);
  });
});

describe("job overlay content (rubric-19, rubric-23)", () => {
  it("shows attempts and details as two named parts", () => {
    setWorkspace("jobs", [JOB]);
    const state = {
      ...emptyJobOverlay("fx-job-1"),
      state: "running",
      attempts: [{ state: "running", started_at: "" }],
      details: ["job_id: fx-job-1", "queue: fx-queue"],
    };
    expect(jobOverlayTitle(state, "fx-job-1")).toBe("Job fx-job-1 (fx-train-job) — running");
    const labels = jobOverlayRows(state).map((r) => r.label);
    expect(labels[0]).toBe("Attempts");
    expect(labels).toContain("Details");
    expect(labels.slice(-2)).toEqual(["job_id: fx-job-1", "queue: fx-queue"]);
    expect(jobOverlayFooter(state)).toBe("↑↓ select · Esc close");
  });

  it("one half failing leaves the other readable", () => {
    const state = { ...emptyJobOverlay("fx-job-1"), error: "This job's timeline is not available.", details: ["status: running"] };
    expect(jobOverlayFailed(state)).toBe(false);
    const labels = jobOverlayRows(state).map((r) => r.label);
    expect(labels).toEqual(["Attempts", "This job's timeline is not available.", "Details", "status: running"]);
  });

  it("a load that failed altogether is a message: no rows, no '0 attempts', only Esc", () => {
    const state = { ...emptyJobOverlay("fx-job-1"), error: "Timeline: no.", detailsError: "Details: no." };
    expect(jobOverlayFailed(state)).toBe(true);
    expect(jobOverlayRows(state)).toEqual([]);
    expect(jobOverlayTitle(state, "fx-job-1")).toBe("Job fx-job-1 — could not load");
    expect(jobOverlayTitle(state, "fx-job-1")).not.toContain("attempts");
    expect(jobOverlayFailureText(state)).toBe("Timeline: no.\n\nDetails: no.");
    expect(jobOverlayFooter(state)).toBe("Esc close");
  });
});

describe("job details open in place, with Enter as in the Work pane (rubric-19)", () => {
  async function jobsFocused() {
    const setup = await mountApp(120, 40);
    recordingBridge([]);
    actions.setDataSource({ name: "fake", getJobLogs: async () => "job_id: fx-job-1\nqueue: fx-queue" } as never);
    setWorkspace("endpoints", []);
    setWorkspace("jobs", [JOB]);
    actions.openPane("infrastructure");
    await settle(setup, 120);
    setup.mockInput.pressTab();
    await settle(setup);
    actions.selectObject("fx-job-1");
    await settle(setup);
    return setup;
  }

  for (const key of ["enter", "l"] as const) {
    it(`${key} on a job row opens the job overlay with its details`, async () => {
      const setup = await jobsFocused();
      if (key === "enter") setup.mockInput.pressEnter();
      else setup.mockInput.pressKey("l");
      await settle(setup, 200);
      expect(workspace.listOverlay).toBe("jobgraph");
      expect(workspace.overlayTargetId).toBe("fx-job-1");
      const frame = setup.captureCharFrame();
      expect(frame).toContain("Job fx-job-1 (fx-train-job)");
      expect(frame).toContain("queue: fx-queue");
      // The tray is not opened in place of the pane, and nothing says F9.
      expect(workspace.paneView).toBe("infrastructure");
      expect(workspace.spaceFeedback ?? "").not.toContain("F9");
      setup.renderer.destroy();
    });
  }

  it("Enter and typed text in the overlay run nothing underneath it (rubric-23)", async () => {
    const setup = await jobsFocused();
    setup.mockInput.pressKey("l");
    await settle(setup, 200);
    const before = activeTab().chatMessages.length;
    setup.mockInput.pressEnter();
    await setup.mockInput.typeText("/job status x");
    setup.mockInput.pressEnter();
    await settle(setup, 200);
    expect(activeTab().chatMessages.length).toBe(before);
    expect(activeTab().chatDraft ?? "").toBe("");
    expect(workspace.listOverlay).toBe("jobgraph");
    setup.mockInput.pressEscape();
    await settle(setup, 250);
    expect(workspace.listOverlay).toBeNull();
    setup.renderer.destroy();
  });
});

describe("the F9 tray has one name and whole rows (rubric-19)", () => {
  it("is 'Activity log' as a pane and in every message; its tabs are words", () => {
    expect(ACTIVITY_LOG_NAME).toBe("Activity log");
    expect(paneTitle("logs", true)).toBe("Activity log [keys here] · Tab: back to chat");
    expect(ACTIVITY_TAB_LABELS.terminal).toBe("Output");
    expect(ACTIVITY_TAB_LABELS.notifications).toBe("Notices");
  });

  // Review of the first fix: the line was cut at the pane's edge and the cut
  // took the outcome ("… failed: …"). It is wrapped now; the rows of one
  // line still never share a row with the next line.
  it("a line longer than the pane is wrapped whole, never printed over the next one", async () => {
    setWorkspace("activityTab", "terminal" as never);
    actions.appendTerminalLine("older line");
    actions.appendTerminalLine("end of job details for fx-job-1 and a tail that is far wider than the tray");
    const setup = await testRender(() => <ActivityConsole />, { width: 44, height: 14 });
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const newest = lines.findIndex((l) => l.includes("end of job details"));
    const older = lines.findIndex((l) => l.includes("older line"));
    expect(newest).toBeGreaterThan(-1);
    expect(older).toBeGreaterThan(newest + 1);
    const shown = lines
      .slice(newest, older)
      .map((l) => l.replace(/[│┃]/g, " ").trim())
      .join(" ");
    expect(shown).toContain("end of job details for fx-job-1 and a tail that is far wider than the tray");
    expect(lines[older]).not.toContain("tray");
    setup.renderer.destroy();
  });
});
