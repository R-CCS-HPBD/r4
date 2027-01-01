/**
 * The Ask as shell2 shows it (UX review 2026-12-30, findings rubric-02 /
 * persona-03, decision D1): the plan card opened with `▸ 1 accept — switch
 * to autopilot and run` selected, so Enter alone switched to the mode where
 * tools run without asking, and its body was the request, not the plan.
 */

import { describe, expect, it } from "bun:test";
import type { Ask } from "../../../r4-console-core/src/view/index";
import { answerCalls } from "../../src/shell2/dock/answer";
import { dockFace, syncDock } from "../../src/shell2/dock/focus";
import { cardKey } from "../../src/shell2/dock/keys";
import { EDIT_REQUEST, planDraft, planRequest } from "../../src/shell2/dock/plan-edit";
import { dockFaceRows } from "../../src/shell2/dock/render";
import { PLAN_ASK_LABEL, PLAN_AUTO_LABEL, PLAN_TEXT_MAX, planText, shapeAsk, standingGrantLabel } from "../../src/shell2/dock/shape";
import { CONFIRM_AUTOPILOT, CONFIRM_AUTOPILOT_KEYS, initialDock, isStanding } from "../../src/shell2/dock/types";
import { DockController } from "../../src/shell2/state/dock";
import { approval, ask, ctxOf, texts, viewWith } from "./helpers";

/** The plan Ask as the projection makes it (`project/session.ts`). */
function plan(preview = "fx plan"): Ask {
  return ask({
    id: "plan:s1",
    kind: "plan",
    prompt: "Plan awaiting confirmation",
    preview,
    options: [
      { id: "execute_auto", label: "accept — switch to autopilot and run" },
      { id: "execute_ask", label: "accept — switch to chat (manual approval) and run" },
      { id: "keep_planning", label: "keep planning — revise with the next message" },
    ],
  });
}

const withPlan = viewWith({ asks: [plan()], blocks: 2 });
const bare = viewWith({ asks: [plan()] });

describe("shapeAsk: a plan", () => {
  it("lists the narrowest answer first and autopilot last, in its own words", () => {
    const shaped = shapeAsk(plan(), bare, { edit: true });
    expect(shaped.options.map((option) => option.id)).toEqual(["execute_ask", "keep_planning", EDIT_REQUEST, "execute_auto"]);
    expect(shaped.options[0]?.label).toBe(PLAN_ASK_LABEL);
    expect(shaped.options[3]?.label).toBe(PLAN_AUTO_LABEL);
    expect(PLAN_AUTO_LABEL).toContain("tools run without asking");
    // No composer: no `edit the request`.
    expect(shapeAsk(plan(), bare).options.map((option) => option.id)).toEqual(["execute_ask", "keep_planning", "execute_auto"]);
  });

  it("the card opens on `ask before each tool`: Enter alone never sends autopilot", () => {
    const shaped = shapeAsk(plan(), bare, { edit: true });
    const state = syncDock(initialDock(), [shaped], { typing: false });
    expect(dockFace(state, [shaped]).selected).toBe(0);
    const result = cardKey(state, shaped, "enter");
    expect(result.effect).toEqual({ kind: "answer", askId: "plan:s1", optionId: "execute_ask" });
    expect(answerCalls(shaped, result.effect as never)).toEqual([{ call: "plan", sessionId: "s1", action: "execute_ask" }]);
  });

  it("autopilot needs its own question: digit 4 (or ↓↓↓ Enter), then Enter", () => {
    const shaped = shapeAsk(plan(), bare, { edit: true });
    const state = syncDock(initialDock(), [shaped], { typing: false });
    expect(isStanding(shaped, "execute_auto")).toBe(true);
    const asked = cardKey(state, shaped, "4");
    expect(asked.effect).toBeUndefined();
    expect(asked.state).toMatchObject({ stage: "confirm", pending: "execute_auto" });
    const rows = texts(dockFaceRows(dockFace(asked.state, [shaped]), ctxOf(bare), 10)).join("\n");
    expect(rows).toContain(CONFIRM_AUTOPILOT);
    expect(rows).toContain(CONFIRM_AUTOPILOT_KEYS);
    expect(cardKey(asked.state, shaped, "enter").effect).toEqual({ kind: "answer", askId: "plan:s1", optionId: "execute_auto" });
  });

  it("the body is the plan's text; the request is the line under it", () => {
    expect(planText(withPlan)).toBe("line 1\n\nline 2");
    const shaped = shapeAsk(plan("fit   the\nresiduals"), withPlan, { edit: true });
    expect(shaped.preview).toBe("line 1\n\nline 2");
    expect(shaped.reason).toBe("request: fit the residuals");
    const rows = texts(dockFaceRows(dockFace(syncDock(initialDock(), [shaped], { typing: false }), [shaped]), ctxOf(withPlan), 14)).join("\n");
    expect(rows).toContain("line 1");
    expect(rows).toContain("request: fit the residuals");
    expect(rows).toContain(`▸ 1 ${PLAN_ASK_LABEL}`);
    expect(rows).toContain(`4 ${PLAN_AUTO_LABEL}`);
  });

  it("`edit the request` still gets the request, not the plan's text", () => {
    const shaped = shapeAsk(plan("fit the residuals"), withPlan, { edit: true });
    expect(planRequest(shaped)).toBe("fit the residuals");
    expect(planDraft(shaped, "")).toBe("fit the residuals");
  });

  it("no plan text in the view (a session resumed at the gate): the request stays the body", () => {
    const shaped = shapeAsk(plan("fit the residuals"), bare, { edit: true });
    expect(shaped.preview).toBe("fit the residuals");
    expect(shaped.reason).toBeUndefined();
  });

  it("a long plan is cut; the card pages the rest", () => {
    const long = viewWith({ asks: [plan()], blocks: 2_000 });
    expect([...planText(long)].length).toBe(PLAN_TEXT_MAX);
    expect(planText(long).endsWith("…")).toBe(true);
  });

  it("leaves other Asks and its argument alone", () => {
    const other = ask({ id: "question:1", kind: "question", prompt: "Which station?", options: [{ id: "a", label: "always" }] });
    expect(shapeAsk(other, bare, { edit: true })).toBe(other);
    const raw = plan();
    shapeAsk(raw, withPlan, { edit: true });
    expect(raw).toEqual(plan());
  });
});

// UX review 2026-12-30, rubric-25 (decision D9): `Yes, always for shell_exec
// this session` named the tool by its identifier.
describe("shapeAsk: an approval", () => {
  const labels = (shaped: Ask): string[] => shaped.options.map((option) => option.label);
  const withTool = (tool: string): Ask => approval({ options: [{ id: "once", label: "Yes, once" }, { id: "always", label: `Yes, always for ${tool} this session` }, { id: "reject", label: "No" }] });

  it("the standing grant says what the tool does; the other answers and the ids stay", () => {
    const raw = approval();
    const shaped = shapeAsk(raw, bare);
    expect(labels(shaped)).toEqual(["Yes, once", "Yes, and do not ask again for shell commands this session", "No"]);
    expect(shaped.options.map((option) => option.id)).toEqual(["once", "always", "reject"]);
    expect(isStanding(shaped, "always")).toBe(true);
    expect(labels(raw)[1]).toBe("Yes, always for shell_exec this session");
    expect(standingGrantLabel("python_exec")).toBe("Yes, and do not ask again for Python code this session");
  });

  it("a tool with no words here keeps its name; a label that is not the projection's is left alone", () => {
    expect(labels(shapeAsk(withTool("fx_probe"), bare))[1]).toBe("Yes, and do not ask again for fx_probe this session");
    expect(labels(shapeAsk(withTool("toString"), bare))[1]).toBe("Yes, and do not ask again for toString this session");
    const remote = approval({ options: [{ id: "always", label: "Yes, always for this tool in this session" }] });
    expect(shapeAsk(remote, bare)).toBe(remote);
  });

  it("the card and its confirm stage draw the new words", () => {
    const shaped = shapeAsk(approval(), bare);
    const state = syncDock(initialDock(), [shaped], { typing: false });
    const rows = texts(dockFaceRows(dockFace(state, [shaped]), ctxOf(bare), 10)).join("\n");
    expect(rows).toContain("2 Yes, and do not ask again for shell commands this session");
    expect(rows).not.toContain("shell_exec");
    // At 80 columns the question of the confirm stage is one row, whole.
    const asked = cardKey(state, shaped, "2");
    const confirm = texts(dockFaceRows(dockFace(asked.state, [shaped]), ctxOf(bare), 10)).join("\n");
    expect(confirm).toContain("Yes, and do not ask again for shell commands this session? enter confirms");
  });
});

describe("DockController on a plan", () => {
  function mount() {
    const log: string[] = [];
    const dock = new DockController({
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      confirmPlan: (action) => void log.push(`plan:${action}`),
      submit: (text) => void log.push(`submit:${text}`),
      toast: (text) => void log.push(`toast:${text}`),
      setDraft: (text) => void log.push(`draft:${text}`),
      draft: () => "",
    });
    dock.sync(withPlan, { typing: false });
    return { dock, log };
  }

  // Finding persona-02, the verifier's exact sequence.
  it("Esc, `fx pla`, `n`, ` second try`, Enter never accepts the plan", () => {
    const { dock, log } = mount();
    const keys = ["escape", ..."fx", "space", ..."pla", "n", "space", ..."second", "space", ..."try", "enter"];
    for (const chord of keys) dock.key(withPlan, chord);
    const plans = log.filter((line) => line.startsWith("plan:"));
    // Enter did what the stage said: it confirmed the revise.
    expect(plans).toEqual(["plan:keep_planning"]);
    expect(log.filter((line) => line.startsWith("toast:")).length).toBe(keys.length - 2);
  });

  it("Enter alone on the card runs it with manual approval", () => {
    const { dock, log } = mount();
    dock.key(withPlan, "enter");
    expect(log).toEqual(["plan:execute_ask"]);
  });
});
