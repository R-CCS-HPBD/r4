/**
 * Plain mode after a stop (UX review 2026-12-30, rubric-22; review of
 * slice 3). `--plain` made its runtime with no `onStopped`, so a line
 * queued behind a stopped turn was neither sent nor named: it stayed in
 * the queue, left by itself ahead of the next line typed, and with piped
 * input that ended after `/stop` the process never ended.
 */

import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { formatShellForAgent } from "../../src/lib/local-shell";
import { OUTCOME_NOTES, PlainSession, STOPPING, runPlain, stoppedUnsent } from "../../src/shell2/plain/run";
import { DEFAULT_A11Y } from "../../src/shell2/settings/types";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const sends = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "send_message");
const sentTexts = (bridge: FakeBridge) => sends(bridge).map((made) => made.params.text);

function plainRun() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const input = new PassThrough();
  const out: string[] = [];
  const done = runPlain({ forceOffline: false, a11y: DEFAULT_A11Y, bridge, input, write: (text) => out.push(text), columns: () => 80 });
  return { bridge, input, done, text: () => out.join("") };
}

/** The bridge answers the stop: the running turn was cancelled. */
function answerStop(bridge: FakeBridge): void {
  expect(bridge.sent).toContainEqual({ cancel_turn: true });
  sends(bridge)[0]?.resolve({ response: "", cancelled: true });
}

const late = (ms: number): Promise<string> => new Promise((resolve) => setTimeout(() => resolve("still running"), ms));

describe("plain mode: a stop leaves nothing queued", () => {
  test("input that ends after /stop: the queued line is named as not sent and the run ends", async () => {
    const h = plainRun();
    await settle();
    h.input.write("fx slow what is a protein\nqueued in plain\n/stop\n");
    await settle();
    expect(h.text()).toContain(OUTCOME_NOTES.queued);
    expect(h.text()).toContain(STOPPING);
    h.input.end();
    answerStop(h.bridge);
    expect(await Promise.race([h.done, late(1500)])).toBe(0);
    expect(sentTexts(h.bridge)).toEqual(["fx slow what is a protein"]);
    expect(h.text()).toContain(stoppedUnsent("queued in plain"));
    expect(stoppedUnsent(" queued in plain ")).toBe('stopped · not sent: "queued in plain" (type it again to send it)');
  });

  test("the next line typed is the next one sent: the stopped queue does not leave ahead of it", async () => {
    const h = plainRun();
    await settle();
    h.input.write("long one\nqueued one\nqueued two\n/stop\n");
    await settle();
    answerStop(h.bridge);
    await settle();
    h.input.write("third message\n");
    await settle();
    expect(sentTexts(h.bridge)).toEqual(["long one", "third message"]);
    const text = h.text();
    expect(text.indexOf(stoppedUnsent("queued one"))).toBeGreaterThan(-1);
    expect(text.indexOf(stoppedUnsent("queued two"))).toBeGreaterThan(text.indexOf(stoppedUnsent("queued one")));
    sends(h.bridge)[1]?.resolve({ response: "ok" });
    h.input.end();
    expect(await Promise.race([h.done, late(1500)])).toBe(0);
  });

  test("a `!command`'s waiting result is named by its command", () => {
    const out: string[] = [];
    const runtime = { view: () => ({}) as never, busy: () => false, queued: () => [], submit: () => "sent" as const, stop: () => false, answerApproval: () => undefined, answerQuestion: () => undefined, status: "up" as const };
    const session = new PlainSession({ runtime, write: (text) => out.push(text), width: () => 80, now: () => 0 });
    session.flush = () => undefined;
    const result = formatShellForAgent({ command: "ls /tmp", stdout: "a", stderr: "", exitCode: 0, durationMs: 5, truncated: false } as never);
    session.stopped(["typed"], [result]);
    expect(out.join("")).toContain(stoppedUnsent("typed"));
    expect(out.join("")).toContain("stopped · the result of !ls /tmp was not sent");
  });
});

// Second review of slice 3 (persona-05, rubric-22): what plain mode says
// must name only what plain mode has.
describe("plain mode names no key it does not have", () => {
  test("a plan asked for in chat mode: the transcript names no key and no /mode", async () => {
    const h = plainRun();
    await settle();
    h.input.write("fx plan my analysis\n");
    await settle();
    sends(h.bridge)[0]?.resolve({ response: "Proposed plan: 1) read 2) fit" });
    await settle();
    h.input.end();
    expect(await Promise.race([h.done, late(1500)])).toBe(0);
    expect(h.text()).toContain("Proposed plan");
    expect(h.text()).not.toMatch(/shift\+tab|plan mode|\/mode/iu);
  });

  test("/stop on a remote turn does not say `stopping the turn` after it has stopped", async () => {
    const h = plainRun();
    await settle();
    h.input.write("a long remote question\n");
    await settle();
    sends(h.bridge)[0]?.resolve({ remote: true, queued: true, state: { session: { id: "s1", venue: "umrs" }, messages: [] } });
    await settle();
    h.input.write("queued in plain\n/stop\n");
    await settle();
    h.input.end();
    expect(await Promise.race([h.done, late(1500)])).toBe(0);
    expect(h.text()).toContain(stoppedUnsent("queued in plain"));
    expect(h.text()).not.toContain(STOPPING);
  });
});
