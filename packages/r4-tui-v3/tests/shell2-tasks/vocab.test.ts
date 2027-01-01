/** One letter and one word for a verb, in every menu (2026-12-25, UX review
 * finding 14). */
import { describe, expect, test } from "bun:test";
import { type VerbTask, taskVerbs } from "../../../r4-console-core/src/tasks/index";
import { openMenu } from "../../src/shell2/menu/model";
import type { MenuItem, MenuVerb } from "../../src/shell2/menu/types";
import { verbLetter } from "../../src/shell2/menu/vocab";
import { viewerVerbs } from "../../src/shell2/viewers/verbs";
import type { ViewerContent, ViewerState, ViewerTarget } from "../../src/shell2/viewers/types";

const items = (verbs: readonly MenuVerb[]): readonly MenuItem[] => openMenu("x", verbs)?.items ?? [];
const viewer = (target: Record<string, unknown>, content: Record<string, unknown>): readonly MenuItem[] =>
  items(viewerVerbs({ target: { sid: "s1", title: "x", ...target } as ViewerTarget, load: { phase: "ready", content: content as unknown as ViewerContent }, scroll: 0 } as unknown as ViewerState, { zoomable: true }));
const task = (kind: string, state = "running"): readonly MenuItem[] => items(taskVerbs({ id: `${kind}:7`, kind, state, steerable: false } as unknown as VerbTask));

const TEAM = { name: "paper", status: "running", roles: [{ role: "pm", prompt: "", status: "idle" }] };
const MENUS: Readonly<Record<string, readonly MenuItem[]>> = {
  "Tasks run": task("workflow"),
  "Tasks team-up": task("teamup"),
  "Tasks job": task("job"),
  "Tasks failed job": task("job", "failed"),
  graph: viewer({ kind: "dag", executionId: "r1" }, { kind: "dag", model: { status: "running", nodes: [], workflow: "fit" } }),
  job: viewer({ kind: "job", jobId: "7" }, { kind: "job", job: { status: "running", executionId: "r1" } }),
  "failed job": viewer({ kind: "job", jobId: "7" }, { kind: "job", job: { status: "failed" } }),
  "run log": viewer({ kind: "runlog", executionId: "r1" }, { kind: "text", text: "" }),
  traces: viewer({ kind: "traces", scope: "execution", id: "r1" }, { kind: "text", text: "" }),
  "team-up": viewer({ kind: "team", teamId: "t1" }, { kind: "team", team: TEAM }),
};

/** Tasks says `dag` where a viewer says `graph`. */
const sameVerb = (id: string): string => (id === "dag" ? "graph" : id);

describe("the verb menus", () => {
  test("a verb has one letter and one word wherever it is offered", () => {
    const seen = new Map<string, { key: string; label: string; menu: string }>();
    const shared = new Set(["logs", "traces", "graph", "results", "report", "run", "tailor", "pause", "resume", "retry", "stop", "zoom", "reload"]);
    for (const [menu, list] of Object.entries(MENUS)) {
      for (const item of list.filter((one) => shared.has(sameVerb(one.id)))) {
        const id = sameVerb(item.id);
        const first = seen.get(id) ?? { key: item.key, label: item.label, menu };
        seen.set(id, first);
        expect(`${id}: ${item.key} ${item.label} (${menu})`).toBe(`${id}: ${first.key} ${first.label} (${menu})`);
      }
    }
    expect([...seen.keys()].sort()).toEqual([...shared].filter((id) => id !== "resume").sort());
  });

  // 2026-12-30 (UX review rubric-28): the row had no key beside it.
  test("no menu has a key twice; `read again` names f5, its key", () => {
    for (const list of Object.values(MENUS)) {
      const keys = list.map((item) => item.key).filter((key) => key !== "");
      expect(new Set(keys).size).toBe(keys.length);
      for (const item of list) if (item.id === "reload") expect(item.key).toBe("f5");
    }
  });

  test("the letter is the verb's, not the object's: a gate's step, a question", () => {
    expect(verbLetter("approve:train")).toBe("a");
    expect(verbLetter("confirm:stop")).toBe("s");
    expect(verbLetter("role:pm")).toBeUndefined();
    expect(items([{ id: "confirm:reject:train", label: "reject gate train" }, { id: "keep", label: "no, leave it" }]).map((item) => item.key)).toEqual(["e", "n"]);
  });
});
