/**
 * The attention summary and the Ask lookup of Ctrl+G (plan principle 5 and
 * section 2.6): separate counts per session, the oldest open Ask of any
 * session with the path to the Task that asks.
 */

import { describe, expect, test } from "bun:test";

import { askQueue, attention, attentionLabel, headerAttention, nextAsk, oldestAsk, sessionAttention } from "../../src/tasks";
import { applyOp, emptyViewState } from "../../src/view";
import { Log, NOW, SEC, T0, fold, mouse, paperReview, viewOf } from "./helpers";

function counts(log: Log): string {
  return attentionLabel(sessionAttention(viewOf(fold(log), log.sid)));
}

function running(id: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, kind: "agent", title: id, state: "running", ...fields };
}

describe("sessionAttention", () => {
  test("two busy sessions keep separate counts; the header shows the sum", () => {
    const state = fold(paperReview(), mouse());
    expect(sessionAttention(viewOf(state, "s1"))).toEqual({ running: 2, needsYou: 1 });
    expect(sessionAttention(viewOf(state, "s2"))).toEqual({ running: 1, needsYou: 0 });
    expect(attention(state)).toEqual({ running: 3, needsYou: 1 });
    expect(headerAttention(state, "s1")).toBe("3 running · 1 needs you");
  });

  test("work in one session does not change the other's counts", () => {
    const before = sessionAttention(viewOf(fold(paperReview(), mouse()), "s2"));
    const busier = paperReview().task(running("agent:extra")).ask("a2", NOW, "agent:extra");
    expect(sessionAttention(viewOf(fold(busier, mouse()), "s2"))).toEqual(before);
    expect(sessionAttention(viewOf(fold(busier, mouse()), "s1"))).toEqual({ running: 3, needsYou: 2 });
  });

  test("running counts top-level work, not the nodes inside it", () => {
    const log = new Log("s1").task(running("root")).task(running("a", { parentId: "root" })).task(running("b", { parentId: "a" }));
    expect(counts(log)).toBe("1 running");
  });

  test("queued, waiting and sleeping work is still running; ended work is not", () => {
    const log = new Log("s1");
    ["queued", "waiting", "sleeping", "done", "failed", "stopped"].forEach((state) => log.task(running(state, { state })));
    expect(counts(log)).toBe("3 running");
  });

  test("an ended root with a live child still counts", () => {
    const log = new Log("s1").task(running("root", { state: "done" })).task(running("child", { parentId: "root" }));
    expect(counts(log)).toBe("1 running");
  });

  test("a streaming turn with no Tasks is one thing running", () => {
    expect(counts(new Log("s1").turn("t1", T0))).toBe("1 running");
    expect(counts(new Log("s1").turn("t1", T0).closeTurn("t1", T0 + SEC))).toBe("idle");
  });

  test("a turn and the work it shows as a task block are one thing", () => {
    const log = new Log("s1").turn("t1", T0).task(running("k1")).block("t1", { id: "b1", kind: "task", ref: { taskId: "k1" } }, T0);
    expect(counts(log)).toBe("1 running");
  });

  test("a turn beside older background work is two things", () => {
    const log = new Log("s1").task(running("old", { state: "sleeping" })).turn("t1", T0);
    expect(counts(log)).toBe("2 running");
  });

  test("the plan node is not work", () => {
    const log = new Log("s1").turn("t1", T0).block("t1", { id: "p", kind: "plan", summary: "1/3" }, T0);
    expect(counts(log)).toBe("1 running");
  });

  test("needs you counts every open Ask, with or without a Task", () => {
    const log = new Log("s1").task(running("k")).ask("on-task", NOW, "k").ask("on-session", NOW).ask("answered", NOW, "k").resolve("answered", NOW);
    expect(counts(log)).toBe("1 running · 2 need you");
  });
});

describe("attentionLabel", () => {
  test("the words of the summary", () => {
    expect(attentionLabel({ running: 0, needsYou: 0 })).toBe("idle");
    expect(attentionLabel({ running: 2, needsYou: 0 })).toBe("2 running");
    expect(attentionLabel({ running: 0, needsYou: 1 })).toBe("1 needs you");
    expect(attentionLabel({ running: 1, needsYou: 3 })).toBe("1 running · 3 need you");
  });

  test("a quiet header says the focused session's error", () => {
    const failed = new Log("s1").push("session.patch", T0, { patch: { state: "error" } });
    expect(headerAttention(fold(failed), "s1")).toBe("error");
    expect(headerAttention(fold(failed, mouse()), "s1")).toBe("1 running");
    expect(headerAttention(fold(new Log("s1")), "s1")).toBe("idle");
    expect(headerAttention(emptyViewState(), "s1")).toBe("idle");
  });
});

describe("oldestAsk (Ctrl+G)", () => {
  /** `s1` asks at +30 s (a role) and +10 s (the session); `s2` asks at +20 s. */
  function three(): ReturnType<typeof fold> {
    const s1 = paperReview().resolve("a1", NOW).ask("late", T0 + 30 * SEC, "job:468124").ask("first", T0 + 10 * SEC);
    const s2 = mouse().ask("middle", T0 + 20 * SEC, "workflow:video-ai");
    return fold(s1, s2);
  }

  test("the oldest open Ask of any session, with the path to the Task that asks", () => {
    const state = fold(paperReview(), mouse());
    expect(oldestAsk(state)).toMatchObject({ sid: "s1", ask: { id: "a1" }, path: ["teamup:paper-review", "role:reviewer"] });
  });

  test("age decides, not the session order", () => {
    const state = fold(mouse().ask("old", T0, "workflow:video-ai"), paperReview());
    expect(oldestAsk(state)).toMatchObject({ sid: "s2", ask: { id: "old" }, path: ["workflow:video-ai"] });
    expect(oldestAsk(fold(paperReview(), mouse().ask("old", T0, "workflow:video-ai")))?.ask.id).toBe("old");
  });

  test("the queue is every open Ask, oldest first; a session Ask has an empty path", () => {
    expect(askQueue(three()).map((entry) => `${entry.sid} ${entry.ask.id} ${entry.path.join(">")}`)).toEqual([
      "s1 first ",
      "s2 middle workflow:video-ai",
      "s1 late teamup:paper-review>role:experiment>job:468124",
    ]);
  });

  test("Ctrl+G again walks the queue and wraps", () => {
    const state = three();
    const walk = ["first", "middle", "late"].map((id) => nextAsk(state, id)?.ask.id);
    expect(walk).toEqual(["middle", "late", "first"]);
    expect(nextAsk(state, undefined)?.ask.id).toBe("first");
    expect(nextAsk(state, "answered-meanwhile")?.ask.id).toBe("first");
  });

  test("answering the oldest moves the lookup to the next", () => {
    let state = three();
    const sid = oldestAsk(state)?.sid as string;
    const seq = viewOf(state, sid).lastSeq + 1;
    state = applyOp(state, { v: 1, sid, seq, at: NOW, op: "ask.resolve", askId: "first", answer: "y" });
    expect(oldestAsk(state)?.ask.id).toBe("middle");
  });

  test("nothing open: nothing to go to", () => {
    const state = fold(mouse());
    expect(oldestAsk(state)).toBeUndefined();
    expect(nextAsk(state, "x")).toBeUndefined();
    expect(askQueue(emptyViewState())).toEqual([]);
  });

  test("a Task reached through Task.askId is on the path", () => {
    const log = new Log("s1").task(running("root")).task(running("leaf", { parentId: "root", askId: "q" })).ask("q", NOW);
    expect(oldestAsk(fold(log))?.path).toEqual(["root", "leaf"]);
  });
});

describe("askQueue: a path holds Tasks of the session only", () => {
  test("a plan gate has an empty path and names its block", () => {
    const log = new Log("s1").turn("t1", T0).block("t1", { id: "p1", kind: "plan", state: "waiting", summary: "approve?" }, T0);
    log.push("ask.open", T0, { ask: { id: "gate", kind: "plan", prompt: "Start?", options: [], allowNote: false, blockId: "p1" } });
    expect(oldestAsk(fold(log))).toMatchObject({ sid: "s1", path: [], ask: { id: "gate", blockId: "p1" } });
  });

  test("every id of every path is in the session's Task table", () => {
    const state = fold(paperReview().ask("session", NOW).ask("lost", NOW, "agent:gone"), mouse().ask("m", NOW, "workflow:video-ai"));
    for (const entry of askQueue(state)) {
      const known = Object.keys(viewOf(state, entry.sid).tasks.byId);
      expect(entry.path.every((id) => known.includes(id))).toBe(true);
    }
    expect(askQueue(state).map((entry) => entry.path.length)).toEqual([2, 0, 0, 1]);
  });
});
