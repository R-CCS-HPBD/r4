/**
 * shell2 rendered headless on a fake bridge client: turn control and modes
 * (UX review 2026-12-30; findings rubric-22, rubric-23, persona-07).
 * Every case fails on the app of 2026-12-29.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { LATE_STOP_HINT } from "../../src/shell2/composer/model";
import { AUTOPILOT_MARK } from "../../src/shell2/state/mode-notice";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, type PendingRequest, initResult, settle } from "./helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(session: Record<string, unknown> = {}, size = { width: 100, height: 24 }) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(session);
  let runtime: SessionRuntime | undefined;
  let quits = 0;
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => (quits += 1)} onRuntime={(made) => (runtime = made)} />, { ...size, exitOnCtrlC: false });
  const frame = async (): Promise<string> => {
    await pause(40);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  return { setup, bridge, runtime: runtime as SessionRuntime, quits: () => quits, frame, done: () => setup.renderer.destroy() };
}

const sends = (bridge: FakeBridge): PendingRequest[] => bridge.requests.filter((made) => made.method === "send_message");

async function say(app: Awaited<ReturnType<typeof mount>>, text: string): Promise<void> {
  await app.setup.mockInput.typeText(text);
  app.setup.mockInput.pressEnter();
  await app.frame();
}

describe("rubric-22: Esc Esc with a message queued", () => {
  it("the queued message is not sent; it is back in the composer and the footer says so", async () => {
    const app = await mount();
    await say(app, "a long question");
    await say(app, "queued while streaming");
    expect(app.runtime.queued()).toEqual(["queued while streaming"]);
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressEscape();
    expect(await app.frame()).toContain("stopping the turn");
    sends(app.bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    const frame = await app.frame();
    expect(sends(app.bridge).map((made) => made.params.text)).toEqual(["a long question"]);
    expect(app.runtime.queued()).toEqual([]);
    expect(frame).toContain("› queued while streaming");
    expect(frame).not.toContain("(queued");
    expect(frame).toContain("stopped · your queued message is back in the composer");
    expect(frame).not.toContain("stopping the turn");
    // Enter sends it when the user wants it sent.
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(sends(app.bridge).map((made) => made.params.text)).toEqual(["a long question", "queued while streaming"]);
    app.done();
  });

  it("with nothing queued the footer stops saying `stopping the turn` when the turn has ended", async () => {
    const app = await mount();
    await say(app, "a long question");
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressEscape();
    expect(await app.frame()).toContain("stopping the turn");
    sends(app.bridge)[0]?.resolve({ response: "", cancelled: true });
    await settle();
    expect(await app.frame()).not.toContain("stopping the turn");
    app.done();
  });
});

describe("persona-07: stop keys just after the turn ended", () => {
  it("Esc Esc opens no rewind card and Ctrl+C twice does not quit", async () => {
    const app = await mount();
    await say(app, "a question");
    sends(app.bridge)[0]?.resolve({ response: "an answer" });
    await settle();
    await app.frame();
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressEscape();
    const frame = await app.frame();
    expect(frame).not.toContain("Rewind to which prompt?");
    expect(frame).toContain(LATE_STOP_HINT);
    app.setup.mockInput.pressKey("c", { ctrl: true });
    await app.frame();
    app.setup.mockInput.pressKey("c", { ctrl: true });
    await app.frame();
    expect(app.quits()).toBe(0);
    app.done();
  });
});

describe("rubric-23: the mode", () => {
  it("Shift+Tab to plan says the line `/mode plan` says", async () => {
    const app = await mount({}, { width: 120, height: 24 });
    await app.setup.mockInput.pressTab({ shift: true });
    await settle();
    const request = app.bridge.requests.findLast((made) => made.method === "set_interaction_mode");
    request?.resolve({ mode: "plan", output: [{ kind: "system", text: "mode → plan (read-only tools only; the first reply is a plan)" }], state: initResult({ interaction_mode: "plan" }) });
    await settle();
    expect(await app.frame()).toContain("mode → plan · read-only tools · the first reply is a plan to accept or revise");
    app.done();
  });

  it("autopilot is marked in the footer after its warning has gone", async () => {
    const app = await mount({ interaction_mode: "autopilot" });
    await app.setup.mockInput.typeText("x");
    const frame = await app.frame();
    const footer = frame.split("\n").findLast((row) => row.trim() !== "") ?? "";
    expect(footer).toContain("autopilot");
    expect(footer).toContain(AUTOPILOT_MARK);
    app.done();
    const chat = await mount();
    expect(await chat.frame()).not.toContain(AUTOPILOT_MARK);
    chat.done();
  });
});
