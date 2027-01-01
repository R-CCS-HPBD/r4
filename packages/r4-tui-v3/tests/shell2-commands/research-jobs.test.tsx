/**
 * The Research page in the whole console (2026-12-25; teams RES-2, RES-3):
 * its actions run without the output page covering it, and the loop a
 * `/project run` started opens, but never over what the person is doing.
 * The classic machinery is a stand-in, as in `app.test.tsx`.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import type { Classic, ClassicHost } from "../../src/shell2/commands";
import { migrateOverrides } from "../../src/shell2/keymap";
import { FakeBridge, initResult } from "../shell2/helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const dispatched: string[] = [];
  let sinks: ClassicHost["sinks"] | undefined;
  const loadClassic = async (host: ClassicHost): Promise<Classic> => {
    sinks = host.sinks;
    const backend = {
      loadCatalog: async () => [],
      filter: () => [],
      exact: () => undefined,
      needsArgs: () => false,
      manifestKnows: () => false,
      dispatch: async (line: string) => {
        dispatched.push(line);
        host.sinks.output.add("Started readiness (job j1). Progress will appear here. Cancel with /project cancel j1");
        return { kind: "handled" as const };
      },
    };
    return { backend, closeOverlays: () => undefined, openPalette: () => undefined, release: () => undefined };
  };
  const setup = await testRender(
    () => <Shell2App bridge={bridge} onQuit={() => undefined} commandHost={{ loadClassic, loadOverlays: async () => [], overrides: migrateOverrides({}) }} />,
    { width: 80, height: 24, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string> => {
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  const type = async (line: string): Promise<string> => {
    await setup.mockInput.typeText(line);
    setup.mockInput.pressEnter();
    return frame();
  };
  const answer = async (method: string, reply: unknown): Promise<string> => {
    for (const one of bridge.requests.filter((made) => made.method === method)) one.resolve(reply);
    return frame();
  };
  return { bridge, setup, frame, type, answer, dispatched, sinks: () => sinks, done: () => setup.renderer.destroy() };
}

const RUN_DONE = { project_job_event: { jobId: "j9", operation: "run", phase: "done", message: "run done", result: { loop_id: "fx-loop" } } };
const askedLoop = (bridge: FakeBridge): boolean => bridge.requests.some((made) => made.method === "research_loop.status" && made.params.loop_id === "fx-loop");

describe("the Research page in the console", () => {
  it("an action's command runs and the page stays: what it prints is a toast", async () => {
    const app = await mount();
    await app.type("/research");
    expect(await app.answer("knowledge.readiness", { readiness_level: "ready", can_run: true })).toContain("› Research");
    await app.setup.mockInput.typeText(".");
    await app.frame();
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressEnter();
    const rows = await app.frame();
    expect(app.dispatched).toEqual(["/project readiness example"]);
    expect(rows).toContain("› Research");
    expect(rows).toContain("READY TO RUN?");
    expect(app.sinks()?.jobShown?.({ jobId: "j1", operation: "readiness", phase: "done" })).toBe(true);
    app.done();
  });

  it("a started loop opens its viewer, and the classic lines about the run do not cover it", async () => {
    const app = await mount();
    await app.type("/echo");
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.bridge.deliver(RUN_DONE);
    app.sinks()?.output.add("[project run] run done");
    app.sinks()?.output.add("[project loop] umrs · fx-loop started");
    expect(await app.frame()).not.toContain("command output");
    expect(askedLoop(app.bridge)).toBe(true);
    app.done();
  });

  it("it does not open while the person types, or over another page: the notice names it", async () => {
    const typing = await mount();
    await typing.setup.mockInput.typeText("half a thought");
    await typing.frame();
    typing.bridge.deliver(RUN_DONE);
    expect(await typing.frame()).toContain("half a thought");
    expect(askedLoop(typing.bridge)).toBe(false);
    typing.done();
    const reading = await mount();
    await reading.type("/library");
    reading.bridge.deliver(RUN_DONE);
    expect(await reading.frame()).toContain("› Library");
    expect(askedLoop(reading.bridge)).toBe(false);
    reading.done();
  });
});
