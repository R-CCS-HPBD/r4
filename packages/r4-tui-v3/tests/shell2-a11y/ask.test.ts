/**
 * Lane UX-S7 (task ux-s7-04): an open Ask as plain lines. No box, no
 * control character.
 */

import { describe, expect, test } from "bun:test";
import { FREE_ANSWER_HINT, askLines } from "../../src/shell2/plain/ask";

const APPROVAL = {
  prompt: "Run this command?",
  preview: "$ python fit.py --input data/picks.csv",
  reason: "shell commands ask in chat",
  options: [
    { id: "once", label: "Yes, once" },
    { id: "always", label: "Yes, always for shell_exec this session" },
    { id: "reject", label: "No, tell R4 what to do instead" },
  ],
};

describe("askLines (ux-s7-04)", () => {
  test("an approval: question, preview, reason, options, hint", () => {
    expect(askLines(APPROVAL)).toEqual([
      "? Run this command?",
      "  $ python fit.py --input data/picks.csv",
      "  asked because: shell commands ask in chat",
      "  1 Yes, once",
      "  2 Yes, always for shell_exec this session",
      "  3 No, tell R4 what to do instead",
      "  type 1-3 and enter, or /reject",
    ]);
  });

  test("the ASCII set gives the same lines (`?` in both)", () => {
    expect(askLines(APPROVAL, { ascii: true })).toEqual(askLines(APPROVAL));
  });

  test("a question with no options: the free-answer hint", () => {
    expect(askLines({ prompt: "Which station?", options: [] })).toEqual(["? Which station?", FREE_ANSWER_HINT]);
    expect(FREE_ANSWER_HINT).toBe("  type the answer and enter, or /reject");
  });

  test("one option", () => {
    expect(askLines({ prompt: "Go?", options: [{ id: "ok", label: "OK" }] })).toEqual(["? Go?", "  1 OK", "  type 1 and enter, or /reject"]);
  });

  test("a preview of several lines: one line each, indented", () => {
    const lines = askLines({ prompt: "Apply?", preview: "--- a\n+++ b\n@@ -1 +1 @@", options: [] });
    expect(lines.slice(1, 4)).toEqual(["  --- a", "  +++ b", "  @@ -1 +1 @@"]);
  });

  test("an empty preview or reason adds no line", () => {
    expect(askLines({ prompt: "Go?", preview: "", reason: "", options: [] })).toEqual(["? Go?", FREE_ANSWER_HINT]);
  });

  test("no control character reaches a line", () => {
    const lines = askLines({
      prompt: "run \x1b]52;c;aGk=\x07 this?",
      preview: "echo \x1b[2J\r\nrm -rf /tmp/x",
      reason: "because\x1b[31m red",
      options: [{ id: "once", label: "Yes\x1b[0m once" }],
    });
    for (const line of lines) expect(/[\x00-\x1f\x7f-\x9f]/.test(line)).toBe(false);
    expect(lines.some((line) => line.includes("rm -rf /tmp/x"))).toBe(true);
  });
});
