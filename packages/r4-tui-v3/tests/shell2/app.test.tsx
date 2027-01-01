/**
 * shell2 rendered headless (lane UX-S1): the app on a fake bridge client.
 * The frame is the core renderer's rows; keys reach the composer
 * (src/shell2/composer) and the navigation store.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { escArmedHint } from "../../src/lib/esc-interrupt";
import type { SelectionLike } from "../../src/lib/selection-copy";
import { type CompletionPort, type FrameRenderer, Shell2App, type Shell2Props, completionWatcher } from "../../src/shell2/app";
import { QUIT_HINT } from "../../src/shell2/composer";
import type { ComposerProps } from "../../src/shell2/state/composer-seam";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import { AGENT_RESTARTING, AGENT_STOPPED, AGENT_STOPPED_NOTICE, OFFLINE_REFUSED } from "../../src/shell2/state/status-words";
import { FakeBridge, type PendingRequest, initResult, settle } from "./helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;

interface Mounted {
  setup: Setup;
  bridge: FakeBridge | null;
  runtime: SessionRuntime;
  quits: () => number;
  frame: () => Promise<string>;
  done: () => void;
}

const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(bridge: FakeBridge | null, size = { width: 80, height: 24 }, composer?: (props: ComposerProps) => unknown): Promise<Mounted> {
  let runtime: SessionRuntime | undefined;
  let quits = 0;
  const setup = await testRender(
    () => (
      <Shell2App
        bridge={bridge}
        onQuit={() => (quits += 1)}
        onRuntime={(made) => (runtime = made)}
        composer={composer as never}
      />
    ),
    // As the entry point (index.tsx): Ctrl+C is a key of the shell.
    { ...size, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string> => {
    // One repaint window of the app (16 ms), then a render.
    await pause(40);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  return { setup, bridge, runtime: runtime as SessionRuntime, quits: () => quits, frame, done: () => setup.renderer.destroy() };
}

function ready(): FakeBridge {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  return bridge;
}

const rowsOf = (frame: string): string[] => frame.split("\n").map((row) => row.trimEnd());

/** The messages the console sent (it also asks for the session list). */
const sends = (bridge: FakeBridge): PendingRequest[] => bridge.requests.filter((made) => made.method === "send_message");

/** The latest request of one method; the test fails when there is none. */
function requestOf(bridge: FakeBridge, method: string): PendingRequest {
  const found = bridge.requests.findLast((made) => made.method === method);
  expect(found).toBeDefined();
  return found as PendingRequest;
}

function event(type: string, message = "", data: Record<string, unknown> = {}) {
  return { event: { type, message, data } };
}

describe("Shell2App", () => {
  it("idle: header, the welcome, the composer row and the footer; no pane, no border", async () => {
    const app = await mount(ready());
    const rows = rowsOf(await app.frame());
    expect(rows[0]).toMatch(/^ example · fixture session\s+idle$/);
    // The R4 logo heads the welcome (parity lane L6, 2026-12-04).
    expect(rows[1]).toBe("   ██████╗ ██╗  ██╗");
    expect(rows).toContain("   R4 · fixture-model via local");
    expect(rows[22]).toBe(" › Message R4…");
    expect(rows[23]).toMatch(/^ fixture-model · chat · ctx 0%\s+\^K sessions · \? help$/);
    expect(rows.join("\n")).not.toMatch(/[│┌└╭╰]|Chat with R4/u);
    app.done();
  });

  it("a typed message goes to the bridge and streams into the Thread", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    await app.setup.mockInput.typeText("fit the residuals");
    expect(rowsOf(await app.frame())[22]).toBe(" › fit the residuals");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(bridge.last().method).toBe("send_message");
    expect(bridge.last().params).toEqual({ text: "fit the residuals" });

    bridge.deliver(event("turn_opened", "", { turn_id: "t1" }));
    bridge.deliver(event("response_chunk", "I will look at the data files first. "));
    bridge.deliver(event("tool_call", "", { tool_call_id: "c1", name: "file_read", arguments: '{"path":"data/picks.csv"}' }));
    const live = rowsOf(await app.frame());
    expect(live[0]).toMatch(/1 running$/);
    expect(live[1]).toBe(" › fit the residuals");
    expect(live[2]).toBe("   I will look at the data files first.");
    expect(live[3]).toMatch(/^   . file_read data\/picks\.csv\s+\d+s$/u);
    // Four rows of fixed chrome while the turn runs: the live line is above the composer.
    expect(live[21]).toMatch(/^ . file_read data\/picks\.csv · \d+s · esc esc stop$/u);
    expect(live[22]).toBe(" › Message R4…");

    bridge.deliver(event("tool_result", "40 lines", { tool_call_id: "c1", name: "file_read", status: "ok" }));
    bridge.last().resolve({ response: "I will look at the data files first. " });
    await settle();
    const done = rowsOf(await app.frame());
    expect(done[0]).toMatch(/idle$/);
    expect(done.join("\n")).not.toContain("esc esc stop");
    expect(done.join("\n")).toContain("✓ file_read data/picks.csv");
    app.done();
  });

  it("Enter during a turn queues; the queued message is a dim dock row", async () => {
    const app = await mount(ready());
    await app.setup.mockInput.typeText("first");
    app.setup.mockInput.pressEnter();
    await app.frame();
    await app.setup.mockInput.typeText("also plot");
    app.setup.mockInput.pressEnter();
    const frame = await app.frame();
    expect(app.runtime.queued()).toEqual(["also plot"]);
    expect(frame).toContain("› also plot");
    expect(frame).toContain("(queued");
    expect(sends(app.bridge as FakeBridge)).toHaveLength(1);
    app.done();
  });

  it("Shift+Tab cycles only from canonical owner replies: chat, plan, autopilot, chat", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    for (const [before, next] of [["chat", "plan"], ["plan", "autopilot"], ["autopilot", "chat"]] as const) {
      const count = bridge.requests.length;
      await app.setup.mockInput.pressTab({ shift: true });
      await settle();
      expect(bridge.requests).toHaveLength(count + 1);
      expect(requestOf(bridge, "set_interaction_mode").params).toEqual({ mode: next });
      expect(app.runtime.view().session.mode).toBe(before);
      requestOf(bridge, "set_interaction_mode").resolve({ mode: next, state: initResult({ interaction_mode: next }) });
      await settle();
      await app.frame();
      expect(app.runtime.view().session.mode).toBe(next);
      expect(rowsOf(await app.frame())[23]).toMatch(new RegExp(`(?:^|· )${next}(?: ·| |$)`));
    }
    expect(await app.frame()).not.toContain("the mode cycle is not in this preview yet");
    app.done();
  });

  it("the autopilot notice stays past the toast window and clears on the next key", async () => {
    const app = await mount(ready(), { width: 120, height: 24 });
    const bridge = app.bridge as FakeBridge;
    for (const next of ["plan", "autopilot"]) {
      await app.setup.mockInput.pressTab({ shift: true });
      await settle();
      requestOf(bridge, "set_interaction_mode").resolve({ mode: next, state: initResult({ interaction_mode: next }) });
      await settle();
    }
    const notice = "autopilot: tools run without asking · deleting your files still asks · shift+tab changes mode";
    expect(await app.frame()).toContain(notice);
    await pause(2_100);
    expect(await app.frame()).toContain(notice);
    app.setup.mockInput.pressBackspace();
    const cleared = await app.frame();
    expect(cleared).not.toContain(notice);
    expect(cleared).toContain("· autopilot ·");
    app.done();
  });

  it("a key consumed by Sessions also dismisses the autopilot notice permanently", async () => {
    const app = await mount(ready(), { width: 120, height: 24 });
    const bridge = app.bridge as FakeBridge;
    for (const next of ["plan", "autopilot"]) {
      await app.setup.mockInput.pressTab({ shift: true });
      await settle();
      requestOf(bridge, "set_interaction_mode").resolve({ mode: next, state: initResult({ interaction_mode: next }) });
      await settle();
    }
    const notice = "autopilot: tools run without asking";
    expect(await app.frame()).toContain(notice);
    app.setup.mockInput.pressKey("k", { ctrl: true });
    expect(await app.frame()).not.toContain(notice);
    app.setup.mockInput.pressEscape();
    expect(await app.frame()).not.toContain(notice);
    app.done();
  });

  it("a mode reply never releases queued turns early", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    for (const text of ["first", "second", "third"]) {
      await app.setup.mockInput.typeText(text);
      app.setup.mockInput.pressEnter();
      await app.frame();
    }
    await app.setup.mockInput.pressTab({ shift: true });
    await settle();
    requestOf(bridge, "set_interaction_mode").resolve({ mode: "plan", state: initResult({ interaction_mode: "plan" }) });
    await settle();
    expect(app.runtime.queued()).toEqual(["second", "third"]);
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["first"]);

    sends(bridge)[0]?.resolve({ response: "first done" });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["first", "second"]);
    sends(bridge)[1]?.resolve({ response: "second done" });
    await settle();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["first", "second", "third"]);
    app.done();
  });

  it("a failed mode switch leaves canonical state alone and says why", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    await app.setup.mockInput.pressTab({ shift: true });
    await settle();
    requestOf(bridge, "set_interaction_mode").reject(new Error("owner refused"));
    await settle();
    const frame = await app.frame();
    expect(app.runtime.view().session.mode).toBe("chat");
    expect(frame).toContain("mode unchanged");
    expect(frame).toContain("owner refused");
    expect(sends(bridge)).toEqual([]);
    app.done();
  });

  it("a late mode failure from A never appears after B has loaded", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    await app.setup.mockInput.pressTab({ shift: true });
    await settle();
    const loading = app.runtime.request("load_session", { session_id: "fx-2" });
    requestOf(bridge, "load_session").resolve(initResult({ id: "fx-2", name: "other session" }));
    await loading;
    requestOf(bridge, "set_interaction_mode").reject(new Error("A refused"));
    await settle();
    const frame = await app.frame();
    expect(app.runtime.sessionId).toBe("fx-2");
    expect(app.runtime.view().session.mode).toBe("chat");
    expect(frame).not.toContain("A refused");
    expect(frame).not.toContain("mode unchanged");
    app.done();
  });

  it("a slash command is never sent to the model; /quit quits", async () => {
    const app = await mount(ready());
    await app.setup.mockInput.typeText("/teamup list");
    app.setup.mockInput.pressEnter();
    const frame = await app.frame();
    expect(sends(app.bridge as FakeBridge)).toHaveLength(0);
    // 2026-11-27 (lane UX-S6c): the command goes to the frozen dispatcher
    // (src/shell2/commands; tests/shell2-commands); it is not a Thread row.
    // With the catalog loaded it opens Tasks (the classic Work pane): Esc.
    expect(rowsOf(frame).join("\n")).not.toContain("/teamup list");
    app.setup.mockInput.pressEscape();
    await app.frame();
    await app.setup.mockInput.typeText("/quit");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });

  it("offline: the footer says so and a message is refused with a toast; the draft stays", async () => {
    const app = await mount(null);
    // UX review 2026-12-30 (rubric-12): one word, `offline`; the first
    // screen does not invite chatting and names the next step.
    const first = await app.frame();
    expect(rowsOf(first)[23]).toMatch(/ offline · /u);
    expect(first).toContain("offline: no backend. /tour and /help work.");
    expect(first).not.toContain("Type to chat");
    expect(first).not.toContain("demo:");
    expect(first).not.toContain("no bridge");
    await app.setup.mockInput.typeText("hello world");
    app.setup.mockInput.pressEnter();
    const frame = await app.frame();
    // The refusal is an error: it stays until a key and is kept for /log.
    expect(frame.replace(/\s+/gu, " ")).toContain(OFFLINE_REFUSED);
    expect(OFFLINE_REFUSED).toContain("start r4 again with a backend");
    // The draft stays (the refusal takes rows above the footer).
    expect(rowsOf(frame)).toContain(" › hello world");
    await app.setup.mockInput.pressTab({ shift: true });
    const refusedMode = await app.frame();
    expect(refusedMode).toContain("mode unchanged: the console is offline");
    expect(app.runtime.view().session.mode).toBe("chat");
    app.done();
  });

  it("a path that starts with / is prose, not a command", async () => {
    const app = await mount(ready());
    await app.setup.mockInput.typeText("/home/me/data.csv has what columns?");
    app.setup.mockInput.pressEnter();
    const rows = rowsOf(await app.frame());
    expect((app.bridge as FakeBridge).last().params).toEqual({ text: "/home/me/data.csv has what columns?" });
    expect(rows[22]).toBe(" › Message R4…");
    app.done();
  });

  it("Enter with a draft on a dead bridge: one restart, and the draft is sent when the bridge is up", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    bridge.emit("exit", new Error("bridge exited"));
    const stopped = await app.frame();
    expect(rowsOf(stopped)[23]).toContain(AGENT_STOPPED);
    // 2026-12-30 (rubric-13): said in plain words, with the key, and kept
    // until a key is pressed.
    expect(stopped.replace(/\s+/gu, " ")).toContain(AGENT_STOPPED_NOTICE);
    await app.setup.mockInput.typeText("typed-while-down");
    app.setup.mockInput.pressEnter();
    const frame = await app.frame();
    expect(bridge.starts).toBe(2);
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["typed-while-down"]);
    expect(rowsOf(frame)).toContain(" › Message R4…");
    expect(frame).not.toContain("the bridge is still starting");
    app.done();
  });

  it("Enter on an empty composer restarts a dead bridge, once", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(bridge.starts).toBe(1);
    bridge.emit("exit", new Error("bridge exited"));
    await app.frame();
    app.setup.mockInput.pressEnter();
    expect(await app.frame()).toContain(AGENT_RESTARTING);
    expect(bridge.starts).toBe(2);
    expect(app.runtime.status).toBe("up");
    expect(sends(bridge)).toHaveLength(0);
    app.done();
  });

  it("a bridge that does not start is an error row and a footer exception", async () => {
    const bridge = new FakeBridge();
    bridge.startError = new Error("Companion bridge preflight failed (python): r4");
    const app = await mount(bridge, { width: 100, height: 24 });
    const frame = await app.frame();
    expect(frame).toContain("✗ R4 bridge did not start: Companion bridge preflight failed (python): r4");
    expect(rowsOf(frame)[23]).toContain(AGENT_STOPPED);
    app.done();
  });

  it("the composer's chords reach the shell through the seam: detail, stop, take-back, quit", async () => {
    const app = await mount(ready());
    const bridge = app.bridge as FakeBridge;
    app.setup.mockInput.pressKey("o", { ctrl: true });
    expect(await app.frame()).toContain("detail on: every fold open");

    await app.setup.mockInput.typeText("first");
    app.setup.mockInput.pressEnter();
    await app.setup.mockInput.typeText("second");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.runtime.queued()).toEqual(["second"]);
    app.setup.mockInput.pressArrow("up");
    await settle();
    expect(rowsOf(await app.frame())[22]).toBe(" › second");
    expect(app.runtime.queued()).toEqual([]);

    // Ctrl+C clears the draft that came back; it does not arm the quit.
    app.setup.mockInput.pressCtrlC();
    expect(rowsOf(await app.frame())[22]).toBe(" › Message R4…");
    expect(app.quits()).toBe(0);

    app.setup.mockInput.pressEscape();
    expect(await app.frame()).toContain(escArmedHint(1));
    expect(bridge.sent).toEqual([]);
    app.setup.mockInput.pressEscape();
    expect(await app.frame()).toContain("stopping the turn");
    expect(bridge.sent).toEqual([{ cancel_turn: true }]);

    app.setup.mockInput.pressCtrlC();
    expect(await app.frame()).toContain(QUIT_HINT);
    app.setup.mockInput.pressCtrlC();
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });

  it("the keys that edit text are the input's: type, Backspace by character, Ctrl+U; a key that is not text adds nothing", async () => {
    const app = await mount(ready());
    const keys = app.setup.mockInput;
    const draft = async (): Promise<string> => rowsOf(await app.frame())[22] ?? "";
    await keys.typeText("ab");
    await keys.typeText("c ");
    await keys.typeText("d");
    expect(await draft()).toBe(" › abc d");
    keys.pressKey("u", { ctrl: true });
    expect(await draft()).toBe(" › Message R4…");

    await keys.pressKeys(["n", "é"]);
    keys.pressBackspace();
    expect(await draft()).toBe(" › n");
    await keys.pressKeys(["a", "😀"]);
    keys.pressBackspace();
    expect(await draft()).toBe(" › na");

    keys.pressArrow("left");
    keys.pressArrow("right");
    keys.pressKey("f", { meta: true });
    keys.pressKey(PAGE_UP);
    keys.pressKey(PAGE_DOWN);
    keys.pressKey("o", { ctrl: true });
    expect(await draft()).toBe(" › na");
    expect(sends(app.bridge as FakeBridge)).toHaveLength(0);
    app.done();
  });

  it("PgUp and PgDn scroll the Thread while the composer has the keyboard, with a draft of several lines too", async () => {
    const app = await mount(ready(), { width: 80, height: 12 });
    const bridge = app.bridge as FakeBridge;
    const keys = app.setup.mockInput;
    await keys.typeText("count");
    keys.pressEnter();
    await app.frame();
    bridge.deliver(event("turn_opened", "", { turn_id: "t1" }));
    const lines = Array.from({ length: 30 }, (_, i) => `line-${i + 1}.`);
    bridge.deliver(event("response_chunk", `${lines.join("\n\n")}\n`));
    bridge.last().resolve({ response: "" });
    await settle();
    expect(await app.frame()).toContain("line-30.");

    await keys.typeText("one");
    keys.pressKey("j", { ctrl: true });
    await keys.typeText("two");
    const tail = rowsOf(await app.frame());
    expect(tail.slice(9, 11)).toEqual([" › one", "   two"]);
    keys.pressKey(PAGE_UP);
    const up = rowsOf(await app.frame());
    expect(up.join("\n")).not.toContain("line-30.");
    expect(up.slice(9, 11)).toEqual([" › one", "   two"]);
    keys.pressKey(PAGE_DOWN);
    expect(await app.frame()).toContain("line-30.");
    // The caret did not move: the next character lands at the end.
    await keys.typeText("!");
    expect(rowsOf(await app.frame()).slice(9, 11)).toEqual([" › one", "   two!"]);
    app.done();
  });

  it("a pasted block is a chip and is sent as pasted, without control characters", async () => {
    const app = await mount(ready());
    const keys = app.setup.mockInput;
    await keys.typeText("a ");
    await keys.pasteBracketedText("l1\r\nl2\nl3\x1b[31m\x07");
    expect(rowsOf(await app.frame())[22]).toBe(" › a [Pasted text #1 ~3 lines]");
    keys.pressEnter();
    await app.frame();
    expect((app.bridge as FakeBridge).last().params).toEqual({ text: "a l1\nl2\nl3[31m" });
    app.done();
  });

  it("the composer is a seam: another component gets a host and events, and its height is the Thread's loss", async () => {
    const seen: ComposerProps[] = [];
    const app = await mount(ready(), { width: 80, height: 24 }, (props) => {
      seen.push(props);
      return (
        <box flexDirection="column" height={3} flexShrink={0}>
          <text height={1}>{" ¶ completion row"}</text>
          <text height={1}>{" ¶ other composer"}</text>
          <text height={1}>{" ¶ its second line"}</text>
        </box>
      );
    });
    const rows = rowsOf(await app.frame());
    expect(rows[0]).toMatch(/^ example · fixture session\s+idle$/);
    expect(rows.slice(20, 23)).toEqual([" ¶ completion row", " ¶ other composer", " ¶ its second line"]);
    expect(rows[23]).toMatch(/^ fixture-model · chat · ctx 0%/);
    expect(rows.join("\n")).not.toContain("Message R4…");

    const props = seen[0] as ComposerProps;
    expect(props.width).toBe(80);
    expect(props.focused).toBe(true);
    expect(props.showQueued).toBe(false);
    expect(props.host.busy()).toBe(false);
    expect(props.host.mode()).toBe("chat");
    // The outcome comes back: a composer empties its draft only on true.
    expect(props.events.onSend("/teamup list")).toBe(false);
    expect(props.events.onSend("   ")).toBe(false);
    expect(sends(app.bridge as FakeBridge)).toHaveLength(0);
    expect(props.events.onSend("from the other composer")).toBe(true);
    expect((app.bridge as FakeBridge).last().params).toEqual({ text: "from the other composer" });
    expect(props.host.busy()).toBe(true);
    expect(props.events.onQueue("and then this")).toBe(true);
    expect(props.host.queued()).toEqual(["and then this"]);
    expect(props.events.onTakeBack()).toBe("and then this");
    expect(props.events.onTakeBack()).toBeUndefined();
    // Ctrl+T (lane UX-S4): the Tasks page takes the Thread's rows and the keys.
    props.events.onGlobalKey?.("ctrl+t");
    const page = rowsOf(await app.frame());
    expect(page[0]).toMatch(/^ example › Tasks/u);
    // 2026-12-30 (UX review rubric-28): the list has the keys, and its one line says so.
    expect(page[1]).toBe(" ▌ · no tasks in this project");
    expect(page[22]).toMatch(/^ › type to filter +this project$/u);
    expect(page[23]).toMatch(/esc close · f1 help$/u);
    expect(page[23]).not.toContain("enter open");
    expect(page[23]).not.toContain(". actions");
    expect(props.focused).toBe(false);
    app.setup.mockInput.pressEscape();
    expect(await app.frame()).toContain(" ¶ other composer");
    expect(props.focused).toBe(true);
    props.events.onToast?.("a hint of the composer");
    expect(await app.frame()).toContain("a hint of the composer");
    props.events.onStop();
    expect((app.bridge as FakeBridge).sent).toEqual([{ cancel_turn: true }]);
    props.events.onQuit?.();
    expect(app.quits()).toBe(1);
    app.done();
  });
});

/** A `list_sessions` reply: the session on screen and two older ones. */
const LISTED = {
  sessions: [
    { id: "fx-1", name: "fixture session", project_id: "example", updated_at: "2026-11-20T10:00:00Z", state: "ongoing", venue: "local" },
    { id: "fx-2", name: "older fit", project_id: "example", updated_at: "2026-11-19T10:00:00Z", state: "completed", turn_count: 5 },
    { id: "fx-3", name: "yield eval", project_id: "example", updated_at: "2026-11-18T10:00:00Z", state: "error", turn_count: 1 },
  ],
};

/** The app with the boot `list_sessions` answered. */
async function listed(): Promise<Mounted> {
  const app = await mount(ready());
  const bridge = app.bridge as FakeBridge;
  for (let tries = 0; tries < 25 && !bridge.requests.some((made) => made.method === "list_sessions"); tries += 1) await pause(10);
  requestOf(bridge, "list_sessions").resolve(LISTED);
  await rowsWhen(app, (rows) => rows.join("\n").includes("Recent in example"));
  return app;
}

/** Frames until `ready` holds (a loaded machine runs the 16 ms repaint
 * late); the last frame either way. */
async function rowsWhen(app: Mounted, ready: (rows: string[]) => boolean): Promise<string[]> {
  let rows = rowsOf(await app.frame());
  for (let tries = 0; tries < 25 && !ready(rows); tries += 1) rows = rowsOf(await app.frame());
  return rows;
}

async function openInbox(app: Mounted): Promise<string[]> {
  app.setup.mockInput.pressKey("k", { ctrl: true });
  return rowsWhen(app, (rows) => (rows[0] ?? "").includes("Sessions"));
}

describe("Shell2App: the Sessions inbox (lane UX-S5)", () => {
  it("the idle screen lists the recent sessions of the project, not the one on screen", async () => {
    const app = await listed();
    const text = rowsOf(await app.frame()).join("\n");
    expect(text).toContain("Recent in example");
    expect(text).toMatch(/✓ older fit\s+5 turns/u);
    expect(text).toMatch(/✗ yield eval\s+failed · 1 turn/u);
    expect(text).not.toMatch(/◦ fixture session/u);
    app.done();
  });

  it("Ctrl+K opens the page in place of the Thread; typed keys filter it, not the composer", async () => {
    const app = await listed();
    const rows = await openInbox(app);
    expect(rows[0]).toBe(" example › Sessions");
    expect(rows[1]).toBe(" RECENT (3)");
    // The clock is the machine's: under a week `3d ago`, else the local date.
    expect(rows[2]).toMatch(/^ ▌ ◦ fixture session\s+on screen · (?:\S+ ago|[A-Z][a-z]{2} \d{1,2}|\d{4}-\d\d-\d\d)$/u);
    expect(rows[3]).toMatch(/^ {3}✓ older fit\s+5 turns\s+(?:\S+ ago|[A-Z][a-z]{2} \d{1,2}|\d{4}-\d\d-\d\d)$/u);
    // Lane ux (2026-12-04): the pane frame. One prompt row, the inbox's own;
    // the footer names three keys and none that only toasts.
    expect(rows[22]).toBe(" › type to filter");
    expect(rows.join("\n")).not.toContain("Message R4");
    // 2026-12-30 (persona-20, rubric-27): and the help key, as every pane.
    expect(rows[23]).toMatch(/enter open · \. actions · esc close · f1 help$/u);
    expect(rows[23]).not.toMatch(/\^N|\^E/u);
    // Ctrl+K refreshes the list, but not within 5 s of a good one (REFRESH_MIN_MS).
    expect((app.bridge as FakeBridge).requests.filter((made) => made.method === "list_sessions")).toHaveLength(1);

    await app.setup.mockInput.typeText("yield");
    const filtered = await rowsWhen(app, (rows) => rows[1] === " RECENT (1)");
    expect(filtered[1]).toBe(" RECENT (1)");
    expect(filtered.join("\n")).not.toContain("older fit");
    expect(filtered[22]).toBe(" › yield");
    expect(filtered[23]).toMatch(/esc clear · f1 help$/u);

    app.setup.mockInput.pressEscape();
    expect((await rowsWhen(app, (rows) => rows[1] === " RECENT (3)"))[1]).toBe(" RECENT (3)");
    app.setup.mockInput.pressEscape();
    const closed = await rowsWhen(app, (rows) => (rows[0] ?? "").endsWith("idle"));
    expect(closed[0]).toMatch(/^ example · fixture session\s+idle$/);
    expect(closed[23]).toMatch(/\^K sessions · \? help$/);
    app.done();
  });

  // UX review 2026-12-30 (persona-20): F1 did nothing on Sessions, and its
  // footer named no help key.
  it("F1 on Sessions opens Help over the inbox, its keys first; Esc gives the inbox back, where it was", async () => {
    const app = await listed();
    await openInbox(app);
    await app.setup.mockInput.typeText("yield");
    await rowsWhen(app, (rows) => rows[1] === " RECENT (1)");
    app.setup.mockInput.pressKey("F1");
    const help = await rowsWhen(app, (rows) => (rows[0] ?? "").includes("Help"));
    expect(help[0]).toBe(" example › Help");
    expect(help[2]).toBe(" SESSIONS");
    expect(help.join("\n")).toContain("switch to the session");
    expect(help[23]).toMatch(/↑↓ scroll · esc close$/u);
    // The help page has the keys: typing narrows it, not the inbox.
    await app.setup.mockInput.typeText("rename");
    const narrowed = await rowsWhen(app, (rows) => rows[22] === " › rename");
    expect(narrowed.join("\n")).toContain("Ctrl+R");
    app.setup.mockInput.pressEscape();
    await rowsWhen(app, (rows) => (rows[22] ?? "").startsWith(" › type to filter"));
    app.setup.mockInput.pressEscape();
    const back = await rowsWhen(app, (rows) => (rows[0] ?? "").includes("Sessions"));
    expect(back[0]).toBe(" example › Sessions");
    expect(back[1]).toBe(" RECENT (1)");
    expect(back[22]).toBe(" › yield");
    // `?` is a letter of the filter here, which is why the key is F1.
    await app.setup.mockInput.typeText("?");
    const typed = await rowsWhen(app, (rows) => rows[22] === " › yield?");
    expect(typed[1]).toBe(' · no session matches "yield?" · esc clears');
    app.done();
  });

  it("Enter on another session loads it; the session left stays in the inbox", async () => {
    const app = await listed();
    const bridge = app.bridge as FakeBridge;
    await openInbox(app);
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressEnter();
    await app.frame();
    const load = requestOf(bridge, "load_session");
    expect(load.params).toEqual({ session_id: "fx-2" });
    load.resolve(initResult({ id: "fx-2", name: "older fit" }));
    await settle();
    expect((await rowsWhen(app, (rows) => (rows[0] ?? "").includes("older fit")))[0]).toMatch(/^ example · older fit\s+idle$/);
    expect(app.runtime.sessionId).toBe("fx-2");

    const rows = await openInbox(app);
    expect(rows[2]).toMatch(/▌ ✓ older fit\s+5 turns\s+on screen/u);
    expect(rows.join("\n")).toContain("fixture session");
    app.done();
  });

  it("a switch is refused while a turn runs", async () => {
    const app = await listed();
    const bridge = app.bridge as FakeBridge;
    await app.setup.mockInput.typeText("first");
    app.setup.mockInput.pressEnter();
    await app.frame();
    await openInbox(app);
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressEnter();
    const frame = (await rowsWhen(app, (rows) => rows.join("\n").includes("a turn is running"))).join("\n");
    expect(frame).toContain("a turn is running");
    expect(bridge.requests.some((made) => made.method === "load_session")).toBe(false);
    app.done();
  });

  it("Ctrl+R renames the selected session through the bridge", async () => {
    const app = await listed();
    const bridge = app.bridge as FakeBridge;
    await openInbox(app);
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressKey("r", { ctrl: true });
    expect((await rowsWhen(app, (rows) => rows[22] === " rename › older fit"))[22]).toBe(" rename › older fit");
    await app.setup.mockInput.typeText(" v2");
    app.setup.mockInput.pressEnter();
    await app.frame();
    const rename = requestOf(bridge, "session.rename");
    expect(rename.params).toEqual({ session_id: "fx-2", name: "older fit v2" });
    rename.resolve({ session_id: "fx-2", name: "older fit v2" });
    await settle();
    const rows = await rowsWhen(app, (shown) => (shown[23] ?? "").includes("renamed to"));
    expect(rows.join("\n")).toContain("older fit v2");
    expect(rows[23]).toContain("renamed to older fit v2");
    app.done();
  });

  it("review: Ctrl+C still quits (twice) while the page is open", async () => {
    const app = await listed();
    await openInbox(app);
    app.setup.mockInput.pressCtrlC();
    expect((await rowsWhen(app, (rows) => (rows[23] ?? "").includes(QUIT_HINT)))[23]).toContain(QUIT_HINT);
    app.setup.mockInput.pressCtrlC();
    await app.frame();
    expect(app.quits()).toBe(1);
    app.done();
  });

  it("review: Ctrl+C clears the filter first, as it clears the composer's input", async () => {
    const app = await listed();
    await openInbox(app);
    await app.setup.mockInput.typeText("yield");
    await rowsWhen(app, (rows) => rows[1] === " RECENT (1)");
    app.setup.mockInput.pressCtrlC();
    const rows = await rowsWhen(app, (shown) => shown[1] === " RECENT (3)");
    expect(rows[1]).toBe(" RECENT (3)");
    expect(app.quits()).toBe(0);
    app.done();
  });

  it("review: a message typed while a switch is on its way is not sent into the middle of it", async () => {
    const app = await listed();
    const bridge = app.bridge as FakeBridge;
    await openInbox(app);
    app.setup.mockInput.pressArrow("down");
    app.setup.mockInput.pressEnter();
    await rowsWhen(app, (rows) => !(rows[0] ?? "").includes("Sessions"));
    await app.setup.mockInput.typeText("hello");
    app.setup.mockInput.pressEnter();
    const rows = await rowsWhen(app, (shown) => (shown[23] ?? "").includes("still opening"));
    expect(sends(bridge)).toHaveLength(0);
    expect(rows[23]).toContain("still opening");
    expect(rows[22]).toBe(" › hello");
    requestOf(bridge, "load_session").resolve(initResult({ id: "fx-2", name: "older fit" }));
    await settle();
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(sends(bridge).map((made) => made.params.text)).toEqual(["hello"]);
    app.done();
  });
});

// ── lane L4 2026-12-04: the frame's keys, the bell, `!cmd`, Tab between regions ──

/** A renderer that records what the app sets and reads (plans P9, M2). */
class FakeFrameRenderer implements FrameRenderer {
  useMouse = true;
  renders = 0;
  selection: SelectionLike | null = null;
  readonly listeners: Array<(selection: SelectionLike | null) => void> = [];
  on(_event: string, listener: (selection: SelectionLike | null) => void): void {
    this.listeners.push(listener);
  }
  off(): void {}
  getSelection(): SelectionLike | null {
    return this.selection;
  }
  clearSelection(): void {
    this.selection = null;
  }
  requestRender(): void {
    this.renders += 1;
  }
}

interface FrameMounted extends Mounted {
  copied: string[];
}

async function mountFrame(props: Partial<Shell2Props>, size = { width: 80, height: 24 }): Promise<FrameMounted> {
  let runtime: SessionRuntime | undefined;
  const copied: string[] = [];
  const bridge = props.bridge === undefined ? ready() : props.bridge;
  const setup = await testRender(
    () => (
      <Shell2App bridge={bridge} onQuit={() => undefined} onRuntime={(made) => (runtime = made)} copy={(text) => copied.push(text)} {...props} />
    ),
    // The kitty protocol, as index.tsx asks for: Ctrl+Alt+M is not Alt+Enter.
    { ...size, exitOnCtrlC: false, kittyKeyboard: true },
  );
  const frame = async (): Promise<string> => {
    await pause(40);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  return { setup, bridge: bridge as FakeBridge | null, runtime: runtime as SessionRuntime, quits: () => 0, frame, done: () => setup.renderer.destroy(), copied };
}

describe("Shell2App: the frame's keys (lane L4)", () => {
  it("Ctrl+Alt+M switches the mouse off and on, and says so (plan P9)", async () => {
    const renderer = new FakeFrameRenderer();
    const app = await mountFrame({ renderer });
    app.setup.mockInput.pressKey("m", { ctrl: true, meta: true });
    expect(rowsOf(await app.frame())[23]).toContain("mouse off: the terminal selects text");
    expect(renderer.useMouse).toBe(false);
    app.setup.mockInput.pressKey("m", { ctrl: true, meta: true });
    expect(rowsOf(await app.frame())[23]).toContain("mouse on");
    expect(renderer.useMouse).toBe(true);
    // The key typed nothing.
    expect(rowsOf(await app.frame())[22]).toBe(" › Message R4…");
    app.done();
  });

  it("a finished drag is copied with a toast; Ctrl+Y copies the selection on screen (plan M2)", async () => {
    const renderer = new FakeFrameRenderer();
    const app = await mountFrame({ renderer });
    expect(renderer.listeners).toHaveLength(1);
    renderer.listeners[0]?.({ isDragging: false, getSelectedText: () => " FIXTURE-REPLY " });
    expect(rowsOf(await app.frame())[23]).toContain("copied 13 chars");
    expect(app.copied).toEqual(["FIXTURE-REPLY"]);
    renderer.selection = { isDragging: false, getSelectedText: () => "abc" };
    app.setup.mockInput.pressKey("y", { ctrl: true });
    await app.frame();
    expect(app.copied).toEqual(["FIXTURE-REPLY", "abc"]);
    app.done();
  });

  it("a long turn that ends rings the bell once (plan P11)", async () => {
    let clock = 1_000_000;
    const calls: string[] = [];
    const completion: CompletionPort = { enabled: () => true, signal: () => calls.push("signal"), restore: () => calls.push("restore") };
    const app = await mountFrame({ completion, now: () => clock });
    const bridge = app.bridge as FakeBridge;
    await app.setup.mockInput.typeText("long one");
    app.setup.mockInput.pressEnter();
    await app.frame();
    bridge.deliver(event("turn_opened", "", { turn_id: "t1" }));
    await app.frame();
    expect(calls).toEqual(["restore"]);
    clock += 25_000;
    bridge.last().resolve({ response: "done" });
    await settle();
    await app.frame();
    expect(calls).toEqual(["restore", "signal"]);
    app.done();
  });

  it("completionWatcher: a short turn, or the bell off, gives no signal", () => {
    let clock = 0;
    const calls: string[] = [];
    let on = true;
    const watch = completionWatcher({ enabled: () => on, signal: () => calls.push("signal"), restore: () => calls.push("restore") }, () => clock);
    watch(true);
    clock = 5_000;
    watch(false);
    expect(calls).toEqual(["restore"]);
    watch(true);
    clock = 40_000;
    on = false;
    watch(false);
    expect(calls).toEqual(["restore", "restore"]);
    watch(false);
    expect(calls).toHaveLength(2);
  });

  it("`!cmd` runs in the shell and its masked result is the next message (plan C10)", async () => {
    const runs: string[] = [];
    const runShell = async (command: string) => {
      runs.push(command);
      return { command, exitCode: 0, stdout: "pty-bang\n", stderr: "", durationMs: 3 };
    };
    const app = await mountFrame({ runShell });
    const bridge = app.bridge as FakeBridge;
    await app.setup.mockInput.typeText("!echo pty-bang");
    app.setup.mockInput.pressEnter();
    await settle();
    await app.frame();
    expect(runs).toEqual(["echo pty-bang"]);
    const text = String(sends(bridge)[0]?.params.text ?? "");
    expect(text).toContain("I ran `!echo pty-bang`");
    expect(text).toContain("pty-bang");
    app.done();
  });

  it("`!cmd` offline: the output is a toast, nothing is sent", async () => {
    const runShell = async (command: string) => ({ command, exitCode: 0, stdout: "offline-out\n", stderr: "", durationMs: 1 });
    const app = await mountFrame({ runShell, bridge: null });
    await app.setup.mockInput.typeText("!echo offline-out");
    app.setup.mockInput.pressEnter();
    await settle();
    expect(rowsOf(await app.frame())[23]).toContain("offline-out");
    app.done();
  });
});

