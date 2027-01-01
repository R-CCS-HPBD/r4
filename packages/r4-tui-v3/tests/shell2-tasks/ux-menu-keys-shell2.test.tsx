/**
 * The verb menu of a Tasks row keeps the function keys (review of the UX
 * wave's slice 6, 2026-12-31; finding tui-next rubric-28), in the mounted
 * app over the fake bridge.
 *
 * With the menu open beside the chat, F5 went to the command layer and the
 * footer said `F5 (Infrastructure) is removed: /infra opens Compute`: a
 * message about the old shell's key, on a menu that names no F5. The menu
 * keeps the key now, as it keeps every other (`menu/model.ts`).
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { openMenu } from "../../src/shell2/menu/model";
import { sideOwnsKeys } from "../../src/shell2/tasks/side-menu";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const RUN = { execution: { execution_id: "run-7", workflow_name: "fit-residuals", status: "running", steps: [{ name: "fit", status: "running" }] } };

async function mount() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} />, { width: 120, height: 30, exitOnCtrlC: false });
  const frame = async (): Promise<string> => {
    await pause(40);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  const until = async (text: string): Promise<string> => {
    let shown = await frame();
    for (let tries = 0; tries < 25 && !shown.includes(text); tries += 1) shown = await frame();
    return shown;
  };
  return { setup, bridge, frame, until, done: () => setup.renderer.destroy() };
}

describe("who keeps the function keys beside the chat", () => {
  it("a viewer or an open verb menu; the bare Tasks list does not", () => {
    const menu = openMenu("fx-run", [{ id: "logs", label: "logs" }]);
    expect(sideOwnsKeys(null, { menu: null })).toBe(false);
    expect(sideOwnsKeys(null, { menu })).toBe(true);
    expect(sideOwnsKeys({ kind: "dag" }, { menu: null })).toBe(true);
  });
});

describe("F5 on the verb menu of a Tasks row (rubric-28)", () => {
  it("says nothing about a removed key, and the menu stays", async () => {
    const app = await mount();
    // A run read by id is a Task (`runtime.ts` adopts its detail).
    await app.setup.mockInput.typeText("/workflow graph run-7");
    app.setup.mockInput.pressEnter();
    await app.frame();
    app.bridge.requests.findLast((made) => made.method === "workflow.detail")?.resolve(RUN);
    await settle();
    await app.until("run run-7");
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressKey("t", { ctrl: true });
    await app.until("RUNNING (1)");
    await app.setup.mockInput.typeText(".");
    let shown = await app.until("▸ l logs");
    expect(shown).toContain("▸ l logs");
    app.setup.mockInput.pressKey("F5");
    await pause(80);
    shown = await app.frame();
    expect(shown).not.toContain("is removed");
    expect(shown).not.toContain("Infrastructure");
    expect(shown).toContain("▸ l logs");
    app.done();
  });
});
