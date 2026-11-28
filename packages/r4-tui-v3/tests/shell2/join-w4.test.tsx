/**
 * The wave-4 join of shell2 (2026-11-27): the pages (lane UX-S6a), the
 * viewers (lane UX-S6b) and the command layer (lane UX-S6c) in one key
 * order, typed into the real app over the fake bridge. Every test but the
 * F1 one failed on the plain merge of the three lanes.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { FakeBridge, type PendingRequest, initResult, settle } from "./helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (frame: string): string[] => frame.split("\n").map((row) => row.trimEnd());

async function mount(width = 80, height = 24) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  let quits = 0;
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => (quits += 1)} />, { width, height, exitOnCtrlC: false });
  const frame = async (): Promise<string[]> => {
    await pause(40);
    await setup.renderOnce();
    return rowsOf(setup.captureCharFrame());
  };
  await frame();
  const until = async (ready: (rows: string[]) => boolean): Promise<string[]> => {
    let rows = await frame();
    for (let tries = 0; tries < 25 && !ready(rows); tries += 1) rows = await frame();
    return rows;
  };
  return { setup, bridge, frame, until, quits: () => quits, done: () => setup.renderer.destroy() };
}

type App = Awaited<ReturnType<typeof mount>>;

async function typeLine(app: App, text: string): Promise<void> {
  await app.setup.mockInput.typeText(text);
  app.setup.mockInput.pressEnter();
  await app.frame();
}

const asked = (app: App, method: string): PendingRequest[] => app.bridge.requests.filter((made) => made.method === method);

async function statusPage(app: App): Promise<string[]> {
  await typeLine(app, "/status");
  asked(app, "get_status").at(-1)?.resolve({ readiness: { ready: true }, state: { session: {} } });
  await settle();
  return app.until((rows) => (rows[0] ?? "").startsWith(" example › Status"));
}

describe("wave-4 join: one key order", () => {
  it("F5 on a page asks again: it is the page's key, not a removed-key toast", async () => {
    const app = await mount();
    await statusPage(app);
    expect(asked(app, "get_status")).toHaveLength(1);
    app.setup.mockInput.pressKey("F5");
    const rows = await app.frame();
    expect(asked(app, "get_status")).toHaveLength(2);
    expect(rows.join("\n")).not.toContain("removed");
    expect(rows[0]).toStartWith(" example › Status");
    app.done();
  });

  it("F1 over a page shows help; Esc gives the page back", async () => {
    const app = await mount();
    await statusPage(app);
    app.setup.mockInput.pressKey("F1");
    let rows = await app.until((now) => now[0] === " example › Help");
    expect(rows.join("\n")).toContain("A PAGE (LIBRARY");
    app.setup.mockInput.pressEscape();
    rows = await app.until((now) => (now[0] ?? "").startsWith(" example › Status"));
    expect(rows[0]).toStartWith(" example › Status");
    app.done();
  });

  it("Ctrl+G from help over a page closes both: the dock is not left under a page", async () => {
    const app = await mount();
    await statusPage(app);
    app.setup.mockInput.pressKey("F1");
    await app.until((now) => now[0] === " example › Help");
    app.setup.mockInput.pressKey("g", { ctrl: true });
    const rows = await app.until((now) => !(now[0] ?? "").includes("›"));
    expect(rows[0]).toMatch(/^ example · /u);
    expect(rows[22]).toBe(" › Message R4…");
    app.done();
  });

  it("Ctrl+T on a page closes it and opens Tasks", async () => {
    const app = await mount(120, 30);
    await statusPage(app);
    app.setup.mockInput.pressKey("t", { ctrl: true });
    const rows = await app.until((now) => now.join("\n").includes("Tasks"));
    expect(rows[0]).not.toContain("Status");
    expect(rows.join("\n")).toContain("Tasks");
    app.done();
  });

  it("Ctrl+C twice quits from the help page over the composer", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("F1");
    await app.until((now) => now[0] === " example › Help");
    app.setup.mockInput.pressCtrlC();
    await app.frame();
    expect(app.quits()).toBe(0);
    app.setup.mockInput.pressCtrlC();
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });

  it("Ctrl+C twice quits from the help page over a page", async () => {
    const app = await mount();
    await statusPage(app);
    app.setup.mockInput.pressKey("F1");
    await app.until((now) => now[0] === " example › Help");
    app.setup.mockInput.pressCtrlC();
    await app.frame();
    expect(app.quits()).toBe(0);
    app.setup.mockInput.pressCtrlC();
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });

  it("/workflow graph <id> opens the run's DAG viewer; its F5 reads again, with no toast", async () => {
    const app = await mount(120, 30);
    await typeLine(app, "/workflow graph run-7");
    let rows = await app.until((now) => now.join("\n").includes("run run-7"));
    expect(rows.join("\n")).toContain("run run-7");
    const before = asked(app, "workflow.detail").length;
    expect(before).toBeGreaterThan(0);
    app.setup.mockInput.pressKey("F5");
    rows = await app.frame();
    expect(asked(app, "workflow.detail").length).toBe(before + 1);
    expect(rows.join("\n")).not.toContain("removed");
    expect(asked(app, "send_message")).toHaveLength(0);
    app.done();
  });

  it("/run <name>@<version> opens that workflow's run form", async () => {
    const app = await mount();
    await typeLine(app, "/run fit-residuals@1.2.0");
    await settle();
    expect(asked(app, "workflow_describe").at(-1)?.params).toEqual({ workflow_name: "fit-residuals", version: "1.2.0" });
    expect(asked(app, "send_message")).toHaveLength(0);
    app.done();
  });
});
