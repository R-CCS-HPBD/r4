/**
 * Classic console, destructive pane verbs ask first (UX review 2026-12-30,
 * decision D5; findings tui-classic-rubric-05, -06 and tui-classic-persona-24).
 * Driven through the FULL <App/> so the real key path is in play: the
 * keymap's pane letters and the confirmation's own key listener.
 *
 * What the review saw on the base, each pinned below:
 *  - one `s` on an endpoint row issued `r4 endpoint down` at once, one `c`
 *    on a job row `r4 job cancel`; the row acted on read "✔ fx-";
 *  - "Stopping endpoint fx-ep-1…" stayed for ever: a failed call was said
 *    only in the F9 tray and as "n:1" in the status bar;
 *  - one `d` in the Sessions pane sent session.archive for the cursor row.
 */
import { describe, expect, it } from "bun:test";
import { actions, activeTab, setWorkspace, workspace } from "../src/stores";
import { pendingConfirm } from "../src/lib/confirm-action";
import type { UiEndpoint, UiJob } from "../src/types";
import { installStabHarness, mountApp, recordingBridge, settle, type Setup } from "./helpers/stab-focus-harness";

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

interface Recorder {
  calls: string[];
  fail: boolean;
}

/** A data source that records the destructive calls and can refuse them. */
function recordingSource(rec: Recorder): void {
  const answer = (call: string, ok: string) => async () => {
    rec.calls.push(call);
    return rec.fail ? { ok: false, message: `pty fixture: 'r4 ${call}' is not scripted` } : { ok: true, message: ok };
  };
  actions.setDataSource({
    name: "recording",
    stopEndpoint: (id: string) => answer(`endpoint down ${id}`, `Stopped endpoint ${id}`)(),
    cancelJob: (id: string) => answer(`job cancel ${id}`, `Cancelled job ${id}`)(),
    retryJob: (id: string) => answer(`job retry ${id}`, `Retried job ${id}`)(),
  } as never);
}

async function infraPane(rec: Recorder): Promise<Setup> {
  const setup = await mountApp(120, 40);
  recordingSource(rec);
  setWorkspace("endpoints", [ENDPOINT]);
  setWorkspace("jobs", [JOB]);
  actions.openPane("infrastructure");
  await settle(setup, 120);
  setup.mockInput.pressTab();
  await settle(setup);
  expect(workspace.paneFocus).toBe(true);
  return setup;
}

function transcript(): string {
  return activeTab()
    .chatMessages.map((m) => m.content)
    .join("\n");
}

describe("Infrastructure pane: stop and cancel ask first (rubric-05)", () => {
  it("s asks, naming the endpoint in full; nothing is stopped until y", async () => {
    const rec: Recorder = { calls: [], fail: false };
    const setup = await infraPane(rec);
    actions.selectObject("fx-ep-1");
    setup.mockInput.pressKey("s");
    await settle(setup);
    expect(rec.calls).toEqual([]);
    const question = workspace.spaceFeedback ?? "";
    expect(question).toContain("Stop endpoint fx-endpoint-model (fx-ep-1)?");
    expect(question).toContain("It stops serving");
    expect(question).toContain("[y] stop it · any other key: keep it serving");
    // The whole question is on screen at the pane's ~44 columns (wrapped).
    const frame = setup.captureCharFrame().replace(/\s+/g, " ");
    expect(frame).toContain("Stop endpoint fx-endpoint-model (fx-ep-1)?");
    expect(transcript()).toContain("Stop endpoint fx-endpoint-model (fx-ep-1)?");
    setup.renderer.destroy();
  });

  it("any other key keeps the endpoint and says so; the key does nothing else", async () => {
    const rec: Recorder = { calls: [], fail: false };
    const setup = await infraPane(rec);
    actions.selectObject("fx-ep-1");
    for (const key of ["n", "c", "s"]) {
      setup.mockInput.pressKey("s");
      await settle(setup);
      expect(pendingConfirm()).not.toBeNull();
      setup.mockInput.pressKey(key);
      await settle(setup);
      expect(pendingConfirm()).toBeNull();
      expect(workspace.spaceFeedback).toBe("Endpoint fx-endpoint-model (fx-ep-1) was not stopped.");
    }
    setup.mockInput.pressKey("s");
    await settle(setup);
    setup.mockInput.pressEscape();
    await settle(setup, 200);
    // Esc answered the question: the pane it belongs to stays open.
    expect(workspace.paneView).toBe("infrastructure");
    expect(rec.calls).toEqual([]);
    setup.renderer.destroy();
  });

  it("y stops it and the pane says how it ended (rubric-06)", async () => {
    const rec: Recorder = { calls: [], fail: false };
    const setup = await infraPane(rec);
    actions.selectObject("fx-ep-1");
    setup.mockInput.pressKey("s");
    await settle(setup);
    setup.mockInput.pressKey("y");
    await settle(setup, 150);
    expect(rec.calls).toEqual(["endpoint down fx-ep-1"]);
    expect(workspace.spaceFeedback).toContain("Endpoint fx-endpoint-model (fx-ep-1): stop accepted.");
    expect(workspace.spaceFeedback).not.toContain("Stopping");
    // One transcript notice from question to outcome, not three.
    expect(transcript()).not.toContain("Stop endpoint fx-endpoint-model (fx-ep-1)?");
    expect(transcript()).toContain("stop accepted");
    setup.renderer.destroy();
  });

  it("a refused stop is said in the pane and the transcript, with a next step (rubric-06)", async () => {
    const rec: Recorder = { calls: [], fail: true };
    const setup = await infraPane(rec);
    actions.selectObject("fx-ep-1");
    setup.mockInput.pressKey("s");
    await settle(setup);
    setup.mockInput.pressKey("y");
    await settle(setup, 150);
    const said = workspace.spaceFeedback ?? "";
    expect(said).toContain("Stopping endpoint fx-endpoint-model (fx-ep-1) failed.");
    expect(said).toContain("Press s to try again.");
    expect(said).toContain("Activity log (F9)");
    expect(transcript()).toContain("✗ Stopping endpoint fx-endpoint-model (fx-ep-1) failed. Press s to try again.");
    expect(transcript()).toContain("details: pty fixture: 'r4 endpoint down fx-ep-1' is not scripted");
    setup.renderer.destroy();
  });

  it("c on a job asks with its full id, what it runs and its state; y cancels", async () => {
    const rec: Recorder = { calls: [], fail: false };
    const setup = await infraPane(rec);
    setup.mockInput.pressTab(); // Endpoints → Jobs
    await settle(setup);
    expect(workspace.selectedObjectId).toBe("fx-job-1");
    setup.mockInput.pressKey("c");
    await settle(setup);
    expect(rec.calls).toEqual([]);
    expect(workspace.spaceFeedback).toContain("Cancel job fx-job-1 (fx-train-job, running)?");
    expect(workspace.spaceFeedback).toContain("The run ends and cannot be resumed.");
    setup.mockInput.pressKey("y");
    await settle(setup, 150);
    expect(rec.calls).toEqual(["job cancel fx-job-1"]);
    expect(workspace.spaceFeedback).toContain("Job fx-job-1 (fx-train-job): cancel accepted.");
    setup.renderer.destroy();
  });
});

describe("Sessions pane: d asks before it archives (persona-24)", () => {
  const record = {
    id: "fxsess01",
    name: "fixture session 1",
    model: "m",
    created_at: "",
    updated_at: "",
    pinned: false,
    archived_at: "",
    venue: "local",
    state: "",
    sync: "",
  };

  async function sessionsPane(calls: string[]): Promise<Setup> {
    const setup = await mountApp(120, 40);
    recordingBridge(calls);
    actions.openPane("sessions");
    await settle(setup);
    setWorkspace("sessionsList", [record] as never);
    setWorkspace("sessionsCursor", 0);
    setWorkspace("paneFocus", true);
    await settle(setup);
    return setup;
  }

  const archives = (calls: string[]) => calls.filter((c) => c.includes("session.archive"));

  it("d names the session and sends nothing; n keeps it", async () => {
    const calls: string[] = [];
    const setup = await sessionsPane(calls);
    setup.mockInput.pressKey("d");
    await settle(setup, 150);
    expect(archives(calls)).toEqual([]);
    const frame = setup.captureCharFrame().replace(/\s+/g, " ");
    expect(frame).toContain('Archive session "fixture session 1" (fxsess01)?');
    expect(frame).toContain("[y] archive it");
    setup.mockInput.pressKey("n");
    await settle(setup, 150);
    expect(archives(calls)).toEqual([]);
    // `n` answered the question: it did not open the new-session picker.
    expect(workspace.venuePickerOpen).toBe(false);
    expect(workspace.spaceFeedback).toBe('Session "fixture session 1" (fxsess01) was not archived.');
    setup.renderer.destroy();
  });

  it("d then y archives that session", async () => {
    const calls: string[] = [];
    const setup = await sessionsPane(calls);
    setup.mockInput.pressKey("d");
    await settle(setup, 150);
    setup.mockInput.pressKey("y");
    await settle(setup, 200);
    expect(archives(calls)).toEqual(["request:session.archive"]);
    expect(workspace.spaceFeedback).toContain('Session "fixture session 1" (fxsess01) archived.');
    setup.renderer.destroy();
  });
});
