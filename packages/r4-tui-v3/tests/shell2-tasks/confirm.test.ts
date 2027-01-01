/**
 * What asks first (`src/shell2/menu/confirm.ts`, 2026-12-25): one table for
 * Tasks, the viewers and Sessions, so a verb that cannot be taken back does
 * not act on one key in one place and ask in another.
 */

import { describe, expect, test } from "bun:test";
import { GATE_ACTIVITY } from "../../../r4-console-core/src/tasks/index";
import { verbCommand } from "../../src/shell2/menu/actions";
import { QUESTIONS, commandQuestion, confirmMenu, isQuestion } from "../../src/shell2/menu/confirm";
import type { ViewerState } from "../../src/shell2/viewers/types";
import { viewerVerbs } from "../../src/shell2/viewers/verbs";

const task = (kind: string, over: Record<string, unknown> = {}) => ({ id: `${kind}:x`, sessionId: "s1", kind, state: "running", title: "t", ...over }) as never;

describe("verbs that ask first", () => {
  test("every question fits one menu row and offers the way out", () => {
    for (const question of Object.values(QUESTIONS)) {
      expect(question.length).toBeLessThanOrEqual(36);
      const menu = confirmMenu(question, { id: "stop", label: "stop" });
      expect(menu.items.map((item) => [item.id, item.key])).toEqual([["keep", "n"], ["confirm:stop", "s"]]);
      // Enter alone is the harmless answer, as on the pages (2026-12-25).
      expect(menu.items[menu.selected]?.id).toBe("keep");
      expect(isQuestion(menu.items)).toBe(true);
    }
  });

  test("Tasks: a stop, a reject and a tailor ask; pause, resume and approve do not", () => {
    for (const kind of ["teamup", "workflow", "loop", "job"]) expect(commandQuestion(verbCommand(task(kind), "stop"))).toMatch(/^stop this .*\?/u);
    expect(commandQuestion(verbCommand(task("teamup"), "tailor"))).toBe("rewrite the prompts of every role?");
    const gate = task("step", { id: "step:run-x:publish", parentId: "workflow:run-x", state: "waiting", activity: GATE_ACTIVITY, external: { runId: "run-x" } });
    expect(commandQuestion(verbCommand(gate, "reject"))).toContain("reject the gate?");
    expect(commandQuestion(verbCommand(gate, "approve"))).toBeUndefined();
    for (const verb of ["pause", "resume"] as const) expect(commandQuestion(verbCommand(task("teamup"), verb))).toBeUndefined();
  });

  test("the team-up's viewer asks the same questions", () => {
    const state = {
      target: { kind: "team", sid: "s1", title: "x", teamId: "x" },
      load: { phase: "ready", content: { kind: "team", team: { status: "running", roles: [] } } },
    } as unknown as ViewerState;
    const asks = Object.fromEntries(viewerVerbs(state, { zoomable: true }).map((verb) => [verb.id, verb.confirm]));
    expect(asks).toMatchObject({ stop: QUESTIONS["teamup.cancel"], tailor: QUESTIONS["teamup.tailor"] });
    expect(asks.pause).toBeUndefined();
  });
});
