/**
 * 2026-12-25: a rewind keeps the turns before the cut as they were on
 * screen; the journal it answers has no tool rows, files, citations, cost or
 * end state. What a loaded journal says, and does not say, of a turn's end;
 * notes that are not turns; an approval without arguments.
 */

import { describe, expect, test } from "bun:test";

import { type Projection, createProjection, project, projectTeamEvent } from "../../src/project";
import { projectOver } from "../../src/project/rewind";
import { makeCtx, rowText, turnRows } from "../../src/render";
import { askCard } from "../../src/render/dock";
import { threadRows } from "../../src/render/lines";
import { type SessionView, type ViewState, applyOps, emptyViewState, openAsks, sessionView, turnsOf } from "../../src/view";
import { SID, T0, replay, wire } from "./helpers";

type Wire = ReturnType<typeof wire>;

/** The wire folded as a client folds it: with the view at hand. */
function live(w: Wire, projection: Projection = createProjection(), from: ViewState = emptyViewState()): { projection: Projection; state: ViewState; view: SessionView } {
  let state = from;
  const viewNow = () => sessionView(state, projection.sid ?? SID);
  for (const entry of w.entries.splice(0)) {
    const view = viewNow();
    state = applyOps(state, view ? projectOver(projection, entry, view) : project(projection, entry));
    if (entry.line.team_event !== undefined) state = applyOps(state, projectTeamEvent(projection, entry));
  }
  return { projection, state, view: viewNow() as SessionView };
}

const footers = (view: SessionView) => turnsOf(view).map((turn, i, all) => turnRows(turn, makeCtx(view, 100), all[i - 1]).map(rowText).filter((row) => row.includes("└")).join("").trim());

const user = (content: string, turn_id: string) => ({ role: "user", content, metadata: { turn_id }, timestamp: new Date(T0).toISOString() });
const said = (content: string) => ({ role: "assistant", content, timestamp: new Date(T0 + 2000).toISOString() });
const SESSION = { id: SID, name: "fixture session", model: "fixture-model", interaction_mode: "chat", venue: "local" };

/** Three turns: one with a tool, a sub-agent and a citation, one that
 * failed, and one more. */
function threeTurns(): Wire {
  const w = wire();
  w.init();
  const first = w.turn("fit it", "t1");
  w.event("tool_call", "", { name: "file_read", tool_call_id: "c1", primary_arg: "picks.csv" });
  w.event("tool_result", "", { name: "file_read", tool_call_id: "c1", result: "a\nb" });
  w.event("agent_spawn", "", { agent_id: "a1", child_session_id: "child-1", task: "check the units" });
  w.event("response_chunk", "Fitted.");
  w.ok(first, { response: "Fitted.", citations: [{ sid: "S1", title: "Paper", artifact_id: "p1", kind: "cited" }] });
  w.fail(w.turn("again", "t2"), { message: "quota exceeded" });
  const third = w.turn("and plot", "t3");
  w.event("agent_spawn", "", { agent_id: "a2", child_session_id: "child-2", task: "draw" });
  w.event("agent_result", "", { agent_id: "a2", status: "completed", result_preview: "drawn" });
  w.ok(third, { response: "Plotted." });
  return w;
}

const cutAt = (w: Wire, turnId: string, messages: unknown[]) => w.ok(w.request("session.truncate", { turn_id: turnId }), { ok: true, state: { session: SESSION, messages, config: { project_id: "example" } } });

describe("a rewind (projectOver)", () => {
  test("the turns before the cut are the same rows; only the later ones go", () => {
    const w = threeTurns();
    const before = live(w);
    const rows = turnsOf(before.view).slice(0, 2);
    cutAt(w, "t3", [user("fit it", "t1"), said("Fitted."), user("again", "t2")]);
    const after = live(w, before.projection, before.state);
    expect(turnsOf(after.view)).toEqual(rows);
    expect(after.view.stale).toBe(false);
    expect(after.view.dropped).toBe(0);
    expect(footers(after.view)[0]).toContain("1 tool");
    expect(footers(after.view)[1]).toStartWith("└ ✗");
    // The file of the kept answer stays; the sub-agent of the cut turn goes, the running one stays.
    expect(after.view.artifacts.order).toEqual(before.view.artifacts.order);
    expect(after.view.tasks.order).toEqual(["a1"]);
  });

  test("the session goes on: a late result finds its block, a new turn a free id, and seq has no gap", () => {
    const w = threeTurns();
    const before = live(w);
    cutAt(w, "t2", [user("fit it", "t1"), said("Fitted.")]);
    const cut = live(w, before.projection, before.state);
    expect(turnsOf(cut.view).map((turn) => turn.id)).toEqual(["t1"]);
    w.event("agent_result", "", { agent_id: "a1", status: "completed", result_preview: "all SI" });
    const reply = w.request("send_message", { text: "next" });
    w.event("response_chunk", "Yes.");
    w.ok(reply, { response: "Yes." });
    const after = live(w, cut.projection, cut.state);
    expect(after.view.stale).toBe(false);
    expect(after.view.dropped).toBe(0);
    const [first, second] = turnsOf(after.view);
    expect(first?.blocks.find((block) => block.kind === "task")).toMatchObject({ state: "ok", body: "all SI" });
    expect(second?.user).toBe("next");
    expect(second?.id).not.toBe(first?.id);
  });

  test("a kept note is not said twice", () => {
    const w = wire();
    const sandbox = { mode: "off", notice: "the sandbox is off" };
    w.init({ sandbox });
    w.ok(w.turn("one", "t1"), { response: "1" });
    w.ok(w.turn("two", "t2"), { response: "2" });
    const before = live(w);
    w.ok(w.request("session.truncate", { turn_id: "t2" }), { state: { session: { ...SESSION, sandbox }, messages: [user("one", "t1"), said("1")] } });
    w.ok(w.turn("three", "t3"), { response: "3" });
    const after = live(w, before.projection, before.state);
    expect(turnsOf(after.view).map((turn) => turn.user || turn.blocks[0]?.summary)).toEqual(["the sandbox is off", "one", "three"]);
    expect(after.view.stale).toBe(false);
  });

  test("another line, a refused rewind and a turn the view lacks are exactly project()", () => {
    const run = (step: (w: Wire) => void) => {
      const a = threeTurns();
      step(a);
      const b = threeTurns();
      step(b);
      return [live(a).view, replay(b.entries).view];
    };
    const messages = [user("fit it", "t1"), said("Fitted.")];
    for (const step of [() => {}, (w: Wire) => w.fail(w.request("session.truncate", { turn_id: "t2" }), { message: "no" }), (w: Wire) => cutAt(w, "nowhere", messages)]) {
      const [over, plain] = run(step);
      expect(over).toEqual(plain as SessionView);
    }
  });
});

describe("a loaded journal says only what it records", () => {
  const load = (messages: unknown[]) => {
    const w = wire();
    w.ok(w.request("load_session", { session_id: SID }), { session: SESSION, messages });
    return replay(w.entries).view;
  };

  test("a prompt with no reply has no tick; an answered one has; a stopped one says so", () => {
    const view = load([user("a", "t1"), user("b", "t2"), said("B."), user("c", "t3"), said("half\n\n(Generation stopped.)")]);
    expect(turnsOf(view).map((turn) => turn.status)).toEqual(["done", "done", "stopped"]);
    expect(footers(view)).toEqual(["└ no reply", "└ ✓ 2.0s", "└ ■ stopped · 2.0s"]);
  });
});

describe("notes are not turns", () => {
  test("a team's note has no footer, and the welcome with its recent sessions stays", () => {
    const w = wire();
    w.init();
    w.out({ team_event: { kind: "team_started", session_id: "tm1", session_name: "fx-review", roles: ["pi"] } });
    const noted = live(w);
    const { view } = noted;
    const rows = threadRows(makeCtx(view, 80, { recent: [{ title: "older one", detail: "3 turns", state: "done" }] })).map(rowText);
    expect(rows.join("\n")).toContain("Recent in example");
    expect(rows.join("\n")).toContain("team fx-review started");
    expect(rows.join("\n")).not.toContain("└");
    // The first message ends the welcome; the note keeps its place.
    w.ok(w.turn("hi", "t1"), { response: "Hello." });
    const talked = live(w, noted.projection, noted.state);
    const thread = threadRows(makeCtx(talked.view, 80)).map(rowText).join("\n");
    expect(thread).not.toContain("Type to chat");
    expect(thread).toContain("team fx-review started");
    expect(footers(talked.view)).toEqual(["", expect.stringContaining("└ ✓")]);
  });
});

describe("an approval without arguments", () => {
  const long = `run the converge step on the staging host with ${"--set key=value ".repeat(12)}and then restart it`;
  const words = (rows: string[]) => rows.join(" ").replace(/[│↪┌┐└┘─]/gu, " ").replace(/\s+/gu, " ");

  test("its whole description is the preview, on this console and on a remote venue", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.out({ approval_request: { id: 7, tool: "deploy", description: long, options: ["once", "reject"] } });
    const [ask] = openAsks(replay(w.entries).view);
    expect(ask?.preview).toBe(long);
    const remote = wire();
    remote.init({ venue: "fx-hpc" });
    remote.ok(remote.request("session.venue_approvals"), { approvals: [{ approval_id: "9", action: { tool: "bash", description: long } }] });
    expect(openAsks(replay(remote.entries).view)[0]?.preview).toBe(long);
    const { view } = replay(w.entries);
    expect(words(askCard(ask!, makeCtx(view, 80)).map(rowText))).toContain("and then restart it");
  });

  test("a description the title holds is not said twice; a long question is whole in the body", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.out({ approval_request: { id: 7, tool: "deploy", description: "deploy fx", options: ["once", "reject"] } });
    const { view } = replay(w.entries);
    const rows = askCard(openAsks(view)[0]!, makeCtx(view, 80)).map(rowText);
    expect(rows.filter((row) => row.includes("deploy fx"))).toHaveLength(1);
    const question = { ...openAsks(view)[0]!, kind: "question" as const, prompt: long, preview: undefined };
    expect(words(askCard(question, makeCtx(view, 80)).map(rowText))).toContain("and then restart it");
  });
});
