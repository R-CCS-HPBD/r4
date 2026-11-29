import { fromThreadMessageLike, type ThreadMessageLike } from "@assistant-ui/react";
import { describe, expect, it } from "vitest";

import type { SessionView, Turn } from "../../../r4-console-core/src/view";
import { createR4ExternalStoreOptions, sessionToThreadMessages, taskToThreadMessages, turnToThreadMessages } from "../../src/chat/projection";

function block(overrides: Partial<Turn["blocks"][number]>): Turn["blocks"][number] {
  return {
    id: "t1:b1",
    turnId: "t1",
    kind: "notice",
    state: "ok",
    startedAt: 1_700_000_000_000,
    summary: "notice",
    ...overrides,
  };
}

function turn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: "t1",
    sessionId: "sid-a",
    seq: 2,
    user: "compare residuals",
    blocks: [block({ id: "t1:b1", kind: "text", body: "The fit is within tolerance." })],
    status: "done",
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_000_500,
    ...overrides,
  };
}

function session(view: Partial<SessionView> & { session: SessionView["session"] }): SessionView {
  return {
    lastSeq: 2,
    stale: false,
    dropped: 0,
    turns: { byId: {}, order: [] },
    blockTurn: {},
    tasks: { byId: {}, order: [] },
    asks: { byId: {}, order: [] },
    artifacts: { byId: {}, order: [] },
    ...view,
  };
}

function runtimeMessage(message: ThreadMessageLike) {
  return fromThreadMessageLike(message, "test-fallback", { type: "complete", reason: "stop" });
}

describe("R4 → assistant-ui projection", () => {
  it("keeps R4 identity and maps text without creating a second message authority", () => {
    const messages = turnToThreadMessages(turn());

    expect(messages.map((message) => message.id)).toEqual(["sid-a:t1:user", "sid-a:t1:assistant"]);
    expect(messages[0]).toMatchObject({ role: "user", content: "compare residuals" });
    expect(messages[1]?.metadata?.custom).toMatchObject({ r4SessionId: "sid-a", r4TurnId: "t1" });
    expect(messages[1]?.content).toEqual([{ type: "text", id: "t1:b1", text: "The fit is within tolerance." }]);
  });

  it("maps reasoning and tool results with their original block ids and error states", () => {
    const messages = turnToThreadMessages(turn({
      blocks: [
        block({ id: "t1:think", kind: "thinking", body: "Check the units first." }),
        block({
          id: "t1:tool",
          kind: "tool",
          state: "failed",
          summary: "timeout after 120s",
          body: "execution timed out",
          tool: { name: "python_exec", primaryArg: "fit.py", resultSize: "0 lines" },
        }),
      ],
    }));
    const parts = messages[1]?.content;

    expect(parts).toEqual([
      { type: "reasoning", id: "t1:think", text: "Check the units first." },
      {
        type: "tool-call",
        toolCallId: "t1:tool",
        toolName: "python_exec",
        argsText: "fit.py",
        result: "execution timed out",
        isError: true,
      },
    ]);
  });

  it("keeps R4-only nouns as typed data parts, including unknown future kinds", () => {
    const rows = [
      block({ id: "t1:context", kind: "context", summary: "3 passages" }),
      block({ id: "t1:task", kind: "task", summary: "reviewer working", ref: { taskId: "review-1" } }),
      block({ id: "t1:ask", kind: "ask", summary: "Which model?", ref: { askId: "ask-1" } }),
      block({ id: "t1:artifact", kind: "artifact", summary: "residuals.png", ref: { artifactId: "art-1" } }),
      block({ id: "t1:new", kind: "quantum_result", summary: "future block" }),
    ];
    const parts = turnToThreadMessages(turn({ blocks: rows }))[1]?.content;
    if (!Array.isArray(parts)) throw new Error("assistant content must be structured");

    expect(parts.map((part) => part.type)).toEqual(rows.map(() => "data-r4-block"));
    expect(parts.map((part) => part.id)).toEqual(rows.map((row) => row.id));
    expect(parts.at(-1)).toMatchObject({ data: { kind: "quantum_result", summary: "future block" } });
  });

  it("maps run status honestly and omits an empty system-started user row", () => {
    const running = turnToThreadMessages(turn({ user: "", status: "running" }));
    expect(running).toHaveLength(1);
    expect(running[0]?.status).toEqual({ type: "running" });
    expect(turnToThreadMessages(turn({ status: "stopped" }))[1]?.status).toEqual({ type: "incomplete", reason: "cancelled" });
    expect(turnToThreadMessages(turn({ status: "failed" }))[1]?.status).toEqual({ type: "incomplete", reason: "error" });
  });

  it("keeps empty turns empty and future blocks lossless through assistant-ui conversion", () => {
    const empty = turnToThreadMessages(turn({ user: "", blocks: [] }))[0]!;
    expect(runtimeMessage(empty)).toMatchObject({ id: "sid-a:t1:assistant", role: "assistant", content: [] });

    const blank = turnToThreadMessages(turn({ blocks: [block({ kind: "text", body: "  ", summary: "" })] }))[1]!;
    expect(runtimeMessage(blank)).toMatchObject({ content: [] });

    const future = block({ id: "t1:future", kind: "quantum_result", summary: "future block" });
    const projected = turnToThreadMessages(turn({ blocks: [future] }))[1]!;
    expect(runtimeMessage(projected)).toMatchObject({
      content: [{ type: "data", name: "r4-block", id: "t1:future", data: future }],
    });
  });

  it("orders by R4 sequence and keeps identical turn ids in different sessions isolated", () => {
    const late = turn({ id: "t2", seq: 8 });
    const early = turn({ id: "t1", seq: 3 });
    const viewA = session({
      session: { id: "sid-a", project: "p1", title: "A", venue: "local", model: "chat", mode: "chat", state: "working", ctxPct: 1, detail: "full" },
      turns: { byId: { t1: early, t2: late }, order: ["t2", "t1"] },
    });
    const viewB = session({
      session: { ...viewA.session, id: "sid-b", title: "B" },
      turns: { byId: { t1: turn({ sessionId: "sid-b" }) }, order: ["t1"] },
    });
    const child = turn({ id: "child", sessionId: "sid-a", taskId: "review-1", seq: 9 });
    viewA.turns = { byId: { ...viewA.turns.byId, child }, order: [...viewA.turns.order, "child"] };

    const a = sessionToThreadMessages(viewA);
    const b = sessionToThreadMessages(viewB);
    const task = taskToThreadMessages(viewA, "review-1");
    expect(a.map((message) => message.id)).toEqual(["sid-a:t1:user", "sid-a:t1:assistant", "sid-a:t2:user", "sid-a:t2:assistant"]);
    expect(task.map((message) => message.id)).toEqual(["sid-a:child:user", "sid-a:child:assistant"]);
    expect(a[0]?.id).not.toBe(b[0]?.id);
  });

  it("projects repeated turn ids once and never sorts the caller's journal order", () => {
    const early = turn({ id: "t1", seq: 3 });
    const late = turn({ id: "t2", seq: 8 });
    const view = session({
      session: { id: "sid-a", project: "p1", title: "A", venue: "local", model: "chat", mode: "chat", state: "working", ctxPct: 1, detail: "full" },
      turns: { byId: { t1: early, t2: late }, order: ["t2", "t1", "t2", "t1"] },
    });
    const order = [...view.turns.order];

    expect(sessionToThreadMessages(view).map((message) => message.id)).toEqual([
      "sid-a:t1:user",
      "sid-a:t1:assistant",
      "sid-a:t2:user",
      "sid-a:t2:assistant",
    ]);
    expect(view.turns.order).toEqual(order);
  });

  it("excludes rows from the wrong session or task during thread exchanges", () => {
    const current = turn({ id: "current", sessionId: "sid-b", seq: 4 });
    const stale = turn({ id: "stale", sessionId: "sid-a", seq: 1 });
    const child = turn({ id: "child", sessionId: "sid-b", taskId: "review-1", seq: 2 });
    const sibling = turn({ id: "sibling", sessionId: "sid-b", taskId: "review-2", seq: 3 });
    const view = session({
      session: { id: "sid-b", project: "p1", title: "B", venue: "local", model: "chat", mode: "chat", state: "working", ctxPct: 1, detail: "full" },
      turns: { byId: { current, stale, child, sibling }, order: ["current", "stale", "child", "sibling"] },
    });

    expect(sessionToThreadMessages(view).map((message) => message.id)).toEqual(["sid-b:current:user", "sid-b:current:assistant"]);
    expect(taskToThreadMessages(view, "review-1").map((message) => message.id)).toEqual(["sid-b:child:user", "sid-b:child:assistant"]);
    expect(taskToThreadMessages(view, "review-2").map((message) => message.id)).toEqual(["sid-b:sibling:user", "sid-b:sibling:assistant"]);
  });

  it("keeps message ids stable across content updates and unique within a projection", () => {
    const running = turnToThreadMessages(turn({ status: "running", blocks: [] }));
    const done = turnToThreadMessages(turn({ status: "done" }));
    const otherSession = turnToThreadMessages(turn({ sessionId: "sid-b" }));

    expect(done.map((message) => message.id)).toEqual(running.map((message) => message.id));
    expect(otherSession.map((message) => message.id)).not.toEqual(running.map((message) => message.id));
    expect(new Set(done.map((message) => message.id)).size).toBe(done.length);
    expect(done.map((message) => message.createdAt)).toEqual(running.map((message) => message.createdAt));
  });

  it("does not mutate caller-owned turns, blocks, or table order", () => {
    const row = turn({
      id: "t1",
      seq: 5,
      attachments: ["input.csv"],
      blocks: [block({ kind: "task", ref: { taskId: "review-1" } })],
    });
    const view = session({
      session: { id: "sid-a", project: "p1", title: "A", venue: "local", model: "chat", mode: "chat", state: "working", ctxPct: 1, detail: "full" },
      turns: { byId: { t1: row }, order: ["t1", "t1"] },
    });
    const before = structuredClone(view);

    sessionToThreadMessages(view);

    expect(view).toEqual(before);
  });
});

describe("external-store capability guards", () => {
  it("offers only supplied R4 commands and disables client tool execution and invented resume", () => {
    const onNew = async () => {};
    const messages = turnToThreadMessages(turn());
    const options = createR4ExternalStoreOptions({ messages, onNew });

    expect(options.onNew).toBe(onNew);
    expect(options.convertMessage?.(messages[0]!, 0)).toBe(options.messages?.[0]);
    expect(options.unstable_enableToolInvocations).toBe(false);
    expect(options.canResume).toBe(false);
    expect(options).not.toHaveProperty("onAddToolResult");
    expect(options).not.toHaveProperty("onEdit");
    expect(options).not.toHaveProperty("onReload");
    expect(options).not.toHaveProperty("onResume");
    expect(options).not.toHaveProperty("adapters.history");
    expect(options).not.toHaveProperty("adapters.threadList.onDelete");
  });
});
