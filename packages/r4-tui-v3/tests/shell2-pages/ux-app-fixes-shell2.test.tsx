/**
 * Three repairs of 2026-12-31 in the mounted app (review of the UX wave's
 * slice 6; findings tui-next rubric-06, rubric-17, rubric-05), over the
 * fake bridge:
 *
 * - Tab on a page that Ctrl+W widened closed the page; it now puts the page
 *   back beside the chat with the keys on the chat, as Tab on a side page;
 * - Enter on the line a started run leaves in the Thread answered
 *   `disclose: local:note:1 has no detail to disclose` under a footer that
 *   said `enter open`; it now opens the run;
 * - a run that did not start left a toast alone; it now leaves a line, and
 *   Enter on it opens the form again.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { FakeBridge, type PendingRequest, initResult, settle } from "../shell2/helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (frame: string): string[] => frame.split("\n").map((row) => row.trimEnd());
const DESCRIBE = {
  workflow_name: "fit-residuals",
  version: "1.2.0",
  description: "fit a line",
  parameter_schema: { type: "object", properties: { picks: { type: "string" } }, required: ["picks"] },
};

async function mount() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} />, { width: 120, height: 30, exitOnCtrlC: false });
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
  const has = (text: string) => (rows: string[]): boolean => rows.join("\n").includes(text);
  const line = async (text: string): Promise<void> => {
    await setup.mockInput.typeText(text);
    setup.mockInput.pressEnter();
    await frame();
  };
  const request = (method: string): PendingRequest => {
    const found = bridge.requests.findLast((made) => made.method === method);
    expect(found).toBeDefined();
    return found as PendingRequest;
  };
  /** `/run fit-residuals`, a value, Enter (review), Enter (start). */
  const startRun = async (): Promise<void> => {
    await line("/run fit-residuals");
    request("workflow_describe").resolve(DESCRIBE);
    await settle();
    await until(has("field 1 of 1"));
    await setup.mockInput.typeText("a.csv");
    setup.mockInput.pressEnter();
    await until(has("Start fit-residuals @1.2.0?"));
    setup.mockInput.pressEnter();
    await frame();
  };
  return { setup, bridge, frame, until, has, line, request, startRun, done: () => setup.renderer.destroy() };
}

describe("a widened page and Tab (rubric-06)", () => {
  it("Tab puts the page back beside the chat and gives the chat the keys; Tab again returns to the page", async () => {
    const app = await mount();
    await app.line("/compute");
    let rows = await app.until(app.has("^W wide"));
    expect(rows.join("\n")).toContain("Message R4");
    app.setup.mockInput.pressKey("w", { ctrl: true });
    rows = await app.until(app.has("^W side"));
    expect(rows.join("\n")).not.toContain("Message R4");
    await app.setup.mockInput.pressTab();
    rows = await app.until(app.has("tab pane"));
    // The page is still there, beside the chat; it was closed before.
    expect(rows.join("\n")).toContain("› Compute");
    expect(rows.join("\n")).toContain("Message R4");
    await app.setup.mockInput.pressTab();
    rows = await app.until(app.has("^W wide"));
    expect(rows.join("\n")).toContain("› Compute");
    app.done();
  });
});

describe("the lines a run leaves in the Thread (rubric-17, rubric-05)", () => {
  it("Enter on the line of a started run opens the run; it never answers with an internal id", async () => {
    const app = await mount();
    await app.startRun();
    app.request("workflow.run").resolve({ execution_id: "wf-fixture-01", status: "submitted" });
    await settle();
    await app.until(app.has("run wf-fixture-01"));
    const reads = (): number => app.bridge.requests.filter((made) => made.method === "workflow.detail").length;
    const before = reads();
    app.setup.mockInput.pressEscape();
    await app.until((rows) => !rows.join("\n").includes("esc close"));
    await app.setup.mockInput.pressTab();
    let rows = await app.until(app.has("enter open · . actions · esc composer"));
    expect(rows.join("\n")).toContain("started fit-residuals · wf-fixture-01 · submitted");
    app.setup.mockInput.pressEnter();
    rows = await app.until(() => reads() > before);
    expect(reads()).toBe(before + 1);
    expect(app.request("workflow.detail").params).toMatchObject({ execution_id: "wf-fixture-01" });
    expect(rows.join("\n")).not.toContain("disclose");
    expect(rows.join("\n")).not.toContain("local:note");
    app.done();
  });

  it("a line with nothing to open names no Enter, and Enter there says nothing", async () => {
    const app = await mount();
    await app.startRun();
    app.request("workflow.run").resolve({ status: "submitted" });
    await settle();
    await app.until(app.has("started fit-residuals · submitted"));
    await app.setup.mockInput.pressTab();
    let rows = await app.until(app.has(". actions · esc composer"));
    expect(rows.join("\n")).not.toContain("enter open");
    app.setup.mockInput.pressEnter();
    await pause(80);
    rows = await app.frame();
    expect(rows.join("\n")).not.toContain("disclose");
    expect(rows.join("\n")).not.toContain("local:note");
    expect(rows.join("\n")).toContain(". actions · esc composer");
    app.done();
  });

  it("a run that did not start leaves a line; Enter on it opens the form with the values", async () => {
    const app = await mount();
    await app.startRun();
    app.request("workflow.run").reject(new Error("policy: workflows are off"));
    await settle();
    await app.until(app.has("did not start"));
    // The toast goes; the line stays.
    await pause(5200);
    let rows = await app.frame();
    expect(rows.join("\n").replace(/\s+/gu, " ")).toContain("run of fit-residuals did not start: policy: workflows are off · /run fit-residuals@1.2.0 opens the form with your values");
    await app.setup.mockInput.pressTab();
    await app.until(app.has("enter open · . actions · esc composer"));
    app.setup.mockInput.pressEnter();
    await app.frame();
    app.request("workflow_describe").resolve(DESCRIBE);
    await settle();
    rows = await app.until(app.has("your earlier values are back"));
    expect(rows.join("\n")).toContain("a.csv");
    app.done();
  }, 20_000);
});
