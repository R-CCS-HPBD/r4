/**
 * The interactive terminal of shell2 (audits T1, T2, T3, slash A2, keys
 * C28; 2026-12-24). Before this lane `/term` answered with a toast ("the
 * terminal is an artifact viewer (not in this preview yet)"), `/term new`
 * killed a shell no pane could show and `/term share` always said "open
 * /term first". Every test here fails on that code: the modules did not
 * exist and the route was a toast.
 */

import { describe, expect, test } from "bun:test";
import { Terminal } from "@xterm/headless";
import { createRoot, createSignal } from "solid-js";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { resolveRoute } from "../../src/shell2/commands/routes";
import { KEY } from "../../src/shell2/keys-vocab";
import { type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { createViewerController } from "../../src/shell2/viewers/controller";
import { EMPTY_TO_SHARE, NOTHING_TO_SHARE, type ShellSession } from "../../src/shell2/viewers/terminal-controller";
import { type ShellFace, shellFooterKeys, shellPromptText, shellSize, shellTarget, shellVerbs, shellWindow } from "../../src/shell2/viewers/terminal-frame";
import { SHELL_TOGGLE_BYTE, TERM_USAGE, shellCommand, shellTypingKey, shellViewScroll } from "../../src/shell2/viewers/terminal-keys";
import { CURSOR_ASCII, CURSOR_BLOCK, CURSOR_HOLLOW, type ShellBuffer, shellLines } from "../../src/shell2/viewers/terminal-rows";
import type { ViewerState } from "../../src/shell2/viewers/types";
import { viewerVerbs } from "../../src/shell2/viewers/verbs";
import { NOW, runsState } from "../shell2-tasks/fixtures";

/** A real xterm buffer with `data` written to it. */
async function bufferOf(data: string, cols = 20, rows = 4): Promise<{ buffer: ShellBuffer; cursor: { x: number; y: number } }> {
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  await new Promise<void>((resolve) => term.write(data, resolve));
  const active = term.buffer.active;
  return { buffer: active as unknown as ShellBuffer, cursor: { x: active.cursorX, y: active.baseY + active.cursorY } };
}

const textOf = (spans: readonly { text: string }[]): string => spans.map((one) => one.text).join("");

describe("terminal rows: the xterm buffer as spans", () => {
  test("colours become the theme's style names; plain text has none", async () => {
    const { buffer } = await bufferOf("\x1b[31mred\x1b[0m \x1b[32mok\x1b[0m \x1b[1mB\x1b[0m \x1b[90mgrey\x1b[0m x");
    const [first] = shellLines(buffer, { cols: 20, rows: 1, top: 0, cursor: null, typing: true });
    expect(first?.spans).toEqual([
      { text: "red", style: "failed" },
      { text: " " },
      { text: "ok", style: "done" },
      { text: " " },
      { text: "B", style: "bold" },
      { text: " " },
      { text: "grey", style: "dim" },
      { text: " x" },
    ]);
  });

  test("the cursor is a block while typing, hollow when the keys are elsewhere, `_` with --ascii", async () => {
    const { buffer, cursor } = await bufferOf("$ ");
    const row = (typing: boolean, ascii = false): string => textOf(shellLines(buffer, { cols: 20, rows: 1, top: 0, cursor, typing, ascii })[0]?.spans ?? []);
    expect(row(true)).toBe(`$ ${CURSOR_BLOCK}`);
    expect(row(false)).toBe(`$ ${CURSOR_HOLLOW}`);
    expect(row(true, true)).toBe(`$ ${CURSOR_ASCII}`);
  });

  test("a cursor on a character keeps the character (underlined), and rows the buffer has not are empty", async () => {
    const { buffer } = await bufferOf("abc");
    const lines = shellLines(buffer, { cols: 20, rows: 6, top: 0, cursor: { x: 1, y: 0 }, typing: true });
    expect(lines).toHaveLength(6);
    expect(lines[0]?.spans).toEqual([{ text: "a" }, { text: "b", style: "link" }, { text: "c" }]);
    expect(lines[5]?.spans).toEqual([]);
  });

  test("a wide character is drawn once", async () => {
    const { buffer } = await bufferOf("日本 ok");
    expect(textOf(shellLines(buffer, { cols: 20, rows: 1, top: 0, cursor: null, typing: true })[0]?.spans ?? [])).toBe("日本 ok");
  });
});

describe("terminal keys", () => {
  const state = { alternate: false, applicationCursorKeys: false, rows: 24 };

  test("while typing every key is the shell's: Ctrl+C, Esc, Tab, Ctrl+P, the arrows", () => {
    expect(shellTypingKey({ name: "c", ctrl: true }, state)).toEqual({ kind: "write", bytes: "\x03" });
    expect(shellTypingKey({ name: "escape" }, state)).toEqual({ kind: "write", bytes: "\x1b" });
    expect(shellTypingKey({ name: "tab" }, state)).toEqual({ kind: "write", bytes: "\t" });
    expect(shellTypingKey({ name: "p", ctrl: true }, state)).toEqual({ kind: "write", bytes: "\x10" });
    expect(shellTypingKey({ name: "up" }, state)).toEqual({ kind: "write", bytes: "\x1b[A" });
    expect(shellTypingKey({ name: "p", sequence: "P", shift: true }, state)).toEqual({ kind: "write", bytes: "P" });
  });

  test("Ctrl+] is the one way out; F1 and Ctrl+Alt+M stay the console's", () => {
    expect(shellTypingKey({ name: "]", ctrl: true, sequence: "\x1d" }, state)).toEqual({ kind: "leave" });
    expect(shellTypingKey({ name: "f1" }, state)).toEqual({ kind: "pass" });
    expect(shellTypingKey({ name: "m", ctrl: true, meta: true }, state)).toEqual({ kind: "pass" });
  });

  test("Shift+PgUp pages the scrollback, but not on the alternate screen (vim has the key)", () => {
    expect(shellTypingKey({ name: "pageup", shift: true }, state)).toEqual({ kind: "scroll", rows: 23 });
    expect(shellTypingKey({ name: "pagedown", shift: true }, state)).toEqual({ kind: "scroll", rows: -23 });
    expect(shellTypingKey({ name: "pageup", shift: true }, { ...state, alternate: true }).kind).toBe("write");
  });

  test("not typing, the viewer's keys move through the scrollback", () => {
    expect(shellViewScroll("up", 24)).toBe(1);
    expect(shellViewScroll("pagedown", 24)).toBe(-23);
    expect(shellViewScroll("home", 24)).toBeGreaterThan(10_000);
    expect(shellViewScroll("x", 24)).toBe(0);
    expect(shellViewScroll("constructor", 24)).toBe(0);
  });

  test("the typed forms: bare, new, kill, share [lines], send; anything else names them", () => {
    expect(shellCommand("")).toEqual({ verb: "open" });
    expect(shellCommand(" New ")).toEqual({ verb: "new" });
    expect(shellCommand("kill")).toEqual({ verb: "kill" });
    expect(shellCommand("share")).toEqual({ verb: "share" });
    expect(shellCommand("share 80")).toEqual({ verb: "share", lines: 80 });
    expect(shellCommand("share many").verb).toBe("usage");
    expect(shellCommand("frobnicate")).toEqual({ verb: "usage", message: TERM_USAGE });
  });
});

const READY: ViewerState["load"] = { phase: "ready", content: { kind: "text", text: "" } };
const viewerState = (extra: Partial<ViewerState> = {}): ViewerState => ({ target: shellTarget("s1"), load: READY, scroll: 0, follow: false, ...extra });
const face = (extra: Partial<ShellFace> = {}): ShellFace => ({ lines: [{ spans: [{ text: "fx$ " }] }], status: "running", scrolled: 0, typing: true, confirm: "", ...extra });

describe("terminal frame", () => {
  test("beside the chat the PTY gets the column less the border, the head row and the prompt row", () => {
    expect(shellSize({ width: 45, height: 38, border: true })).toEqual({ cols: 44, rows: 36 });
    expect(shellSize({ width: 80, height: 21, border: false })).toEqual({ cols: 80, rows: 20 });
  });

  test("the prompt row says who has the keys and names the way out", () => {
    expect(shellPromptText(face())).toBe("typing in the shell · ^] leaves");
    expect(shellPromptText(face({ typing: false }))).toBe("the shell waits · ^] to type");
    expect(shellPromptText(face({ status: "exited", exitCode: 2 }))).toBe("exited (2) · enter restarts");
    expect(shellPromptText(face({ scrolled: 12 }))).toBe("scrolled 12 · shift+pgdn returns");
    expect(shellPromptText(face({ scrolled: 12, typing: false }))).toBe("scrolled 12 · end returns");
    expect(shellPromptText(face({ confirm: "new" }))).toBe("replace shell? enter yes · esc no");
    expect(shellPromptText(face({ confirm: "kill" }))).toBe("end this shell? enter yes · esc no");
    // Every prompt fits the narrowest column (38 of 100 columns, less the border and one space).
    for (const one of [face(), face({ typing: false }), face({ status: "exited", exitCode: 127 }), face({ scrolled: 1999 }), face({ confirm: "new" }), face({ confirm: "kill" })]) {
      expect(shellPromptText(one).length).toBeLessThanOrEqual(36);
    }
  });

  test("the footer never names a key that does nothing here", () => {
    expect(shellFooterKeys(viewerState(), face())).toEqual([KEY.shellLeave, KEY.shellScroll]);
    expect(shellFooterKeys(viewerState(), face({ typing: false }))).toEqual([KEY.actions, KEY.shellType, KEY.close]);
    expect(shellFooterKeys(viewerState(), face({ status: "exited" }))).toEqual([KEY.restart, KEY.actions, KEY.close]);
    expect(shellFooterKeys(viewerState(), face({ status: "unsupported" }))).toEqual([KEY.actions, KEY.close]);
    expect(shellFooterKeys(viewerState(), face({ confirm: "kill" }))).toEqual([KEY.confirm, KEY.cancel]);
  });

  test("the window is exactly its height: head, the shell's rows, the prompt row", () => {
    const window = shellWindow(viewerState(), face(), { width: 40, height: 6, border: true });
    expect(window.rows).toHaveLength(6);
    expect(textOf(window.rows[0]?.spans ?? [])).toContain("▤ terminal");
    expect(textOf(window.rows[1]?.spans ?? [])).toBe("│fx$ ");
    expect(textOf(window.rows[5]?.spans ?? [])).toBe("│ typing in the shell · ^] leaves");
    // A whole page has the pane's prompt row instead: no row of ours.
    const page = shellWindow(viewerState(), face(), { width: 80, height: 6, border: false });
    expect(page.rows).toHaveLength(6);
    expect(page.rows.some((row) => textOf(row.spans).includes("typing in the shell"))).toBe(false);
  });

  test("a host with no PTY says why in the body", () => {
    const window = shellWindow(viewerState(), face({ status: "unsupported", reason: "a local PTY shell needs a POSIX host", lines: [] }), { width: 60, height: 5, border: true });
    expect(textOf(window.rows[1]?.spans ?? [])).toContain("needs a POSIX host");
    expect(textOf(window.rows[4]?.spans ?? [])).toContain("no local shell on this host");
  });

  test("the verbs are the typed forms, and the menu has them before the common ones", () => {
    expect(shellVerbs().map((verb) => verb.run)).toEqual([
      { kind: "command", line: "/term" },
      { kind: "command", line: "/term share" },
      { kind: "command", line: "/term new" },
      { kind: "command", line: "/term kill" },
      { kind: "command", line: "/term send" },
    ]);
    expect(viewerVerbs(viewerState(), { zoomable: true }).map((verb) => verb.label)).toEqual(["type", "share with the agent", "new shell", "end the shell", "send ^]", "wide: the whole page", "read again"]);
  });
});

describe("the /term routes", () => {
  test("/term and /terminal open the terminal; a verb goes with it", () => {
    expect(resolveRoute("/term")).toEqual({ kind: "page", page: "term" });
    expect(resolveRoute("/terminal")).toEqual({ kind: "page", page: "term" });
    expect(resolveRoute("/term new")).toEqual({ kind: "page", page: "term", target: "new" });
    expect(resolveRoute("/term share 80")).toEqual({ kind: "page", page: "term", target: "share 80" });
    expect(resolveRoute("/terminal kill")).toEqual({ kind: "page", page: "term", target: "kill" });
  });
});

/** A PTY session that records what it was asked. */
class FakeShell implements ShellSession {
  cols = 80;
  rows = 24;
  scrollOffset = 0;
  state: "idle" | "running" | "exited" | "unsupported" = "idle";
  exitCode: number | undefined;
  written: string[] = [];
  pasted: string[] = [];
  killed = 0;
  tail: string | null = "fx$ make\nok";
  private readonly rev = createSignal(0);
  readonly buffer = null;
  readonly alternateActive = false;
  readonly applicationCursorKeys = false;
  revision = (): number => this.rev[0]();
  private bump(): void {
    this.rev[1]((n) => n + 1);
  }
  status() {
    return this.state === "exited" ? { state: this.state, exitCode: this.exitCode } : { state: this.state };
  }
  cursorPosition() {
    return null;
  }
  xtermBaseY() {
    return 0;
  }
  ensure(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.state !== "running") this.state = "running";
    this.bump();
  }
  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
  }
  write(bytes: string): void {
    this.written.push(bytes);
  }
  paste(bytes: string): void {
    this.pasted.push(bytes);
  }
  scrollBy(steps: number): void {
    this.scrollOffset = Math.max(0, this.scrollOffset + steps);
    this.bump();
  }
  restart(): void {
    throw new Error("a new shell is a new session object, never a respawn in the old one");
  }
  kill(): void {
    this.killed += 1;
    this.state = "idle";
    this.bump();
  }
  exit(code: number): void {
    this.state = "exited";
    this.exitCode = code;
    this.bump();
  }
  captureText(): string | null {
    return this.tail;
  }
}

function mount(width = 120) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const runtime: SideRuntime & { sessionId: string } = {
      sessionId: "s1",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: () => new Promise(() => undefined),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const toasts: string[] = [];
    const relayed: string[] = [];
    const shells: FakeShell[] = [];
    let relayOk = true;
    const base = { runtime, toast: (text: string) => void toasts.push(text), width: () => width, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController({
      ...base,
      relay: (text) => (relayOk ? (relayed.push(text), true) : false),
      newShellSession: () => {
        const shell = new FakeShell();
        shells.push(shell);
        return shell;
      },
    });
    const sides = viewers.wrap(createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }));
    const shell = (): FakeShell => shells.at(-1) as FakeShell;
    return { viewers, sides, toasts, relayed, shells, shell, dispose, refuseRelay: () => void (relayOk = false) };
  });
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const panelText = (app: ReturnType<typeof mount>): string[] => app.sides.frame().panel.map((row) => textOf(row.spans));

describe("the terminal viewer, mounted", () => {
  test("a question left on a closed terminal is not armed when it opens again", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    app.sides.frame();
    await settle();
    app.viewers.terminal.command("kill");
    expect(app.sides.ui().keys).toEqual([KEY.confirm, KEY.cancel]);
    app.viewers.close();
    app.viewers.terminal.command("");
    app.sides.frame();
    app.viewers.terminal.capture({ name: "return", sequence: "\r" } as never);
    await settle();
    expect(app.toasts).not.toContain("the shell ended");
    app.dispose();
  });

  test("/term opens the terminal with the keys in the shell, and sizes the PTY to the viewer", async () => {
    const app = mount();
    expect(app.viewers.terminal.command("")).toBe(true);
    expect(app.viewers.state()?.target).toMatchObject({ kind: "shell", title: "terminal" });
    expect(app.viewers.terminal.typing()).toBe(true);
    expect(panelText(app).at(-1)).toContain("typing in the shell · ^] leaves");
    expect(app.sides.ui().keys).toEqual([KEY.shellLeave, KEY.shellScroll]);
    await settle();
    // 120 columns: a column of 45 beside the chat; the border, the head and the prompt row are ours.
    expect(app.shell().state).toBe("running");
    expect([app.shell().cols, app.shell().rows]).toEqual([44, app.sides.frame().panel.length - 2]);
    app.dispose();
  });

  test("typing: keys are written to the shell; Ctrl+] gives them back and takes them again", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    expect(app.viewers.terminal.capture({ name: "l", sequence: "l" })).toBe(true);
    expect(app.viewers.terminal.capture({ name: "c", ctrl: true })).toBe(true);
    expect(app.viewers.terminal.capture({ name: "escape" })).toBe(true);
    expect(app.shell().written).toEqual(["l", "\x03", "\x1b"]);
    expect(app.viewers.terminal.capture({ name: "]", ctrl: true })).toBe(true);
    expect(app.viewers.terminal.typing()).toBe(false);
    // Not typing: nothing is captured, the viewer's own keys work, and the footer says how to type.
    expect(app.viewers.terminal.capture({ name: "l", sequence: "l" })).toBe(false);
    expect(app.sides.ui().keys).toEqual([KEY.actions, KEY.shellType, KEY.close]);
    expect(panelText(app).at(-1)).toContain("the shell waits · ^] to type");
    app.sides.key("pageup");
    expect(app.shell().scrollOffset).toBe(app.shell().rows - 1);
    app.sides.key("ctrl+]");
    expect(app.viewers.terminal.typing()).toBe(true);
    app.dispose();
  });

  test("a paste goes to the shell only while it types", async () => {
    const app = mount();
    expect(app.viewers.terminal.paste("ls")).toBe(false);
    app.viewers.terminal.command("");
    await settle();
    expect(app.viewers.terminal.paste("ls -la")).toBe(true);
    expect(app.shell().pasted).toEqual(["ls -la"]);
    app.viewers.terminal.capture({ name: "]", ctrl: true });
    expect(app.viewers.terminal.paste("rm")).toBe(false);
    app.dispose();
  });

  test("/term new asks first while a shell runs; Esc keeps it, Enter starts a fresh session object", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    const first = app.shell();
    app.viewers.terminal.command("new");
    expect(panelText(app).at(-1)).toContain("replace shell? enter yes · esc no");
    expect(app.sides.ui().keys).toEqual([KEY.confirm, KEY.cancel]);
    // A key that is not an answer is not typed into the shell.
    expect(app.viewers.terminal.capture({ name: "x", sequence: "x" })).toBe(true);
    expect(first.written).toEqual([]);
    expect(app.viewers.terminal.capture({ name: "escape" })).toBe(true);
    expect(first.killed).toBe(0);
    app.viewers.terminal.command("new");
    expect(app.viewers.terminal.capture({ name: "return" })).toBe(true);
    expect(first.killed).toBe(1);
    expect(app.shell()).not.toBe(first);
    expect(app.shell().state).toBe("running");
    expect([app.shell().cols, app.shell().rows]).toEqual([first.cols, first.rows]);
    // The killed shell's late exit must not mark the new one as exited.
    first.exit(137);
    expect(app.shell().state).toBe("running");
    expect(panelText(app).at(-1)).toContain("typing in the shell");
    app.dispose();
  });

  test("a shell that exited says so; Enter starts a new one", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    const first = app.shell();
    first.exit(0);
    expect(panelText(app).at(-1)).toContain("exited (0) · enter restarts");
    expect(app.sides.ui().keys).toEqual([KEY.restart, KEY.actions, KEY.close]);
    // Its keys are the viewer's again (nothing is typed into a dead shell).
    expect(app.viewers.terminal.capture({ name: "return" })).toBe(false);
    app.sides.key("enter");
    expect(app.shell()).not.toBe(first);
    expect(app.shell().state).toBe("running");
    expect(app.viewers.terminal.typing()).toBe(true);
    app.dispose();
  });

  test("/term kill asks, then ends the shell, closes the viewer and says so; the next /term is a fresh shell", async () => {
    const app = mount();
    app.viewers.terminal.command("kill");
    expect(app.toasts).toEqual(["no shell is running"]);
    app.viewers.terminal.command("");
    await settle();
    const first = app.shell();
    app.viewers.terminal.command("kill");
    expect(panelText(app).at(-1)).toContain("end this shell? enter yes · esc no");
    app.viewers.terminal.capture({ name: "return" });
    expect(first.killed).toBe(1);
    expect(app.viewers.state()).toBeNull();
    expect(app.toasts.at(-1)).toBe("the shell ended");
    first.exit(137);
    app.viewers.terminal.command("");
    await settle();
    expect(app.shell()).not.toBe(first);
    expect(app.shell().state).toBe("running");
    app.dispose();
  });

  test("Esc closes the viewer and the shell keeps running: /term shows the same shell", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    const first = app.shell();
    app.viewers.terminal.capture({ name: "]", ctrl: true });
    app.sides.key("escape");
    expect(app.viewers.state()).toBeNull();
    expect(first.killed).toBe(0);
    app.viewers.terminal.command("");
    expect(app.shell()).toBe(first);
    expect(app.viewers.terminal.typing()).toBe(true);
    app.dispose();
  });

  test("/term share relays the last lines as the classic frame and says how many; nothing to share is said", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    app.viewers.terminal.command("share 20");
    expect(app.relayed).toHaveLength(1);
    expect(app.relayed[0]).toContain("--- terminal ---\nfx$ make\nok");
    expect(app.toasts.at(-1)).toBe("shared 2 terminal lines with the agent");
    app.shell().tail = "   \n";
    app.viewers.terminal.command("share");
    expect(app.toasts.at(-1)).toBe(EMPTY_TO_SHARE);
    app.shell().tail = null;
    app.viewers.terminal.command("share");
    expect(app.toasts.at(-1)).toBe(NOTHING_TO_SHARE);
    expect(app.relayed).toHaveLength(1);
    app.dispose();
  });

  test("the menu's `send ^]` writes the chord the terminal keeps for itself", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    app.viewers.terminal.command("send");
    expect(app.shell().written).toEqual([SHELL_TOGGLE_BYTE]);
    app.viewers.terminal.command("bogus");
    expect(app.toasts.at(-1)).toBe(TERM_USAGE);
    app.dispose();
  });

  test("under 100 columns the terminal is a page: the pane's prompt row carries the words", async () => {
    const app = mount(80);
    app.viewers.terminal.command("");
    await settle();
    expect(app.sides.frame().placement.mode).toBe("page");
    expect([app.shell().cols, app.shell().rows]).toEqual([80, app.sides.frame().panel.length - 1]);
    app.dispose();
  });

  test("the verb menu opens over the terminal only when it is not typing, and Esc closes the menu first", async () => {
    const app = mount();
    app.viewers.terminal.command("");
    await settle();
    app.viewers.terminal.capture({ name: "]", ctrl: true });
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.map((item) => item.label)).toContain("new shell");
    // While the menu is open no key is the shell's.
    expect(app.viewers.terminal.capture({ name: "n", sequence: "n" })).toBe(false);
    expect(app.sides.escape()).toBe(true);
    expect(app.viewers.state()?.menu).toBeUndefined();
    expect(app.viewers.state()?.target.kind).toBe("shell");
    app.dispose();
  });
});
