/**
 * What an answer sends to the bridge (lane UX-S3, task s3-04): approve
 * once, always, reject with a note, answer a question.
 */

import { describe, expect, it } from "bun:test";
import { answerCalls, runCalls } from "../../src/shell2/dock/answer";
import { type DockCall, type DockEffect, NOT_ANSWERABLE, UNKNOWN_OPTION } from "../../src/shell2/dock/types";
import { approval, ask, freeQuestion, question } from "./helpers";

function answer(askId: string, fields: { optionId?: string; note?: string } = {}): DockEffect {
  return { kind: "answer", askId, ...fields };
}

describe("answerCalls: approval", () => {
  it("approve once", () => {
    expect(answerCalls(approval(), answer("approval:7", { optionId: "once" }))).toEqual([{ call: "approval", id: "7", decision: "once" }]);
  });

  it("approve always", () => {
    expect(answerCalls(approval(), answer("approval:7", { optionId: "always" }))).toEqual([{ call: "approval", id: "7", decision: "always" }]);
  });

  it("reject by option", () => {
    expect(answerCalls(approval(), answer("approval:7", { optionId: "reject" }))).toEqual([{ call: "approval", id: "7", decision: "reject" }]);
  });

  it("reject with a note: the rejection first, then the note as the next message", () => {
    expect(answerCalls(approval(), answer("approval:7", { optionId: "reject", note: "use the venv" }))).toEqual([
      { call: "approval", id: "7", decision: "reject" },
      { call: "message", text: "use the venv" },
    ]);
  });

  it("a Yes takes a note too", () => {
    expect(answerCalls(approval(), answer("approval:7", { optionId: "once", note: "then plot it" }))).toEqual([
      { call: "approval", id: "7", decision: "once" },
      { call: "message", text: "then plot it" },
    ]);
  });

  it("the confirmed Esc rejects", () => {
    expect(answerCalls(approval(), { kind: "reject", askId: "approval:7" })).toEqual([{ call: "approval", id: "7", decision: "reject" }]);
  });

  it("an option the bridge does not know is not sent", () => {
    expect(answerCalls(approval(), answer("approval:7", { optionId: "project" }))).toEqual([{ call: "toast", text: UNKNOWN_OPTION }]);
    expect(answerCalls(approval(), answer("approval:7", { note: "only a note" }))).toEqual([{ call: "toast", text: UNKNOWN_OPTION }]);
    expect(answerCalls(approval(), answer("approval:7", { optionId: "toString" }))).toEqual([{ call: "toast", text: UNKNOWN_OPTION }]);
  });

  it("the wire id is what follows the first colon", () => {
    const asked = approval({ id: "approval:a:b" });
    expect(answerCalls(asked, answer("approval:a:b", { optionId: "once" }))).toEqual([{ call: "approval", id: "a:b", decision: "once" }]);
  });
});

describe("answerCalls: question", () => {
  it("an option is the answer", () => {
    expect(answerCalls(question(), answer("question:3", { optionId: "1-D ak135" }))).toEqual([{ call: "question", id: "3", answer: "1-D ak135" }]);
  });

  it("a free answer is the note", () => {
    expect(answerCalls(freeQuestion(), answer("question:4", { note: "KMI" }))).toEqual([{ call: "question", id: "4", answer: "KMI" }]);
  });

  it("an option with a note: one answer, the note in brackets", () => {
    expect(answerCalls(question(), answer("question:3", { optionId: "3-D local", note: "with topography" }))).toEqual([
      { call: "question", id: "3", answer: "3-D local (with topography)" },
    ]);
  });

  it("the confirmed Esc dismisses the question", () => {
    expect(answerCalls(question(), { kind: "reject", askId: "question:3" })).toEqual([{ call: "question", id: "3", answer: null }]);
  });

  it("an answer with neither option nor note sends nothing", () => {
    expect(answerCalls(question(), answer("question:3"))).toEqual([]);
  });
});

describe("answerCalls: plan", () => {
  const plan = () => ask({ id: "plan:s1", kind: "plan", options: [] });

  it.each([
    ["execute_auto", "execute_auto"],
    ["execute_ask", "execute_ask"],
    ["keep_planning", "keep_planning"],
  ] as const)("the %s option uses the existing confirm_plan action", (optionId, action) => {
    expect(answerCalls(plan(), answer("plan:s1", { optionId }))).toEqual([{ call: "plan", sessionId: "s1", action }]);
  });

  it("a confirmed rejection keeps planning, never invents a reject action", () => {
    expect(answerCalls(plan(), { kind: "reject", askId: "plan:s1" })).toEqual([
      { call: "plan", sessionId: "s1", action: "keep_planning" },
    ]);
  });

  it("unknown options and untrusted action strings are never forwarded", () => {
    for (const optionId of ["approve", "reject", "execute_shell", "toString"]) {
      expect(answerCalls(plan(), answer("plan:s1", { optionId }))).toEqual([{ call: "toast", text: UNKNOWN_OPTION }]);
    }
  });

  it("a plan has no note field; an effect cannot smuggle one in as a message", () => {
    expect(answerCalls(plan(), answer("plan:s1", { optionId: "keep_planning", note: "revise this" }))).toEqual([
      { call: "plan", sessionId: "s1", action: "keep_planning" },
    ]);
  });

  it("the session id is everything after the first colon", () => {
    const asked = ask({ id: "plan:venue:one", kind: "plan", options: [] });
    expect(answerCalls(asked, answer("plan:venue:one", { optionId: "execute_ask" }))).toEqual([
      { call: "plan", sessionId: "venue:one", action: "execute_ask" },
    ]);
  });
});

describe("answerCalls: what cannot be answered", () => {
  it("an effect for another Ask sends nothing", () => {
    expect(answerCalls(approval(), answer("approval:8", { optionId: "once" }))).toEqual([]);
    expect(answerCalls(approval(), { kind: "reject", askId: "question:3" })).toEqual([]);
  });

  it("an Ask whose id names no bridge call gets a toast", () => {
    const toast: DockCall[] = [{ call: "toast", text: NOT_ANSWERABLE }];
    for (const id of ["a1", "approval:", ":7", "constructor:1", "toString:2"]) {
      const asked = ask({ id, options: [{ id: "once", label: "Yes" }] });
      expect(answerCalls(asked, answer(id, { optionId: "once" }))).toEqual(toast);
      expect(answerCalls(asked, { kind: "reject", askId: id })).toEqual(toast);
    }
  });
});

describe("runCalls", () => {
  function recorder() {
    const log: unknown[][] = [];
    const ports = {
      answerApproval: (id: string, decision: string) => void log.push(["approval", id, decision]),
      answerQuestion: (id: string, value: string | null) => void log.push(["question", id, value]),
      confirmPlan: (action: string, sessionId: string) => void log.push(["plan", sessionId, action]),
      submit: (text: string) => void log.push(["submit", text]),
      toast: (text: string) => void log.push(["toast", text]),
    };
    return { log, ports };
  }

  it("makes every call, in order", () => {
    const { log, ports } = recorder();
    const calls: DockCall[] = [
      { call: "approval", id: "7", decision: "reject" },
      { call: "message", text: "use the venv" },
      { call: "question", id: "3", answer: null },
      { call: "question", id: "4", answer: "KMI" },
      { call: "plan", sessionId: "s1", action: "execute_auto" },
      { call: "toast", text: NOT_ANSWERABLE },
    ];
    runCalls(calls, ports);
    expect(log).toEqual([
      ["approval", "7", "reject"],
      ["submit", "use the venv"],
      ["question", "3", null],
      ["question", "4", "KMI"],
      ["plan", "s1", "execute_auto"],
      ["toast", NOT_ANSWERABLE],
    ]);
  });

  it("no call: no port is touched", () => {
    const { log, ports } = recorder();
    runCalls([], ports);
    expect(log).toEqual([]);
  });
});
