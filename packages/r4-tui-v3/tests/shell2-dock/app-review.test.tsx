/**
 * The dock in Shell2App, review of lane UX-S3: no focus steal while the
 * user types (plan section 2.3), and a key meant for a card that closed
 * between two frames never reaches the composer.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;

interface Mounted {
  setup: Setup;
  bridge: FakeBridge;
  frame: () => Promise<string[]>;
  done: () => void;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} />, {
    width: 80,
    height: 24,
    exitOnCtrlC: false,
  });
  const frame = async (): Promise<string[]> => {
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").map((row) => row.trimEnd());
  };
  await frame();
  return { setup, bridge, frame, done: () => setup.renderer.destroy() };
}

/** A turn runs: the message went out and the bridge opened the turn. */
async function runTurn(app: Mounted): Promise<void> {
  await app.setup.mockInput.typeText("fit the residuals");
  app.setup.mockInput.pressEnter();
  await app.frame();
  app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
  await settle();
}

function deliverApproval(app: Mounted): void {
  app.bridge.deliver({ approval_request: { id: 7, tool: "shell_exec", description: "Run this command?", options: ["once", "always", "reject"] } });
}

const answers = (bridge: FakeBridge) => bridge.sent.filter((line) => !("cancel_turn" in line));
const runs = (bridge: FakeBridge) => bridge.requests.filter((request) => request.method === "send_message").length;

describe("the dock in Shell2App: no focus steal", () => {
  it("an Ask that arrives while the composer holds a draft stays a row; the next key types", async () => {
    const app = await mount();
    await runTurn(app);
    await app.setup.mockInput.typeText("also tr");
    await app.frame();
    deliverApproval(app);
    await settle();
    const row = await app.frame();
    expect(row.join("\n")).toContain("^G to answer");
    // "a" would approve ALWAYS if the card had taken the keys.
    await app.setup.mockInput.typeText("a");
    const after = await app.frame();
    expect(answers(app.bridge)).toEqual([]);
    expect(after[22]).toBe(" › also tra");
    app.done();
  });

  it("with an empty composer the Ask still takes the keys", async () => {
    const app = await mount();
    await runTurn(app);
    deliverApproval(app);
    await settle();
    expect((await app.frame())[23]).toContain("1-3 or ↑↓ enter");
    app.done();
  });
});

describe("the dock in Shell2App: a card that closed between frames", () => {
  it("Enter meant for the card does not send the draft when the Ask expired first", async () => {
    const app = await mount();
    await runTurn(app);
    await app.setup.mockInput.typeText("draft not ready");
    deliverApproval(app);
    await settle();
    await app.frame();
    app.setup.mockInput.pressKey("g", { ctrl: true });
    expect((await app.frame())[23]).toContain("1-3 or ↑↓ enter");
    const before = runs(app.bridge);
    // The bridge stops the turn (its Ask expires); the user presses Enter
    // on the card before the next frame moves the keys back.
    app.bridge.deliver({ turn_stopped: true });
    app.setup.mockInput.pressEnter();
    const after = await app.frame();
    expect(runs(app.bridge)).toBe(before);
    expect(after[22]).toBe(" › draft not ready");
    app.done();
  });
});
