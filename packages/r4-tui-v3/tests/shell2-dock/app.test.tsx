/**
 * The dock mounted in shell2 (lane UX-S3): `Shell2App` headless on a fake
 * bridge. The card takes the keys when an Ask arrives, a key answers it
 * through the bridge's own call, and the composer gets the keys back. The
 * Thread keeps at least 12 rows at 80x24 while the card is up.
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

async function mount(width = 80, height = 24, tasksSetting: "auto" | "docked" | "off" = "auto"): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} tasksSetting={tasksSetting} />, {
    width,
    height,
    exitOnCtrlC: false,
  });
  const frame = async (): Promise<string[]> => {
    // Two repaint windows: the dock syncs in one, the focus lands in the next.
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").map((row) => row.trimEnd());
  };
  await frame();
  return { setup, bridge, frame, done: () => setup.renderer.destroy() };
}

/** A turn that runs, then a shell command that asks first. */
async function askApproval(app: Mounted, preview?: string, queued: readonly string[] = []): Promise<string[]> {
  await app.setup.mockInput.typeText("fit the residuals");
  app.setup.mockInput.pressEnter();
  await app.frame();
  app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
  for (const text of queued) {
    await app.setup.mockInput.typeText(text);
    app.setup.mockInput.pressEnter();
    await app.frame();
  }
  app.bridge.deliver({ approval_request: { id: 7, tool: "shell_exec", description: "Run this command?", options: ["once", "always", "reject"], ...(preview === undefined ? {} : { diff: preview }) } });
  await settle();
  return app.frame();
}

const answers = (bridge: FakeBridge) => bridge.sent.filter((line) => !("cancel_turn" in line));

/** The Thread's rows: under the header, above the live line (a turn runs).
 * Under a card the live line names Ctrl+C: Esc is the card's (2026-12-30). */
function threadRows(rows: string[]): number {
  return rows.findIndex((row) => row.includes("^C stop")) - 1;
}

describe("the dock in Shell2App", () => {
  it("an Ask takes the keys: a digit answers it, then the composer types again", async () => {
    const app = await mount();
    const card = await askApproval(app);
    expect(card.join("\n")).toContain("Run this command?");
    expect(card[23]).toContain("1-3 or ↑↓ enter");
    // At 80x24 the Thread keeps at least 12 rows above the card.
    expect(threadRows(card)).toBeGreaterThanOrEqual(12);

    await app.setup.mockInput.typeText("1");
    const after = await app.frame();
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    // The digit was the card's: the composer did not get it.
    expect(after[22]).toBe(" › Message R4…");
    expect(after.join("\n")).not.toContain("1-3 or ↑↓ enter");

    await app.setup.mockInput.typeText("next");
    expect((await app.frame())[22]).toBe(" › next");
    app.done();
  });

  it("Esc asks first; Enter confirms the reject", async () => {
    const app = await mount();
    await askApproval(app);
    app.setup.mockInput.pressEscape();
    const confirm = await app.frame();
    expect(confirm[23]).toContain("enter confirm");
    expect(answers(app.bridge)).toEqual([]);
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
    app.done();
  });

  it("Tab on No adds a note: the reject goes out, then the note as the next message", async () => {
    const app = await mount();
    await askApproval(app);
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressTab();
    await app.frame();
    await app.setup.mockInput.typeText("use the venv");
    expect((await app.frame()).join("\n")).toContain("use the venv▌");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
    // The turn still runs: the note waits in the queue as a message.
    expect((await app.frame()).join("\n")).toContain("use the venv");
    app.done();
  });

  it("Ctrl+G with no Ask says so; with one it gives the keys back and takes them again", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("g", { ctrl: true });
    expect((await app.frame()).join("\n")).toContain("no Ask is waiting");

    await askApproval(app);
    app.setup.mockInput.pressKey("g", { ctrl: true });
    const released = await app.frame();
    expect(released.join("\n")).toContain("^G to answer");
    await app.setup.mockInput.typeText("x");
    expect((await app.frame())[22]).toBe(" › x");
    expect(answers(app.bridge)).toEqual([]);

    app.setup.mockInput.pressKey("g", { ctrl: true });
    expect((await app.frame())[23]).toContain("1-3 or ↑↓ enter");
    app.done();
  });

  it("PgUp/PgDn page only the card evidence, never answer, and preserve the selection", async () => {
    const app = await mount();
    // 30 lines: more than the card can take from the Thread at 80x24 (a
    // card that fits shows everything and has nothing to page, 2026-12-30).
    const preview = Array.from({ length: 30 }, (_unused, index) => `evidence ${index + 1}`).join("\n");
    const first = await askApproval(app, preview);
    // The card took the Thread down to its last 3 rows to show 11 lines.
    expect(first.join("\n")).toContain("evidence 11");
    expect(first.join("\n")).toContain("19 more lines ↓");
    expect(threadRows(first)).toBe(3);
    for (let step = 0; step < 3; step += 1) {
      app.setup.mockInput.pressKey("\x1b[6~");
      await app.frame();
    }
    const bottom = await app.frame();
    expect(bottom.join("\n")).toContain("evidence 30");
    expect(bottom.join("\n")).toContain("19 lines above ↑");
    expect(bottom.join("\n")).toContain("▸ 1 Yes, once");
    expect(bottom[23]).toContain("Pg↑↓ card");
    expect(answers(app.bridge)).toEqual([]);
    app.setup.mockInput.pressArrow("down");
    for (let step = 0; step < 3; step += 1) {
      app.setup.mockInput.pressKey("\x1b[5~");
      await app.frame();
    }
    const top = await app.frame();
    expect(top.join("\n")).toContain("evidence 1");
    expect(top.join("\n")).toContain("▸ 2 Yes, and do not ask again");
    expect(answers(app.bridge)).toEqual([]);
    await app.setup.mockInput.typeText("1");
    await app.frame();
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    app.done();
  });

  it("uses the narrowed Tasks card width after resize, with queued rows and the selection intact", async () => {
    const app = await mount(160, 32, "docked");
    // Long enough to need paging in the narrowed card even when the card
    // takes the Thread down to 3 rows (2026-12-30).
    const columns = Array.from({ length: 300 }, (_unused, index) => `--column-${index}`).join(" ");
    const preview = `python fit.py ${columns}\nchmod 600 /protected/fit.csv && echo NARROW-TAIL-52d8`;
    await askApproval(app, preview, ["queued one", "queued two"]);
    app.setup.resize(120, 32);
    const narrowed = await app.frame();
    expect(narrowed.join("\n")).toContain("queued two");
    app.setup.mockInput.pressArrow("down");
    let bottom: string[] = [];
    for (let step = 0; step < 30 && !bottom.join("\n").includes("NARROW-TAIL-52d8"); step += 1) {
      app.setup.mockInput.pressKey("\x1b[6~");
      bottom = await app.frame();
    }
    expect(bottom.join("\n")).toContain("NARROW-TAIL-52d8");
    expect(bottom.join("\n")).toContain("lines above ↑");
    expect(bottom.join("\n")).not.toContain("more lines ↓");
    expect(bottom.join("\n")).toContain("▸ 2 Yes, and do not ask again");
    expect(answers(app.bridge)).toEqual([]);
    app.setup.resize(160, 32);
    let top: string[] = [];
    for (let step = 0; step < 30 && !top.join("\n").includes("python fit.py --column-0"); step += 1) {
      app.setup.mockInput.pressKey("\x1b[5~");
      top = await app.frame();
    }
    expect(top.join("\n")).toContain("python fit.py --column-0");
    expect(top.join("\n")).toContain("▸ 2 Yes, and do not ask again");
    expect(top.join("\n")).toContain("queued two");
    expect(answers(app.bridge)).toEqual([]);
    app.done();
  });

  it("a paste while the note is typed goes to the note, not the draft", async () => {
    const app = await mount();
    await askApproval(app);
    app.setup.mockInput.pressTab();
    await app.frame();
    await app.setup.mockInput.pasteBracketedText("only once\nplease");
    const frame = await app.frame();
    expect(frame.join("\n")).toContain("only once please▌");
    expect(frame[22]).toBe(" › Message R4…");
    app.done();
  });
});
