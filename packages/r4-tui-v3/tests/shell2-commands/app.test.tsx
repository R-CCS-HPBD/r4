/**
 * Lane UX-S6c mounted in shell2 (headless): a navigation verb opens its
 * place and writes no Thread row; `?` is the help page; Ctrl+P is the
 * palette over the shell; a removed key names its replacement; a command's
 * output is the output page. The classic machinery is a stand-in here
 * (`frozen.test.ts` runs the real one).
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { Shell2App } from "../../src/shell2/app";
import type { Classic, ClassicHost, OverlayEntry } from "../../src/shell2/commands";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import type { SlashBackend } from "../../src/shell2/composer/slash-adapter";
import { type MigratedOverrides, migrateOverrides } from "../../src/shell2/keymap";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (frame: string): string[] => frame.split("\n").map((row) => row.trimEnd());

interface Stand {
  dispatched: string[];
  closes: number;
  palette: () => boolean;
}

/** The classic machinery as a stand-in: `/echo` prints two lines through
 * the sinks (as the frozen dispatcher would), the palette is one row. */
function standIn(): { stand: Stand; load: (host: ClassicHost) => Promise<Classic>; overlays: () => Promise<readonly OverlayEntry[]> } {
  const [palette, setPalette] = createSignal(false);
  const stand: Stand = { dispatched: [], closes: 0, palette };
  const load = async (host: ClassicHost): Promise<Classic> => {
    const backend: SlashBackend = {
      loadCatalog: async () => [{ name: "echo", help: "two lines", takesArgs: false }],
      filter: (catalog, query) => catalog.filter((entry) => entry.name.startsWith(query.replace(/^\//u, ""))),
      exact: (catalog, name) => catalog.find((entry) => entry.name === name),
      needsArgs: () => false,
      manifestKnows: () => false,
      dispatch: async (line) => {
        stand.dispatched.push(line);
        host.sinks.output.add("first line of output");
        host.sinks.output.add("second line of output");
        return { kind: "handled" };
      },
    };
    return {
      backend,
      closeOverlays: () => {
        stand.closes += 1;
        setPalette(false);
      },
      openPalette: () => setPalette(true),
      release: () => undefined,
    };
  };
  const view = () => (
    <box position="absolute" top={3} left={4} width={30} height={3}>
      <text>STAND-IN PALETTE</text>
    </box>
  );
  const overlays = async (): Promise<readonly OverlayEntry[]> => [{ name: "palette", open: palette, view }];
  return { stand, load, overlays };
}

interface Mounted {
  setup: Setup;
  bridge: FakeBridge;
  runtime: SessionRuntime;
  stand: Stand;
  quits: () => number;
  frame: () => Promise<string[]>;
  done: () => void;
}

async function mount(overrides: MigratedOverrides = migrateOverrides({})): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const parts = standIn();
  let runtime: SessionRuntime | undefined;
  let quits = 0;
  const setup = await testRender(
    () => (
      <Shell2App
        bridge={bridge}
        onQuit={() => (quits += 1)}
        onRuntime={(made) => (runtime = made)}
        commandHost={{ loadClassic: parts.load, loadOverlays: parts.overlays, overrides }}
      />
    ),
    { width: 80, height: 24, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string[]> => {
    await pause(40);
    await setup.renderOnce();
    return rowsOf(setup.captureCharFrame());
  };
  await frame();
  return { setup, bridge, runtime: runtime as SessionRuntime, stand: parts.stand, quits: () => quits, frame, done: () => setup.renderer.destroy() };
}

const sends = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "send_message");

describe("commands in Shell2App", () => {
  it("/tasks opens Tasks: no message, no Thread row, the frozen dispatcher is not called", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("/tasks");
    app.setup.mockInput.pressEnter();
    const rows = await app.frame();
    expect(rows[22]).toBe(" › type to filter");
    expect(rows[23]).toContain("esc close");
    expect(sends(app.bridge)).toHaveLength(0);
    expect(app.stand.dispatched).toEqual([]);
    expect(turnsOf(app.runtime.view())).toHaveLength(0);
    expect(rows.join("\n")).not.toContain("/tasks");
    app.done();
  });

  it("/sessions opens the Sessions page", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("/sessions");
    app.setup.mockInput.pressEnter();
    expect((await app.frame())[0]).toContain("Sessions");
    expect(sends(app.bridge)).toHaveLength(0);
    app.done();
  });

  it("/quit quits", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("/quit");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });

  it("? on an empty composer is the help page; Esc closes it", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("?");
    const help = await app.frame();
    expect(help[0]).toBe(" example › Help");
    expect(help[1]).toBe(" THE COMPOSER");
    expect(help.join("\n")).toContain(" EVERYWHERE");
    expect(help[23]).toContain("esc close");
    app.setup.mockInput.pressEscape();
    const back = await app.frame();
    expect(back[22]).toBe(" › Message R4…");
    expect(back.join("\n")).not.toContain("EVERYWHERE");
    // The composer has the keys again.
    await app.setup.mockInput.typeText("hello");
    expect((await app.frame())[22]).toBe(" › hello");
    app.done();
  });

  it("help advertises the working mode cycle but not shell execution", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("?");
    const help = (await app.frame()).join("\n");
    expect(help).toContain("mode: chat → plan → autopilot");
    expect(help).not.toContain("run a shell command");

    app.setup.mockInput.pressEscape();
    await app.frame();
    await app.setup.mockInput.pressTab({ shift: true });
    await settle();
    const mode = app.bridge.requests.findLast((made) => made.method === "set_interaction_mode");
    expect(mode?.params).toEqual({ mode: "plan" });
    expect(app.runtime.view().session.mode).toBe("chat");
    mode?.resolve({ mode: "plan", state: initResult({ interaction_mode: "plan" }) });
    await settle();
    expect(app.runtime.view().session.mode).toBe("plan");

    await app.setup.mockInput.typeText("!printf should-not-run");
    app.setup.mockInput.pressEnter();
    const shellRefusal = await app.frame();
    expect(shellRefusal[23]).toContain("shell commands are not in this preview yet");
    expect(sends(app.bridge)).toHaveLength(0);
    expect(app.stand.dispatched).toEqual([]);
    app.done();
  });

  it("a removed key answers with a toast naming its replacement", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("F2");
    expect((await app.frame())[23]).toContain("F2 (Research) is removed: research loops are Tasks (^T)");
    app.done();
  });

  it("a migrated saved chord does its shell2 action", async () => {
    const app = await mount(migrateOverrides({ "help.toggle": "F10" }));
    app.setup.mockInput.pressKey("F10");
    expect((await app.frame())[0]).toBe(" example › Help");
    app.done();
  });

  it("Ctrl+P opens the palette over the shell; the composer does not type; Esc is the modal sweep", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("p", { ctrl: true });
    const open = await app.frame();
    expect(open.join("\n")).toContain("STAND-IN PALETTE");
    await app.setup.mockInput.typeText("abc");
    expect((await app.frame())[22]).toBe(" › Message R4…");
    app.setup.mockInput.pressEscape();
    const closed = await app.frame();
    expect(app.stand.closes).toBe(1);
    expect(closed.join("\n")).not.toContain("STAND-IN PALETTE");
    app.done();
  });

  it("a command's output is the output page, titled by the command; nothing is sent", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("/echo");
    app.setup.mockInput.pressEnter();
    const rows = await app.frame();
    expect(app.stand.dispatched).toEqual(["/echo"]);
    expect(rows[0]).toBe(" example › /echo");
    expect(rows[1]).toBe(" first line of output");
    expect(rows[2]).toBe(" second line of output");
    expect(sends(app.bridge)).toHaveLength(0);
    app.setup.mockInput.pressEscape();
    expect((await app.frame())[22]).toBe(" › Message R4…");
    app.done();
  });
  it("review: a saved Sessions chord opens the Sessions page", async () => {
    const app = await mount(migrateOverrides({ "tab.new": "F10" }));
    app.setup.mockInput.pressKey("F10");
    expect((await app.frame())[0]).toContain("Sessions");
    app.done();
  });

  it("review: F1 while the Tasks list has the keys is help, with the Tasks keys first", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("t", { ctrl: true });
    expect((await app.frame())[22]).toBe(" › type to filter");
    app.setup.mockInput.pressKey("F1");
    const help = await app.frame();
    expect(help[0]).toBe(" example › Help");
    expect(help[1]).toBe(" TASKS");
    app.done();
  });

  it("review: F1 while a Thread object has the keys is scoped help and dispatches no duplicate command", async () => {
    const app = await mount();
    app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t-object" } } });
    app.bridge.deliver({
      event: { type: "agent_spawn", message: "", data: { agent_id: "reviewer", child_session_id: "reviewer-log", task: "review the fit" } },
    });
    await settle();
    await app.frame();
    app.setup.mockInput.pressTab();
    expect((await app.frame()).some((row) => row.startsWith("▌"))).toBe(true);
    app.setup.mockInput.pressKey("F1");
    const help = await app.frame();
    expect(help[0]).toBe(" example › Help");
    expect(help[1]).toBe(" THREAD OBJECTS");
    expect(app.stand.dispatched).toEqual([]);
    expect(sends(app.bridge)).toHaveLength(0);
    app.done();
  });

  it("review: Ctrl+K on the help page closes it; leaving Sessions shows the composer, not the page", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("?");
    expect((await app.frame())[0]).toBe(" example › Help");
    app.setup.mockInput.pressKey("k", { ctrl: true });
    expect((await app.frame())[0]).toContain("Sessions");
    app.setup.mockInput.pressEscape();
    const back = await app.frame();
    expect(back.join("\n")).not.toContain("EVERYWHERE");
    expect(back[0]).not.toContain("Help");
    expect(back[22]).toBe(" › Message R4…");
    app.done();
  });

  it("review: Ctrl+K while a setup overlay has the keys stays with the overlay", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("p", { ctrl: true });
    expect((await app.frame()).join("\n")).toContain("STAND-IN PALETTE");
    app.setup.mockInput.pressKey("k", { ctrl: true });
    expect((await app.frame())[0]).not.toContain("Sessions");
    app.done();
  });

  it("retained work uses the same attention in the mounted header and Sessions inbox", async () => {
    const app = await mount();
    app.bridge.deliver({ session_title: { session_id: "fx-1", name: "paper review" } });
    app.bridge.deliver({
      event: { type: "agent_spawn", message: "", data: { agent_id: "team", child_session_id: "team-log", task: "paper review" } },
    });
    app.bridge.deliver({
      event: {
        type: "agent_spawn",
        message: "",
        data: { agent_id: "reviewer", child_session_id: "reviewer-log", parent_agent_id: "team", task: "reviewer" },
      },
    });
    app.bridge.deliver({ ask_user_request: { id: "question", question: "write results/fit.md?", options: ["Yes", "No"] } });
    app.bridge.emit("init_state", initResult({ id: "quiet", name: "quiet" }));
    await settle();
    const rows = await app.frame();
    expect(rows[0]).toContain("quiet");
    expect(rows[0]).toContain("1 running · 1 needs you");

    await app.setup.mockInput.typeText("/sessions");
    app.setup.mockInput.pressEnter();
    const inbox = (await app.frame()).join("\n");
    expect(inbox).toContain("paper review");
    expect(inbox).toContain("write results/fit.md?");
    app.done();
  });
});
