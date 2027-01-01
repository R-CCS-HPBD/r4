/**
 * What the frozen commands read of the classic store, filled from shell2's
 * bridge before each dispatch (2026-12-24; audit slash.md A7, A8, A21,
 * A23, compute C-2, C-4), and the project switch that stalled the task poll
 * (compute C-1). The real frozen code and the real classic store; a rail
 * over a stand-in runtime plays the bridge.
 *
 * On the old code none of these fields was mirrored: a remote session read
 * as local, a signed-in account as signed out.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { resetSlashCatalogCache } from "../../src/commands/slash";
import { type Classic, OutputCollector, type Route, type Shown, createCommandPort, loadClassic } from "../../src/shell2/commands";
import type { ClassicRail } from "../../src/shell2/commands/classic";
import { railThrough } from "../../src/shell2/commands/rail";
import { activeTab, resetWorkspace, workspace } from "../../src/stores";

type Rec = Record<string, unknown>;

const REMOTE: Rec = {
  session: { id: "fx-1", venue: "frontend", interaction_mode: "plan", permission_mode: "default", trust_source: "", web_access: { enabled: true, mode: "on" } },
  config: { username: "fx-user", project_id: "fx-project", profile: "fx-profile" },
};
const LOCAL: Rec = { session: { id: "fx-1", venue: "local", interaction_mode: "chat" }, config: { project_id: "fx-project" } };

interface Bench {
  made: Array<[string, Rec | undefined]>;
  shown: Shown[];
  opened: string[];
  run(line: string): Promise<unknown>;
  text(): string;
}

let loaded: Classic | null = null;

function bench(state: Rec, answers: Readonly<Record<string, unknown>> = {}): Bench {
  const made: Array<[string, Rec | undefined]> = [];
  const shown: Shown[] = [];
  const opened: string[] = [];
  const raw = { request: async () => ({}), on: () => undefined, off: () => undefined } as unknown as ClassicRail;
  const rail = railThrough(raw, {
    request: async (method, params) => {
      made.push([method, params]);
      if (method === "list_slash_commands") return { commands: [] };
      if (method === "get_state") return state;
      if (method === "get_status") return { readiness: { ready: true }, state };
      return Object.hasOwn(answers, method) ? answers[method] : {};
    },
    sessionId: () => "fx-1",
    busy: () => false,
    project: () => "fx-project",
  });
  const output = new OutputCollector((one) => shown.push(one));
  const sinks = {
    output,
    route: (_route: Route) => undefined,
    toast: (text: string) => shown.push({ kind: "toast", text }),
    submit: () => undefined,
    setDraft: () => undefined,
    openAsk: () => void opened.push("ask"),
    openSession: (id: string) => void opened.push(`session:${id}`),
  };
  const load = async () => {
    loaded = await loadClassic({ bridge: () => rail, sinks });
    return loaded.backend;
  };
  const port = createCommandPort({ host: { route: () => false, prose: () => true }, output, load });
  const said = (one: Shown): string => (one.kind === "toast" ? one.text : one.kind === "page" ? one.lines.join("\n") : "");
  const text = (): string => shown.map(said).join("\n");
  return { made, shown, opened, run: (line) => Promise.resolve(port.dispatch(line)), text };
}

const methods = (b: Bench): string[] => b.made.map(([method]) => method);
const paramsOf = (b: Bench, method: string): Rec | undefined => b.made.find(([made]) => made === method)?.[1];

const previous = process.env["R4_TUI_BACKEND"];
beforeAll(() => {
  delete process.env["R4_TUI_BACKEND"];
  resetSlashCatalogCache();
});
afterAll(() => {
  loaded?.release();
  if (previous !== undefined) process.env["R4_TUI_BACKEND"] = previous;
  resetSlashCatalogCache();
});
afterEach(() => resetWorkspace());

describe("the frozen commands read the session shell2 has (mirror)", () => {
  test("A7: /venue pause on a remote session reaches the server (it read as local and refused)", async () => {
    const b = bench(REMOTE);
    await b.run("/venue pause");
    expect(methods(b)).toContain("session.venue_pause");
    expect(activeTab().sessionVenue).toBe("frontend");
  });

  test("A7: on a local session the same command still refuses, and asks the server nothing", async () => {
    const b = bench(LOCAL);
    await b.run("/venue pause");
    expect(methods(b)).not.toContain("session.venue_pause");
    expect(activeTab().sessionVenue).toBe("local");
  });

  test("A8: /sandbox on is refused on a remote session, with the reason", async () => {
    const b = bench(REMOTE);
    await b.run("/sandbox on");
    expect(b.text()).toContain("a remote session runs in the server's sandbox");
    expect(methods(b).filter((method) => /sandbox/u.test(method))).toEqual([]);
  });

  test("A23: /circles enter acts for the signed-in account", async () => {
    const b = bench(REMOTE);
    await b.run("/circles enter fx-project");
    expect(paramsOf(b, "circles.create")).toEqual({ project_id: "fx-project", circle_id: "fx-user" });
  });

  test("A23: a config that names no account clears the name (no command for the account that left)", async () => {
    await bench(REMOTE).run("/circles enter fx-project");
    const b = bench(LOCAL);
    await b.run("/circles enter fx-project");
    expect(methods(b)).not.toContain("circles.create");
    expect(b.text()).toContain("sign in first");
    expect(workspace.identityUsername).toBe("");
  });

  test("A21, C-2: the mode, the web access and the project are the session's", async () => {
    const b = bench(REMOTE);
    await b.run("/keys");
    const tab = activeTab();
    expect(tab.interactionMode).toBe("plan");
    expect(tab.project?.id).toBe("fx-project");
    expect(tab.webAccess).not.toBeNull();
    expect(methods(b).filter((method) => method === "get_state")).toHaveLength(1);
  });

  test("C-4: /project create on a reached gateway offers /project register", async () => {
    const b = bench(REMOTE, { project_create: { project_id: "fx-new", created: true, config_changed: true } });
    await b.run("/project create fx-new");
    expect(methods(b)).toContain("get_status");
    expect(b.text()).toContain("/project register fx-new");
  });

  test("a bridge that does not answer get_state does not stop the command", async () => {
    const b = bench(REMOTE);
    const made = b.made;
    const raw = { request: async () => ({}) } as ClassicRail;
    const rail = railThrough(raw, {
      request: async (method, params) => {
        made.push([method, params]);
        if (method === "get_state") throw new Error("timed out");
        return method === "list_slash_commands" ? { commands: [] } : {};
      },
      sessionId: () => "fx-1",
      busy: () => false,
      project: () => "fx-project",
    });
    const output = new OutputCollector((one) => b.shown.push(one));
    const sinks = { output, route: () => undefined, toast: () => undefined, submit: () => undefined, setDraft: () => undefined };
    loaded = await loadClassic({ bridge: () => rail, sinks });
    output.begin("/zz-no-such-command");
    await loaded.backend.dispatch("/zz-no-such-command");
    output.end();
    expect(b.text()).toContain("Unknown slash command");
  });
});

describe("compute C-1 with the frozen code", () => {
  test("/project switch <id> is followed by the reload of the session on screen", async () => {
    const b = bench(LOCAL, { project_switch: { ok: true, project_id: "mouse" } });
    await b.run("/project switch mouse");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const order = methods(b).filter((method) => method === "project_switch" || method === "load_session");
    expect(order).toEqual(["project_switch", "load_session"]);
    expect(paramsOf(b, "load_session")).toEqual({ session_id: "fx-1" });
  });
});

describe("sinks leave no classic field the next shell cannot clear", () => {
  const APPROVALS = { approvals: [{ approval_id: "fx-a-1", status: "pending", action: { tool: "shell", description: "ls" } }] };

  test("A6: /venue approvals opens shell2's Ask and sets no classic card, twice in a row", async () => {
    const b = bench(REMOTE, { "session.venue_approvals": APPROVALS });
    await b.run("/venue approvals");
    await b.run("/venue approvals");
    expect(activeTab().toolApproval).toBeNull();
    expect(b.opened).toEqual(["ask", "ask"]);
    expect(b.text()).not.toContain("already open");
  });

  test("A5: a classic tab the frozen code asks for is a shell2 session, never a classic tab", async () => {
    const b = bench(LOCAL);
    await b.run("/keys");
    const tabs = workspace.chatTabs.length;
    const { actions } = await import("../../src/stores");
    (actions.tabCreate as (opts?: Rec) => unknown)({});
    (actions.tabCreate as (opts?: Rec) => unknown)({ sessionId: "fx-s-2" });
    expect(workspace.chatTabs.length).toBe(tabs);
    expect(b.opened).toEqual(["session:", "session:fx-s-2"]);
  });
});

// 2026-12-24 (audit slash.md A9, teams D9): `/loops detail <id>` showed its
// head only, and the 8 s poll re-opened the page for as long as the loop ran.
describe("A9: /loops detail <id> with the frozen code and the classic loop store", () => {
  const status = (iteration: number): Rec => ({
    found: true,
    status: "running",
    phase: "experiment",
    current_iteration: iteration,
    max_iterations: 5,
    recent_iterations: [{ iteration_number: iteration, phase: "experiment", status: "running", hypothesis: "fx hypothesis" }],
  });

  test("the notice and its rows are one page, updated in place while it is open, and never opened again", async () => {
    const made: string[] = [];
    let iteration = 1;
    const raw = { request: async () => ({}), on: () => undefined, off: () => undefined } as unknown as ClassicRail;
    const rail = railThrough(raw, {
      request: async (method) => {
        made.push(method);
        if (method === "list_slash_commands") return { commands: [] };
        return method === "research_loop.status" ? status(iteration) : {};
      },
      sessionId: () => "fx-1",
      busy: () => false,
      project: () => "fx-project",
    });
    const shown: Shown[] = [];
    let pageOpen = false;
    const output = new OutputCollector(
      (one) => {
        shown.push(one);
        if (one.kind === "page" && !one.keep) pageOpen = true;
      },
      { pageOpen: () => pageOpen },
    );
    const sinks = { output, route: () => undefined, toast: () => undefined, submit: () => undefined, setDraft: () => undefined };
    const load = async () => {
      loaded = await loadClassic({ bridge: () => rail, sinks });
      return loaded.backend;
    };
    const port = createCommandPort({ host: { route: () => false, prose: () => true }, output, load });
    await port.dispatch("/loops detail fx-loop-1");
    const first = shown.at(-1);
    expect(first).toMatchObject({ kind: "page", title: "/loops detail fx-loop-1" });
    const lines = (one: Shown | undefined): string => (one?.kind === "page" ? one.lines.join("\n") : "");
    expect(lines(first)).toContain("loop fx-loop-1 — running (experiment)");
    expect(lines(first)).toContain("iter 1/5");
    expect(lines(first)).toContain("#1 experiment · running · fx hypothesis");

    const { _loopPollTickForTests } = await import("../../src/stores/loops");
    const tick = async (): Promise<void> => {
      _loopPollTickForTests();
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    iteration = 2;
    await tick();
    expect(shown.at(-1)).toMatchObject({ kind: "page", keep: true });
    expect(lines(shown.at(-1))).toContain("iter 2/5");
    expect(lines(shown.at(-1))).not.toContain("iter 1/5");

    // Esc: the page is closed. The poll asks nothing and shows nothing.
    pageOpen = false;
    const asked = made.filter((method) => method === "research_loop.status").length;
    const before = shown.length;
    iteration = 3;
    await tick();
    await tick();
    expect(made.filter((method) => method === "research_loop.status")).toHaveLength(asked);
    expect(shown).toHaveLength(before);
  });
});

describe("Esc on a mounted overlay (slash.md E)", () => {
  test("a key claim with no handler holds Esc for the overlay; one with a handler, or none, does not", async () => {
    const b = bench(LOCAL);
    await b.run("/keys");
    const { claimKeys } = await import("../../src/keymap/key-claims");
    expect(loaded?.ownsEscape?.()).toBe(false);
    let pending = true;
    const release = claimKeys("fx-overlay-confirm", ["escape"], () => pending, { rank: 79 });
    expect(loaded?.ownsEscape?.()).toBe(true);
    pending = false;
    expect(loaded?.ownsEscape?.()).toBe(false);
    release();
    const handled = claimKeys("fx-layer", ["escape"], () => true, { rank: 60, onKey: () => true });
    expect(loaded?.ownsEscape?.()).toBe(false);
    handled();
  });
});

// 2026-12-24 (audit slash.md A17): the readiness job said `done`; its report
// went to the classic readiness store, which nothing in this console draws.
describe("A17: /project readiness with the frozen code", () => {
  test("the job's report is printed when the job ends", async () => {
    const handlers: Array<(raw: unknown) => void> = [];
    const on = (event: string, handler: (raw: unknown) => void): void => void (event === "project_job_event" && handlers.push(handler));
    const raw = { request: async () => ({}), on, off: () => undefined } as unknown as ClassicRail;
    const rail = railThrough(raw, {
      request: async (method) => {
        if (method === "list_slash_commands") return { commands: [] };
        if (method === "get_state") return { ...LOCAL, current_project_id: "fx-project" };
        return method === "project_readiness" ? { jobId: "fx-job-1" } : {};
      },
      sessionId: () => "fx-1",
      busy: () => false,
      project: () => "fx-project",
    });
    const shown: Shown[] = [];
    const output = new OutputCollector((one) => shown.push(one), { defer: (run) => void setTimeout(run, 0) });
    const sinks = { output, route: () => undefined, toast: (text: string) => void shown.push({ kind: "toast", text }), submit: () => undefined, setDraft: () => undefined };
    const load = async () => {
      loaded = await loadClassic({ bridge: () => rail, sinks });
      return loaded.backend;
    };
    const port = createCommandPort({ host: { route: () => false, prose: () => true }, output, load });
    await port.dispatch("/project readiness fx-project");
    expect(shown.map((one) => (one.kind === "page" ? one.lines.join("\n") : "")).join("\n")).toContain("Started readiness (job fx-job-1)");
    const result = {
      project_id: "fx-project",
      can_run: false,
      readiness_checks: [{ check: "dataset", passed: false, details: "none registered" }],
      blockers: ["no dataset registered"],
    };
    for (const handler of [...handlers]) handler({ jobId: "fx-job-1", operation: "readiness", phase: "done", message: "done", result });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const text = shown.map((one) => (one.kind === "page" ? one.lines.join("\n") : one.kind === "toast" ? one.text : "")).join("\n");
    expect(text).toContain("project fx-project: not ready");
    // After the classic handler's own line of the same event.
    expect(text.indexOf("[project readiness] done")).toBeGreaterThan(-1);
    expect(text.indexOf("[project readiness] done")).toBeLessThan(text.indexOf("project fx-project: not ready"));
    expect(text).toContain("  fail  dataset  none registered");
    expect(text).toContain("  blocked by: no dataset registered");
  });
});
