/** `/status` and the document page (src/shell2/pages/status.ts, doc.ts): the
 * design commit's own modules, always run. */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import type { SessionView } from "../../../r4-console-core/src/view/index";
import { applyDocKey, docMaxScroll, docRows, initialDoc } from "../../src/shell2/pages/doc";
import { type StatusInput, statusLines, statusSummary } from "../../src/shell2/pages/status";
import type { DocLine } from "../../src/shell2/pages/types";

const lineText = (line: DocLine): string => line.map((one) => one.text).join("").trimEnd();

/** Only `session` is read by the status page. */
function view(): SessionView {
  const session = { id: "s1", project: "example", title: "fit", venue: "local", model: "glm-5.3", mode: "chat", state: "idle", ctxPct: 0, detail: "full" };
  return { session } as unknown as SessionView;
}

function input(over: Partial<StatusInput> = {}): StatusInput {
  return { reply: undefined, error: "", bridge: "up", exceptions: [], view: view(), ...over };
}

const REPLY = {
  readiness: { ready: true, mode: "umrs-direct", checks: { database: "ok", scheduler: { status: "degraded" } }, token: "should-not-show" },
  state: {
    session: { web_access: { mode: "off" }, sandbox: { mode: "on" } },
    config: { gateway_url: "https://gateway.invalid", credential: "SECRET-TOKEN", username: "someone" },
  },
};

describe("statusLines", () => {
  it("connection, readiness, session settings, exceptions", () => {
    const lines = statusLines(input({ reply: REPLY, exceptions: ["umrs down"] })).map(lineText);
    expect(lines).toEqual([
      " Connection",
      "   bridge          up",
      "   gateway         ready",
      "   mode            umrs-direct",
      "   database        ok",
      "   scheduler       degraded",
      "",
      " Session",
      "   project         example",
      "   model           glm-5.3",
      "   mode            chat",
      "   venue           local",
      "   web access      off",
      "   sandbox         on",
      "",
      " Exceptions",
      "   ✗ umrs down",
    ]);
  });

  it("never shows the config, the credential or readiness keys outside the allowlist", () => {
    const all = statusLines(input({ reply: REPLY })).map(lineText).join("\n");
    expect(all).not.toContain("SECRET");
    expect(all).not.toContain("gateway.invalid");
    expect(all).not.toContain("someone");
    expect(all).not.toContain("should-not-show");
  });

  it("while asking, and after a failure", () => {
    expect(statusLines(input()).map(lineText)[2]).toBe("   gateway         asking…");
    expect(statusLines(input({ error: "timeout", bridge: "down" })).map(lineText).slice(1, 3)).toEqual(["   bridge          down", "   gateway         not known: timeout"]);
  });

  it("a gateway that is not ready says why", () => {
    const lines = statusLines(input({ reply: { readiness: { ready: false, message: "Service not ready" } } })).map(lineText);
    expect(lines.slice(2, 4)).toEqual(["   gateway         not ready", "   message         Service not ready"]);
  });

  it("no exceptions: none", () => {
    expect(statusLines(input()).map(lineText).slice(-1)).toEqual(["   none"]);
  });

  it("control characters of the server never reach a span", () => {
    const reply = { readiness: { ready: false, message: "a\x1b]52;c;Zm9v\x07b", checks: { "x\x1b[2J": "\x9bok" } } };
    const text = statusLines(input({ reply, exceptions: ["e\x1b"] })).flat().map((one) => one.text).join("");
    expect(text).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/u);
  });

  it("the one-line summary", () => {
    expect(statusSummary(input({ reply: REPLY, exceptions: ["signed out"] }))).toBe("bridge up · gateway ready · signed out");
    expect(statusSummary(input())).toBe("bridge up · gateway not known");
  });
});

describe("the document page", () => {
  const lines: DocLine[] = Array.from({ length: 10 }, (_, index) => [{ text: `line ${index}` }]);

  it("scrolls with the arrows, a page, home and end, within the lines", () => {
    const start = initialDoc();
    expect(applyDocKey(start, "up", 10, 4).state).toBe(start);
    expect(applyDocKey(start, "down", 10, 4).state).toEqual({ scroll: 1 });
    expect(applyDocKey(start, "pagedown", 10, 4).state).toEqual({ scroll: 3 });
    expect(applyDocKey(start, "end", 10, 4).state).toEqual({ scroll: 6 });
    expect(applyDocKey({ scroll: 6 }, "down", 10, 4).state).toEqual({ scroll: 6 });
    expect(applyDocKey({ scroll: 5 }, "home", 10, 4).state).toEqual({ scroll: 0 });
    expect(docMaxScroll(3, 10)).toBe(0);
  });

  it("escape closes, f5 refreshes, other keys do nothing", () => {
    const start = initialDoc();
    expect(applyDocKey(start, "escape", 10, 4)).toEqual({ state: start, effect: { kind: "close" } });
    expect(applyDocKey(start, "f5", 10, 4)).toEqual({ state: start, effect: { kind: "refresh" } });
    expect(applyDocKey(start, "x", 10, 4)).toEqual({ state: start });
  });

  it("draws height rows from the scroll offset, padded", () => {
    expect(docRows(lines, { scroll: 8 }, 20, 4).map(rowText)).toEqual(["line 6", "line 7", "line 8", "line 9"]);
    expect(docRows(lines.slice(0, 2), initialDoc(), 20, 4).map(rowText)).toEqual(["line 0", "line 1", "", ""]);
    expect(docRows(lines, initialDoc(), 20, 0)).toEqual([]);
  });

  it("cuts to the width and cleans every span", () => {
    const rows = docRows([[{ text: `\x1b[2J${"x".repeat(50)}` }]], initialDoc(), 20, 1);
    expect(rowText(rows[0] as never)).not.toContain("\x1b");
    expect(rowText(rows[0] as never).length).toBeLessThanOrEqual(20);
  });

  it("review UX-S6a-rv: a scroll past the end (a page that follows the end) moves from the end", () => {
    expect(applyDocKey({ scroll: Infinity }, "up", 10, 4).state).toEqual({ scroll: 5 });
    expect(applyDocKey({ scroll: 40 }, "pageup", 10, 4).state).toEqual({ scroll: 3 });
    expect(docRows(lines, { scroll: Infinity }, 20, 2).map(rowText)).toEqual(["line 8", "line 9"]);
  });
});
