/**
 * Plain mode answers as the card does (UX review 2026-12-30, decision D1;
 * review of slice 1). Plain mode listed the Asks unshaped: a plan's `1`
 * was `accept — switch to autopilot and run`, the opposite of the card,
 * and `2` on an approval granted `always` at once.
 */

import { describe, expect, test } from "bun:test";
import { Log } from "../../../r4-console-core/tests/render/fixtures";
import { PLAN_ASK_LABEL, PLAN_AUTO_LABEL } from "../../src/shell2/dock/shape";
import { PlainSession, grantNoteRefusal, grantQuestion } from "../../src/shell2/plain/run";

const APPROVAL = {
  id: "approval:7",
  kind: "approval",
  prompt: "Run shell command: echo probe",
  options: [
    { id: "once", label: "Yes, once" },
    { id: "always", label: "Yes, always for shell_exec this session" },
    { id: "reject", label: "No" },
  ],
};
const PLAN = {
  id: "plan:s1",
  kind: "plan",
  prompt: "Plan awaiting confirmation",
  preview: "Refit every station",
  options: [
    { id: "execute_auto", label: "accept — switch to autopilot and run" },
    { id: "execute_ask", label: "accept — switch to chat (manual approval) and run" },
    { id: "keep_planning", label: "keep planning — revise with the next message" },
  ],
};

function plain(ask: Record<string, unknown>) {
  const log = new Log().turn(0, "t1", "fit and review").add(5, "t1/b0", "text", { body: "1. refit\n2. report" }).close(6, "t1/b0").op(10, "ask.open", { ask });
  const sent: string[] = [];
  const out: string[] = [];
  const runtime = {
    view: () => log.view(),
    busy: () => true,
    queued: () => [],
    submit: (text: string) => (sent.push(`message:${text}`), "sent" as const),
    stop: () => true,
    answerApproval: (id: string | number, decision: string) => void sent.push(`approval:${id}:${decision}`),
    answerQuestion: () => undefined,
    status: "up" as const,
  };
  const session = new PlainSession({ runtime, write: (text) => out.push(text), width: () => 80, now: () => 0 });
  session.flush();
  return { session, sent, text: () => out.join("") };
}

describe("plain mode: a standing grant is asked for once more", () => {
  const ALWAYS = grantQuestion("Yes, and do not ask again for shell commands this session", 2);

  test("`2` alone sends nothing and asks; `2` again grants", () => {
    const h = plain(APPROVAL);
    h.session.line("2");
    expect(h.sent).toEqual([]);
    expect(h.text()).toContain(ALWAYS);
    expect(ALWAYS).toContain("type 2 again to confirm");
    h.session.line("2");
    expect(h.sent).toEqual(["approval:7:always"]);
  });

  test("another line withdraws it: `2`, a refused line, `2` asks again", () => {
    const h = plain(APPROVAL);
    h.session.line("2");
    h.session.line("yes please");
    h.session.line("2");
    expect(h.sent).toEqual([]);
    expect(h.text().split(ALWAYS).length).toBe(3);
  });

  test("`2` then `1` approves once; once and no need no second line", () => {
    const h = plain(APPROVAL);
    h.session.line("2");
    h.session.line("1");
    expect(h.sent).toEqual(["approval:7:once"]);
    const no = plain(APPROVAL);
    no.session.line("3");
    expect(no.sent).toEqual(["approval:7:reject"]);
  });
});

// Review of slice 1 (round 2): a note on a standing grant was dropped
// without a word (typed first) or granted `always` (typed second).
describe("plain mode: a standing grant takes no note", () => {
  const REFUSAL = grantNoteRefusal(2);

  test("`2 with a note` first: nothing sent, one line says why, no grant waits", () => {
    const h = plain(APPROVAL);
    h.session.line("2 with a note");
    expect(h.sent).toEqual([]);
    expect(h.text()).toContain(REFUSAL);
    expect(REFUSAL).toContain("Type 2 alone");
    expect(h.text()).not.toContain(grantQuestion("Yes, and do not ask again for shell commands this session", 2));
    // It opened no grant: a bare 2 asks, it does not confirm.
    h.session.line("2");
    expect(h.sent).toEqual([]);
  });

  test("`2`, then `2 with a note`: not a confirmation, the grant is withdrawn", () => {
    const h = plain(APPROVAL);
    h.session.line("2");
    h.session.line("2 with a note");
    expect(h.sent).toEqual([]);
    expect(h.text()).toContain(REFUSAL);
    h.session.line("2");
    expect(h.sent).toEqual([]);
    h.session.line("2");
    expect(h.sent).toEqual(["approval:7:always"]);
  });

  test("a note on once still goes out with it", () => {
    const h = plain(APPROVAL);
    h.session.line("1 only this file");
    expect(h.sent).toEqual(["approval:7:once", "message:only this file"]);
  });

  test("autopilot with a note is refused too", () => {
    const h = plain(PLAN);
    h.session.line("3 go fast");
    expect(h.sent).toEqual([]);
    expect(h.text()).toContain(grantNoteRefusal(3));
  });
});

describe("plain mode: a plan is listed as on the card", () => {
  test("1 is `ask before each tool`, autopilot is last; the request is the body and the plan is not printed twice", () => {
    const h = plain(PLAN);
    const lines = h.text().split("\n");
    const at = lines.indexOf("? Plan awaiting confirmation");
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 6)).toEqual([
      "  Refit every station",
      `  1 ${PLAN_ASK_LABEL}`,
      "  2 keep planning — revise with the next message",
      `  3 ${PLAN_AUTO_LABEL}`,
      "  type 1-3 and enter, or /reject",
    ]);
    expect(h.text().split("1. refit").length).toBe(2);
  });

  test("the number of autopilot is asked for once more", () => {
    const h = plain(PLAN);
    h.session.line("3");
    expect(h.text()).toContain(grantQuestion(PLAN_AUTO_LABEL, 3));
  });
});
