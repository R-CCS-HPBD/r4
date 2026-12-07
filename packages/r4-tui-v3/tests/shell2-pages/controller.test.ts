/**
 * The pages as the shell holds them (src/shell2/pages/controller.ts, lane
 * UX-S6a): the journeys of the old Settings pane and of the classic list
 * overlays, against a real runtime over the fake bridge. Runs once every
 * module of the lane is in (tasks ux-s6a-01..08).
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { PAGE_TIMEOUT_MS, type PagesHost, PagesController, RUN_TIMEOUT_MS } from "../../src/shell2/pages/controller";
import { MODE_HINT } from "../../src/shell2/pages/settings-page";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { initialNav } from "../../src/shell2/state/nav";
import { FakeBridge, initResult, settle } from "../shell2/helpers";


const T = Date.UTC(2026, 10, 27, 12, 0, 0);

interface Rig {
  bridge: FakeBridge;
  runtime: SessionRuntime;
  pages: PagesController;
  toasts: string[];
  quits: () => number;
}

async function rig(extra: Partial<PagesHost> = {}): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  let quits = 0;
  const pages = new PagesController({
    host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions(), ...extra },
    now: () => T,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
    quit: () => (quits += 1),
  });
  await runtime.start();
  await settle();
  return { bridge, runtime, pages, toasts, quits: () => quits };
}

/** Answer the newest open request of `method`. */
async function answer(bridge: FakeBridge, method: string, value: unknown): Promise<void> {
  const found = bridge.requests.findLast((made) => made.method === method);
  expect(found).toBeDefined();
  found?.resolve(value);
  await settle();
  await settle();
}

async function fail(bridge: FakeBridge, method: string, message: string): Promise<void> {
  bridge.requests.findLast((made) => made.method === method)?.reject(new Error(message));
  await settle();
  await settle();
}

const COMPUTE_DEFAULTS: Record<string, unknown> = {
  models: { models: [{ name: "glm-5.3", status: "ready" }], current: "" },
  up: { models: [] },
  endpoints: { endpoints: [] },
  durable: { jobs: [], total: 0 },
  jobs: { jobs: [] },
  resources: { resources: {} },
};
const COMPUTE_METHODS: ReadonlyArray<[string, string]> = [
  ["models", "list_models"],
  ["up", "list_up_models"],
  ["endpoints", "list_stoppable_endpoints"],
  ["durable", "jobs.durable.list"],
  ["jobs", "list_jobs"],
  ["resources", "get_resources"],
];

/** Answer the six reads of Compute; a reply not given is the default. */
async function answerCompute(r: Rig, replies: Record<string, unknown> = {}): Promise<void> {
  for (const [key, method] of COMPUTE_METHODS) await answer(r.bridge, method, key in replies ? replies[key] : COMPUTE_DEFAULTS[key]);
}

function methods(bridge: FakeBridge): string[] {
  return bridge.requests.map((made) => made.method).filter((method) => method !== "initialize");
}

function press(pages: PagesController, chords: readonly string[]): void {
  for (const chord of chords) pages.key(chord);
}

function frame(rig: Rig, width = 80, height = 24): string[] {
  const base = composeScreen({ view: rig.runtime.view(), width, height, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
  const screen = rig.pages.page(base, width, "");
  return [...screen.header, ...screen.thread, ...screen.live, ...screen.dock, ...screen.composer, ...screen.footer].map(rowText);
}

const WORKFLOWS = { workflows: [{ workflow_name: "fit-residuals", description: "fit a line", version: "1.2.0", scope: "private" }] };
const DESCRIBE = {
  workflow_name: "fit-residuals",
  version: "1.2.0",
  description: "fit a line",
  parameter_schema: { type: "object", properties: { input: { type: "string" }, degree: { type: "integer", default: 1 } }, required: ["input"] },
};

describe("commands", () => {
  it("a page verb opens its page; any other line is not the pages'", async () => {
    const { bridge, pages } = await rig();
    expect(pages.command("/hello")).toBe(false);
    expect(pages.command("what is /status?")).toBe(false);
    expect(pages.isOpen()).toBe(false);
    expect(pages.command("/status")).toBe(true);
    expect(pages.isOpen()).toBe(true);
    expect(methods(bridge)).toEqual(["get_status", "list_stoppable_endpoints"]);
  });

  it("/run <name>@<version> opens that workflow's form", async () => {
    const { bridge, pages } = await rig();
    expect(pages.command("/run fit-residuals@1.2.0")).toBe(true);
    const asked = bridge.requests.findLast((made) => made.method === "workflow_describe");
    expect(asked?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0" });
    expect(pages.top()?.kind).toBe("form");
  });
});

describe("Library and run workflow", () => {
  it("lists the four inventories; Enter on a workflow shows its definition, r its form; Enter runs it", async () => {
    const r = await rig();
    void r.pages.open("library");
    expect(methods(r.bridge)).toEqual(["workflow.list", "list_skills", "list_mcp_servers", "get_knowledge"]);
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    await answer(r.bridge, "list_skills", { skills: [{ name: "code", active: true }] });
    await answer(r.bridge, "list_mcp_servers", { servers: [] });
    await answer(r.bridge, "get_knowledge", { patterns: [], lessons: [] });
    expect(r.pages.itemsOf("library").map((one) => one.id)).toEqual(["workflows:fit-residuals@1.2.0", "skills:code"]);
    expect(frame(r)[0]).toBe(" example › Library");
    expect(frame(r)).toContain(" WORKFLOWS (1)");

    // 2026-12-04 (D6): Enter shows the definition first (the classic card).
    r.pages.key("enter");
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "workflow.package", params: { workflow_name: "fit-residuals", version: "1.2.0" } });
    await answer(r.bridge, "workflow.package", { workflow_name: "fit-residuals", version: "1.2.0", steps: [{ name: "pick" }, { name: "fit", depends_on: ["pick"] }] });
    expect(frame(r)[0]).toBe(" example › Library › Workflow fit-residuals");
    expect(frame(r).join("\n")).toContain("how to run");
    expect(frame(r).at(-1)).toContain("r run");
    r.pages.key("r");
    await answer(r.bridge, "workflow_describe", DESCRIBE);
    expect(frame(r)[0]).toBe(" example › Library › Workflow fit-residuals › Run workflow fit-residuals");
    // Enter on an empty required field: refused in the form, nothing sent.
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("workflow.run");
    expect(frame(r).join("\n")).toContain("✗ input is required");
    press(r.pages, [..."data/picks.csv"]);
    r.pages.key("enter");
    const run = r.bridge.requests.findLast((made) => made.method === "workflow.run");
    expect(run?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0", parameters: { input: "data/picks.csv", degree: 1 } });
    await answer(r.bridge, "workflow.run", { execution_id: "wf-1", status: "queued" });
    expect(r.toasts).toEqual(["starting fit-residuals…", "started fit-residuals · wf-1 · queued · /workflow graph wf-1 follows it"]);
    // The form closed; the definition is on screen again.
    expect(r.pages.top()).toMatchObject({ kind: "doc", page: "definition" });
  });

  it("one inventory that fails is a toast; the others are listed", async () => {
    const r = await rig();
    void r.pages.open("library");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    await fail(r.bridge, "list_skills", "boom");
    await answer(r.bridge, "list_mcp_servers", { servers: [] });
    await answer(r.bridge, "get_knowledge", {});
    expect(r.toasts).toEqual(["library: boom"]);
    expect(r.pages.itemsOf("library")).toHaveLength(1);
  });

  it("a failed run is a toast", async () => {
    const r = await rig();
    r.pages.command("/run fit-residuals");
    await answer(r.bridge, "workflow_describe", { ...DESCRIBE, parameter_schema: {} });
    r.pages.key("enter");
    const run = r.bridge.requests.findLast((made) => made.method === "workflow.run");
    expect(run?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0", parameters: {} });
    await fail(r.bridge, "workflow.run", "policy: workflows are off");
    expect(r.toasts.at(-1)).toBe("run of fit-residuals failed: policy: workflows are off");
    expect(r.pages.isOpen()).toBe(false);
  });

  it("a workflow that cannot be described closes its form with a toast", async () => {
    const r = await rig();
    r.pages.command("/run nope");
    await fail(r.bridge, "workflow_describe", "not found");
    expect(r.toasts).toEqual(["workflow nope: not found"]);
    expect(r.pages.isOpen()).toBe(false);
  });

  it("the run page lists workflows only", async () => {
    const r = await rig();
    void r.pages.open("run");
    expect(methods(r.bridge)).toEqual(["workflow.list"]);
  });
});

describe("Settings, Models, Projects", () => {
  const STATE = { session: { model: "glm-5.3", interaction_mode: "chat", venue: "local", web_access: { mode: "off" }, sandbox: { mode: "off" } }, config: { project_id: "example" } };

  it("Model opens the model list; a choice sets it and goes back to Settings", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", STATE);
    r.pages.key("enter");
    expect(frame(r)[0]).toMatch(/^ example › Settings › Models +⠋ loading$/u);
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3" }, { name: "kimi-k3" }], current: "glm-5.3" });
    await answer(r.bridge, "list_up_models", { models: [] });
    press(r.pages, ["down", "enter"]);
    expect(r.bridge.requests.findLast((made) => made.method === "set_model")?.params).toEqual({ model: "kimi-k3" });
    await answer(r.bridge, "set_model", STATE);
    expect(r.toasts).toEqual(["model: kimi-k3 (this session)"]);
    // Back on Settings, which is asked again: its model row changed.
    expect(frame(r)[0]).toMatch(/^ example › Settings +⠋ loading$/u);
    expect(methods(r.bridge).filter((method) => method === "get_state")).toHaveLength(2);
  });

  it("a security setting names its command and changes nothing", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", STATE);
    press(r.pages, ["down", "enter"]);
    expect(r.toasts).toEqual([MODE_HINT]);
    expect(methods(r.bridge)).toEqual(["get_state"]);
  });

  it("Project opens the project list; a choice switches this session's project", async () => {
    const r = await rig();
    void r.pages.open("projects");
    await answer(r.bridge, "project_list", { projects: [{ project_id: "example" }, { project_id: "mouse" }], current: "example" });
    press(r.pages, ["down", "enter"]);
    expect(r.bridge.requests.findLast((made) => made.method === "project_switch")?.params).toEqual({ project_id: "mouse" });
    await answer(r.bridge, "project_switch", { ok: true, project_id: "mouse", note: "selection is tab-scoped" });
    expect(r.toasts).toEqual(["project: mouse · selection is tab-scoped"]);
    expect(r.pages.isOpen()).toBe(false);
  });

  it("Compute: a model row sets the model, another row says what it is", async () => {
    const r = await rig();
    void r.pages.open("compute");
    expect(methods(r.bridge)).toEqual(["list_models", "list_up_models", "list_stoppable_endpoints", "jobs.durable.list", "list_jobs", "get_resources"]);
    await answerCompute(r, { jobs: { jobs: [{ id: "j1", status: "running", task_description: "fit" }] } });
    press(r.pages, ["down", "enter"]);
    expect(r.toasts).toEqual(["fit · j1 · running"]);
    press(r.pages, ["up", "enter"]);
    expect(r.bridge.requests.findLast((made) => made.method === "set_model")?.params).toEqual({ model: "glm-5.3" });
  });
});

describe("documents", () => {
  it("/status draws the readiness and the session", async () => {
    const r = await rig();
    r.pages.command("/status");
    await answer(r.bridge, "get_status", { readiness: { ready: true }, state: { session: {}, config: { credential: "SECRET" } } });
    const shown = frame(r);
    expect(shown[0]).toBe(" example › Status");
    expect(shown.join("\n")).toContain("gateway         ready");
    expect(shown.join("\n")).not.toContain("SECRET");
    expect(shown).toHaveLength(24);
  });

  it("O3/CN6: /status counts the endpoints ready from list_stoppable_endpoints", async () => {
    const r = await rig();
    r.pages.command("/status");
    await answer(r.bridge, "get_status", { readiness: { ready: true }, state: { session: {} } });
    r.pages.key("end");
    expect(frame(r).join("\n")).toContain("not read here");
    await answer(r.bridge, "list_stoppable_endpoints", { endpoints: [{ id: "e1", status: "ready" }, { id: "e2", status: "starting" }] });
    r.pages.key("end");
    expect(frame(r).join("\n")).toContain("endpoints ready 1 of 2");
  });

  it("/log asks for the newest events and scrolls", async () => {
    const r = await rig();
    r.pages.command("/log");
    expect(r.bridge.requests.findLast((made) => made.method === "get_event_log")?.params).toEqual({ limit: 200 });
    const events = Array.from({ length: 60 }, (_, index) => ({ id: index, event_type: "notice", timestamp: "2026-11-27T12:00:00Z", message: `event ${index}` }));
    await answer(r.bridge, "get_event_log", { events });
    // Review UX-S6a-rv: it opens at the newest event; Home goes to the oldest.
    expect(frame(r).join("\n")).toContain("event 59");
    r.pages.key("home");
    expect(frame(r).join("\n")).toContain("event 0\n");
    r.pages.key("end");
    expect(frame(r).join("\n")).toContain("event 59");
    r.pages.key("f5");
    expect(methods(r.bridge).filter((method) => method === "get_event_log")).toHaveLength(2);
  });
});

describe("keys", () => {
  it("escape goes back one page, then closes", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", {});
    r.pages.key("enter");
    r.pages.key("escape");
    expect(frame(r)[0]).toBe(" example › Settings");
    r.pages.key("escape");
    expect(r.pages.isOpen()).toBe(false);
    expect(r.pages.key("x")).toBe(false);
  });

  it("ctrl+c clears a filter, then twice quits", async () => {
    const r = await rig();
    void r.pages.open("run");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    press(r.pages, ["f", "i", "ctrl+c"]);
    expect(r.pages.top()).toMatchObject({ kind: "picker", picker: { filter: "" } });
    expect(r.quits()).toBe(0);
    press(r.pages, ["ctrl+c", "ctrl+c"]);
    expect(r.quits()).toBe(1);
  });

  it("the page is drawn over the Thread, the live line and the dock, with its keys in the footer", async () => {
    const r = await rig();
    void r.pages.open("run");
    expect(frame(r)[1]).toBe(" ⠋ loading…");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    const shown = frame(r, 80, 10);
    expect(shown).toHaveLength(10);
    // Lane ux: the keys of the vocabulary, then the help key that works here.
    expect(shown.at(-1)).toMatch(/ enter open · f5 reload · esc close · f1 help$/u);
    // One prompt row: the page's own, in the composer's place.
    expect(shown.at(-2)).toBe(" › type to filter");
    expect(shown.join("\n")).not.toContain("Message R4");
  });

  it("text from the wire is cleaned before it is stored", async () => {
    const r = await rig();
    void r.pages.open("run");
    await answer(r.bridge, "workflow.list", { workflows: [{ name: "evil\x1b]52;c;Zm9v\x07", description: "\x1b[2Jx" }] });
    const [one] = r.pages.itemsOf("run");
    expect(`${one?.id}${one?.title}${one?.detail}`).not.toMatch(/[\x00-\x1f\x7f-\x9f]/u);
  });

  it("the timeouts are the documented ones", () => {
    expect(PAGE_TIMEOUT_MS).toBe(30_000);
    expect(RUN_TIMEOUT_MS).toBe(60_000);
  });
});

describe("the state of a page's read (lane ux, 2026-12-04)", () => {
  const STATE = { session: { model: "glm-5.3", interaction_mode: "chat" }, config: { project_id: "example" } };

  it("a Settings read that fails says so with the retry key, never `loading…` for ever", async () => {
    const r = await rig();
    void r.pages.open("settings");
    expect(frame(r)[1]).toBe(" ⠋ loading…");
    await fail(r.bridge, "get_state", "bridge timeout");
    const shown = frame(r);
    expect(shown[1]).toBe(" ✗ failed: bridge timeout · f5 retry");
    expect(shown.join("\n")).not.toContain("loading");
    expect(shown[0]).toMatch(/^ example › Settings +✗ failed$/u);
    expect(shown.at(-1)).toMatch(/ f5 retry · esc close · f1 help$/u);
    expect(shown.at(-1)).not.toContain("enter");
    expect(r.pages.errorOf("settings")).toBe("bridge timeout");
    expect(r.toasts).toEqual(["settings: bridge timeout"]);

    // F5 asks again; a read that works clears the failure.
    r.pages.key("f5");
    expect(frame(r)[1]).toBe(" ⠋ loading…");
    await answer(r.bridge, "get_state", STATE);
    expect(r.pages.errorOf("settings")).toBe("");
    expect(frame(r).join("\n")).toContain("glm-5.3");
    expect(frame(r).join("\n")).not.toContain("failed");
    expect(frame(r).at(-1)).toMatch(/ enter open · f5 reload · esc close · f1 help$/u);
  });

  it("a Library whose every source fails is failed, not `nothing in the library yet`", async () => {
    const r = await rig();
    void r.pages.open("library");
    for (const method of ["workflow.list", "list_skills", "list_mcp_servers", "get_knowledge"]) await fail(r.bridge, method, "gateway 502");
    const shown = frame(r).join("\n");
    expect(shown).toContain(" ✗ failed: gateway 502 · f5 retry");
    expect(shown).not.toContain("nothing in the library yet");
    expect(r.toasts).toEqual(["library: gateway 502"]);
  });

  it("a Library that answers with nothing is empty", async () => {
    const r = await rig();
    void r.pages.open("library");
    await answer(r.bridge, "workflow.list", { workflows: [] });
    await answer(r.bridge, "list_skills", { skills: [] });
    await answer(r.bridge, "list_mcp_servers", { servers: [] });
    await answer(r.bridge, "get_knowledge", {});
    expect(frame(r)[1]).toBe(" · nothing in the library yet");
    expect(frame(r).at(-1)).toMatch(/ f5 reload · esc close · f1 help$/u);
  });

  it("a Library with one source down is degraded: the rest is listed under the notice", async () => {
    const r = await rig();
    void r.pages.open("library");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    await fail(r.bridge, "list_skills", "boom");
    await answer(r.bridge, "list_mcp_servers", { servers: [] });
    await answer(r.bridge, "get_knowledge", {});
    const shown = frame(r);
    expect(shown[0]).toMatch(/^ example › Library +⊘ degraded$/u);
    expect(shown[1]).toBe(" ⊘ degraded: 1 of 4 sources did not answer (boom) · f5 retry");
    expect(shown[2]).toBe(" WORKFLOWS (1)");
    expect(shown.at(-1)).toMatch(/ enter open · f5 retry · esc close · f1 help$/u);
  });

  it("rows of an older read stay under `stale` when the next read fails", async () => {
    const r = await rig();
    void r.pages.open("run");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    r.pages.key("f5");
    await fail(r.bridge, "workflow.list", "bridge timeout");
    const shown = frame(r);
    expect(shown[0]).toMatch(/^ example › Run workflow +◦ stale$/u);
    expect(shown[1]).toBe(" ◦ stale: bridge timeout · f5 retry");
    expect(shown.join("\n")).toContain("fit-residuals");
    // The selection is still the first workflow, not the notice.
    r.pages.key("enter");
    expect(r.bridge.requests.findLast((made) => made.method === "workflow_describe")?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0" });
  });

  it("/log that cannot be read is failed, not `no events yet`", async () => {
    const r = await rig();
    void r.pages.open("log");
    await fail(r.bridge, "get_event_log", "no such session");
    const shown = frame(r);
    expect(shown[1]).toBe(" ✗ failed: no such session · f5 retry");
    expect(shown.join("\n")).not.toContain("no events yet");
    expect(shown.at(-1)).toMatch(/ ↑↓ scroll · f5 retry · esc close · f1 help$/u);
    r.pages.key("f5");
    await answer(r.bridge, "get_event_log", { events: [] });
    expect(frame(r)[1]).toBe(" · no events yet");
  });

  it("a failure belongs to the session it happened in", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await fail(r.bridge, "get_state", "bridge timeout");
    void r.runtime.request("load_session", { session_id: "fx-2" });
    await answer(r.bridge, "load_session", initResult({ id: "fx-2", name: "second" }));
    expect(r.pages.errorOf("settings")).toBe("");
    expect(frame(r)[1]).toBe(" ⠋ loading…");
  });

  it("the state row is cut to the width with the retry key kept", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await fail(r.bridge, "get_state", "the bridge did not answer within thirty seconds of the request");
    const row = frame(r, 40)[1] ?? "";
    expect(row.endsWith("… · f5 retry")).toBe(true);
    expect(row.length).toBeLessThanOrEqual(40);
  });
});

describe("the pane frame of a page (lane ux, 2026-12-04)", () => {
  it("Esc says where it goes: back inside a stack, close at the top, clear over a filter", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: { model: "glm-5.3" } });
    expect(frame(r).at(-1)).toMatch(/esc close · f1 help$/u);
    r.pages.key("enter");
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3" }], current: "glm-5.3" });
    await answer(r.bridge, "list_up_models", { models: [] });
    expect(frame(r).at(-1)).toMatch(/ enter choose · f5 reload · esc back · f1 help$/u);
    r.pages.key("g");
    expect(frame(r).at(-1)).toMatch(/esc clear · f1 help$/u);
    expect(frame(r).at(-2)).toBe(" › g");
    r.pages.key("escape");
    expect(frame(r).at(-1)).toMatch(/esc back · f1 help$/u);
  });

  it("a toast keeps its whole text and the mode chip; the keys yield to both (review 2026-12-04)", async () => {
    const r = await rig();
    void r.pages.open("run");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    const base = composeScreen({ view: r.runtime.view(), width: 80, height: 12, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
    expect(rowText(r.pages.page(base, 80, "saved").footer[0]!)).toMatch(/^ saved · chat · ctx 0% +enter open · f5 reload · esc close · f1 help$/u);
    // One key too many for the row: the first key goes, the toast and the mode stay.
    expect(rowText(r.pages.page(base, 80, "model: kimi-k3 (this session)").footer[0]!)).toMatch(/^ model: kimi-k3 \(this session\) · chat · ctx 0% +f5 reload · esc close · f1 help$/u);
    const long = "project bridge accepted mouse, but session reload failed: bridge timeout";
    expect(rowText(r.pages.page(base, 80, long).footer[0]!)).toBe(` ${long} · chat`);
  });

  it("a document page says it is read-only and where its window is", async () => {
    const r = await rig();
    void r.pages.open("log");
    const events = Array.from({ length: 60 }, (_, index) => ({ id: index, event_type: "note", message: `event ${index}` }));
    await answer(r.bridge, "get_event_log", { events });
    const shown = frame(r, 80, 13);
    expect(shown.at(-2)).toBe("   read-only · 51–60 of 60");
    expect(shown.at(-1)).toMatch(/ ↑↓ scroll · f5 reload · esc close · f1 help$/u);
  });

  it("the run form names its field in the prompt row; Esc goes back to the list it came from", async () => {
    const r = await rig();
    void r.pages.open("run");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    r.pages.key("enter");
    expect(frame(r)[1]).toBe(" ⠋ loading fit-residuals…");
    await answer(r.bridge, "workflow_describe", DESCRIBE);
    expect(frame(r).at(-2)).toBe("   type to edit · field 1 of 2");
    expect(frame(r).at(-1)).toMatch(/ enter run · tab next · esc back · f1 help$/u);
    r.pages.key("tab");
    expect(frame(r).at(-2)).toBe("   type to edit · field 2 of 2");
  });

  it("the header carries what needs you on every page", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => T });
    const pages = new PagesController({
      host: {
        request: (m, p, t) => runtime.request(m, p, t),
        view: () => runtime.view(),
        bridge: () => runtime.status,
        exceptions: () => ["umrs down"],
        attention: () => ({ running: 2, needsYou: 1 }),
      },
      now: () => T,
      onChange: () => undefined,
      toast: () => undefined,
    });
    await runtime.start();
    await settle();
    void pages.open("run");
    await answer(bridge, "workflow.list", WORKFLOWS);
    const base = composeScreen({ view: runtime.view(), width: 100, height: 12, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
    const screen = pages.page(base, 100, "");
    expect(rowText(screen.header[0]!)).toMatch(/^ example › Run workflow +2 running · 1 needs you$/u);
    expect(rowText(screen.footer[0]!)).toMatch(/umrs down · enter open · f5 reload · esc close · f1 help$/u);
  });

  it("/log shows the user's clock, not the wire's UTC digits", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => T });
    const pages = new PagesController({
      host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => [] },
      now: () => T,
      onChange: () => undefined,
      toast: () => undefined,
      tzOffsetMin: () => 540,
    });
    await runtime.start();
    await settle();
    void pages.open("log");
    await answer(bridge, "get_event_log", { events: [{ id: 1, event_type: "note", timestamp: "2026-11-27T12:00:03+00:00", message: "hello" }] });
    const base = composeScreen({ view: runtime.view(), width: 80, height: 12, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
    expect(rowText(pages.page(base, 80, "").thread[0]!)).toBe(" 21:00:03  note  hello");
  });
});

describe("adversarial review (UX-S6a-rv)", () => {
  it("a line whose first word names an Object member is a message, not a page verb", async () => {
    const { bridge, pages } = await rig();
    for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(pages.command(`${word} injection, please explain`)).toBe(false);
    }
    expect(pages.isOpen()).toBe(false);
    expect(methods(bridge)).toEqual([]);
  });

  it("a session switch reloads the open page; the old session's rows are not drawn", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: { model: "model-of-a" } });
    expect(frame(r).join("\n")).toContain("model-of-a");
    void r.runtime.request("load_session", { session_id: "fx-2" });
    await answer(r.bridge, "load_session", initResult({ id: "fx-2", name: "second" }));
    expect(frame(r).join("\n")).not.toContain("model-of-a");
    expect(methods(r.bridge).filter((method) => method === "get_state")).toHaveLength(2);
    await answer(r.bridge, "get_state", { session: { model: "model-of-b" } });
    expect(frame(r).join("\n")).toContain("model-of-b");
  });

  it("a reply asked for by the session before a switch is dropped", async () => {
    const r = await rig();
    void r.pages.open("log");
    const old = r.bridge.requests.findLast((made) => made.method === "get_event_log");
    void r.runtime.request("load_session", { session_id: "fx-2" });
    await answer(r.bridge, "load_session", initResult({ id: "fx-2", name: "second" }));
    expect(r.pages.isOpen()).toBe(true);
    old?.resolve({ events: [{ id: 1, event_type: "old_session_event", message: "from the old session" }] });
    await settle();
    await settle();
    expect(frame(r).join("\n")).not.toContain("from the old session");
  });

  it("/log opens at its newest event (the server sends the oldest first); up scrolls back", async () => {
    const r = await rig();
    void r.pages.open("log");
    const events = Array.from({ length: 60 }, (_, index) => ({ id: index, event_type: "note", message: `event-${index}-end` }));
    await answer(r.bridge, "get_event_log", { events });
    const shown = frame(r).join("\n");
    expect(shown).toContain("event-59-end");
    expect(shown).not.toContain("event-0-end");
    r.pages.key("up");
    expect(frame(r).join("\n")).not.toContain("event-59-end");
    expect(frame(r).join("\n")).toContain("event-58-end");
  });

  it("ctrl+c in the run form clears the field's text first (as the composer and a filter), then twice quits", async () => {
    const r = await rig();
    r.pages.command("/run fit-residuals");
    await answer(r.bridge, "workflow_describe", DESCRIBE);
    press(r.pages, ["d", "a", "t", "a", "ctrl+c"]);
    const top = r.pages.top();
    expect(top?.kind === "form" ? top.form?.fields[0]?.value : "?").toBe("");
    expect(r.toasts).toEqual([]);
    press(r.pages, ["ctrl+c", "ctrl+c"]);
    expect(r.quits()).toBe(1);
  });
});

describe("shell2 parity of the pages (lane L5, 2026-12-04)", () => {
  const DURABLE = { jobs: [{ job_id: "fx-job-1", job_type: "step", status: "running" }], total: 1 };

  it("PG1: the footer names enter only on a row that acts on it", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { resources: { resources: { cpu: { percent: 3 } } } });
    expect(frame(r).at(-1)).toMatch(/ enter choose · f5 reload · esc close · f1 help$/u);
    r.pages.key("down");
    expect(frame(r).at(-1)).not.toContain("enter");
    expect(frame(r).at(-1)).toMatch(/ f5 reload · esc close · f1 help$/u);
  });

  it("O1: . on a UMRS job offers stop; stop sends the classic /job cancel", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { durable: DURABLE });
    r.pages.key("down");
    expect(frame(r).at(-1)).toContain(". actions");
    r.pages.key(".");
    expect(frame(r)[0]).toBe(" example › Compute › Actions fx-job-1");
    r.pages.key("enter");
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "dispatch_slash_command", params: { command: "/job cancel fx-job-1" } });
    await answer(r.bridge, "dispatch_slash_command", { handled: true, output: [{ kind: "info", text: "cancelling fx-job-1" }] });
    expect(r.toasts).toEqual(["/job cancel fx-job-1…", "cancelling fx-job-1"]);
  });

  it("O1: Enter on a UMRS job opens its view through the host; without the host it is not enterable", async () => {
    const opened: string[] = [];
    const r = await rig({ openTaskView: (verb, taskId) => void opened.push(`${verb} ${taskId}`) });
    void r.pages.open("compute");
    await answerCompute(r, { durable: DURABLE });
    press(r.pages, ["down", "enter"]);
    expect(opened).toEqual(["logs job:fx-job-1"]);
    expect(r.pages.isOpen()).toBe(false);
    const bare = await rig();
    void bare.pages.open("compute");
    await answerCompute(bare, { durable: DURABLE });
    expect(bare.pages.itemsOf("compute").find((one) => one.id === "jobs:fx-job-1")?.enterable).toBe(false);
  });

  it("O2: stopping an endpoint is confirmed on its own row and sends /endpoint down", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { endpoints: { endpoints: [{ id: "ep-7", label: "glm", status: "running" }] } });
    press(r.pages, ["down", "."]);
    expect(frame(r).join("\n")).toMatch(/stop endpoint ep-7 +enter confirms: its model goes down/u);
    expect(methods(r.bridge)).not.toContain("dispatch_slash_command");
    r.pages.key("enter");
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "dispatch_slash_command", params: { command: "/endpoint down ep-7" } });
  });

  it("O4: /models offers a model served right now beside the gateway's", async () => {
    const r = await rig();
    void r.pages.open("models");
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3" }], current: "glm-5.3" });
    await answer(r.bridge, "list_up_models", { models: [{ name: "fixture-model", running: true }] });
    expect(r.pages.itemsOf("models").map((one) => one.id)).toEqual(["models:glm-5.3", "models:fixture-model"]);
  });

  it("O5: a Console row of Settings runs its command through the host", async () => {
    const lines: string[] = [];
    const r = await rig({ runCommand: (line) => void lines.push(line) });
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: {} });
    press(r.pages, ["down", "down", "down", "down", "down", "down", "enter"]);
    expect(lines).toEqual(["/theme"]);
    expect(r.pages.isOpen()).toBe(false);
  });

  it("P10: /log lists the console's own notices after the events", async () => {
    const r = await rig({ notices: () => [{ at: T, text: "bridge reconnected" }] });
    r.pages.command("/log");
    await answer(r.bridge, "get_event_log", { events: [] });
    const shown = frame(r).join("\n");
    expect(shown).toContain("Console notices (1)");
    expect(shown).toContain("bridge reconnected");
  });
});
