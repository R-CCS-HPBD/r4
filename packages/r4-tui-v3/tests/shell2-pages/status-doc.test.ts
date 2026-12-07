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
  it("connection, identity, session settings, operations, exceptions", () => {
    const lines = statusLines(input({ reply: REPLY, exceptions: ["umrs down"] })).map(lineText);
    expect(lines).toEqual([
      " Connection",
      "   bridge          up",
      "   gateway         ready",
      "   mode            umrs-direct",
      "   database        ok",
      "   scheduler       degraded",
      "   umrs            not reported",
      "   hpc             not reported",
      "   platform check  degraded",
      "",
      " Identity",
      "   user            someone",
      "   signed in with  unknown",
      "   profile         unknown",
      "   source          unknown",
      "",
      " Session",
      "   project         example",
      "   model           glm-5.3",
      "   mode            chat",
      "   venue           local",
      "   web access      off",
      "   sandbox         on",
      "",
      " Operations",
      "   endpoints ready not read here: /compute lists them",
      "   jobs            none",
      "   workflow runs   none",
      "   team-ups        none",
      "   loops           none",
      "",
      " Exceptions",
      "   ✗ umrs down",
    ]);
  });

  it("never shows the gateway address, a credential value or readiness keys outside the allowlist", () => {
    const all = statusLines(input({ reply: REPLY })).map(lineText).join("\n");
    expect(all).not.toContain("SECRET");
    expect(all).not.toContain("gateway.invalid");
    expect(all).not.toContain("should-not-show");
  });

  it("plan 2026-12-04 CN5: who the console is signed in as, the credential kind, the profile and the source", () => {
    const reply = { state: { config: { username: "probe-user", credential: "jwt", profile: "default", source_name: "rccs", gateway_url: "https://gw.invalid" } } };
    const lines = statusLines(input({ reply })).map(lineText);
    const at = lines.indexOf(" Identity");
    expect(lines.slice(at, at + 5)).toEqual([" Identity", "   user            probe-user", "   signed in with  jwt", "   profile         default", "   source          rccs"]);
    const out = statusLines(input({ reply: { state: { config: { username: "", credential: "none" } } } })).map(lineText);
    expect(out).toContain("   user            not signed in");
    expect(out).toContain("   signed in with  none (signed out)");
    expect(out.join("\n")).not.toContain("gw.invalid");
  });

  it("plan 2026-12-04 CN6: UMRS and HPC from the readiness checks, and one platform check", () => {
    const reply = { readiness: { ready: true, components: { umrs: { status: "ok" }, hpc_slurm: "down" } } };
    const lines = statusLines(input({ reply })).map(lineText);
    expect(lines.filter((line) => /^ {3}(umrs|hpc)/u.test(line))).toEqual(["   umrs            ok", "   hpc_slurm       down"]);
    expect(lines).toContain("   platform check  good");
    expect(statusLines(input({ reply, bridge: "down" })).map(lineText)).toContain("   platform check  degraded");
  });

  it("plan 2026-12-04 O3: endpoints ready, jobs by state, team-ups, loops and runs from the session's Tasks", () => {
    const task = (id: string, kind: string, state: string) => ({ id, sessionId: "s1", kind, title: id, state, steerable: false });
    const rows = [task("j1", "job", "running"), task("j2", "job", "running"), task("j3", "job", "failed"), task("t1", "teamup", "running"), task("w1", "workflow", "done")];
    const tasks = { byId: Object.fromEntries(rows.map((one) => [one.id, one])), order: rows.map((one) => one.id) };
    const withTasks = { ...view(), tasks } as unknown as SessionView;
    const endpoints = { endpoints: [{ id: "e1", label: "glm", status: "ready" }, { id: "e2", label: "qwen", status: "stopped" }] };
    const lines = statusLines(input({ view: withTasks, endpoints })).map(lineText);
    const at = lines.indexOf(" Operations");
    expect(lines.slice(at, at + 6)).toEqual([
      " Operations",
      "   endpoints ready 1 of 2",
      "   jobs            2 running · 1 failed",
      "   workflow runs   1 done",
      "   team-ups        1 running",
      "   loops           none",
    ]);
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
