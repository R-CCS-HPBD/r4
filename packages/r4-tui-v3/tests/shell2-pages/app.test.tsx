/**
 * The pages mounted in shell2 (lane UX-S6a): the journeys of the old
 * Settings pane, typed into the real app over the fake bridge. A page verb
 * opens a page in place of the Thread and never reaches the model; Esc
 * gives the composer back. Runs once every module of the lane is in.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { FakeBridge, type PendingRequest, initResult, settle } from "../shell2/helpers";


const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (frame: string): string[] => frame.split("\n").map((row) => row.trimEnd());

async function mount() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  let quits = 0;
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => (quits += 1)} />, { width: 80, height: 24, exitOnCtrlC: false });
  const frame = async (): Promise<string[]> => {
    await pause(40);
    await setup.renderOnce();
    return rowsOf(setup.captureCharFrame());
  };
  await frame();
  /** Frames until `ready` holds (a loaded machine handles a lone Esc and
   * repaints late; tests/shell2/app.test.tsx rowsWhen); the last frame
   * either way. */
  const until = async (ready: (rows: string[]) => boolean): Promise<string[]> => {
    let rows = await frame();
    for (let tries = 0; tries < 25 && !ready(rows); tries += 1) rows = await frame();
    return rows;
  };
  return { setup, bridge, frame, until, quits: () => quits, done: () => setup.renderer.destroy() };
}

function requestOf(bridge: FakeBridge, method: string): PendingRequest {
  const found = bridge.requests.findLast((made) => made.method === method);
  expect(found).toBeDefined();
  return found as PendingRequest;
}

async function typeLine(app: Awaited<ReturnType<typeof mount>>, text: string): Promise<void> {
  await app.setup.mockInput.typeText(text);
  app.setup.mockInput.pressEnter();
  await app.frame();
}

describe("pages in the app", () => {
  it("/settings opens Settings over the Thread; Enter on Mode opens the mode page; Esc goes back, then closes", async () => {
    const app = await mount();
    await typeLine(app, "/settings");
    requestOf(app.bridge, "get_state").resolve({ session: { model: "fixture-model", interaction_mode: "chat", venue: "local" }, config: { project_id: "example" } });
    await settle();
    let rows = await app.frame();
    expect(rows[0]).toBe(" example › Settings");
    expect(rows.join("\n")).toContain("Model");
    expect(rows.join("\n")).toContain("fixture-model");
    expect(app.bridge.requests.some((made) => made.method === "send_message")).toBe(false);

    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressEnter();
    // 2026-12-24 (IC-15): Enter opens what each mode runs; it was a toast that named Shift+Tab.
    rows = await app.until((now) => (now[0] ?? "").includes("Settings › Mode"));
    expect(rows[1]).toBe(" What each mode runs without asking");
    expect(rows.join("\n")).toContain("switch: Shift+Tab or /mode");

    app.setup.mockInput.pressEscape();
    rows = await app.until((now) => !(now[0] ?? "").includes("Mode"));
    expect(rows[0]).toBe(" example › Settings");
    app.setup.mockInput.pressEscape();
    rows = await app.until((now) => !(now[0] ?? "").includes("Settings"));
    expect(rows[0]).toMatch(/^ example · fixture session/u);
    expect(rows[22]).toBe(" › Message R4…");
    app.done();
  });

  it("typing on a page filters it and never reaches the composer", async () => {
    const app = await mount();
    await typeLine(app, "/run");
    requestOf(app.bridge, "workflow.list").resolve({ workflows: [{ name: "fit-residuals" }, { name: "video-ai" }] });
    await settle();
    await app.setup.mockInput.typeText("video");
    const rows = await app.frame();
    expect(rows.join("\n")).toContain("video-ai");
    expect(rows.join("\n")).not.toContain("fit-residuals");
    expect(rows.join("\n")).toContain("› video");
    app.setup.mockInput.pressEscape();
    await app.until((now) => !now.join("\n").includes("› video"));
    app.setup.mockInput.pressEscape();
    const after = await app.until((now) => now[22] === " › Message R4…");
    expect(after[22]).toBe(" › Message R4…");
    app.done();
  });

  it("/status shows the bridge and the gateway", async () => {
    const app = await mount();
    await typeLine(app, "/status");
    requestOf(app.bridge, "get_status").resolve({ readiness: { ready: true }, state: { session: {} } });
    await settle();
    const rows = await app.frame();
    expect(rows[0]).toBe(" example › Status");
    expect(rows.join("\n")).toContain("local agent     running");
    expect(rows.join("\n")).toContain("gateway         ready");
    app.done();
  });
});
