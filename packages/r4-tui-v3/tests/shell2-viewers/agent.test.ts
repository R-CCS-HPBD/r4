/**
 * A sub-agent's facts and its raw events (2026-12-25; audit AGENT-1,
 * AGENT-2): what `inspect_subagent` returns beside the messages reached no
 * screen, and the log could be read only as a Thread.
 */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { KEY } from "../../src/shell2/keys-vocab";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { createViewerController } from "../../src/shell2/viewers/controller";
import { EVENT_DATA_CAP, agentLines, agentLogBody } from "../../src/shell2/viewers/render-agent";
import { agentEventsView, agentView } from "../../src/shell2/viewers/targets-agent";
import { Log, MIN, NOW, fold } from "../shell2-tasks/fixtures";
import { FakeBridge, initResult } from "../shell2/helpers";

const SESSION = {
  id: "child-1",
  name: "subagent agent-1",
  model: "fx-model",
  parent_session_id: "s1",
  parent_agent_id: "lead",
  agent_id: "agent-1",
  task: "check the residuals",
  system_prompt: "You are a sub-agent.",
  declared_tools: ["file_read", "grep"],
  execution_kind: "async",
  status: "failed",
  started_at: "2026-12-25T00:00:00Z",
  ended_at: "2026-12-25T00:01:05Z",
  terminal_error: "model gave up",
  follow_up_count: 2,
  venue: "fx-hpc",
  event_log_error: "disk full",
};

const row = (id: number, extra: Record<string, unknown> = {}) => ({ id, event_type: "tool_call", message: `calling ${id}`, data: { path: `f${id}.csv` }, timestamp: "2026-12-25T00:00:01Z", tool_name: "file_read", tool_status: "ok", tool_duration_ms: 400, ...extra });
const page = (events: unknown[], extra: Record<string, unknown> = {}) => ({ session: SESSION, events, total_events: 250, has_more: false, next_after_id: 0, event_payload_cap: 8000, event_payloads_may_be_abridged: true, ...extra });
const texts = (lines: ReadonlyArray<{ spans: ReadonlyArray<{ text: string }> }>): string[] => lines.map((line) => line.spans.map((part) => part.text).join(""));

describe("a sub-agent's facts", () => {
  const agent = agentView(page([]), (id) => (id === "lead" ? "the lead" : ""))!;

  test("every fact of the record is on the page, what went wrong first", () => {
    const rows = texts(agentLines(agent, 100));
    expect(rows.slice(0, 3)).toEqual(["✗ failed · 1m05s · fx-model", "✗ it ended with an error: model gave up", "✗ its events were not all recorded: disk full"]);
    for (const text of ["  runs: async", "  runs on: fx-hpc", "  follow-ups: 2", "  events: 250", "  parent: the lead", "  parent session: s1", "  session: child-1", "  check the residuals", "  file_read, grep", "  You are a sub-agent."]) expect(rows).toContain(text);
  });

  test("a field the record leaves out is said or left out, never invented", () => {
    const bare = agentView({ session: { agent_id: "a", declared_tools: null } })!;
    const rows = texts(agentLines(bare, 60));
    expect(rows[0]).toBe("◦ status not recorded");
    expect(rows.filter((text) => text === "  not recorded")).toHaveLength(3);
    expect(rows.join("\n")).not.toContain("runs on");
    expect(texts(agentLines({ ...bare, tools: [] }, 60))).toContain("  none");
    expect(agentView({})).toBeUndefined();
  });

  test("rows wrap at every width and hold no control character", () => {
    const wild = { ...agent, task: `\u001b[31m${"long words ".repeat(40)}`, systemPrompt: "x".repeat(300) };
    for (const width of [38, 80, 180]) {
      for (const text of texts(agentLines(wild, width))) {
        expect(text.length).toBeLessThanOrEqual(width);
        expect(text).not.toContain("\u001b");
      }
    }
  });
});

describe("its raw events", () => {
  test("the head counts them; a folded row is one event, an open one has the message and the data", () => {
    const log = agentEventsView(page([row(101), row(102)], { has_more: true, next_after_id: 102 }), 100)!;
    const folded = agentLogBody(log, 100);
    expect(texts(folded.lines).slice(0, 2)).toEqual(["events 101–102 of 250 · more on the next page (. next page)", "a long text is abridged to its first 8000 characters"]);
    expect(folded.items).toHaveLength(2);
    expect(texts(folded.lines)[folded.items[0]!.at]).toMatch(/^▌ .*tool_call · file_read · ok · .* · calling 101$/u);
    const open = agentLogBody(log, 100, { list: { cursor: 1, open: { "102": true } } });
    const rows = texts(open.lines).slice(open.items[1]!.at, open.items[1]!.end);
    expect(rows.slice(1)).toEqual(["    calling 102", "    {", '      "path": "f102.csv"', "    }"]);
  });

  test("no event says so; data over the cap says how much is shown", () => {
    expect(texts(agentLogBody(agentEventsView(page([]), 0)!, 80).lines).join("\n")).toContain("no event is recorded");
    const log = agentEventsView(page([row(1, { data: { blob: "y".repeat(20_000) } })]), 0)!;
    const rows = texts(agentLogBody(log, 100, { list: { cursor: 0, open: { "1": true } } }).lines);
    expect(rows.at(-1)).toContain(`the first ${EVENT_DATA_CAP} of `);
  });
});

function agentsState() {
  return fold(new Log("s1").task({ id: "agent-1", kind: "agent", title: "reviewer", state: "running", startedAt: NOW - MIN }));
}

function mount(answer: (after: number, limit: number) => Promise<unknown>, height = 24) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const asked: number[][] = [];
    const runtime = {
      sessionId: "s1",
      view: () => sessionView(agentsState(), "s1")!,
      viewState: () => agentsState(),
      request: async () => ({}),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
      agentPage: (_id: string, after: number, limit: number) => (asked.push([after, limit]), answer(after, limit)),
    } satisfies SideRuntime & Record<string, unknown>;
    const toasts: string[] = [];
    const base = { runtime, toast: (text: string) => void toasts.push(text), width: () => 120, height: () => height, version, spinnerFrame: () => 0 };
    const viewers = createViewerController(base);
    const sides = viewers.wrap(createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }));
    const pick = (label: string): void => {
      const at = viewers.state()!.menu!.items.findIndex((item) => item.label === label);
      expect(at).toBeGreaterThanOrEqual(0);
      sides.key(viewers.state()!.menu!.items[at]!.key);
    };
    return { viewers, sides, asked, pick, dispose, rows: () => texts(sides.frame().panel) };
  });
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const many = (after: number, limit: number) => Array.from({ length: limit }, (_, n) => row(after + n + 1));

describe("the viewers in the side region", () => {
  test("from the Tasks menu: details, then raw events; Esc goes back; the Thread is a verb", async () => {
    const app = mount(async () => page([row(1)]));
    app.sides.globalKey("ctrl+t");
    app.sides.key("down");
    app.sides.key(".");
    const details = app.sides.side().menu!.items.find((item) => item.id === "details")!;
    app.sides.key(details.key);
    await settle();
    expect(app.viewers.state()?.target).toMatchObject({ kind: "agent", agentId: "agent-1" });
    expect(app.rows().join("\n")).toContain("model gave up");
    app.sides.key(".");
    app.pick("raw events");
    await settle();
    expect(app.asked).toEqual([[0, 1], [0, 100]]);
    expect(app.sides.ui().keys).toEqual([KEY.actions, KEY.open, KEY.back]);
    app.sides.key("escape");
    expect(app.viewers.state()?.target.kind).toBe("agent");
    app.sides.key(".");
    app.pick("open its thread");
    expect(app.viewers.state()).toBeNull();
    expect(app.sides.taskId()).toBe("agent-1");
    app.dispose();
  });

  test("arrows move the bar and keep it on screen; Enter opens and folds; Right opens, Left folds", async () => {
    const app = mount(async (after, limit) => page(many(after, limit)));
    app.viewers.openTask("events", "agent-1");
    await settle();
    for (let n = 0; n < 40; n += 1) app.sides.key("down");
    const at = app.rows().findIndex((text) => text.includes("▌ "));
    // The row wraps in the column beside the chat: its message is under it.
    expect(app.rows().slice(at, at + 2).join("")).toContain("calling 41");
    app.sides.key("enter");
    expect(app.sides.ui().keys).toEqual([KEY.actions, KEY.fold, KEY.close]);
    for (let n = 0; n < 5; n += 1) app.sides.key("down");
    expect(app.viewers.state()?.list?.open).toEqual({ "41": true });
    for (let n = 0; n < 60; n += 1) app.sides.key("up");
    expect(app.viewers.state()?.list?.cursor).toBe(0);
    expect(app.viewers.state()?.scroll).toBe(0);
    app.sides.key("right");
    app.sides.key("right");
    expect(app.viewers.state()?.list?.open["1"]).toBe(true);
    app.sides.key("left");
    expect(app.viewers.state()?.list?.open["1"]).toBe(false);
    app.sides.key("end");
    expect(app.viewers.state()?.list?.cursor).toBe(99);
    app.dispose();
  });

  test("a row taller than the page scrolls through before the bar leaves it", async () => {
    const long = row(1, { message: Array.from({ length: 60 }, (_, n) => `line ${n}`).join("\n") });
    const app = mount(async () => page([long, row(2)]));
    app.viewers.openTask("events", "agent-1");
    await settle();
    app.sides.key("enter");
    const seen = new Set<string>();
    for (let n = 0; n < 70 && app.viewers.state()?.list?.cursor === 0; n += 1) {
      for (const text of app.rows()) seen.add(text.replace("│", "").trim());
      app.sides.key("down");
    }
    for (let n = 0; n < 60; n += 1) expect(seen.has(`line ${n}`)).toBe(true);
    expect(app.viewers.state()?.list?.cursor).toBe(1);
    app.dispose();
  });

  test("next and previous page; the wide page stays wide; a full page behind is not polled", async () => {
    const app = mount(async (after, limit) => page(many(after, limit), { has_more: after < 200, next_after_id: after + 100, session: { ...SESSION, status: "running" } }));
    app.viewers.openTask("events", "agent-1");
    await settle();
    app.sides.key(".");
    app.pick("wide: the whole page");
    app.sides.key(".");
    app.pick("next page");
    await settle();
    expect(app.viewers.state()).toMatchObject({ zoom: true, target: { page: { after: 100, before: 100 } } });
    expect(app.rows().join("\n")).toContain("events 101–200 of 250");
    app.sides.tick(3);
    expect(app.asked).toHaveLength(2);
    app.sides.key(".");
    app.pick("previous page");
    await settle();
    expect(app.asked.at(-1)).toEqual([0, 100]);
    expect(app.viewers.state()?.target).toMatchObject({ page: { after: 0, before: 0 }, trail: [] });
    app.dispose();
  });

  test("a read that failed says why, with F5", async () => {
    const app = mount(async () => Promise.reject(new Error("subagent session not found")));
    app.viewers.openTask("details", "agent-1");
    await settle();
    expect(app.rows().join("\n").replace(/\n│ +/gu, " ")).toContain("could not load the sub-agent: subagent session not found");
    expect(app.sides.ui().keys).toEqual([KEY.retry, KEY.close]);
    app.dispose();
  });
});

describe("SessionRuntime.agentPage", () => {
  test("a later page is read beside the view: the child's Thread still takes its first rows", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult({ venue: "fx-hpc" });
    const runtime = new SessionRuntime({ bridge, now: () => 1_000 });
    await runtime.start();
    await expect(runtime.agentPage("agent-1", 0, 1)).rejects.toThrow("has not seen");
    bridge.deliver({ event: { type: "agent_spawn", message: "", data: { agent_id: "agent-1", child_session_id: "child-1", task: "check" } } });
    const read = runtime.agentPage("agent-1", 100, 100);
    expect(bridge.last()).toMatchObject({ method: "inspect_subagent", params: { session_id: "child-1", after_id: 100, limit: 100, remote: true } });
    bridge.last().resolve(page([row(101)]));
    await read;
    runtime.inspectAgent("agent-1");
    expect(bridge.last().params.after_id).toBe(0);
  });
});
