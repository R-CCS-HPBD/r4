/**
 * UX review 2026-12-30, slice "turn control and modes" of the next shell:
 * rubric-22 (a stop sent the queued message at once), rubric-23 (autopilot
 * looked like chat; Shift+Tab gave no line), persona-05 (a plan asked for
 * in chat mode named no way to accept it), persona-07 (the runtime's part:
 * when the last turn ended). Every case fails on the code of 2026-12-29.
 */

import { describe, expect, it } from "bun:test";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { AUTOPILOT_NOTICE } from "../../src/shell2/composer";
import { formatShellForAgent } from "../../src/lib/local-shell";
import {
  AUTOPILOT_MARK,
  AUTOPILOT_MARK_SHORT,
  MODE_OFFLINE,
  PLAN_MODE_NOTE,
  asksForPlan,
  modeLines,
  modeNotice,
  modeSaid,
  planNoteDue,
  switchSaid,
} from "../../src/shell2/state/mode-notice";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime, takeStopped } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { STOPPING, resultsUnsent, returnedDraft, returnedToast, stoppedToast } from "../../src/shell2/state/stop-return";
import { FakeBridge, T0, clock, initResult, settle } from "./helpers";

async function started(session: Record<string, unknown> = {}) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(session);
  const time = clock();
  const stops: Array<{ end: string; returned: string[]; dropped?: string[] }> = [];
  const said = (end: string, returned: readonly string[], dropped: readonly string[]) =>
    void stops.push({ end, returned: [...returned], ...(dropped.length > 0 ? { dropped: [...dropped] } : {}) });
  const runtime = new SessionRuntime({ bridge, now: time.now, onStopped: said, planNote: true });
  await runtime.start();
  return { bridge, runtime, time, stops };
}

const sends = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "send_message");

/** A `!command`'s result as it waits in the queue. */
const SHELL_RESULT = formatShellForAgent({ command: "ls /nonexistent", stdout: "", stderr: "no such file", exitCode: 1, durationMs: 5, truncated: false } as never);

describe("rubric-22: a stop leaves the queue with the user", () => {
  it("the queued messages are not sent when the stopped turn ends: they are handed back", async () => {
    const { bridge, runtime, stops } = await started();
    runtime.submit("long one");
    runtime.submit("queued while streaming");
    runtime.submit("and another");
    expect(runtime.stop()).toBe(true);
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["long one"]);
    expect(runtime.queued()).toEqual([]);
    expect(runtime.busy()).toBe(false);
    expect(stops).toEqual([{ end: "stopped", returned: ["queued while streaming", "and another"] }]);
  });

  it("a stop with nothing queued still reports the end, with nothing returned", async () => {
    const { bridge, runtime, stops } = await started();
    runtime.submit("long one");
    runtime.stop();
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(stops).toEqual([{ end: "stopped", returned: [] }]);
  });

  it("Ctrl+Enter keeps its meaning: stop, then the queued message goes", async () => {
    const { bridge, runtime, stops } = await started();
    runtime.submit("long one");
    runtime.submit("send me now");
    expect(runtime.sendQueuedNow()).toBe(true);
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["long one", "send me now"]);
    expect(stops).toEqual([]);
  });

  it("a turn that ends by itself sends the queue, and a stop of an earlier turn is forgotten", async () => {
    const { bridge, runtime, stops } = await started();
    runtime.submit("first");
    runtime.stop();
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    runtime.submit("second");
    runtime.submit("third");
    sends(bridge)[1]?.resolve({ response: "done" });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["first", "second", "third"]);
    expect(stops.length).toBe(1);
  });

  // Review of slice 3 (2026-12-30): the three cases below.
  it("Esc Esc, then Ctrl+Enter before the turn has ended: the later key wins, the message goes", async () => {
    const { bridge, runtime, stops } = await started();
    runtime.submit("long one");
    runtime.submit("send me now");
    expect(runtime.stop()).toBe(true);
    expect(runtime.sendQueuedNow()).toBe(true);
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["long one", "send me now"]);
    expect(stops).toEqual([]);
  });

  it("a runtime nobody listens to (no `onStopped`) still sends nothing after a stop and keeps nothing queued", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: clock().now });
    await runtime.start();
    runtime.submit("long one");
    runtime.submit("queued");
    runtime.stop();
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["long one"]);
    expect(runtime.queued()).toEqual([]);
    runtime.submit("the next one");
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["long one", "the next one"]);
  });

  it("a `!command`'s waiting result is not sent after a stop either: it leaves the queue and is named", async () => {
    const queue = ["typed one", SHELL_RESULT, "typed two"];
    expect(takeStopped(queue)).toEqual({ returned: ["typed one", "typed two"], dropped: [SHELL_RESULT] });
    expect(queue).toEqual([]);
    const { bridge, runtime, stops } = await started();
    runtime.submit("long one");
    runtime.submit(SHELL_RESULT);
    runtime.stop();
    sends(bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["long one"]);
    expect(runtime.queued()).toEqual([]);
    expect(stops).toEqual([{ end: "stopped", returned: [], dropped: [SHELL_RESULT] }]);
    expect(resultsUnsent(["!ls /nonexistent"])).toBe("the result of !ls /nonexistent was not sent");
    expect(resultsUnsent(["!a", "!b"])).toBe("the results of 2 !commands were not sent");
    expect(stoppedToast(0, "", [])).toBeNull();
    expect(stoppedToast(0, "", ["!ls"])).toBe("stopped · the result of !ls was not sent");
    expect(stoppedToast(1, "", ["!ls"])).toBe("stopped · your queued message is back in the composer · the result of !ls was not sent");
    expect(stoppedToast(1, "", [])).toBe(returnedToast(1, ""));
  });

  it("the returned messages go above a draft, and the toast says where they are", () => {
    expect(returnedDraft([], "a draft")).toBeNull();
    expect(returnedDraft(["one "], "")).toBe("one");
    expect(returnedDraft(["one", "two"], "a draft")).toBe("one\n\ntwo\n\na draft");
    expect(returnedToast(1, "")).toBe("stopped · your queued message is back in the composer");
    expect(returnedToast(2, "x")).toBe("stopped · your 2 queued messages are back in the composer, above your draft");
    expect(STOPPING).toBe("stopping the turn");
  });
});

describe("persona-07: the runtime says when the last turn ended", () => {
  it("null before any turn, the clock's time after one", async () => {
    const { bridge, runtime, time } = await started();
    expect(runtime.turnEndedAt()).toBeNull();
    runtime.submit("hello");
    time.state.at = T0 + 5_600;
    sends(bridge)[0]?.resolve({ response: "hi" });
    await settle();
    expect(runtime.turnEndedAt()).toBe(T0 + 5_600);
  });
});

describe("rubric-23: autopilot is marked while it is on; one line per mode change", () => {
  it("the footer carries the mark in autopilot only", async () => {
    expect((await started({ interaction_mode: "autopilot" })).runtime.exceptions()).toEqual([AUTOPILOT_MARK]);
    expect((await started({ interaction_mode: "chat" })).runtime.exceptions()).toEqual([]);
    expect((await started({ interaction_mode: "plan" })).runtime.exceptions()).toEqual([]);
  });

  async function footerAt(width: number, mode = "autopilot") {
    const { runtime } = await started({ interaction_mode: mode });
    const screen = composeScreen({ view: runtime.view(), width, height: 24, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: runtime.exceptions() });
    const spans = screen.footer.flatMap((row) => row.spans);
    return { text: screen.footer.map((row) => row.spans.map((span) => span.text).join("")).join("\n"), spans };
  }

  it("the mark is on the footer row of a wide screen, beside the mode, as a failure is drawn", async () => {
    const footer = await footerAt(100);
    expect(footer.text).toContain("autopilot");
    expect(footer.text).toContain(AUTOPILOT_MARK);
    expect(footer.spans.find((span) => span.text.includes(AUTOPILOT_MARK))?.style).toBe("failed");
  });

  // Review of slice 3: the long mark took `? help` (and `^T tasks`) from
  // the row at 60 and 40 columns, and touched `ctx 0%` at 80.
  it("at 80, 60 and 40 columns the mark is the short one and `? help` keeps its place", async () => {
    for (const width of [80, 60, 40]) {
      const footer = await footerAt(width);
      expect(footer.text).toContain("autopilot");
      expect(footer.text).toContain(AUTOPILOT_MARK_SHORT);
      expect(footer.text).not.toContain(AUTOPILOT_MARK);
      expect(footer.text).toContain("? help");
      expect(footer.spans.find((span) => span.text === AUTOPILOT_MARK_SHORT)?.style).toBe("failed");
    }
    const at80 = (await footerAt(80)).text;
    // The mark does not touch what is left of it, and the row's key stays.
    expect(at80).toMatch(/ctx 0% {2,}no asking · \^\S+ \S+ · \? help$/u);
    expect((await footerAt(40, "chat")).text).toContain("? help");
  });

  it("the line of a change is the same from Shift+Tab's reply and from `/mode <name>`'s output", () => {
    const serverLine = "mode → plan (plan first — read-only tools only until you accept the plan)";
    const fromSlash = modeSaid([serverLine]);
    const fromKey = switchSaid({ mode: "plan", output: [{ kind: "system", text: serverLine }] }, "plan");
    expect(fromSlash).toBe("mode → plan · read-only tools · the first reply is a plan to accept or revise");
    expect(fromKey).toBe(fromSlash as string);
    // A reply with no lines (an older bridge) still says it.
    expect(switchSaid({ mode: "plan" }, "plan")).toBe(fromSlash as string);
    expect(switchSaid(undefined, "chat")).toBe("mode → chat · tools that change something ask first");
  });

  it("what else the change printed is kept, and other notices are not mode lines", () => {
    expect(modeSaid(["pending plan cleared (left plan mode)\nmode → chat"])).toBe("pending plan cleared (left plan mode) · mode → chat · tools that change something ask first");
    expect(modeSaid(["write_requires_plan → on"])).toBeUndefined();
    expect(modeSaid(["mode unchanged — switch to plan failed: no"])).toBeUndefined();
  });

  it("autopilot's line is the warning that stays", () => {
    expect(modeNotice("autopilot")).toBe(AUTOPILOT_NOTICE);
  });
});

describe("persona-05: a plan asked for outside plan mode says where its card is", () => {
  it("the test is narrow: the word plan in the user's own message", () => {
    expect(asksForPlan("fx plan my analysis")).toBe(true);
    expect(asksForPlan("Plan the next experiment")).toBe(true);
    expect(asksForPlan("explain the planet model")).toBe(false);
    expect(asksForPlan("/mode plan")).toBe(false);
    expect(asksForPlan(SHELL_RESULT.replace("ls", "plan"))).toBe(false);
    expect(planNoteDue("plan it", "chat", "done")).toBe(true);
    expect(planNoteDue("plan it", "plan", "done")).toBe(false);
    expect(planNoteDue("plan it", "chat", "stopped")).toBe(false);
  });

  it("the Thread gets one note under the reply, in chat mode", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("plan my analysis");
    sends(bridge)[0]?.resolve({ response: "Proposed plan: 1) read 2) fit" });
    await settle();
    const notes = () => turnsOf(runtime.view()).flatMap((turn) => turn.blocks).filter((block) => block.summary === PLAN_MODE_NOTE);
    expect(notes().length).toBe(1);
    runtime.submit("plan it again");
    sends(bridge)[1]?.resolve({ response: "again" });
    await settle();
    expect(notes().length).toBe(1);
  });

  it("no note in plan mode, and none for a message that asks for no plan", async () => {
    for (const [mode, text] of [["plan", "plan my analysis"], ["chat", "what is a protein"]] as const) {
      const { bridge, runtime } = await started({ interaction_mode: mode });
      runtime.submit(text);
      sends(bridge)[0]?.resolve({ response: "ok" });
      await settle();
      expect(turnsOf(runtime.view()).flatMap((turn) => turn.blocks).some((block) => block.summary === PLAN_MODE_NOTE)).toBe(false);
    }
  });

  // Second review: plain mode shares the runtime and has no key to plan
  // mode, so only a console that asks for the note gets it.
  it("a runtime that did not ask for the note (plain mode) gets none", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: clock().now });
    await runtime.start();
    runtime.submit("plan my analysis");
    sends(bridge)[0]?.resolve({ response: "Proposed plan: 1) read 2) fit" });
    await settle();
    expect(turnsOf(runtime.view()).flatMap((turn) => turn.blocks).some((block) => block.summary === PLAN_MODE_NOTE)).toBe(false);
  });

  it("bare /mode lists the mode now and what each does", () => {
    expect(modeLines("chat")).toEqual([
      "mode: chat",
      "› chat       tools that change something ask first",
      "  plan       read-only tools · a plan to accept or revise",
      "  autopilot  tools run without asking, except deleting",
      "shift+tab changes mode, or /mode <name>",
    ]);
  });

  // Review of slice 3: a row that wrapped at 60 columns lost its column,
  // and offline the page named keys that are refused there.
  it("every row of bare /mode fits a 60-column page, and offline it names no key", () => {
    // The output page indents its lines by 3 columns.
    for (const line of modeLines("autopilot")) expect(line.length + 3).toBeLessThanOrEqual(60);
    const offline = modeLines("chat", true);
    expect(offline.at(-1)).toBe(MODE_OFFLINE);
    expect(offline.join("\n")).not.toContain("shift+tab");
    expect(offline.join("\n")).not.toContain("/mode <name>");
    expect(offline.slice(0, 4)).toEqual(modeLines("chat").slice(0, 4));
  });
});
