/**
 * Lane UX-S7 (task ux-s7-06): one line typed in plain mode, read as a
 * command.
 */

import { describe, expect, test } from "bun:test";
import { NOT_IN_PLAIN, NO_ASK, parsePlainLine } from "../../src/shell2/plain/input";

const APPROVAL = {
  id: "approval:7",
  options: [
    { id: "once", label: "Yes, once" },
    { id: "always", label: "Yes, always" },
    { id: "reject", label: "No" },
  ],
};
const ONE = { id: "question:q1", options: [{ id: "ok", label: "OK" }] };
const FREE = { id: "question:q2", options: [] };

describe("parsePlainLine (ux-s7-06)", () => {
  test("an empty line: nothing", () => {
    expect(parsePlainLine("")).toEqual({ kind: "none" });
    expect(parsePlainLine("   ", APPROVAL)).toEqual({ kind: "none" });
  });

  test("quit, stop, with or without an Ask", () => {
    for (const ask of [undefined, APPROVAL]) {
      expect(parsePlainLine("/quit", ask)).toEqual({ kind: "quit" });
      expect(parsePlainLine(" /exit ", ask)).toEqual({ kind: "quit" });
      expect(parsePlainLine("/stop", ask)).toEqual({ kind: "stop" });
    }
  });

  test("reject: the open Ask, else refused", () => {
    expect(parsePlainLine("/reject", APPROVAL)).toEqual({ kind: "answer", effect: { kind: "reject", askId: "approval:7" } });
    expect(parsePlainLine("/reject")).toEqual({ kind: "refused", why: NO_ASK });
  });

  test("any other command is refused, never sent as prose", () => {
    expect(parsePlainLine("/model x")).toEqual({ kind: "refused", why: NOT_IN_PLAIN });
    expect(parsePlainLine("/status", APPROVAL)).toEqual({ kind: "refused", why: NOT_IN_PLAIN });
  });

  test("UX review 2026-12-30 (rubric-18): /help is answered, and the refusal names only what plain mode has", () => {
    expect(parsePlainLine("/help")).toEqual({ kind: "help" });
    expect(parsePlainLine(" /? ", APPROVAL)).toEqual({ kind: "help" });
    for (const name of NOT_IN_PLAIN.match(/\/[a-z?]+/gu) ?? []) {
      expect(parsePlainLine(name, APPROVAL).kind).not.toBe("refused");
    }
    expect(NOT_IN_PLAIN).toContain("/help");
  });

  test("no Ask: the line is a message, as typed", () => {
    expect(parsePlainLine("  fit the residuals ")).toEqual({ kind: "send", text: "  fit the residuals " });
    expect(parsePlainLine("/home/me/data.csv has what columns?")).toEqual({ kind: "send", text: "/home/me/data.csv has what columns?" });
    expect(parsePlainLine("2")).toEqual({ kind: "send", text: "2" });
  });

  test("a digit answers with that option", () => {
    expect(parsePlainLine("1", APPROVAL)).toEqual({ kind: "answer", effect: { kind: "answer", askId: "approval:7", optionId: "once" } });
    expect(parsePlainLine(" 3 ", APPROVAL)).toEqual({ kind: "answer", effect: { kind: "answer", askId: "approval:7", optionId: "reject" } });
  });

  test("a digit and a note", () => {
    expect(parsePlainLine("2   use the venv ", APPROVAL)).toEqual({
      kind: "answer",
      effect: { kind: "answer", askId: "approval:7", optionId: "always", note: "use the venv" },
    });
  });

  test("out of range, or not a digit: refused with the range", () => {
    for (const line of ["0", "4", "yes", "1x", "-1"]) {
      expect(parsePlainLine(line, APPROVAL)).toEqual({ kind: "refused", why: "answer with 1-3, or /reject" });
    }
    expect(parsePlainLine("2", ONE)).toEqual({ kind: "refused", why: "answer with 1, or /reject" });
  });

  test("an Ask with no options: the line is the answer, trimmed", () => {
    expect(parsePlainLine("  station K2 ", FREE)).toEqual({ kind: "answer", effect: { kind: "answer", askId: "question:q2", note: "station K2" } });
  });

  test("no undefined keys in an answer", () => {
    const got = parsePlainLine("1", APPROVAL);
    expect(got.kind === "answer" && Object.keys(got.effect).sort()).toEqual(["askId", "kind", "optionId"]);
  });
});
