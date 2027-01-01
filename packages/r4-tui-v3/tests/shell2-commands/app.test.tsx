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
import type { Classic, ClassicHost, CommandHost, OverlayEntry } from "../../src/shell2/commands";
import { NEW_SESSION_HINT } from "../../src/shell2/commands/controller";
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
  /** The open overlay holds Esc for a step of its own (a pending confirm). */
  staged: boolean;
}

/** The classic machinery as a stand-in: `/echo` prints two lines through
 * the sinks (as the frozen dispatcher would), the palette is one row. */
function standIn(): { stand: Stand; load: (host: ClassicHost) => Promise<Classic>; overlays: () => Promise<readonly OverlayEntry[]> } {
  const [palette, setPalette] = createSignal(false);
  const stand: Stand = { dispatched: [], closes: 0, palette, staged: false };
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
      ownsEscape: () => stand.staged,
      release: () => undefined,
    };
  };
  const view = () => (
    <box position="absolute" top={3} left={4} width={30} height={3} backgroundColor="#000000">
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
  until: (ready: (rows: string[]) => boolean) => Promise<string[]>;
  done: () => void;
  /** The `!cmd` lines the app ran: never the user's real shell (review F8). */
  shellRuns: string[];
}

async function mount(overrides: MigratedOverrides = migrateOverrides({}), extra: Partial<CommandHost> = {}): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const parts = standIn();
  let runtime: SessionRuntime | undefined;
  let quits = 0;
  const shellRuns: string[] = [];
  const runShell = async (command: string) => {
    shellRuns.push(command);
    return { command, exitCode: 0, stdout: "fake-shell-out\n", stderr: "", durationMs: 1 };
  };
  const setup = await testRender(
    () => (
      <Shell2App
        bridge={bridge}
        onQuit={() => (quits += 1)}
        onRuntime={(made) => (runtime = made)}
        commandHost={{ loadClassic: parts.load, loadOverlays: parts.overlays, overrides, ...extra }}
        runShell={runShell}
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
  /** Frames until `ready` holds: a lone Esc is handled and repainted late on
   * a loaded machine, and a pane has its own prompt row where the composer
   * was (lane ux), so one frame after Esc can still be the pane. The last
   * frame either way. */
  const until = async (ready: (rows: string[]) => boolean): Promise<string[]> => {
    let rows = await frame();
    for (let tries = 0; tries < 25 && !ready(rows); tries += 1) rows = await frame();
    return rows;
  };
  const done = (): void => setup.renderer.destroy();
  return { setup, bridge, runtime: runtime as SessionRuntime, stand: parts.stand, quits: () => quits, frame, until, done, shellRuns };
}

/** No pane is on screen: the header has no crumb (` example › Help`). */
const composerBack = (rows: string[]): boolean => !(rows[0] ?? "").includes("›");

const sends = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "send_message");

describe("commands in Shell2App", () => {
  it("/tasks opens Tasks: no message, no Thread row, the frozen dispatcher is not called", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("/tasks");
    app.setup.mockInput.pressEnter();
    const rows = await app.frame();
    expect(rows[22]).toMatch(/^ › type to filter +this project$/u);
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
    expect(help[1]).toMatch(/^ r4 console v\d/u);
    expect(help[2]).toBe(" THE COMPOSER");
    expect(help.join("\n")).toContain(" EVERYWHERE");
    expect(help[23]).toContain("esc close");
    app.setup.mockInput.pressEscape();
    const back = await app.until(composerBack);
    expect(back[22]).toBe(" › Message R4…");
    expect(back.join("\n")).not.toContain("EVERYWHERE");
    // The composer has the keys again.
    await app.setup.mockInput.typeText("hello");
    expect((await app.frame())[22]).toBe(" › hello");
    app.done();
  });

  it("review: over a multi-row draft the help page keeps the pane's rows: prompt row directly above the footer", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("word ".repeat(40));
    const draft = await app.frame();
    // The draft is three rows tall: the composer starts above row 22.
    expect(draft[20]).toStartWith(" ›word word");
    app.setup.mockInput.pressKey("F1");
    const help = await app.until((rows) => (rows[0] ?? "").includes("Help"));
    expect(help[0]).toBe(" example › Help");
    expect(help[21]).not.toBe("");
    expect(help[22]).toMatch(/^ › type to filter +1–21 of \d+$/u);
    expect(help[23]).toContain("esc close");
    expect(help.join("\n")).not.toContain("word word");
    // The draft is still there when the page closes.
    app.setup.mockInput.pressEscape();
    const back = await app.until(composerBack);
    expect(back[20]).toStartWith(" ›word word");
    app.done();
  });

  it("help advertises the mode cycle and `!cmd`, which runs in the injected shell (C10, R9)", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("?");
    const help = (await app.frame()).join("\n");
    expect(help).toContain("mode: chat → plan → autopilot");
    expect(help).toContain("!cmd");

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

    await app.setup.mockInput.typeText("!printf fake");
    app.setup.mockInput.pressEnter();
    await settle();
    await app.frame();
    expect(app.shellRuns).toEqual(["printf fake"]);
    expect(String(sends(app.bridge)[0]?.params.text ?? "")).toContain("fake-shell-out");
    expect(app.stand.dispatched).toEqual([]);
    app.done();
  });

  it("a removed key answers with a toast naming its replacement", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("F2");
    expect((await app.frame())[23]).toContain("F2 (Research) is removed: /research opens it, its loops are Tasks (^T)");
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
    // UX review 2026-12-30 (rubric-07): under an overlay the composer does
    // not invite (`Message R4…`), and the footer names Esc alone, not the
    // chat's keys (`^K sessions · ? help`), which the overlay does not pass.
    expect(open[22]).toBe(" ›");
    expect(open[23]).toMatch(/ {2}esc close$/u);
    expect(open[23]).not.toContain("help");
    expect(open[23]).not.toContain("sessions");
    await app.setup.mockInput.typeText("abc");
    expect((await app.frame())[22]).toBe(" ›");
    app.setup.mockInput.pressEscape();
    const closed = await app.until(composerBack);
    expect(app.stand.closes).toBe(1);
    expect(closed.join("\n")).not.toContain("STAND-IN PALETTE");
    expect(closed[22]).toBe(" › Message R4…");
    expect(closed[23]).toMatch(/\? help$/u);
    app.done();
  });

  // 2026-12-24 (audit slash.md E): Esc always ran the modal sweep, so an
  // overlay's pending confirm closed the whole overlay.
  it("Esc on an overlay in a step of its own is the overlay's; the next Esc is the sweep", async () => {
    const app = await mount();
    app.setup.mockInput.pressKey("p", { ctrl: true });
    expect((await app.frame()).join("\n")).toContain("STAND-IN PALETTE");
    app.stand.staged = true;
    // The overlay holds a step of its own: Esc goes back there (rubric-07).
    expect((await app.until((rows) => (rows[23] ?? "").includes("esc back")))[23]).toMatch(/ {2}esc back$/u);
    app.setup.mockInput.pressEscape();
    const kept = await app.frame();
    expect(app.stand.closes).toBe(0);
    expect(kept.join("\n")).toContain("STAND-IN PALETTE");
    app.stand.staged = false;
    app.setup.mockInput.pressEscape();
    const closed = await app.until((rows) => !rows.join("\n").includes("STAND-IN PALETTE"));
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
    expect((await app.until(composerBack))[22]).toBe(" › Message R4…");
    app.done();
  });

  it("S15: a key typed over the output page closes it and is typed into the composer (the first character kept)", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("/echo");
    app.setup.mockInput.pressEnter();
    expect((await app.frame())[0]).toBe(" example › /echo");
    await app.setup.mockInput.typeText("/ec");
    const rows = await app.until(composerBack);
    expect(rows[0]).not.toContain("/echo");
    expect(rows[22]).toBe(" › /ec");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.stand.dispatched).toEqual(["/echo", "/echo"]);
    app.done();
  });

  it("S15: the help page does not hand typed keys on (typing there is no draft)", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("?");
    expect((await app.frame())[0]).toBe(" example › Help");
    await app.setup.mockInput.typeText("x");
    expect((await app.frame())[0]).toBe(" example › Help");
    app.done();
  });

  it("S6: the help page lists every command of the backend catalog, and the version", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("?");
    const first = await app.frame();
    expect(first[1]).toMatch(/^ r4 console v\d+\.\d+\.\d+$/u);
    app.setup.mockInput.pressKey("END");
    // 2026-12-30 (rubric-20): what changed from the previous console is the
    // page's last section; the catalog is the one before it.
    const end = await app.until((rows) => rows.join("\n").includes("CHANGES FROM THE PREVIOUS CONSOLE"));
    expect(end.join("\n")).toContain("the activity tabs are gone");
    await app.setup.mockInput.typeText("echo");
    const found = await app.until((rows) => rows.join("\n").includes("ALL COMMANDS"));
    expect(found.join("\n")).toMatch(/\/echo +two lines/u);
    app.done();
  });

  it("C4: a host without a newSession member: Ctrl+N opens Sessions and says how to start one", async () => {
    const app = await mount(migrateOverrides({}), { newSession: undefined });
    app.setup.mockInput.pressKey("n", { ctrl: true });
    const rows = await app.frame();
    expect(rows[0]).toContain("Sessions");
    expect(rows.join("\n")).toContain(NEW_SESSION_HINT);
    app.done();
  });

  // 2026-12-24 (audit slash A13): `/bg` answered "no background work" after a `!cmd`.
  it("A13: /bg lists the `!cmd` this console ran", async () => {
    const app = await mount();
    await app.setup.mockInput.typeText("!printf fake");
    app.setup.mockInput.pressEnter();
    await settle();
    await app.frame();
    await app.setup.mockInput.typeText("/bg");
    app.setup.mockInput.pressEnter();
    // 2026-12-30 (persona-12): `/bg` reads the session's jobs too.
    await settle();
    app.bridge.requests.findLast((made) => made.method === "list_jobs")?.resolve({ jobs: [] });
    const rows = await app.until((frame) => frame.join("\n").includes("background work (1)"));
    expect(rows.join("\n")).toContain("background work (1)");
    expect(rows.join("\n")).toMatch(/done\s+shell \d+s {2}\$ printf fake/u);
    expect(app.stand.dispatched).toEqual([]);
    app.done();
  });

  // 2026-12-24 (audit slash A5; compute IC-24): the tab verbs and ^E were toasts.
  it("A5, IC-24: /tab 2 switches to the inbox's second session; ^E in the inbox opens the project list", async () => {
    const app = await mount();
    await settle();
    app.bridge.requests.findLast((made) => made.method === "list_sessions")?.resolve({ sessions: [{ id: "fx-1", name: "fixture session" }, { id: "fx-2", name: "older fit" }] });
    await settle();
    await app.setup.mockInput.typeText("/tab 2");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.bridge.requests.findLast((made) => made.method === "load_session")?.params).toEqual({ session_id: "fx-2" });
    app.bridge.requests.findLast((made) => made.method === "load_session")?.resolve(initResult({ id: "fx-2", name: "older fit" }));
    await settle();
    app.setup.mockInput.pressKey("k", { ctrl: true });
    expect((await app.frame())[0]).toContain("Sessions");
    app.setup.mockInput.pressKey("e", { ctrl: true });
    await app.frame();
    expect(app.bridge.requests.some((made) => made.method === "project_list")).toBe(true);
    app.done();
  });

  it("C4, C5, S13, D3: the host's members run Ctrl+N, /new, /undo, /rewind, /resume <id>, Alt+W", async () => {
    const calls: string[] = [];
    const app = await mount(migrateOverrides({}), {
      newSession: () => calls.push("new"),
      undo: () => calls.push("undo"),
      rewind: () => calls.push("rewind"),
      resume: (id) => calls.push(`resume:${id}`),
      openGraph: (id) => calls.push(`graph:${id}`),
    });
    app.setup.mockInput.pressKey("n", { ctrl: true });
    for (const line of ["/new", "/tab new", "/undo", "/rewind", "/resume fx-2", "/sessions resume fx-3", "/workflow graph"]) {
      await app.setup.mockInput.typeText(line);
      app.setup.mockInput.pressEnter();
      await app.frame();
    }
    app.setup.mockInput.pressKey("w", { meta: true });
    await app.frame();
    expect(calls).toEqual(["new", "new", "new", "undo", "rewind", "resume:fx-2", "resume:fx-3", "graph:", "graph:"]);
    expect(app.stand.dispatched).toEqual([]);
    expect(sends(app.bridge)).toHaveLength(0);
    app.done();
  });

  it("C5: Esc Esc on an idle, empty composer runs the host's rewind", async () => {
    const calls: string[] = [];
    const app = await mount(migrateOverrides({}), { rewind: () => calls.push("rewind") });
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressEscape();
    await app.frame();
    expect(calls).toEqual(["rewind"]);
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
    expect((await app.frame())[22]).toMatch(/^ › type to filter +this project$/u);
    app.setup.mockInput.pressKey("F1");
    const help = await app.frame();
    expect(help[0]).toBe(" example › Help");
    expect(help[2]).toBe(" TASKS");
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
    // Lane ux (2026-12-04): the help page is a pane; its header has the summary.
    expect(help[0]).toMatch(/^ example › Help +1 running$/u);
    expect(help[2]).toBe(" AN ITEM IN THE CONVERSATION (A MESSAGE, A TOOL CALL, A RESULT)");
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
    const back = await app.until(composerBack);
    expect(back.join("\n")).not.toContain("EVERYWHERE");
    expect(back[0]).not.toContain("Sessions");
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
