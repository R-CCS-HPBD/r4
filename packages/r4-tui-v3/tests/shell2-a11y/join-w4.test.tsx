/**
 * Wave-4 join (2026-11-27): the pages (lane UX-S6a), the viewers (lane
 * UX-S6b) and the command output (lane UX-S6c) read the settings of lane
 * UX-S7 too. Under ASCII the state glyphs are the ASCII set; each test
 * failed on the plain merge (the pages and viewers drew the Unicode set).
 * No colour needs nothing here: every region is drawn by
 * `thread/styles.ts`, which `regions.test.ts` covers.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { STATE_GLYPHS, STATE_GLYPHS_ASCII } from "../../../r4-console-core/src/render/index";
import { Shell2App } from "../../src/shell2/app";
import { DEFAULT_A11Y, setActiveA11y } from "../../src/shell2/settings";
import { errorCardLines } from "../../src/shell2/commands";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => setActiveA11y());

const ASCII = { ...DEFAULT_A11Y, color: false, ascii: true, reducedMotion: true };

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
  const until = async (ready: (screen: string) => boolean): Promise<string> => {
    let screen = await frame();
    for (let tries = 0; tries < 25 && !ready(screen); tries += 1) screen = await frame();
    return screen;
  };
  const type = async (line: string): Promise<void> => {
    await setup.mockInput.typeText(line);
    setup.mockInput.pressEnter();
    await frame();
  };
  const draft = async (text: string): Promise<void> => {
    await setup.mockInput.typeText(text);
    await frame();
  };
  return { bridge, until, type, draft, done: () => setup.renderer.destroy() };
}

describe("wave-4 join: the new pages and viewers under ASCII", () => {
  it("a Library page draws the ASCII state set", async () => {
    setActiveA11y(ASCII);
    const app = await mount();
    await app.type("/library");
    const answers: Record<string, unknown> = {
      "workflow.list": { workflows: [] },
      list_skills: { skills: [{ name: "code-skill", active: true }] },
      list_mcp_servers: { servers: [{ name: "broken-server", status: "failed" }] },
      get_knowledge: {},
    };
    for (const made of app.bridge.requests) if (made.method in answers) made.resolve(answers[made.method]);
    await settle();
    const screen = await app.until((now) => now.includes("broken-server"));
    expect(screen).toContain(`${STATE_GLYPHS_ASCII.done} code-skill`);
    expect(screen).toContain(`${STATE_GLYPHS_ASCII.failed} broken-server`);
    expect(screen).not.toContain(`${STATE_GLYPHS.done} code-skill`);
    app.done();
  });

  it("the DAG viewer draws the ASCII state set", async () => {
    setActiveA11y(ASCII);
    const app = await mount();
    await app.type("/workflow graph run-9");
    const detail = app.bridge.requests.find((made) => made.method === "workflow.detail");
    detail?.resolve({ execution: { execution_id: "run-9", workflow_name: "fx", status: "running", steps: [{ name: "fetch", status: "succeeded" }] } });
    await settle();
    // The viewer then reads the definition (`workflow.package`).
    app.bridge.requests.find((made) => made.method === "workflow.package")?.resolve({ workflow_name: "fx", steps: [{ name: "fetch" }] });
    await settle();
    const screen = await app.until((now) => now.includes(" fetch"));
    expect(screen).toContain(`${STATE_GLYPHS_ASCII.done} fetch`);
    expect(screen).not.toContain(`${STATE_GLYPHS.done} fetch`);
    app.done();
  });

  it("a command's error card names the failure with the ASCII mark", () => {
    setActiveA11y(ASCII);
    expect(errorCardLines({ what: "bad" })[0]).toBe(`${STATE_GLYPHS_ASCII.failed} bad`);
    setActiveA11y();
    expect(errorCardLines({ what: "bad" })[0]).toBe(`${STATE_GLYPHS.failed} bad`);
  });

  it.each(["", "/help", "/settings", "/tasks", "/sessions", "/library", "/status", "/te"])("2026-12-25: every mark and line of %s is ASCII", async (line) => {
    setActiveA11y(ASCII);
    const app = await mount();
    if (line === "/te") await app.draft(line);
    else if (line !== "") await app.type(line);
    const screen = await app.until(() => false);
    expect(screen.split("\n").filter((row) => /[^\x20-\x7e]/u.test(row))).toEqual([]);
    app.done();
  });
});
