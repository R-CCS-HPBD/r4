/** The plan card's `edit the request` (2026-12-25; chat G32, teams PLAN-1,
 * keys C22). Without it the card offered only the bridge's three actions. */

import { describe, expect, it } from "bun:test";
import type { Ask } from "../../../r4-console-core/src/view/index";
import { DRAFT_KEPT, EDIT_REQUEST, planDraft, planEditAnswer, withPlanEdit } from "../../src/shell2/dock";
import { DockController } from "../../src/shell2/state/dock";
import { approval, viewWith } from "./helpers";

const plan = (preview = "Refit every station"): Ask =>
  ({
    ...approval(),
    id: "plan:s1",
    kind: "plan",
    prompt: "Plan awaiting confirmation",
    preview,
    allowNote: false,
    options: ["execute_auto", "execute_ask", "keep_planning"].map((id) => ({ id, label: id })),
  }) as Ask;

function mount(ask: Ask, draft = "") {
  const log: string[] = [];
  const dock = new DockController({
    answerApproval: () => undefined,
    answerQuestion: () => undefined,
    confirmPlan: (action, sid) => void log.push(`plan:${sid}:${action}`),
    submit: (text) => void log.push(`submit:${text}`),
    toast: (text) => void log.push(`toast:${text}`),
    setDraft: (text) => void log.push(`draft:${text}`),
    draft: () => draft,
  });
  const view = viewWith({ asks: [ask] });
  dock.sync(view, { typing: false });
  dock.next(view);
  if (!dock.hasFocus()) dock.next(view);
  return { dock, view, log };
}

describe("the plan card's own option", () => {
  it("is the fourth, after the bridge's three, and only where there is a request to edit", () => {
    expect(withPlanEdit(plan()).options.map((option) => option.id)).toEqual(["execute_auto", "execute_ask", "keep_planning", EDIT_REQUEST]);
    expect(withPlanEdit(plan("  ")).options).toHaveLength(3);
    const other = approval();
    expect(withPlanEdit(other)).toBe(other);
  });

  it("answers keep_planning, then puts the request in the composer", () => {
    const { dock, view, log } = mount(plan());
    // 2026-12-30: shown third; the standing grant (autopilot) is last.
    expect(dock.key(view, "3")).toBe(true);
    expect(log).toEqual([expect.stringMatching(/^plan:.*:keep_planning$/u), "draft:Refit every station"]);
  });

  it("keeps what was typed, under the request, and says so", () => {
    const { dock, view, log } = mount(plan(), "and the noise");
    dock.key(view, "3");
    expect(log.slice(1)).toEqual(["draft:Refit every station\n\nand the noise", `toast:${DRAFT_KEPT}`]);
    expect(planDraft(plan(), " ")).toBe("Refit every station");
  });

  it("the other answers go out as before", () => {
    const { dock, view, log } = mount(plan());
    dock.key(view, "2");
    expect(log).toEqual([expect.stringMatching(/:keep_planning$/u)]);
    expect(planEditAnswer(plan(), { kind: "reject", askId: "plan:s1" })).toBeUndefined();
  });
});
