/**
 * The pages as the shell holds them (src/shell2/pages/controller.ts, lane
 * UX-S6a): the journeys of the old Settings pane and of the classic list
 * overlays, against a real runtime over the fake bridge. Runs once every
 * module of the lane is in (tasks ux-s6a-01..08).
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { PAGE_TIMEOUT_MS, PagesController, RUN_TIMEOUT_MS } from "../../src/shell2/pages/controller";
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

async function rig(): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  let quits = 0;
  const pages = new PagesController({
    host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions() },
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
    expect(methods(bridge)).toEqual(["get_status"]);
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
  it("lists the four inventories; Enter on a workflow opens its form; Enter runs it", async () => {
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

    r.pages.key("enter");
    await answer(r.bridge, "workflow_describe", DESCRIBE);
    expect(frame(r)[0]).toBe(" example › Library › Run workflow fit-residuals");
    // Enter on an empty required field: refused in the form, nothing sent.
    r.pages.key("enter");
    expect(methods(r.bridge)).not.toContain("workflow.run");
    expect(frame(r).join("\n")).toContain("✗ input is required");
    press(r.pages, [..."data/picks.csv"]);
    r.pages.key("enter");
    const run = r.bridge.requests.findLast((made) => made.method === "workflow.run");
    expect(run?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0", parameters: { input: "data/picks.csv", degree: 1 } });
    await answer(r.bridge, "workflow.run", { execution_id: "wf-1", status: "queued" });
    expect(r.toasts).toEqual(["starting fit-residuals…", "started fit-residuals · wf-1 · queued"]);
    // The form closed; the Library is on screen again.
    expect(r.pages.top()?.kind).toBe("picker");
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
    expect(frame(r)[0]).toMatch(/^ example › Settings › Models +loading…$/u);
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3" }, { name: "kimi-k3" }], current: "glm-5.3" });
    press(r.pages, ["down", "enter"]);
    expect(r.bridge.requests.findLast((made) => made.method === "set_model")?.params).toEqual({ model: "kimi-k3" });
    await answer(r.bridge, "set_model", STATE);
    expect(r.toasts).toEqual(["model: kimi-k3 (this session)"]);
    // Back on Settings, which is asked again: its model row changed.
    expect(frame(r)[0]).toMatch(/^ example › Settings +loading…$/u);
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
    expect(methods(r.bridge)).toEqual(["list_models", "list_stoppable_endpoints", "list_jobs", "get_resources"]);
    await answer(r.bridge, "list_models", { models: [{ name: "glm-5.3", status: "ready" }], current: "" });
    await answer(r.bridge, "list_stoppable_endpoints", { endpoints: [] });
    await answer(r.bridge, "list_jobs", { jobs: [{ id: "j1", status: "running", task_description: "fit" }] });
    await answer(r.bridge, "get_resources", { resources: {} });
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
    expect(frame(r)[1]).toBe(" loading…");
    await answer(r.bridge, "workflow.list", WORKFLOWS);
    const shown = frame(r, 80, 10);
    expect(shown).toHaveLength(10);
    expect(shown.at(-1)).toBe(" enter choose · f5 refresh · esc back");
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
