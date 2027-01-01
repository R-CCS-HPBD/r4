/** `team_event` in the Thread (2026-12-24, next-shell parity wave; audit
 * TEAM-2, TEAM-3, TEAM-4, PRUN-2). Every case failed before: nothing read
 * the channel, so no op came out. `projectTeamEvent` stands beside
 * `project()`, which still drops the channel (the native emitter has no
 * port; `lines.ts`). */

import { describe, expect, test } from "bun:test";
import { PLAN_RING_MAX, type Projection, TEAM_RING_MAX, TEAM_START_HINT, createProjection, planRing, project, projectTeamEvent, teamRing } from "../../src/project";
import { type SessionView, applyOps, emptyViewState, sessionView, turnsOf } from "../../src/view";
import { SID, recording, wire } from "./helpers";

type Line = Record<string, unknown>;

const TEAM = { session_id: "fxteam-1", session_name: "fx-team", iteration: 1, max_iterations: 3 };
const RUN = { run_id: "fxplan-1", plan: "fx-plan" };

/** What a client does with every wire entry: `project()`, then the notes. */
function fold(entries: ReturnType<typeof wire>["entries"]): { view: SessionView; projection: Projection } {
  const projection = createProjection();
  const ops = entries.flatMap((entry) => [...project(projection, entry), ...projectTeamEvent(projection, entry)]);
  return { view: sessionView(applyOps(emptyViewState(), ops), SID) as SessionView, projection };
}

/** The Thread after `lines`: `kind:summary` per block, and the bodies. */
function thread(lines: readonly Line[]): { rows: string[]; bodies: string[]; projection: Projection } {
  const w = wire();
  w.init();
  for (const line of lines) w.out({ team_event: line });
  const { view, projection } = fold(w.entries);
  const blocks = turnsOf(view).flatMap((turn) => turn.blocks);
  return { rows: blocks.map((block) => `${block.kind}:${block.summary}`), bodies: blocks.map((block) => block.body ?? ""), projection };
}

describe("the entry point beside project()", () => {
  test("project() still gives no op for the channel; the notes are this function's", () => {
    const projection = createProjection();
    const w = wire();
    w.init();
    for (const entry of w.entries) project(projection, entry);
    const entry = { at: 5, dir: "out" as const, line: { team_event: { kind: "team_start_error", error_text: "x" } } };
    expect(project(projection, entry)).toEqual([]);
    expect(projectTeamEvent(projection, entry).map((op) => op.op)).toEqual(["turn.open", "block.add", "turn.close"]);
  });

  test("no ops for another line, a line the console sent, or before the session is known", () => {
    const line = { team_event: { kind: "team_start_error", error_text: "x" } };
    expect(projectTeamEvent(createProjection(), { at: 1, dir: "out", line })).toEqual([]);
    const projection = fold(wire().entries).projection;
    expect(projectTeamEvent(projection, { at: 1, dir: "out", line: { event: { type: "thinking" } } })).toEqual([]);
    expect(projectTeamEvent(projection, { at: 1, dir: "in", line })).toEqual([]);
    expect(projectTeamEvent(projection, { at: 1, dir: "out", line: { team_event: [] } })).toEqual([]);
  });

  test("the recorded team-up of fx-work ends in one note with what the roles concluded", () => {
    const { view } = fold(recording("fx-work"));
    const blocks = turnsOf(view).flatMap((turn) => turn.blocks);
    expect(blocks.map((block) => [block.kind, block.summary])).toEqual([["notice", "team fx-residual-team: iteration 1 done, 1 role failed"]]);
    expect(blocks[0]?.body).toContain("cd failed: lint timed out after 60s");
    expect(blocks[0]?.body).toContain("pm: Plan: fit per station, then review the residuals.");
  });
});

describe("a team-up in the Thread", () => {
  test("a start that failed is an error row that says what to do (TEAM-3)", () => {
    const { rows, bodies } = thread([{ kind: "team_start_error", goal: "fit the residuals", error_text: "no model is serving" }]);
    expect(rows).toEqual(["error:the team did not start: no model is serving"]);
    expect(bodies[0]).toBe(`goal: fit the residuals\n${TEAM_START_HINT}`);
  });

  test("a start is one note with the crew and the roles (TEAM-3)", () => {
    const { rows } = thread([{ ...TEAM, kind: "team_started", crew: "hpc", roles: ["pm", "se"], tailor: {} }]);
    expect(rows).toEqual(["notice:team fx-team started · crew hpc · roles pm, se · follow it in Tasks"]);
  });

  test("a tailor that failed is said, with its reason", () => {
    const { rows } = thread([{ ...TEAM, kind: "team_started", crew: "hpc", roles: ["pm"], tailor: { degraded: "endpoint timed out" } }]);
    expect(rows[1]).toBe("notice:the roles keep their default prompts: tailoring them to the project failed (endpoint timed out)");
  });

  test("the end of a run is one note per team, changed in place (TEAM-4)", () => {
    const first = { ...TEAM, kind: "run_finished", status: "running", continued: true };
    const second = { ...TEAM, iteration: 2, kind: "run_finished", status: "completed", continued: false };
    expect(thread([first]).rows).toEqual(["notice:team fx-team: iteration 1 done, continues"]);
    expect(thread([first, second]).rows).toEqual(["notice:team fx-team: iteration 2 done (completed)"]);
  });

  test("the note holds the roles' errors and what each role concluded (TEAM-4)", () => {
    const said = { ...TEAM, kind: "agent_message", role: "pm", preview: "Plan:\nfit per station." };
    const older = { ...TEAM, iteration: 0, kind: "agent_message", role: "se", preview: "an answer of the run before" };
    const end = { ...TEAM, kind: "run_finished", status: "running", continued: true, errors: [{ role: "cd", error: "lint timed out" }] };
    const { rows, bodies } = thread([older, said, end]);
    expect(rows).toEqual(["notice:team fx-team: iteration 1 done, 1 role failed"]);
    expect(bodies[0]).toBe("cd failed: lint timed out\npm: Plan: fit per station.");
  });

  test("a run that threw is an error row", () => {
    const { rows } = thread([{ ...TEAM, kind: "run_finished", status: "failed", continued: false, error_text: "the gateway refused the model" }]);
    expect(rows).toEqual(["error:team fx-team: iteration 1 failed: the gateway refused the model"]);
  });

  test("a role's status and work are not Thread rows; the ring keeps them", () => {
    const lines = [
      { ...TEAM, kind: "agent_status", role: "pm", status: "thinking" },
      { ...TEAM, kind: "agent_activity", role: "pm", activity_kind: "tool_call", name: "file_read", preview: "{}" },
    ];
    const { rows, projection } = thread(lines);
    expect(rows).toEqual([]);
    expect(teamRing(projection, "fxteam-1").map((line) => line.kind)).toEqual(["agent_status", "agent_activity"]);
    expect(teamRing(projection, "another")).toEqual([]);
  });

  test("the ring holds the newest lines only", () => {
    const lines = Array.from({ length: TEAM_RING_MAX + 5 }, (_, n) => ({ ...TEAM, kind: "agent_status", role: "pm", status: `s${n}` }));
    const ring = teamRing(thread(lines).projection, "fxteam-1");
    expect(ring.length).toBe(TEAM_RING_MAX);
    expect(ring.at(-1)?.status).toBe(`s${TEAM_RING_MAX + 4}`);
  });
});

describe("a plan run in the Thread (PRUN-2)", () => {
  const ok = { ...RUN, kind: "agent_result", agent: "fit#1", tokens: 1200, preview: "the fit converged" };
  const failed = { ...RUN, kind: "agent_failed", agent: "review#1", reason: "no answer in 3 rounds", tokens: 300 };

  test("the start is a note", () => {
    expect(thread([{ ...RUN, kind: "plan_started" }]).rows).toEqual(["notice:plan fx-plan started · follow it in Tasks"]);
  });

  test("each agent's result changes the run's one note", () => {
    const { rows, bodies } = thread([{ ...RUN, kind: "plan_started" }, ok, failed]);
    expect(rows).toEqual(["notice:plan fx-plan: 1 ok · 1 failed · 1.5k tok"]);
    expect(bodies[0]).toBe("fit#1 ok: the fit converged\nreview#1 failed: no answer in 3 rounds");
  });

  test("a gate that asks and the budget are their own notes", () => {
    const gate = { ...RUN, kind: "gate_requested", gate: "submit", class: "compute", prompt: "submit 4 jobs?" };
    const { rows } = thread([gate, { ...RUN, kind: "budget_warning" }]);
    expect(rows).toEqual(["notice:plan fx-plan waits for you: gate submit: submit 4 jobs?", "notice:plan fx-plan: 80% of its token budget is spent"]);
  });

  test("a spent budget and a failed run are error rows", () => {
    const spent = { ...RUN, kind: "budget_exhausted", text: "token ceiling reached at 200k" };
    const end = { ...RUN, kind: "plan_finished", status: "failed", error: "the planner returned no steps" };
    expect(thread([spent, end]).rows).toEqual(["error:plan fx-plan: token ceiling reached at 200k", "error:plan fx-plan failed: the planner returned no steps"]);
  });

  test("the end names the status and the results", () => {
    const end = { ...RUN, kind: "plan_finished", status: "success", spent_tokens: 1500 };
    expect(thread([ok, end]).rows).toEqual(["notice:plan fx-plan finished: success · 1 ok · 1.2k tok"]);
    expect(thread([end]).rows).toEqual(["notice:plan fx-plan finished: success · 1.5k tok"]);
  });

  test("a line without a kind, and a ring past its cap", () => {
    expect(thread([{ ...RUN }]).rows).toEqual([]);
    const lines = Array.from({ length: PLAN_RING_MAX + 2 }, (_, n) => ({ ...RUN, kind: "agent_round", agent: "a", round: n }));
    expect(planRing(thread(lines).projection, "fxplan-1").length).toBe(PLAN_RING_MAX);
  });
});
