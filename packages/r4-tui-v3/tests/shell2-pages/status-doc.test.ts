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

const LISTED = new Set(["jobs.durable.list", "workflow.executions.list", "teamup.list", "team.runs", "loops.list"]);

function input(over: Partial<StatusInput> = {}): StatusInput {
  return { reply: undefined, error: "", bridge: "up", exceptions: [], view: view(), listed: LISTED, ...over };
}

const REPLY = {
  readiness: { ready: true, mode: "umrs-direct", checks: { database: "ok", scheduler: { status: "degraded" } }, token: "should-not-show" },
  state: {
    session: { web_access: { mode: "off" }, sandbox: { mode: "on" } },
    config: { gateway_url: "https://gateway.invalid", credential: "SECRET-TOKEN", username: "someone" },
  },
};

describe("statusLines", () => {
  it("what is off first, then connection, identity, session settings, operations (2026-12-24: Exceptions were last)", () => {
    const lines = statusLines(input({ reply: REPLY, exceptions: ["umrs down"] })).map(lineText);
    expect(lines).toEqual([
      " Exceptions",
      "   ✗ umrs down",
      "",
      " Connection",
      "   local agent     running",
      "   gateway         ready",
      // 2026-12-30 (persona-16): two rows were named `mode`.
      "   connection      umrs-direct",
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
      "   session mode    chat",
      "   runs on         local",
      "   web access      off",
      "   sandbox         on",
      "",
      " Operations",
      "   endpoints ready not read here: /compute lists them",
      "   jobs            none",
      "   workflow runs   none",
      "   team-ups        none",
      "   loops           none",
    ]);
    // Nothing off: the block is last and says so.
    expect(statusLines(input({ reply: REPLY })).map(lineText).slice(-3)).toEqual(["", " Exceptions", "   none"]);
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
    expect(lines.slice(at, at + 5)).toEqual([" Identity", "   user            probe-user", "   signed in with  a login token", "   profile         default", "   source          rccs"]);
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

  it("a kind of work is `none` only after its list was read whole (2026-12-25)", () => {
    const work = (over: Partial<StatusInput>): string[] => statusLines(input(over)).map(lineText).filter((line) => /^ {3}(jobs|workflow runs|team-ups|loops) /u.test(line));
    const unread = ["   jobs            not known yet", "   workflow runs   not known yet", "   team-ups        not known yet", "   loops           not known yet"];
    expect(work({ listed: undefined })).toEqual(unread);
    // A plan run is a team-up too: both lists are needed.
    expect(work({ listed: new Set(["jobs.durable.list", "teamup.list"]) })).toEqual(["   jobs            none", ...unread.slice(1)]);
    const task = { id: "job:1", kind: "job", state: "running" };
    const withJob = { ...view(), tasks: { byId: { [task.id]: task }, order: [task.id] } } as unknown as SessionView;
    expect(work({ view: withJob, listed: undefined })[0]).toBe("   jobs            1 running · there may be more");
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
    expect(statusLines(input({ error: "timeout", bridge: "down" })).map(lineText).slice(1, 3)).toEqual(["   local agent     stopped: Enter on an empty line starts it again", "   gateway         not known: timeout"]);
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
    expect(statusSummary(input({ reply: REPLY, exceptions: ["signed out"] }))).toBe("local agent running · gateway ready · signed out");
    expect(statusSummary(input())).toBe("local agent running · gateway not known");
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

describe("the status page holds what the classic status bar showed (2026-12-24; IC-09 to IC-12, IC-17, G28, G31, slash A18, A19)", () => {
  const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
  const reply = {
    state: {
      session: {
        web_access: { mode: "allowlist" },
        sandbox: { mode: "on" },
        venue_runtime: { state: "ready", phase: "running", lease_expires_at: new Date(NOW + 200_000).toISOString(), source_names: ["fx-gateway", "fx-lab"], default_source: "fx-gateway", web_policy: "allowlist" },
      },
      config: { username: "fx-user", credential: "jwt", profile: "fx-profile", source_name: "fx-gateway" },
      skills: [{ name: "a", active: true }, { name: "b" }],
      usage: { summary: { total_tokens: 123_456, llm_calls: 12 }, budget: { nearest_expiry_seconds: 1800, active_endpoint_count: 2, warning_threshold_seconds: 3600 } },
    },
  };
  const more = {
    now: NOW,
    sources: { rows: [{ name: "fx-gateway", kind: "gateway", remote: true }, { name: "fx-lab", kind: "openai", remote: false }], remote_available: true },
    models: { models: [{ name: "glm-5.3", source: "fx-gateway" }], current: "glm-5.3", problems: [{ source: "fx-lab", error: "401 unauthorized" }] },
    quota: { cpu_process: { current: 3, limit: 8 }, disk_bytes: { current: 5e9, limit: 1e10 } },
    search: { state: "down", url: "", engine: "searxng", starting: false },
    circles: { circles: [{ name: "fx-circle", circle_id: "c1" }] },
    resources: { resources: { cpu: { percent: 31, count: 64 }, memory: { percent: 64, used: 41, total: 64 }, hostname: "fx-front" } },
    authz: { flags: [{ rpc: "list_sessions", kind: "unscoped_response" as const, detail: "no project scope" }], probed: 5 },
  };
  const lines = (over: Partial<StatusInput> = {}): string[] => statusLines(input({ reply, more, ...over })).map(lineText);
  const block = (all: readonly string[], title: string): string[] => {
    const at = all.findIndex((one) => one.startsWith(` ${title}`));
    const end = all.indexOf("", at);
    return all.slice(at, end < 0 ? undefined : end);
  };

  it("what is off comes first: a lease near its end, a source whose probe failed, an authorization flag", () => {
    expect(block(lines(), "Exceptions")).toEqual([
      " Exceptions",
      "   ✗ lease ends in 3 m",
      "   ✗ source fx-lab: 401 unauthorized",
      "   ✗ authz list_sessions: answer without a scope · no project scope",
    ]);
  });

  it("Session: the remote runtime, its lease, its sources and web policy; web search up or down (IC-09, IC-10)", () => {
    expect(block(lines(), "Session").slice(-6)).toEqual([
      "   web search      down (/search-server up starts it)",
      "   sandbox         on",
      "   remote runtime  ready (running)",
      "   lease           3 m left",
      "   its sources     fx-gateway, fx-lab (default fx-gateway)",
      "   its web policy  allowlist",
    ]);
  });

  it("Sources: one row per source with its kind, the active one, its probe (IC-11)", () => {
    expect(block(lines(), "Sources")).toEqual([" Sources (2)", "   fx-gateway      gateway · active · 1 model", "   fx-lab          openai · probe failed: 401 unauthorized"]);
  });

  it("Operations: the counts of models and skills, and this machine (IC-17, G31)", () => {
    expect(block(lines(), "Operations").slice(-3)).toEqual(["   models          1 model · 1 source failed its probe", "   skills          2 · 1 active", "   this machine    CPU 31% · RAM 64% · fx-front"]);
  });

  it("Quota and usage: processes, disk, the session's tokens, the nearest endpoint expiry (IC-12)", () => {
    expect(block(lines(), "Quota and usage")).toEqual([
      " Quota and usage",
      "   cpu processes   3 of 8",
      "   disk            4.7 GB of 9.3 GB",
      "   session tokens  123.5k tok · 12 calls",
      "   endpoint expiry nearest in 30 m",
    ]);
  });

  it("Identity: the circles and the authorization check (G28, slash A19)", () => {
    expect(block(lines(), "Identity").slice(-2)).toEqual(["   circles         1: fx-circle", "   authorization   1 flag (5 calls probed)"]);
    const unchecked = block(lines({ more: { ...more, authz: undefined } }), "Identity").at(-1);
    expect(unchecked).toBe("   authorization   not checked (. actions runs the check)");
    const clean = block(lines({ more: { ...more, authz: { flags: [], probed: 5 } } }), "Identity").at(-1);
    expect(clean).toBe("   authorization   no flags (5 calls probed)");
  });

  it("a read that has not answered says `asking…`; one that failed says why; neither is an exception", () => {
    const asking = statusLines(input({ reply, more: { now: NOW } })).map(lineText);
    expect(asking).toContain("   web search      asking…");
    expect(asking).toContain("   models          asking…");
    const failed = statusLines(input({ reply, more: { now: NOW, errors: { quota: "unknown method: quota.units" } } })).map(lineText);
    expect(failed.some((one) => one.includes("not known: unknown method: quota.units"))).toBe(true);
    expect(block(failed, "Exceptions")).toEqual([" Exceptions", "   ✗ lease ends in 3 m"]);
  });

  it("never an address or a credential value, whatever the reads carry", () => {
    const leaky = { ...more, sources: { rows: [{ name: "fx-gateway", kind: "gateway", url: "https://gw.invalid/v1?key=SECRET", has_api_key: true }] } };
    const all = statusLines(input({ reply: { state: { ...reply.state, config: { ...reply.state.config, credential: "SECRET-TOKEN", gateway_url: "https://gw.invalid" } } }, more: leaky })).map(lineText).join("\n");
    expect(all).not.toContain("SECRET");
    expect(all).not.toContain("gw.invalid");
  });
});
