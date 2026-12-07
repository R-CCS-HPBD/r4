/**
 * The dock and Tasks in one Shell2App (the join of lanes UX-S3 and UX-S4,
 * 2026-11-27), headless with the real composer: one key order (Tasks menu,
 * Tasks list, card, composer), one Ctrl+G, Ctrl+C on every layer.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const CARD_KEYS = "1-3 or ↑↓ enter";
const INBOX_KEYS = "enter open · ^R rename";

async function mount() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  let quits = 0;
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => (quits += 1)} copy={() => undefined} />, {
    width: 80,
    height: 24,
    exitOnCtrlC: false,
  });
  const frame = async (): Promise<string> => {
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  return { setup, bridge, frame, quits: () => quits, done: () => setup.renderer.destroy() };
}

type App = Awaited<ReturnType<typeof mount>>;

async function askApproval(app: App): Promise<string> {
  await app.setup.mockInput.typeText("fit the residuals");
  app.setup.mockInput.pressEnter();
  await app.frame();
  app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
  app.bridge.deliver({ approval_request: { id: 7, tool: "shell_exec", description: "Run this command?", options: ["once", "always", "reject"] } });
  await settle();
  return app.frame();
}

const answers = (bridge: FakeBridge) => bridge.sent.filter((line) => "approval_response" in line);
const ctrl = (app: App, letter: string) => app.setup.mockInput.pressKey(letter, { ctrl: true });

describe("the dock and Tasks in Shell2App", () => {
  it("the Tasks page comes before the card: Down and Enter are the list's, and Enter on Needs you opens the card", async () => {
    const app = await mount();
    expect(await askApproval(app)).toContain(CARD_KEYS);
    ctrl(app, "t");
    expect(await app.frame()).toContain("NEEDS YOU (1)");
    app.setup.mockInput.pressArrow("down");
    await app.frame();
    app.setup.mockInput.pressEnter();
    const card = await app.frame();
    // On the card, Down then Enter would have answered "always".
    expect(answers(app.bridge)).toEqual([]);
    expect(card).not.toContain("NEEDS YOU");
    expect(card).toContain("▸ 1 Yes, once");
    expect(card).toContain(CARD_KEYS);
    app.done();
  });

  it("Ctrl+G on the Tasks page closes it and the card that had the keys has them again", async () => {
    const app = await mount();
    await askApproval(app);
    ctrl(app, "t");
    await app.frame();
    ctrl(app, "g");
    const card = await app.frame();
    expect(card).not.toContain("NEEDS YOU");
    expect(card).toContain(CARD_KEYS);
    await app.setup.mockInput.typeText("1");
    await app.frame();
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    app.done();
  });

  it("an Ask that arrives while the Tasks page is open does not take the keys from it", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("fit the residuals");
    app.setup.mockInput.pressEnter();
    await app.frame();
    ctrl(app, "t");
    await app.frame();
    app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    app.bridge.deliver({ approval_request: { id: 7, tool: "shell_exec", description: "Run this command?", options: ["once", "always", "reject"] } });
    await settle();
    expect(await app.frame()).toContain("NEEDS YOU (1)");
    app.setup.mockInput.pressEscape();
    const back = await app.frame();
    expect(back).toContain("^G to answer");
    expect(back).not.toContain(CARD_KEYS);
    app.done();
  });

  it("Ctrl+K opens the Sessions page over the Tasks page; Ctrl+G there closes it and shows the card", async () => {
    const app = await mount();
    await askApproval(app);
    ctrl(app, "t");
    expect(await app.frame()).toContain("NEEDS YOU (1)");
    ctrl(app, "k");
    const page = await app.frame();
    expect(page.split("\n")[0]).toContain("Sessions");
    expect(page).toContain(INBOX_KEYS);
    ctrl(app, "g");
    const card = await app.frame();
    expect(card.split("\n")[0]).not.toContain("Sessions");
    // Neither page is left: not the inbox, not the Tasks page under it.
    expect(card).not.toContain(INBOX_KEYS);
    expect(card).not.toContain("NEEDS YOU (1)");
    expect(card).toContain(CARD_KEYS);
    await app.setup.mockInput.typeText("1");
    await app.frame();
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    app.done();
  });

  it("Ctrl+G on the Sessions page with no Ask: the page stays and says so", async () => {
    const app = await mount();
    ctrl(app, "k");
    expect((await app.frame()).split("\n")[0]).toContain("Sessions");
    ctrl(app, "g");
    const frame = await app.frame();
    expect(frame.split("\n")[0]).toContain("Sessions");
    expect(frame).toContain("no Ask is waiting");
    app.done();
  });

  it("Ctrl+C twice quits from the Tasks page", async () => {
    const app = await mount();
    ctrl(app, "t");
    expect(await app.frame()).toContain("type to filter");
    ctrl(app, "c");
    expect(await app.frame()).toContain("press Ctrl+C again to quit");
    ctrl(app, "c");
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });
});
