/**
 * Lane UX-S7: plain mode end to end over a fake bridge. The recording of
 * lane UX-F1 is played through the session runtime; plain mode prints each
 * turn's rows and settled parts once, the Asks as they open, and nothing a
 * terminal would execute. Uses every plain module (tasks ux-s7-02, -03, -04, -06).
 */

import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { openAsks } from "../../../r4-console-core/src/view/index";
import { Log } from "../../../r4-console-core/tests/render/fixtures";
import { NOTHING_TO_STOP, OFFLINE_UNSENT, OUTCOME_NOTES, PlainSession, asksOpen, bridgeDownUnsent, runPlain } from "../../src/shell2/plain/run";

import { DEFAULT_A11Y } from "../../src/shell2/settings/types";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, T0, clock, initResult, playRecording, recording, settle } from "../shell2/helpers";

function harness(bridge: FakeBridge | null) {
  const out: string[] = [];
  const time = clock();
  let session: PlainSession | undefined;
  const runtime = new SessionRuntime({ bridge, now: time.now, onChange: () => session?.flush() });
  session = new PlainSession({ runtime, write: (text) => out.push(text), width: () => 80, now: time.now });
  return { runtime, session, out, time, text: () => out.join("") };
}

describe("plain mode (ux-s7-02, -03, -04, -06 together)", () => {
  test("fx-rich: every turn's rows once, in order, and nothing a terminal would execute", async () => {
    const bridge = new FakeBridge();
    const h = harness(bridge);
    await h.runtime.start();
    await playRecording(recording("fx-rich"), bridge, h.runtime, (ms) => (h.time.state.at = ms));
    h.session.flush();
    const text = h.text();
    expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text)).toBe(false);
    // Settled milestones go out once and chronologically. A settled context's
    // folded detail may be elaborated later, and an Ask may separate the parts.
    const milestones = [
      "fx rich",
      "· context:",
      "∴ thought",
      "✓ file_read data/picks.csv",
      "✓ grep_search residual",
      "✗ python_exec import fit",
      "? Run shell command: python src/fit.py --station all",
      "✓ shell_exec python src/fit.py --station all (approved)",
      "? Which velocity model? → 1-D ak135",
      "⤷ check the fit residuals",
      "✓ file_write fit_out/report.md",
      "RICH-TURN-DONE",
    ];
    let from = 0;
    for (const milestone of milestones) {
      const at = text.indexOf(milestone, from);
      expect(at).toBeGreaterThanOrEqual(from);
      from = at + milestone.length;
      expect(text.indexOf(milestone, from)).toBe(-1);
    }
  });

  test("fx-rich: the Asks were printed while they were open", async () => {
    const bridge = new FakeBridge();
    const h = harness(bridge);
    const seen: string[] = [];
    const runtime = h.runtime;
    await runtime.start();
    await playRecording(recording("fx-rich"), bridge, runtime, (ms) => {
      h.time.state.at = ms;
      for (const ask of openAsks(runtime.view())) if (!seen.includes(ask.id)) seen.push(ask.id);
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(h.text()).toContain("or /reject");
  });

  test("fx-rich: the turn's blocks after its Asks start after an empty line, apart from the last Ask", async () => {
    const bridge = new FakeBridge();
    const h = harness(bridge);
    await h.runtime.start();
    await playRecording(recording("fx-rich"), bridge, h.runtime, (ms) => (h.time.state.at = ms));
    h.session.flush();
    const lines = h.text().split("\n");
    const hints = lines.flatMap((line, index) => (line.endsWith("or /reject") ? [index] : []));
    expect(hints.length).toBeGreaterThan(0);
    for (const index of hints) expect(lines[index + 1]).toBe("");
  });

  test("two Asks open: a note names the one a number answers (the oldest, not the last printed)", () => {
    const question = (id: string, prompt: string, labels: string[]) => ({
      ask: { id, kind: "question", prompt, options: labels.map((label, index) => ({ id: `opt${index + 1}`, label })) },
    });
    const open = new Log()
      .turn(0, "t1", "fit and review")
      .op(10, "ask.open", question("question:1", "Run the fit on all stations?", ["Yes", "No"]))
      .op(20, "ask.open", question("question:2", "Which velocity model?", ["1-D ak135", "3-D local"]));
    let view = open.view();
    const answers: Array<[string | number, string | null]> = [];
    const runtime = {
      view: () => view,
      busy: () => true,
      queued: () => [],
      submit: () => "sent" as const,
      stop: () => true,
      answerApproval: () => undefined,
      answerQuestion: (id: string | number, answer: string | null) => void answers.push([id, answer]),
      status: "up" as const,
    };
    const out: string[] = [];
    const session = new PlainSession({ runtime, write: (text) => out.push(text), width: () => 80, now: () => T0 });
    session.flush();
    const printed = out.join("");
    expect(printed.indexOf("? Which velocity model?")).toBeLessThan(printed.indexOf(asksOpen(2, "Run the fit on all stations?")));
    session.flush();
    expect(out.join("").split(asksOpen(2, "Run the fit on all stations?")).length).toBe(2);
    session.line("2");
    // "2" went to the oldest Ask, as the note said: its second option.
    expect(answers).toEqual([["1", "opt2"]]);
    const before = out.length;
    view = open.op(30, "ask.resolve", { askId: "question:1" }).view();
    session.flush();
    // One Ask left: its own hint is right, nothing more to say.
    expect(out.slice(before).join("")).not.toContain("questions are open");
  });

  test("a typed line is sent; /stop with no turn says so; /quit ends", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const h = harness(bridge);
    await h.runtime.start();
    await settle();
    expect(h.session.line("/stop")).toBe(false);
    expect(h.text()).toContain(NOTHING_TO_STOP);
    expect(h.session.line("fit the residuals")).toBe(false);
    expect(bridge.requests.some((req) => req.method === "send_message" && req.params.text === "fit the residuals")).toBe(true);
    expect(h.session.line("/quit")).toBe(true);
  });

  test("offline: a message is refused with a note", async () => {
    const h = harness(null);
    await h.runtime.start();
    h.session.line("hello");
    // 2026-12-30 (rubric-12, D3): why, and what to do; one word, `offline`.
    expect(h.text()).toContain(OFFLINE_UNSENT);
    expect(OFFLINE_UNSENT).toContain("start r4 again with a backend");
    expect(h.text()).not.toContain("bridge");
  });

  test("runPlain: input that ends on an idle session exits 0, the bridge shut down", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const input = new PassThrough();
    const out: string[] = [];
    const done = runPlain({ forceOffline: false, a11y: DEFAULT_A11Y, bridge, input, write: (text) => out.push(text), columns: () => 100 });
    await settle();
    input.end("/stop\n");
    expect(await done).toBe(0);
    expect(out.join("")).toContain(NOTHING_TO_STOP);
    expect(bridge.shutdowns).toBe(1);
    expect(T0).toBeGreaterThan(0);
  });

  test("runPlain: a bridge that does not start ends the run with 1, not a wait for a queue that never drains", async () => {
    const bridge = new FakeBridge();
    bridge.startError = new Error("no interpreter");
    const input = new PassThrough();
    const out: string[] = [];
    const done = runPlain({ forceOffline: false, a11y: DEFAULT_A11Y, bridge, input, write: (text) => out.push(text), columns: () => 80 });
    await settle();
    input.end("fit the residuals\n");
    const late = new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 1500));
    expect(await Promise.race([done, late])).toBe(1);
    expect(out.join("")).toContain(bridgeDownUnsent(1));
    expect(bridge.shutdowns).toBe(1);
  });
});
