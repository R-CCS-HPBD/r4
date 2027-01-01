/**
 * ADR-139 D-5: a cancel that was only requested does not read as done. One
 * rule (`lib/cancel-state.ts`) gives the sentence; every place of the console
 * that reports a cancel uses it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { R4CliDataSource } from "../src/adapters/r4-cli";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { ListOverlay } from "../src/components/list-overlay";
import { createR4Keymap, getRegisteredHandlers } from "../src/keymap";
import { cancelSentence, cancelUnconfirmed } from "../src/lib/cancel-state";
import { answerConfirm, confirmText, pendingConfirm } from "../src/lib/confirm-action";
import { setDemoMode } from "../src/lib/console-mode";
import { jobNotificationText } from "../src/lib/job-notification-text";
import { resetResolvedPythonCache } from "../src/lib/resolve-python";
import { wireNotice } from "../src/shell2/state/wire-notices";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { setUmrsWorkflowStore } from "../src/stores/umrs-workflow";

const REQUESTED = "Cancel requested; the work may still be running.";
const ACKNOWLEDGED =
  "The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.";
const SENTENCES: ReadonlyArray<[unknown, string]> = [
  ["cancel_requested", REQUESTED],
  ["cancel_acknowledged", ACKNOWLEDGED],
  ["cancelled", "Cancelled."],
  [undefined, "Cancel requested."],
];

describe("the cancel sentence", () => {
  it("has one sentence per state, and only the request for no state or an unknown one", () => {
    expect(SENTENCES.map(([state]) => cancelSentence(state))).toEqual(SENTENCES.map(([, sentence]) => sentence));
    expect([null, "", "later_state", 7].map(cancelSentence)).toEqual(Array(4).fill("Cancel requested."));
  });

  it("uses the sentences of r4/src/r4/cancel_state.py, word for word", () => {
    const python = readFileSync(join(import.meta.dir, "../../../r4/src/r4/cancel_state.py"), "utf8");
    // Python joins adjacent string literals; join them here the same way.
    const joined = python.replace(/"\s*\n\s*"/g, "");
    const missing = SENTENCES.map(([, sentence]) => sentence).filter((sentence) => !joined.includes(`"${sentence}"`));
    expect(missing).toEqual([]);
  });

  it("counts a named state other than cancelled as unconfirmed", () => {
    const states = ["cancel_requested", "cancel_acknowledged", "later_state", "cancelled", "", undefined, null];
    expect(states.map(cancelUnconfirmed)).toEqual([true, true, true, false, false, false, false]);
  });
});

describe("a job.cancelled notice", () => {
  const classic = (cancel_state?: string) => jobNotificationText({ job_id: "j1", status: "cancelled", cancel_state });
  const shell2 = (cancel_state?: string) => wireNotice({ job_notification: { job_id: "j1", status: "cancelled", cancel_state } }, "s");

  it("says how far an unconfirmed cancel got, not that the job ended", () => {
    expect([classic("cancel_requested"), classic("cancel_acknowledged")]).toEqual([`⚠ job j1: ${REQUESTED}`, `⚠ job j1: ${ACKNOWLEDGED}`]);
    expect([shell2("cancel_requested"), shell2("cancel_acknowledged")]).toEqual([
      { severity: "warning", text: `■ job j1: ${REQUESTED}`, note: "job:j1" },
      { severity: "warning", text: `■ job j1: ${ACKNOWLEDGED}`, note: "job:j1" },
    ]);
  });

  it("keeps today's wording for a confirmed cancel and for an older server", () => {
    expect([classic("cancelled"), classic()]).toEqual(["⚠ job j1: cancelled", "⚠ job j1: cancelled"]);
    expect([shell2("cancelled")?.text, shell2()?.text]).toEqual(["■ job j1 was stopped", "■ job j1 was stopped"]);
  });

  it("leaves the other ends alone, whatever state rides along", () => {
    expect(jobNotificationText({ job_id: "j1", status: "failed" })).toBe("⚠ job j1: failed");
    expect(wireNotice({ job_notification: { execution_id: "r1", status: "succeeded" } }, "s")?.text).toBe("✓ run r1 succeeded");
  });
});

const EXEC_ID = "exec-cancel-state-1";
const notices = () => workspace.chatMessages.filter((message) => message.role === "system").map((message) => message.content);
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

function answerCancelWith(cancel_state?: string): void {
  const reply = { execution_id: EXEC_ID, workflow_name: "wf", status: "cancelled", ok: true, ...(cancel_state ? { cancel_state } : {}) };
  setCompanionBridgeForTests({ ensureStarted: async () => {}, request: async () => reply } as never);
  setUmrsWorkflowStore("activeExecutions", EXEC_ID, { execution_id: EXEC_ID, workflow_name: "wf", status: "running" });
}

describe("the answer to a cancel the person asked for", () => {
  const savedBackend = process.env["R4_TUI_BACKEND"];

  beforeEach(() => {
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    setDemoMode(false);
    process.env["R4_TUI_BACKEND"] = "http";
  });

  afterEach(() => {
    setCompanionBridgeForTests(null);
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
  });

  afterAll(() => {
    if (savedBackend === undefined) delete process.env["R4_TUI_BACKEND"];
    else process.env["R4_TUI_BACKEND"] = savedBackend;
  });

  async function pressCancelInTheList(cancel_state?: string): Promise<string[]> {
    answerCancelWith(cancel_state);
    const setup = await testRender(() => <ListOverlay />, { width: 120, height: 40 });
    try {
      actions.openListOverlay("workflow");
      await setup.renderOnce();
      setup.mockInput.pressKey("c" as never);
      await setup.renderOnce();
      // 2027-01-01 (UX review 2026-12-30, decision D5): `c` asks first, so
      // nothing is sent until the person confirms. The sentence under test
      // is the result line that follows the confirmation's own notice.
      expect(notices()).toEqual([confirmText(pendingConfirm()!)]);
      expect(answerConfirm({ name: "y" })).toBe(true);
      await setup.renderOnce();
      await settle();
    } finally {
      setup.renderer.destroy();
    }
    const [confirmation, ...result] = notices();
    expect(confirmation).toBe(`Cancel of workflow run ${EXEC_ID} was sent. Its result is the next line in the transcript.`);
    return result;
  }

  async function cancelFromTheRunOverlay(cancel_state?: string): Promise<string[]> {
    answerCancelWith(cancel_state);
    const setup = await testRender(() => <box />, { width: 80, height: 24 });
    try {
      createR4Keymap(setup.renderer);
      actions.setExecDetailId(EXEC_ID);
      getRegisteredHandlers()["exec-overlay.cancel"]?.();
      await settle();
      // 2027-01-01 (UX review 2026-12-30, decision D5; the classic lane's
      // report): `x` asks first, as `c` does in the list. Nothing is sent
      // until `y`; the sentence under test is the result line after it.
      expect(notices()).toEqual([confirmText(pendingConfirm()!)]);
      expect(pendingConfirm()?.owner).toBe("overlay:exec");
      expect(pendingConfirm()?.question).toBe(`Cancel workflow run ${EXEC_ID} (wf)?`);
      expect(answerConfirm({ name: "y" })).toBe(true);
      await settle();
    } finally {
      setup.renderer.destroy();
    }
    const [confirmation, ...result] = notices();
    expect(confirmation).toBe(`Cancel of workflow run ${EXEC_ID} was sent. Its result is the next line in the transcript.`);
    return result;
  }

  it("x in the run overlay sends nothing for any key but y, and says the run was kept", async () => {
    let sent = 0;
    setCompanionBridgeForTests({ ensureStarted: async () => {}, request: async () => ((sent += 1), {}) } as never);
    setUmrsWorkflowStore("activeExecutions", EXEC_ID, { execution_id: EXEC_ID, workflow_name: "wf", status: "running" });
    const setup = await testRender(() => <box />, { width: 80, height: 24 });
    try {
      createR4Keymap(setup.renderer);
      actions.setExecDetailId(EXEC_ID);
      getRegisteredHandlers()["exec-overlay.cancel"]?.();
      await settle();
      expect(sent).toBe(0);
      expect(answerConfirm({ name: "n" })).toBe(true);
      await settle();
    } finally {
      setup.renderer.destroy();
    }
    expect(sent).toBe(0);
    expect(notices()).toEqual([`Workflow run ${EXEC_ID} was not cancelled.`]);
  });

  for (const [name, cancel] of [["the workflow list", pressCancelInTheList], ["the run overlay", cancelFromTheRunOverlay]] as const) {
    it(`${name} says a requested cancel is not the end`, async () => {
      expect(await cancel("cancel_requested")).toEqual([`cancel exec-cancel-: ${REQUESTED}`]);
    });

    it(`${name} says Cancelled only for a confirmed cancel`, async () => {
      expect(await cancel("cancelled")).toEqual(["cancel exec-cancel-: Cancelled."]);
    });

    it(`${name} claims only the request when the server names no state`, async () => {
      expect(await cancel()).toEqual(["cancel exec-cancel-: Cancel requested."]);
    });
  }
});

describe("r4 job cancel through the CLI adapter", () => {
  const saved: Record<string, string | undefined> = {};
  let dir = "";

  beforeAll(() => {
    for (const key of ["R4_TUI_PYTHON", "PATH"]) saved[key] = process.env[key];
    dir = mkdtempSync(join(tmpdir(), "tui-cancel-state-"));
    const fake = join(dir, "fake-python");
    // A cancel that succeeds and prints nothing.
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);
    process.env["R4_TUI_PYTHON"] = fake;
    process.env["PATH"] = "/usr/bin:/bin";
    resetResolvedPythonCache();
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetResolvedPythonCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("claims only the request when the command printed nothing", async () => {
    expect(await new R4CliDataSource().cancelJob("job1")).toEqual({ ok: true, message: "Job job1: Cancel requested." });
  });
});
