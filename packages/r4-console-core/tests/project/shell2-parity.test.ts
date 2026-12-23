/** shell2 parity (2026-12-04, lane L3): the slash-reply fold (S2), Thread
 * notes (C7 sandbox, C8 session inbox), the remote turn and its Asks
 * (C1–C3) and the rewind snapshot (C5). Each case failed before. */

import { describe, expect, test } from "bun:test";
import { REMOTE_APPROVAL, REMOTE_QUESTION, createProjection, project, projectRemoteLeft } from "../../src/project";
import { applyOps, emptyViewState, openAsks, sessionView, turnsOf, userTurns } from "../../src/view";
import { SID, replay, wire } from "./helpers";

type Wire = ReturnType<typeof wire>;

function blocksText(view: ReturnType<typeof replay>["view"]): string[] {
  return turnsOf(view).flatMap((turn) => turn.blocks.map((block) => `${block.kind}:${block.summary ?? ""}${block.body ?? ""}`));
}

describe("slash replies patch the session (S2)", () => {
  test("a reply with state.mode plan sets the mode", () => {
    const w = wire();
    w.init();
    const id = w.request("dispatch_slash_command", { command: "/mode plan" });
    w.ok(id, { handled: true, cleared: false, output: [], state: { mode: "plan" } });
    expect(replay(w.entries).view.session.mode).toBe("plan");
  });

  test("the real state shape patches mode and model", () => {
    const w = wire();
    w.init();
    const id = w.request("dispatch_slash_command", { command: "/models other-model" });
    const session = { id: SID, name: "fixture session", model: "other-model", interaction_mode: "autopilot" };
    w.ok(id, { handled: true, output: [], state: { session, config: { project_id: "beta" } } });
    const view = replay(w.entries).view;
    expect(view.session.mode).toBe("autopilot");
    expect(view.session.model).toBe("other-model");
  });

  test("another session's state is not this one's", () => {
    const w = wire();
    w.init();
    const id = w.request("dispatch_slash_command", { command: "/mode plan" });
    w.ok(id, { handled: true, output: [], state: { session: { id: "other", interaction_mode: "plan" } } });
    expect(replay(w.entries).view.session.mode).toBe("chat");
  });

  test("a failed reply changes nothing", () => {
    const w = wire();
    w.init();
    const id = w.request("dispatch_slash_command", { command: "/mode plan" });
    w.fail(id, { message: "nope" });
    expect(replay(w.entries).view.session.mode).toBe("chat");
  });
});

describe("a slash command beside a turn (review F3/F4)", () => {
  test("a slash reply mid-turn does not close the running turn", () => {
    const w = wire();
    w.init();
    w.turn("long question");
    w.event("response_chunk", "", { text: "partial" });
    const slash = w.request("dispatch_slash_command", { command: "/job cancel fx-job-1" });
    w.ok(slash, { handled: true, output: ["cancelled fx-job-1"], response: "" });
    const turn = replay(w.entries).view.turns.byId.t1;
    expect(turn?.status).toBe("running");
    expect(turn?.user).toBe("long question");
  });

  test("a mid-turn slash reply still patches the mode", () => {
    const w = wire();
    w.init();
    w.turn("long question");
    const slash = w.request("dispatch_slash_command", { command: "/mode plan" });
    w.ok(slash, { handled: true, output: [], state: { mode: "plan" } });
    const view = replay(w.entries).view;
    expect(view.session.mode).toBe("plan");
    expect(view.turns.byId.t1?.status).toBe("running");
  });

  test("an idle slash still in flight keeps the next message's user line", () => {
    const w = wire();
    w.init();
    const slash = w.request("dispatch_slash_command", { command: "/models" });
    w.request("send_message", { text: "hello" });
    w.ok(slash, { handled: true, output: ["fixture-model"] });
    w.event("turn_opened", "", { turn_id: "t2" });
    expect(replay(w.entries).view.turns.byId.t2?.user).toBe("hello");
  });

  test("an idle slash that runs a turn keeps its command as the user line", () => {
    const w = wire();
    w.init();
    const slash = w.request("dispatch_slash_command", { command: "/retry" });
    w.ok(slash, { handled: true, response: "retried answer" });
    const turns = turnsOf(replay(w.entries).view);
    expect(turns.map((turn) => [turn.user, turn.status])).toEqual([["/retry", "done"]]);
  });
});

describe("Thread notes", () => {
  test("a session_inbox line gives a note row, patched when it changes", () => {
    const w = wire();
    w.init();
    w.out({ session_inbox: { session_id: SID, unread: 1, from: ["alice"], latest: "m1" } });
    w.out({ session_inbox: { session_id: SID, unread: 2, from: ["alice", "bob"], latest: "m2" } });
    w.out({ session_inbox: { session_id: "another", unread: 5, from: ["eve"], latest: "m3" } });
    const { view } = replay(w.entries);
    const notes = blocksText(view).filter((row) => row.startsWith("notice:"));
    expect(notes).toEqual(["notice:✉ 2 unread messages from alice, bob — the agent reads them with session_inbox"]);
    expect(view.session.state).toBe("idle");
  });

  test("zero and malformed unread counts neither create nor patch the inbox note", () => {
    const ignored: unknown[] = [0, NaN, Infinity, -Infinity, 1.5, -1.5, "2", null, undefined, true, {}, []];
    const w = wire();
    w.init();
    for (const unread of ignored) {
      w.out({ session_inbox: { session_id: SID, unread, from: ["alice"], latest: "bad" } });
    }
    expect(blocksText(replay(w.entries).view)).toEqual([]);

    w.out({ session_inbox: { session_id: SID, unread: 2, from: ["alice"], latest: "good" } });
    for (const unread of ignored) {
      w.out({ session_inbox: { session_id: SID, unread, from: ["alice"], latest: "bad" } });
    }
    expect(blocksText(replay(w.entries).view)).toEqual([
      "notice:✉ 2 unread messages from alice — the agent reads them with session_inbox",
    ]);
  });

  test("a local session whose sandbox is off shows the bridge's notice", () => {
    const w = wire();
    w.init({ sandbox: { mode: "off", notice: "Sandbox off: shell runs with your permissions." } });
    expect(blocksText(replay(w.entries).view)).toEqual(["notice:Sandbox off: shell runs with your permissions."]);
  });

  test("a remote session or an on sandbox has no note", () => {
    const w = wire();
    w.init({ venue: "frontend", sandbox: { mode: "off", notice: "x" } });
    expect(blocksText(replay(w.entries).view)).toEqual([]);
    const v = wire();
    v.init({ sandbox: { mode: "on", notice: "" } });
    expect(blocksText(replay(v.entries).view)).toEqual([]);
  });
});

function remoteInit(w: Wire): void {
  w.init({ venue: "frontend" });
}

function queueRemote(w: Wire, text = "fx remote"): void {
  const id = w.request("send_message", { text });
  w.ok(id, { response: "", remote: true, queued: true, state: { total_messages: 0, messages: [] } });
}

function sync(w: Wire, result: Record<string, unknown>): void {
  w.ok(w.request("session.venue_sync"), result);
}

describe("a remote turn (C1)", () => {
  test("the queued turn shows the user line at once and stays open", () => {
    const w = wire();
    remoteInit(w);
    queueRemote(w);
    const { view } = replay(w.entries);
    const turns = turnsOf(view);
    expect(turns.at(-1)?.user).toBe("fx remote");
    expect(turns.at(-1)?.status).toBe("running");
    expect(view.session.state).toBe("working");
  });

  test("syncs stream the partial text and the adopted journal closes it", () => {
    const w = wire();
    remoteInit(w);
    queueRemote(w);
    sync(w, { runtime: { phase: "running", partial: "REMOTE-", tool_activity: ["probe(x)"] } });
    sync(w, { runtime: { phase: "running", partial: "REMOTE-TURN", tool_activity: ["probe(x)"] } });
    const messages = [
      { role: "user", content: "fx remote" },
      { role: "assistant", content: "REMOTE-TURN-DONE" },
    ];
    sync(w, { adopted: true, runtime: { phase: "idle" }, state: { total_messages: 2, messages } });
    const { view } = replay(w.entries);
    const turn = turnsOf(view).at(-1);
    expect(turn?.status).toBe("done");
    const text = turn?.blocks.filter((block) => block.kind === "text").map((block) => block.body).join("");
    expect(text).toBe("REMOTE-TURN-DONE");
    expect(blocksText(view).filter((row) => row.startsWith("notice:⚙"))).toEqual(["notice:⚙ probe(x)"]);
    expect(view.session.state).toBe("idle");
  });

  test("a failed worker fails the turn; an ended runtime too", () => {
    const w = wire();
    remoteInit(w);
    queueRemote(w);
    sync(w, { runtime: { phase: "error", detail: "worker crashed" } });
    expect(turnsOf(replay(w.entries).view).at(-1)?.status).toBe("failed");
    const v = wire();
    remoteInit(v);
    queueRemote(v);
    sync(v, { venue_state: "stopped", runtime: { phase: "running" } });
    expect(turnsOf(replay(v.entries).view).at(-1)?.status).toBe("running");
    sync(v, { venue_state: "stopped", runtime: { phase: "idle" } });
    expect(turnsOf(replay(v.entries).view).at(-1)?.status).toBe("failed");
  });

  test("a sync with no watched turn does nothing", () => {
    const w = wire();
    remoteInit(w);
    sync(w, { adopted: true, runtime: { phase: "idle" }, state: { total_messages: 2 } });
    expect(turnsOf(replay(w.entries).view)).toEqual([]);
  });

  test("leaving the watch closes the turn as stopped", () => {
    const w = wire();
    remoteInit(w);
    queueRemote(w);
    const r = replay(w.entries);
    const left = projectRemoteLeft(r.projection, Date.now());
    const view = sessionView(applyOps(r.state, left), SID);
    expect(view && turnsOf(view).at(-1)?.status).toBe("stopped");
    expect(projectRemoteLeft(r.projection, Date.now())).toEqual([]);
  });
});

describe("remote Asks (C2, C3)", () => {
  test("a pending question is an open Ask; the answer resolves it", () => {
    const w = wire();
    remoteInit(w);
    const questions = [{ question_id: "q1", session_id: SID, question: "Which dataset?", options: ["A", "B"], status: "pending" }];
    w.ok(w.request("session.venue_questions"), { questions });
    let view = replay(w.entries).view;
    const ask = openAsks(view)[0];
    expect(ask?.id).toBe(`${REMOTE_QUESTION}q1`);
    expect(ask?.options.map((one) => one.label)).toEqual(["A", "B"]);
    expect(view.session.state).toBe("needs_you");
    w.request("session.venue_answer", { question_id: "q1", answer: "A" });
    view = replay(w.entries).view;
    expect(openAsks(view)).toEqual([]);
    expect(view.session.state).toBe("idle");
  });

  test("a question no longer listed expires; another session's is not shown", () => {
    const w = wire();
    remoteInit(w);
    w.ok(w.request("session.venue_questions"), { questions: [{ question_id: "q1", question: "x?", options: [] }] });
    w.ok(w.request("session.venue_questions"), { questions: [{ question_id: "q2", session_id: "else", question: "y?" }] });
    expect(openAsks(replay(w.entries).view)).toEqual([]);
  });

  test("a pending approval is an approval Ask answered by venue_decide", () => {
    const w = wire();
    remoteInit(w);
    const approvals = [{ approval_id: "a1", status: "pending", action: { tool: "shell_exec", description: "run ls" } }];
    w.ok(w.request("session.venue_approvals"), { approvals });
    const ask = openAsks(replay(w.entries).view)[0];
    expect(ask?.id).toBe(`${REMOTE_APPROVAL}a1`);
    expect(ask?.kind).toBe("approval");
    expect(ask?.options.map((one) => one.id)).toEqual(["once", "always", "reject"]);
    w.request("session.venue_decide", { approval_id: "a1", decision: "once" });
    expect(openAsks(replay(w.entries).view)).toEqual([]);
  });

  test("a fenced approval has no always", () => {
    const w = wire();
    remoteInit(w);
    const approvals = [{ approval_id: "a2", action: { tool: "t", fenced: true, fence_reason: "taint" } }];
    w.ok(w.request("session.venue_approvals"), { approvals });
    const ask = openAsks(replay(w.entries).view)[0];
    expect(ask?.options.map((one) => one.id)).toEqual(["once", "reject"]);
    expect(ask?.reason).toBe("taint");
  });
});

describe("a rewind (C5)", () => {
  test("the truncate reply is the cut session's snapshot", () => {
    const w = wire();
    w.init();
    w.ok(w.turn("first", "t1"), { response: "one" });
    w.ok(w.turn("second", "t2"), { response: "two" });
    expect(userTurns(replay(w.entries).view).map((turn) => turn.text)).toEqual(["first", "second"]);
    const messages = [
      { role: "user", content: "first", metadata: { turn_id: "t1" } },
      { role: "assistant", content: "one" },
    ];
    const state = { session: { id: SID, name: "fixture session", model: "fixture-model" }, messages };
    w.ok(w.request("session.truncate", { turn_id: "t2" }), { ok: true, removed: 2, messages: 2, state });
    expect(userTurns(replay(w.entries).view)).toEqual([{ id: "t1", text: "first" }]);
  });

  test("one projection follows the turns as a live console does", () => {
    const projection = createProjection();
    const w = wire();
    w.init();
    const ops = w.entries.flatMap((entry) => project(projection, entry));
    expect(sessionView(applyOps(emptyViewState(), ops), SID)?.session.id).toBe(SID);
  });
});
