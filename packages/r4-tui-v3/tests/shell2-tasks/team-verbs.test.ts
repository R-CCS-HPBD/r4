/**
 * A team-up's, a loop's and a plan run's verbs from the Tasks list
 * (2026-12-24, next-shell parity wave, lane teams; audit TEAM-8, TEAM-10,
 * D16): `tasks/team-verbs.ts`. Before, the list toasted the fixed word of
 * the verb once the RPC answered, whatever the answer was.
 */

import { describe, expect, test } from "bun:test";
import type { Task } from "../../../r4-console-core/src/view/index";
import { verbCommand } from "../../src/shell2/menu/actions";
import type { VerbCommand } from "../../src/shell2/menu/types";
import { isTeamVerb, runTeamVerb } from "../../src/shell2/tasks/team-verbs";

function task(fields: Partial<Task> & Pick<Task, "id" | "kind">): Task {
  return { sessionId: "s1", title: "t", state: "running", steerable: false, ...fields };
}

const TEAM = task({ id: "teamup:fxteam-1", kind: "teamup" });
const ROLE = task({ id: "role:fxteam-1:pm", kind: "role", parentId: "teamup:fxteam-1", title: "pm" });

function rig(answer: unknown) {
  const toasts: string[] = [];
  const opened: string[] = [];
  const asked: Array<[string, unknown]> = [];
  let refreshed = 0;
  const port = {
    request: (method: string, params: Readonly<Record<string, string>>): Promise<unknown> => {
      asked.push([method, params]);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    toast: (text: string) => void toasts.push(text),
    openSession: (id: string) => void opened.push(id),
    refresh: () => void (refreshed += 1),
  };
  return { port, toasts, opened, asked, refreshed: () => refreshed };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("the commands of tailor and talk", () => {
  test("tailor asks the team's root role to rewrite the prompts", () => {
    expect(verbCommand(TEAM, "tailor")).toEqual({ kind: "rpc", method: "teamup.tailor", params: { session_id: "fxteam-1" }, done: "tailoring the role prompts to this project" });
    expect(verbCommand({ ...TEAM, state: "done" }, "tailor").kind).toBe("refused");
  });

  test("talk opens the role's own session: the team's id and the role from the Task id", () => {
    expect(verbCommand(ROLE, "talk")).toEqual({ kind: "rpc", method: "teamup.spawn_agent_session", params: { session_id: "fxteam-1", role: "pm" }, done: "opening pm" });
    expect(verbCommand(task({ id: "role:pm", kind: "role" }), "talk").kind).toBe("refused");
    expect(verbCommand(TEAM, "talk").kind).toBe("refused");
  });
});

describe("runTeamVerb", () => {
  test("says what was asked at once, then what the server answered, and reads the Tasks again", async () => {
    const io = rig({ ok: true, started: false, status: "completed" });
    expect(runTeamVerb(verbCommand(TEAM, "run"), io.port)).toBe(true);
    expect(io.toasts).toEqual(["running the next iteration"]);
    await settle();
    expect(io.asked).toEqual([["teamup.run", { session_id: "fxteam-1" }]]);
    expect(io.toasts).toEqual(["running the next iteration", "no iteration started: the team-up is completed"]);
    expect(io.refreshed()).toBe(1);
  });

  test("a failure names the method and the first line of why", async () => {
    const io = rig(new Error("teamup.busy: an iteration is already running\nTraceback"));
    runTeamVerb(verbCommand(TEAM, "pause"), io.port);
    await settle();
    expect(io.toasts.at(-1)).toBe("teamup.pause failed: teamup.busy: an iteration is already running");
    expect(io.refreshed()).toBe(0);
  });

  test("talk switches the console to the session the reply names; without one it stays", async () => {
    const io = rig({ session_id: "fxsess-1", title: "pm of fx-team", role: "pm" });
    runTeamVerb(verbCommand(ROLE, "talk"), io.port);
    await settle();
    expect(io.opened).toEqual(["fxsess-1"]);
    expect(io.toasts.at(-1)).toBe("talking to pm: its own session (pm of fx-team)");
    const none = rig({});
    runTeamVerb(verbCommand(ROLE, "talk"), none.port);
    await settle();
    expect(none.opened).toEqual([]);
    expect(none.toasts.at(-1)).toBe("no session was opened for that role");
  });

  test("a loop's and a plan run's stop are its; a job's stop, a view and a copy are not", () => {
    const loop = verbCommand(task({ id: "loop:fxloop-1", kind: "loop" }), "stop");
    const plan = verbCommand(task({ id: "teamrun:fxplan-1", kind: "teamup", external: { runId: "fxplan-1" } }), "stop");
    expect(isTeamVerb(loop)).toBe(true);
    expect(isTeamVerb(plan)).toBe(true);
    const others: VerbCommand[] = [
      verbCommand(task({ id: "job:j1", kind: "job", external: { jobId: "j1" } }), "stop"),
      { kind: "view", view: "logs", taskId: "teamup:fxteam-1" },
      { kind: "copy", text: "x", done: "copied" },
    ];
    for (const command of others) {
      const io = rig({});
      expect(runTeamVerb(command, io.port)).toBe(false);
      expect(io.toasts).toEqual([]);
      expect(io.asked).toEqual([]);
    }
  });
});
