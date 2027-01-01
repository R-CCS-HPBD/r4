/**
 * The pages as the shell holds them (src/shell2/pages/controller.ts, lane
 * UX-S6a): the journeys of the old Settings pane and of the classic list
 * overlays, against a real runtime over the fake bridge. Runs once every
 * module of the lane is in (tasks ux-s6a-01..08).
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { PAGE_TIMEOUT_MS, type PagesHost, PagesController, RUN_TIMEOUT_MS } from "../../src/shell2/pages/controller";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { initialNav } from "../../src/shell2/state/nav";
import { DOC_HINT_MS, DOC_KEYS_HINT } from "../../src/shell2/pages/doc";
import { FakeBridge, initResult, settle } from "../shell2/helpers";


const T = Date.UTC(2026, 10, 27, 12, 0, 0);

interface Rig {
  bridge: FakeBridge;
  runtime: SessionRuntime;
  pages: PagesController;
  toasts: string[];
  quits: () => number;
  /** Toasts the pages took back. */
  cleared: string[];
  /** Move the pages' clock on. */
  wait: (ms: number) => void;
}

async function rig(extra: Partial<PagesHost> = {}): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const cleared: string[] = [];
  let quits = 0;
  let clock = T;
  const pages = new PagesController({
    host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions(), ...extra },
    now: () => clock,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
    clearToast: (text) => cleared.push(text),
    quit: () => (quits += 1),
  });
  await runtime.start();
  await settle();
  return { bridge, runtime, pages, toasts, quits: () => quits, cleared, wait: (ms) => void (clock += ms) };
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
    // 2026-12-24: the page's own reads beside the readiness (sources, models, quota, web search, circles, this machine).
    expect(methods(bridge)).toEqual(["get_status", "list_stoppable_endpoints", "get_resources", "search_server.status", "source.list_remote", "list_models", "quota.units", "circles.list"]);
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
  // 2026-12-30: the Library listed every workflow above the skills, so
  // `/skills` and `/mcp` showed them and `/workflow` (Tasks) showed none.
  it("the Library lists skills, MCP servers and knowledge: no workflow, and no read of them", async () => {
    const r = await rig();
    void r.pages.open("library");
    expect(methods(r.bridge)).toEqual(["list_skills", "list_mcp_servers", "get_knowledge"]);
    await answer(r.bridge, "list_skills", { skills: [{ name: "code", active: true }] });
    await answer(r.bridge, "list_mcp_servers", { servers: [{ name: "files", status: "ok", source: "user-config" }] });
    await answer(r.bridge, "get_knowledge", { patterns: [], lessons: [] });
    expect(r.pages.itemsOf("library").map((one) => one.id)).toEqual(["skills:code", "mcp:user-config/files"]);
    expect(frame(r)[0]).toBe(" example › Library");
    expect(frame(r).join("\n")).not.toContain("WORKFLOWS");
  });

  it("/workflow is the Workflows page: the session's project first, other projects folded under one row", async () => {
    const r = await rig();
    expect(r.pages.command("/workflow")).toBe(true);
    expect(methods(r.bridge)).toEqual(["workflow.list"]);
    await answer(r.bridge, "workflow.list", {
      workflows: [
        { workflow_name: "picks-track", version: "0.6.1", scope: "user", access: ["project:geo-lab"] },
        { workflow_name: "demo-hello", version: "1.0.0", scope: "system" },
        { workflow_name: "scratch", version: "0.1.0", scope: "user", access: [] },
        { workflow_name: "fit-residuals", version: "1.2.0", scope: "user", access: ["project:example"] },
      ],
    });
    expect(frame(r)[0]).toBe(" example › Workflows");
    expect(r.pages.itemsOf("workflows").map((one) => `${one.group} ${one.title}`)).toEqual([
      "project fit-residuals",
      "yours scratch",
      "system demo-hello",
      "elsewhere 1 workflow folded",
    ]);
    const shown = frame(r).join("\n");
    expect(shown).toContain(" THIS PROJECT (1)");
    expect(shown).not.toContain("   picks-track");
    // The folded row names what it stands for, so a filter finds it by name.
    press(r.pages, [..."picks"]);
    expect(frame(r).join("\n")).toContain("1 workflow folded");
    r.pages.key("enter");
    expect(r.pages.itemsOf("workflows").map((one) => one.title)).toContain("picks-track");
    expect(r.pages.itemsOf("workflows").find((one) => one.title === "picks-track")?.right).toBe("geo-lab");
    // "Run workflow" lists the same rows.
    expect(r.pages.itemsOf("run")).toEqual(r.pages.itemsOf("workflows"));
    // Enter on the row again folds them away; no second read was needed.
    press(r.pages, ["ctrl+u", "end", "enter"]);
    expect(r.pages.itemsOf("workflows").map((one) => one.title)).not.toContain("picks-track");
    expect(methods(r.bridge)).toEqual(["workflow.list"]);
  });

  it("Enter on a workflow shows its definition, r its form; Enter runs it", async () => {
    const r = await rig();
    void r.pages.open("workflows");
    expect(methods(r.bridge)).toEqual(["workflow.list"]);
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    expect(r.pages.itemsOf("workflows").map((one) => one.id)).toEqual(["workflows:fit-residuals@1.2.0"]);
    expect(frame(r)[0]).toBe(" example › Workflows");
    expect(frame(r)).toContain(" YOURS (1)");

    // 2026-12-04 (D6): Enter shows the definition first (the classic card).
    r.pages.key("enter");
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "workflow.package", params: { workflow_name: "fit-residuals", version: "1.2.0" } });
    await answer(r.bridge, "workflow.package", { workflow_name: "fit-residuals", version: "1.2.0", steps: [{ name: "pick" }, { name: "fit", depends_on: ["pick"] }] });
    expect(frame(r)[0]).toBe(" example › Workflows › Workflow fit-residuals");
    expect(frame(r).join("\n")).toContain("how to run");
    expect(frame(r).at(-1)).toContain("r run");
    r.pages.key("r");
    await answer(r.bridge, "workflow_describe", DESCRIBE);
    expect(frame(r)[0]).toBe(" example › Workflows › Workflow fit-residuals › Run workflow fit-residuals");
    // Enter on an empty required field: refused in the form, nothing sent.
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("workflow.run");
    expect(frame(r).join("\n")).toContain("✗ input is required");
    press(r.pages, [..."data/picks.csv"]);
    // 2026-12-30 (rubric-05): Enter shows what would start; the second starts it.
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("workflow.run");
    expect(frame(r).join("\n")).toContain("Start fit-residuals @1.2.0?");
    r.pages.key("enter");
    const run = r.bridge.requests.findLast((made) => made.method === "workflow.run");
    // 2026-12-24 (audit WJ-05): the run is started under the session's project.
    expect(run?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0", parameters: { input: "data/picks.csv", degree: 1 }, project_id: "example" });
    await answer(r.bridge, "workflow.run", { execution_id: "wf-1", status: "queued" });
    expect(r.toasts).toEqual(["starting fit-residuals…", "started fit-residuals · wf-1 · queued · /workflow graph wf-1 follows it"]);
    // The form closed; the definition is on screen again.
    expect(r.pages.top()).toMatchObject({ kind: "doc", page: "definition" });
  });

  it("2026-12-24 (lane runs): a route to the workflows with a name opens that version's definition page; Esc closes it", async () => {
    const r = await rig();
    expect(r.pages.openRoute("workflows", "fit-residuals@1.2.0")).toBe(true);
    // The definition is read, with the version named; the inventories are not.
    expect(methods(r.bridge)).toEqual(["workflow.package"]);
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "workflow.package", params: { workflow_name: "fit-residuals", version: "1.2.0" } });
    await answer(r.bridge, "workflow.package", { workflow_name: "fit-residuals", version: "1.2.0", steps: [{ name: "pick" }, { name: "fit", depends_on: ["pick"] }] });
    expect(r.pages.top()).toMatchObject({ kind: "doc", page: "definition" });
    expect(frame(r)[0]).toBe(" example › Workflow fit-residuals");
    expect(frame(r).join("\n")).toContain("how to run");
    r.pages.key("escape");
    expect(r.pages.isOpen()).toBe(false);

    // Without a version the server's current one is asked for; without a target the list opens.
    r.pages.openRoute("workflows", "fit-residuals");
    expect(r.bridge.requests.at(-1)?.params).toEqual({ workflow_name: "fit-residuals" });
    r.pages.close();
    r.pages.openRoute("workflows");
    expect(r.pages.top()).toMatchObject({ kind: "picker", page: "workflows" });
  });

  it("one inventory that fails is a toast; the others are listed", async () => {
    const r = await rig();
    void r.pages.open("library");
    await fail(r.bridge, "list_skills", "boom");
    await answer(r.bridge, "list_mcp_servers", { servers: [{ name: "files", status: "ok", source: "user-config" }] });
    await answer(r.bridge, "get_knowledge", {});
    expect(r.toasts).toEqual(["library: boom"]);
    expect(r.pages.itemsOf("library")).toHaveLength(1);
  });

  it("a failed run is a toast", async () => {
    const r = await rig();
    r.pages.command("/run fit-residuals");
    await answer(r.bridge, "workflow_describe", { ...DESCRIBE, parameter_schema: {} });
    press(r.pages, ["enter", "enter"]);
    const run = r.bridge.requests.findLast((made) => made.method === "workflow.run");
    expect(run?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0", parameters: {}, project_id: "example" });
    await fail(r.bridge, "workflow.run", "policy: workflows are off");
    expect(r.toasts.at(-1)).toBe("run of fit-residuals did not start: policy: workflows are off · /run fit-residuals@1.2.0 opens the form again");
    expect(r.pages.isOpen()).toBe(false);
  });

  const PACKAGE = {
    workflow_name: "fit-residuals",
    version: "1.2.0",
    steps: [{ name: "fit", entrypoint: "steps/fit.py" }],
    files: [{ path: "steps/fit.py", content: 'def run(config):\n    region = config["api_region"]\n    files = config["input_files"]\n' }],
  };

  it("2026-12-24 (WJ-05, WJ-07, WJ-06): the form names the project and asks for what the package reads beyond its schema", async () => {
    const r = await rig();
    r.pages.command("/run fit-residuals");
    // The package is read beside the description; the form does not wait for it.
    expect(methods(r.bridge)).toEqual(["workflow.package", "workflow_describe"]);
    expect(r.bridge.requests.find((made) => made.method === "workflow.package")?.params).toEqual({ workflow_name: "fit-residuals" });
    await answer(r.bridge, "workflow_describe", DESCRIBE);
    expect(frame(r).join("\n")).toContain(" project example");
    expect(frame(r).join("\n")).not.toContain("api_region");
    await answer(r.bridge, "workflow.package", PACKAGE);
    const text = frame(r).join("\n");
    expect(text).toContain("api_region");
    expect(text).toContain("input files");
    // A required parameter the schema does not list is asked for.
    press(r.pages, [..."data/picks.csv"]);
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("workflow.run");
    expect(frame(r).join("\n")).toContain("✗ api_region is required");
  });

  it("2026-12-24 (WJ-07): a package that answers first, or not at all, leaves a usable form", async () => {
    const first = await rig();
    first.pages.command("/run fit-residuals");
    await answer(first.bridge, "workflow.package", PACKAGE);
    await answer(first.bridge, "workflow_describe", DESCRIBE);
    expect(frame(first).join("\n")).toContain("api_region");

    const none = await rig();
    none.pages.command("/run fit-residuals");
    await fail(none.bridge, "workflow.package", "not found");
    await answer(none.bridge, "workflow_describe", DESCRIBE);
    expect(none.toasts).toEqual([]);
    expect(frame(none).join("\n")).toContain("input");
    expect(frame(none).join("\n")).not.toContain("api_region");
    // A package that answers after the form closed changes nothing and does not throw.
    const late = await rig();
    late.pages.command("/run fit-residuals");
    await answer(late.bridge, "workflow_describe", DESCRIBE);
    late.pages.key("escape");
    await answer(late.bridge, "workflow.package", PACKAGE);
    expect(late.pages.isOpen()).toBe(false);
  });

  it("2026-12-24 (WJ-18): a started run opens its viewer in place of the pages; without viewers the toast says how to follow it", async () => {
    const opened: string[] = [];
    const r = await rig({ openRun: (id) => opened.push(id) });
    r.pages.command("/run fit-residuals");
    await answer(r.bridge, "workflow_describe", { ...DESCRIBE, parameter_schema: {} });
    press(r.pages, ["enter", "enter"]);
    await answer(r.bridge, "workflow.run", { execution_id: "wf-1", status: "queued" });
    expect(opened).toEqual(["wf-1"]);
    expect(r.pages.isOpen()).toBe(false);
    expect(r.toasts).toEqual(["starting fit-residuals…", "started fit-residuals · wf-1 · queued"]);

    // A reply without an id opens nothing and keeps the page under the form.
    const bare = await rig({ openRun: (id) => opened.push(id) });
    void bare.pages.open("library");
    bare.pages.command("/run fit-residuals");
    await answer(bare.bridge, "workflow_describe", { ...DESCRIBE, parameter_schema: {} });
    press(bare.pages, ["enter", "enter"]);
    await answer(bare.bridge, "workflow.run", { status: "queued" });
    expect(opened).toEqual(["wf-1"]);
    expect(bare.toasts.at(-1)).toBe("started fit-residuals · queued");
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

  it("a security setting opens its own page and changes nothing (2026-12-24, IC-15: it named a command in a toast)", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", STATE);
    press(r.pages, ["down", "enter"]);
    expect(r.toasts).toEqual([]);
    // Only reads: the snapshot, and the search server's state for its row.
    expect(methods(r.bridge)).toEqual(["search_server.status", "get_state"]);
    const rows = frame(r);
    expect(rows[0]).toMatch(/Settings › Mode$/u);
    expect(rows[1]).toBe(" What each mode runs without asking");
    expect(rows.join("\n")).toContain("read-only tools run; every other tool asks (card)");
    press(r.pages, ["escape"]);
    expect(frame(r)[0]).toMatch(/Settings$/u);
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
    // 2026-12-24: `get_state` fills in an endpoint's tier and times; the page does not wait for it.
    expect(methods(r.bridge)).toEqual(["get_state", "list_models", "list_up_models", "list_stoppable_endpoints", "jobs.durable.list", "list_jobs", "get_resources"]);
    await answerCompute(r, { jobs: { jobs: [{ id: "j1", status: "running", task_description: "fit" }] } });
    // The row that starts an endpoint sits between the models and the jobs.
    press(r.pages, ["down", "down", "enter"]);
    // 2026-12-31: this host opens no job page, so Enter on the session's job
    // shows what the row can still do (its log, stop); it said its words before.
    expect(r.toasts).toEqual([]);
    const actions = frame(r).join("\n");
    expect(actions).toContain("job j1: the end of its output");
    expect(actions).not.toContain("its state; log and stop are there too");
    press(r.pages, ["escape", "up", "up", "enter"]);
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

  // UX review 2026-12-30 (persona-23): `j`, `k`, `G` and `q` did nothing
  // on `/status`, and nothing said so.
  it("a letter typed on a read-only document gets one line that names the keys, again once that line has gone", async () => {
    const r = await rig();
    r.pages.command("/status");
    await answer(r.bridge, "get_status", { readiness: { ready: true }, state: { session: {} } });
    const before = frame(r);
    press(r.pages, ["j"]);
    expect(r.toasts).toEqual(["this page scrolls with ↑↓ PgUp PgDn · esc closes"]);
    press(r.pages, ["k", "G", "q", "space"]);
    expect(r.toasts).toHaveLength(1);
    expect(frame(r)).toEqual(before);
    // The keys that work say nothing.
    press(r.pages, ["down", "pagedown", "home", "f5"]);
    expect(r.toasts).toHaveLength(1);
    // Review of persona-23: the line is on screen for two seconds, and a
    // letter after that was silent again. It is said once more, not on
    // every key (each saying is a row of /log).
    r.wait(DOC_HINT_MS - 1);
    press(r.pages, ["G"]);
    expect(r.toasts).toHaveLength(1);
    r.wait(1);
    press(r.pages, ["G", "q", "?"]);
    expect(r.toasts).toHaveLength(2);
    // Esc closes the page and takes the line with it.
    expect(r.cleared).toEqual([]);
    press(r.pages, ["escape"]);
    expect(r.pages.isOpen()).toBe(false);
    expect(r.cleared).toEqual([DOC_KEYS_HINT]);
    // Opened again, it says it at once.
    r.pages.command("/status");
    press(r.pages, ["q"]);
    expect(r.toasts).toEqual([DOC_KEYS_HINT, DOC_KEYS_HINT, DOC_KEYS_HINT]);
    // Closed from outside (Ctrl+K, a key the shell hands on): the same.
    r.pages.close();
    expect(r.cleared).toEqual([DOC_KEYS_HINT, DOC_KEYS_HINT]);
  });

  it("a list page that closes takes back no toast of a document", async () => {
    const r = await rig();
    void r.pages.open("settings");
    r.pages.close();
    expect(r.cleared).toEqual([]);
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
    for (const method of ["list_skills", "list_mcp_servers", "get_knowledge"]) await fail(r.bridge, method, "gateway 502");
    const shown = frame(r).join("\n");
    expect(shown).toContain(" ✗ failed: gateway 502 · f5 retry");
    expect(shown).not.toContain("nothing in the library yet");
    expect(r.toasts).toEqual(["library: gateway 502"]);
  });

  it("a Library that answers with nothing is empty", async () => {
    const r = await rig();
    void r.pages.open("library");
    await answer(r.bridge, "list_skills", { skills: [] });
    await answer(r.bridge, "list_mcp_servers", { servers: [] });
    await answer(r.bridge, "get_knowledge", {});
    expect(frame(r)[1]).toBe(" · nothing in the library yet");
    expect(frame(r).at(-1)).toMatch(/ f5 reload · esc close · f1 help$/u);
  });

  it("a Library with one source down is degraded: the rest is listed under the notice", async () => {
    const r = await rig();
    void r.pages.open("library");
    await fail(r.bridge, "list_skills", "boom");
    await answer(r.bridge, "list_mcp_servers", { servers: [{ name: "files", status: "ok", source: "registry" }] });
    await answer(r.bridge, "get_knowledge", {});
    const shown = frame(r);
    expect(shown[0]).toMatch(/^ example › Library +⊘ degraded$/u);
    expect(shown[1]).toBe(" ⊘ degraded: 1 of 3 sources did not answer (boom) · f5 retry");
    expect(shown[2]).toBe(" MCP SERVERS (1)");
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

  // 2026-12-30 (UX review rubric-06): the reason was cut with `…` and could
  // be read nowhere; it wraps, and the retry key is still there.
  it("a state row wider than the page wraps: the reason is whole and the retry key kept", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await fail(r.bridge, "get_state", "the bridge did not answer within thirty seconds of the request");
    const rows = frame(r, 40).slice(1, 5);
    expect(rows[0]).toBe(" ✗ failed: the bridge did not answer");
    const said = rows.join(" ").replace(/\s+/gu, " ");
    expect(said).toContain("failed: the bridge did not answer within thirty seconds of the request · f5 retry");
    expect(said).not.toContain("…");
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(40);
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
    // 2026-12-24 (IC-05): a model row has a verb (set as default), so the footer names `. actions`.
    expect(frame(r).at(-1)).toMatch(/ enter choose · \. actions · esc back · f1 help$/u);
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

  it("a document page says what its prompt row is and where its window is (2026-12-24: /log's is a filter)", async () => {
    const r = await rig();
    void r.pages.open("log");
    const events = Array.from({ length: 60 }, (_, index) => ({ id: index, event_type: "note", message: `event ${index}` }));
    await answer(r.bridge, "get_event_log", { events });
    const shown = frame(r, 80, 13);
    expect(shown.at(-2)).toBe("   type to filter (words, tool:, failed) · 51–60 of 60");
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
    expect(frame(r).at(-1)).toMatch(/ tab next · enter review · esc back · f1 help$/u);
    r.pages.key("tab");
    // The second field holds its default: typing replaces it (persona-11).
    expect(frame(r).at(-2)).toBe("   type to replace the default · field 2 of 2");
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
    expect(frame(r).at(-1)).toMatch(/ enter choose · \. actions · esc close · f1 help$/u);
    // Past the row that starts an endpoint (it acts) to the CPU row (it does not).
    press(r.pages, ["down", "down"]);
    expect(frame(r).at(-1)).not.toContain("enter");
    expect(frame(r).at(-1)).toMatch(/ f5 reload · esc close · f1 help$/u);
  });

  it("O1: . on a UMRS job offers stop; stop sends the classic /job cancel", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { durable: DURABLE });
    press(r.pages, ["down", "down"]);
    expect(frame(r).at(-1)).toContain(". actions");
    r.pages.key(".");
    expect(frame(r)[0]).toBe(" example › Compute › Actions fx-job-1");
    // 2026-12-25: it asks first; the first answer leaves the job alone.
    press(r.pages, ["enter"]);
    expect(methods(r.bridge)).not.toContain("dispatch_slash_command");
    expect(frame(r).join("\n")).toMatch(/no, leave it[^]*stop +stop this job\? +enter confirms/u);
    press(r.pages, ["down", "enter"]);
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "dispatch_slash_command", params: { command: "/job cancel fx-job-1" } });
    await answer(r.bridge, "dispatch_slash_command", { handled: true, output: [{ kind: "info", text: "cancelling fx-job-1" }] });
    expect(r.toasts).toEqual(["/job cancel fx-job-1…", "cancelling fx-job-1"]);
  });

  it("O1: Enter on a UMRS job opens its view through the host; without the host it is not enterable", async () => {
    const opened: string[] = [];
    const r = await rig({ openRun: (id) => void opened.push(id) });
    void r.pages.open("compute");
    await answerCompute(r, { durable: DURABLE });
    press(r.pages, ["down", "down", "enter"]);
    // 2026-12-25: by the job's id, which reads a job that is no Task here.
    expect(opened).toEqual(["job:fx-job-1"]);
    expect(r.pages.isOpen()).toBe(false);
    const bare = await rig();
    void bare.pages.open("compute");
    await answerCompute(bare, { durable: DURABLE });
    expect(bare.pages.itemsOf("compute").find((one) => one.id === "jobs:fx-job-1")?.enterable).toBe(false);
  });

  it("UX review 2026-12-30 (persona-12): a job the agent started in the session opens on Enter and has an action", async () => {
    const opened: string[] = [];
    const r = await rig({ openRun: (id) => void opened.push(id) });
    void r.pages.open("compute");
    await answerCompute(r, { jobs: { jobs: [{ id: "job-1", status: "running", task_description: "train the picker" }] } });
    press(r.pages, [..."train"]);
    const shown = frame(r);
    expect(shown.join("\n")).toContain("BACKGROUND JOBS (THIS SESSION) (1)");
    // The footer named neither key, and both did nothing.
    expect(shown.at(-1)).toMatch(/ enter open · \. actions · esc clear · f1 help$/u);
    r.pages.key(".");
    const actions = frame(r).join("\n");
    expect(actions).toContain("▌ open      job job-1: its state; log and stop are there too");
    expect(actions).toContain("  log       job job-1: the end of its output");
    expect(actions).toMatch(/ {3}stop {6}job job-1 +asks first/u);
    r.pages.key("enter");
    expect(opened).toEqual(["job:job-1"]);
    void r.pages.open("compute");
    await answerCompute(r, { jobs: { jobs: [{ id: "job-1", status: "running", task_description: "train the picker" }] } });
    press(r.pages, [..."train", "enter"]);
    expect(opened).toEqual(["job:job-1", "job:job-1"]);
  });

  it("2026-12-31: on a host that cannot open a job, a session job keeps log and stop; only open goes", async () => {
    const logs: string[] = [];
    const r = await rig({ openJobLog: (id) => void logs.push(id) });
    void r.pages.open("compute");
    await answerCompute(r, { jobs: { jobs: [{ id: "job-1", status: "running", task_description: "train the picker" }] } });
    press(r.pages, [..."train", "."]);
    const actions = frame(r).join("\n");
    expect(actions).not.toContain("its state; log and stop are there too");
    expect(actions).toContain("▌ log       job job-1: the end of its output");
    expect(actions).toMatch(/ {3}stop {6}job job-1 +asks first/u);
    r.pages.key("enter");
    expect(logs).toEqual(["job-1"]);
  });

  it("persona-12: a session job's log opens in the log viewer; stop asks once, names the job, and says what the bridge answered", async () => {
    const logs: string[] = [];
    const r = await rig({ openRun: () => undefined, openJobLog: (id) => void logs.push(id) });
    const jobs = { jobs: { jobs: [{ id: "job-1", status: "running", task_description: "train the picker" }] } };
    const toRow = async (): Promise<void> => {
      void r.pages.open("compute");
      await answerCompute(r, jobs);
      press(r.pages, [..."train", "."]);
    };
    await toRow();
    press(r.pages, ["down", "enter"]);
    expect(logs).toEqual(["job-1"]);
    // Stop: one Enter asks, with the harmless answer first; nothing is sent yet.
    await toRow();
    press(r.pages, ["down", "down", "enter"]);
    const asked = frame(r).join("\n");
    expect(asked).toContain("job job-1: its process is ended");
    expect(methods(r.bridge)).not.toContain("stop_job");
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("stop_job");
    await toRow();
    press(r.pages, ["down", "down", "enter", "down", "enter"]);
    expect(r.bridge.requests.findLast((made) => made.method === "stop_job")?.params).toEqual({ job_id: "job-1" });
    await answer(r.bridge, "stop_job", { stopped: true, job_id: "job-1" });
    expect(r.toasts.at(-1)).toBe("job job-1 stopped");
    await toRow();
    press(r.pages, ["down", "down", "enter", "down", "enter"]);
    await answer(r.bridge, "stop_job", { stopped: false, job_id: "job-1" });
    expect(r.toasts.at(-1)).toBe("job job-1 was not running: nothing was stopped");
  });

  it("the page a viewer took the place of comes back with its filter and its cursor (2026-12-25)", async () => {
    const r = await rig({ openRun: () => undefined });
    void r.pages.open("compute");
    await answerCompute(r, { durable: DURABLE });
    expect(r.pages.parked()).toBe(false);
    press(r.pages, ["f", "x", "down", "enter"]);
    expect(r.pages.isOpen()).toBe(false);
    expect(r.pages.parked()).toBe(true);
    const selected = (): unknown => (r.pages.top() as { picker: unknown }).picker;
    r.pages.restore();
    expect(r.pages.top()?.page).toBe("compute");
    expect(selected()).toMatchObject({ filter: "fx" });
    expect((selected() as { selectedId: string }).selectedId).toStartWith("jobs:fx-job-");
    expect(r.pages.parked()).toBe(false);
  });

  it("`.` on a row without an action says so; a filter can still hold a dot (2026-12-25)", async () => {
    const r = await rig();
    void r.pages.open("models");
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3@lab" }], current: "", problems: [{ source: "lab-b", error: "refused" }] });
    await answer(r.bridge, "list_up_models", { models: [] });
    expect(frame(r).at(-1)).toContain("enter open");
    r.pages.key(".");
    expect(r.toasts.at(-1)).toBe("this row has no action");
    expect(r.pages.top()).toMatchObject({ page: "models", picker: { filter: "" } });
    press(r.pages, ["r", "e", "f", "."]);
    expect(r.pages.top()).toMatchObject({ page: "models", picker: { filter: "ref." } });
    press(r.pages, ["escape", "g", "l", "m"]);
    expect(frame(r).at(-1)).toContain("enter choose · . actions · esc clear");
    r.pages.key(".");
    expect(frame(r).join("\n")).toContain("set as default");
  });

  it("Compute names what Enter does on each kind of row (2026-12-25)", async () => {
    const r = await rig({ openRun: () => undefined });
    void r.pages.open("compute");
    await answerCompute(r, { models: { models: [{ name: "glm" }], current: "glm" }, durable: DURABLE, endpoints: { endpoints: [{ id: "ep-7", label: "x", status: "running" }] } });
    const footers: string[] = [];
    for (let row = 0; row < 4; row += 1) {
      footers.push(frame(r).at(-1) ?? "");
      r.pages.key("down");
    }
    expect(footers.map((text) => /enter \w+/u.exec(text)?.[0])).toEqual(["enter choose", "enter open", "enter open", "enter open"]);
  });

  it("O2: stopping an endpoint is confirmed on its own row and sends /endpoint down", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { endpoints: { endpoints: [{ id: "ep-7", label: "glm", status: "running" }] } });
    press(r.pages, ["down", "."]);
    // 2026-12-24: the verb is the title and the words the detail (the title was cut to `stop…` beside the chat).
    expect(frame(r).join("\n")).toMatch(/stop +endpoint ep-7: its model goes down +asks first/u);
    r.pages.key("enter");
    expect(frame(r).join("\n")).toMatch(/stop +stop it\? its model goes down for all +enter confirms/u);
    expect(methods(r.bridge)).not.toContain("dispatch_slash_command");
    press(r.pages, ["down", "enter"]);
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

describe("next-shell parity wave (lane pages, 2026-12-24)", () => {
  const ENDPOINTS = { endpoints: [{ id: "ep-1", label: "ep-1  ready  model=fx-m backend=vllm fx-node:8000", status: "ready" }] };
  const at = (ms: number): string => new Date(T + ms).toISOString();
  const SNAPSHOT = { active_endpoints: [{ instance_id: "ep-1", tier: "shared", owner_type: "project", url: "http://fx-node:8000/v1", created_at: at(-300_000), ready_at: at(-258_000), expires_at: at(47 * 60_000) }] };

  it("IC-01: Enter on an endpoint opens its page; the snapshot fills in tier, url and times when it answers", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { endpoints: ENDPOINTS });
    press(r.pages, ["down", "enter"]);
    expect(frame(r)[0]).toMatch(/Compute › Endpoint ep-1/u);
    await answer(r.bridge, "list_stoppable_endpoints", ENDPOINTS);
    let rows = frame(r);
    expect(rows.slice(1, 5)).toEqual([" Endpoint ep-1", "   served model    fx-m", "   status          ready", "   address         fx-node:8000 (vllm)"]);
    expect(rows.join("\n")).toContain("no tier, owner, url or times known yet");
    await answer(r.bridge, "get_state", SNAPSHOT);
    rows = frame(r);
    expect(rows).toContain("   tier            shared · owner project");
    expect(rows).toContain("   cold start      42 s");
    expect(rows.some((row) => /expires +\w+ \d+ \d\d:\d\d \(in 47 m\)/u.test(row))).toBe(true);
    // Its verbs are the row's: `.` offers stop.
    expect(rows.at(-1)).toMatch(/ ↑↓ scroll · \. actions · esc back · f1 help$/u);
    r.pages.key(".");
    expect(frame(r)[2]).toMatch(/stop +endpoint ep-1/u);
  });

  it("IC-02: a beat of the poll asks Compute again, quietly; an endpoint that became ready is said once", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { endpoints: { endpoints: [{ id: "ep-1", label: "ep-1  provisioning  model=fx-m backend=vllm fx-node:8000", status: "provisioning" }] } });
    const before = r.bridge.requests.length;
    r.pages.tick();
    // Compute's own six; `get_state` of the open is still out (2026-12-25).
    expect(r.bridge.requests.length).toBe(before + 6);
    // Quiet: the header does not say `loading` every five seconds.
    expect(frame(r)[0]).not.toContain("loading");
    await answerCompute(r, { endpoints: ENDPOINTS });
    expect(r.toasts).toEqual(["endpoint ready: fx-m (ep-1)"]);
    expect(r.pages.itemsOf("compute").find((one) => one.id === "endpoints:ep-1")?.right).toBe("ready");
    // A beat while the last one is not answered asks nothing more.
    r.pages.tick();
    const asked = r.bridge.requests.length;
    r.pages.tick();
    expect(r.bridge.requests.length).toBe(asked);
  });

  it("IC-02: with no page open the endpoints are read while one is on its way, and nothing is asked while the bridge is down", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { endpoints: { endpoints: [{ id: "ep-1", status: "starting" }] } });
    r.pages.close();
    const before = r.bridge.requests.length;
    r.pages.tick();
    expect(r.bridge.requests.slice(before).map((made) => made.method)).toEqual(["list_stoppable_endpoints"]);
    await answer(r.bridge, "list_stoppable_endpoints", { endpoints: [] });
    expect(r.toasts).toEqual(["endpoint removed: ep-1"]);
    // Nothing on its way: the next beats ask nothing until the idle check.
    const idle = r.bridge.requests.length;
    r.pages.tick();
    expect(r.bridge.requests.length).toBe(idle);

    const down = await rig({ bridge: () => "down" });
    for (let beat = 0; beat < 12; beat += 1) down.pages.tick();
    expect(methods(down.bridge)).toEqual([]);
  });

  it("IC-03: the row under the endpoints lists what can be served; Enter starts one through /endpoint up", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r);
    press(r.pages, ["down", "enter"]);
    expect(frame(r)[0]).toMatch(/Compute › Start an endpoint/u);
    await answer(r.bridge, "list_up_models", { models: [{ name: "fx-run", running: true }, { name: "fx-embed", running: false, label: "fx embedding" }] });
    // A model that runs already is not started again: Enter is not offered on it.
    expect(frame(r).at(-1)).not.toContain("enter");
    press(r.pages, ["down", "enter"]);
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "dispatch_slash_command", params: { command: "/endpoint up fx-embed" } });
    // The start page closed: Compute is on top again.
    expect(frame(r)[0]).not.toContain("Start an endpoint");
    await answer(r.bridge, "dispatch_slash_command", { handled: true, output: [{ kind: "info", text: "submitted fx-embed" }] });
    expect(r.toasts).toEqual(["/endpoint up fx-embed…", "submitted fx-embed"]);
  });

  it("IC-04: a failed probe is a row on Models, Enter shows the whole error; an empty list says why", async () => {
    const r = await rig();
    void r.pages.open("models");
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3", source: "fx-gateway" }], current: "", problems: [{ source: "fx-lab", error: "401 unauthorized" }] });
    await answer(r.bridge, "list_up_models", { models: [] });
    const rows = frame(r);
    expect(rows[1]).toBe(" SOURCES THAT FAILED THEIR PROBE (1)");
    expect(rows[2]).toMatch(/✗ fx-lab +401 unauthorized/u);
    expect(rows[3]).toBe(" FX-GATEWAY (1)");
    r.pages.key("enter");
    expect(frame(r).slice(0, 4)).toEqual([expect.stringMatching(/Models › Probe of fx-lab$/u), " Probe of fx-lab", "   source          fx-lab", "   error           401 unauthorized"]);

    const empty = await rig();
    void empty.pages.open("models");
    await answer(empty.bridge, "list_models", { models: [], current: "", problems: [{ source: "fx-lab", error: "401 unauthorized" }] });
    await answer(empty.bridge, "list_up_models", { models: [] });
    empty.pages.key("delete");
    expect(empty.pages.itemsOf("models").map((one) => one.group)).toEqual(["problems"]);
  });

  it("IC-05: `.` on a model saves it as the profile default (set_model with persist_default)", async () => {
    const r = await rig();
    void r.pages.open("models");
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3", source: "fx-gateway", is_profile_default: true }, { name: "kimi-k3", source: "fx-gateway" }], current: "glm-5.3" });
    await answer(r.bridge, "list_up_models", { models: [] });
    expect(frame(r)[2]).toMatch(/glm-5\.3 +current · default/u);
    press(r.pages, ["down", ".", "enter"]);
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "set_model", params: { model: "kimi-k3", persist_default: true } });
    await answer(r.bridge, "set_model", {});
    expect(r.toasts).toEqual(["profile default: kimi-k3"]);
  });

  it("C-3: a registry model nobody serves is not picked as if it ran: Enter offers to start an endpoint", async () => {
    const r = await rig();
    void r.pages.open("models");
    await answer(r.bridge, "list_models", { models: [], current: "" });
    await answer(r.bridge, "list_up_models", { models: [{ name: "fx-embed", running: false }] });
    expect(frame(r).at(-1)).not.toContain("enter choose");
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("set_model");
    expect(frame(r)[0]).toMatch(/Models › Actions fx-embed$/u);
    expect(frame(r)[2]).toMatch(/start endpoint +for fx-embed: it uses node hours +enter confirms/u);
  });

  it("IC-06, IC-07: the machine is named in its heading and the counts stand on the prompt row", async () => {
    const r = await rig();
    void r.pages.open("compute");
    await answerCompute(r, { endpoints: ENDPOINTS, resources: { resources: { cpu: { percent: 97, count: 8 }, hostname: "fx-front" } } });
    const rows = frame(r);
    expect(rows).toContain(" THIS MACHINE (FX-FRONT) (1)");
    expect(rows.some((row) => /✗ CPU +97% · 8 cores +critical$/u.test(row))).toBe(true);
    expect(rows).toContain(" ENDPOINTS (1)");
    expect(rows.at(-2)).toMatch(/^ › type to filter +1 endpoint · 1 model$/u);
  });

  it("IC-13, IC-14: the bell row toggles through /settings bell and the page stays; the mouse row flips the renderer's switch", async () => {
    const lines: string[] = [];
    const prefs = { theme: "aurora", bell: true, statusline: "", mouse: true, tasks: "auto", a11y: { plain: false, color: true, ascii: false, reducedMotion: false, mouse: true } };
    let flips = 0;
    const r = await rig({
      runCommand: (line) => {
        lines.push(line);
        prefs.bell = !prefs.bell;
      },
      console: {
        prefs: () => ({ ...prefs }),
        toggleMouse: () => {
          flips += 1;
          prefs.mouse = !prefs.mouse;
        },
      },
    });
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: { model: "glm-5.3" } });
    const bell = () => r.pages.itemsOf("settings").find((one) => one.id === "settings:console:bell")?.detail;
    const mouse = () => r.pages.itemsOf("settings").find((one) => one.id === "settings:console:mouse")?.detail;
    expect([bell(), mouse()]).toEqual(["on", "on"]);
    press(r.pages, ["down", "down", "down", "down", "down", "down", "down", "enter"]);
    await settle();
    expect(lines).toEqual(["/settings bell off"]);
    expect(r.pages.isOpen()).toBe(true);
    await answer(r.bridge, "get_state", { session: { model: "glm-5.3" } });
    expect(bell()).toBe("off");
    press(r.pages, ["down", "down", "down", "enter"]);
    expect(flips).toBe(1);
    await answer(r.bridge, "get_state", { session: { model: "glm-5.3" } });
    expect(mouse()).toBe("off");
    // A launch option only informs: its footer names no enter.
    r.pages.key("end");
    r.pages.key("up");
    expect(frame(r).at(-1)).not.toContain("enter");
  });

  it("IC-10: Settings has a Search server row once its state is read; Enter opens /search-server, Web access opens /web", async () => {
    const lines: string[] = [];
    const r = await rig({ runCommand: (line) => void lines.push(line) });
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: { web_access: { mode: "off" } } });
    const ids = () => r.pages.itemsOf("settings").map((one) => one.id);
    expect(ids()).not.toContain("settings:search");
    await answer(r.bridge, "search_server.status", { state: "down", url: "", engine: "searxng", starting: false });
    expect(ids().slice(2, 4)).toEqual(["settings:web", "settings:search"]);
    expect(r.pages.itemsOf("settings").find((one) => one.id === "settings:search")).toMatchObject({ title: "Search server", right: "this machine" });
    press(r.pages, ["down", "down", "down", "enter"]);
    expect(lines).toEqual(["/search-server"]);
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: { web_access: { mode: "off" } } });
    press(r.pages, ["home", "down", "down", "enter"]);
    expect(lines).toEqual(["/search-server", "/web"]);
  });

  it("IC-16: Settings › Local sandbox reads session.sandbox_get; `.` turns it off through session.sandbox_set", async () => {
    const r = await rig();
    void r.pages.open("settings");
    await answer(r.bridge, "get_state", { session: { sandbox: { mode: "on", backend: "bwrap", available: true } } });
    press(r.pages, ["down", "down", "down", "enter"]);
    expect(r.bridge.requests.at(-1)?.method).toBe("session.sandbox_get");
    await answer(r.bridge, "session.sandbox_get", { sandbox: { mode: "on", source: "session", backend: "bwrap", available: true } });
    expect(frame(r).slice(0, 4)).toEqual([expect.stringMatching(/Settings › Local sandbox$/u), " Local sandbox", "   mode            on (session)", "   backend         bwrap"]);
    press(r.pages, [".", "enter"]);
    expect(r.bridge.requests.findLast((made) => made.method === "session.sandbox_set")?.params).toEqual({ mode: "off" });
    await answer(r.bridge, "session.sandbox_set", { sandbox: { mode: "off" } });
    expect(r.toasts).toEqual(["sandbox off"]);
    // The page under the Actions page is asked again.
    expect(r.bridge.requests.filter((made) => made.method === "session.sandbox_get")).toHaveLength(2);
  });

  it("IC-28: a project's verbs: its status page; delete asks once more and `no, leave it` is first", async () => {
    const r = await rig();
    void r.pages.open("projects");
    await answer(r.bridge, "project_list", { projects: [{ project_id: "fx-a", name: "FX A", gateway_url: "https://fx-gw.invalid/v1" }], current: "fx-a" });
    expect(frame(r)[2]).toMatch(/FX A +fx-a · on fx-gw\.invalid +current$/u);
    press(r.pages, [".", "enter"]);
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "project_status", params: { project_id: "fx-a" } });
    await answer(r.bridge, "project_status", { status: { sessions: 4 } });
    expect(frame(r).slice(1, 4)).toEqual([" Project fx-a", "   current         yes", "   sessions        4"]);
    press(r.pages, ["escape", ".", "down", "down", "enter"]);
    expect(methods(r.bridge)).not.toContain("project_delete");
    expect(frame(r)[2]).toMatch(/▌ no, leave it +fx-a$/u);
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("project_delete");
    expect(frame(r)[0]).toMatch(/Projects$/u);
    press(r.pages, [".", "down", "down", "enter", "down", "enter"]);
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "project_delete", params: { project_id: "fx-a" } });
    await answer(r.bridge, "project_delete", { ok: true });
    expect(r.toasts).toEqual(["deleted project fx-a"]);
  });

  it("IC-29: typing on /log filters it, Esc clears the filter before it closes, home at the top asks for older events", async () => {
    const r = await rig();
    void r.pages.open("log");
    expect(r.bridge.requests.at(-1)?.params).toEqual({ limit: 200 });
    const events = Array.from({ length: 200 }, (_, index) => ({ id: index, event_type: index === 7 ? "tool_error" : "note", message: `event ${index}`, tool_name: index === 7 ? "file_read" : "", tool_status: index === 7 ? "error" : "" }));
    await answer(r.bridge, "get_event_log", { events });
    expect(r.pages.typesHere("f")).toBe(true);
    press(r.pages, ["f", "a", "i", "l", "e", "d"]);
    let rows = frame(r);
    expect(rows[1]).toMatch(/tool_error +file_read error · event 7$/u);
    expect(rows[2]).toBe("");
    expect(rows.at(-2)).toBe(" › failed");
    expect(rows.at(-1)).toMatch(/esc clear · f1 help$/u);
    r.pages.key("escape");
    expect(r.pages.isOpen()).toBe(true);
    press(r.pages, ["home"]);
    rows = frame(r);
    expect(rows[1]).toBe("   the newest 200 events · home at the top loads older ones");
    r.pages.key("home");
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "get_event_log", params: { limit: 400 } });
  });

  it("slash A19, IC-11: `.` on /status offers where its blocks are changed and the authorization check, whose flags are rows", async () => {
    const lines: string[] = [];
    const r = await rig({ runCommand: (line) => void lines.push(line) });
    r.pages.command("/status");
    await answer(r.bridge, "get_status", { readiness: { ready: true }, state: { session: {}, config: {} } });
    expect(frame(r).at(-1)).toMatch(/ ↑↓ scroll · \. actions · esc close · f1 help$/u);
    expect(r.pages.typesHere(".")).toBe(true);
    expect(r.pages.typesHere("x")).toBe(false);
    r.pages.key(".");
    expect(frame(r)[0]).toMatch(/Status › Actions Status$/u);
    expect(frame(r)[2]).toMatch(/▌ sources +switch, add, check again +\/source$/u);
    r.pages.key("enter");
    expect(lines).toEqual(["/source"]);
    r.pages.command("/status");
    press(r.pages, [".", "end", "enter"]);
    // The check asks its read-only calls one after the other: each is refused.
    const from = r.bridge.requests.length - 1;
    for (let round = 0; round < 8; round += 1) {
      for (const made of r.bridge.requests.slice(from)) made.reject(new Error("permission denied"));
      await settle();
      await settle();
    }
    expect(r.toasts.at(-1)).toMatch(/^authorization check failed: \d+ flags?$/u);
    expect(frame(r, 100, 60).some((row) => /authorization +\d+ flags? \(\d+ calls probed\)/u.test(row))).toBe(true);
  });

  it("a document is wrapped to the page, never cut: a long status row continues under its value", async () => {
    const r = await rig();
    r.pages.command("/status");
    const long = "fx-gateway, fx-lab, fx-campus, fx-remote-one, fx-remote-two";
    await answer(r.bridge, "get_status", { readiness: { ready: true }, state: { session: { venue_runtime: { state: "ready", source_names: long.split(", ") } }, config: {} } });
    const rows = frame(r, 44, 70);
    expect(rows.every((row) => row.length <= 44)).toBe(true);
    expect(rows.join(" ").replace(/\s+/gu, " ")).toContain(long);
    // Nothing is cut: the only `…` is the word of a read that has not answered.
    expect(rows.filter((row) => row.includes("…") && !row.endsWith("asking…"))).toEqual([]);
  });
});
