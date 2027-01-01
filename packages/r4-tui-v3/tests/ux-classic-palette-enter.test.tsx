/**
 * Enter in the command palette runs exactly what is typed or highlighted
 * (UX review 2026-12-30, decision D2; tui-classic-rubric-04, -21).
 *
 * Seen on the base:
 *  - "/new" + Enter ran /fork (the first fuzzy row), "/hlep" opened help,
 *    "/model" ran /models, "/modle" ran /effort;
 *  - Ctrl+P, "Workflow builder", Enter sent "/workflow builder" instead of
 *    running the one listed row; "job", Down, Enter ran row 1 (/job), not the
 *    row the arrows had moved to; the footer said "Enter run" either way.
 */

import { describe, it, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { testRender } from "@opentui/solid";
import { App } from "../src/app";
import { resetWorkspace, actions, workspace } from "../src/stores";
import { setDemoMode } from "../src/lib/console-mode";
import { agentActions } from "../src/stores/agent-runtime";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import {
  exactRowFirst,
  paletteCompletion,
  paletteEnterAction,
  paletteExactRowId,
  paletteFooter,
  paletteHighlightOff,
} from "../src/lib/slash-palette";
import { formatPaletteLine } from "../src/components/command-palette";
import type { SlashCommandEntry } from "../src/commands/slash";

const CATALOG: SlashCommandEntry[] = [
  { name: "fork", help: "Fork this session into a new one", category: "session", takesArgs: false },
  { name: "tab", help: "Chat tabs", category: "session", takesArgs: true },
  { name: "help", help: "Help overlay", category: "ui", takesArgs: false },
  { name: "health", help: "Check platform health", category: "status", takesArgs: false },
  { name: "models", help: "Models", category: "endpoint", takesArgs: true, subcommands: ["list", "default"] },
  { name: "effort", help: "Reasoning effort", category: "session", takesArgs: true },
  { name: "mode", help: "Switch mode", category: "session", takesArgs: true },
  { name: "job", help: "Job attempt timeline", category: "endpoint", takesArgs: true },
  { name: "login", help: "Authenticate", category: "endpoint", takesArgs: true, aliases: ["auth"] },
  { name: "source", help: "Sources", category: "endpoint", takesArgs: true },
];
const SLASH_ROWS = CATALOG.map((e) => `slash:${e.name}`);
const TYPED = { slash: true };

describe("a typed command that does not exist runs nothing (rubric-04)", () => {
  test("'/new' is not /fork: the near names are offered instead", () => {
    const action = paletteEnterAction("new", CATALOG, ["slash:fork", "slash:tab"], "slash:fork", TYPED);
    expect(action).toEqual({ suggest: [], typed: "new" });
  });

  test("'/hlep', '/hepl' offer /help; '/modl' and '/modle' offer /mode and /models, never /effort", () => {
    expect(paletteEnterAction("hlep", CATALOG, ["slash:help"], "slash:help", TYPED)).toEqual({
      suggest: ["help"],
      typed: "hlep",
    });
    expect(paletteEnterAction("hepl", CATALOG, ["slash:health"], "slash:health", TYPED)).toMatchObject({
      suggest: ["help"],
    });
    const model = paletteEnterAction("modl", CATALOG, ["slash:models", "slash:mode"], "slash:models", TYPED);
    expect(model).toMatchObject({ suggest: ["mode", "models"] });
    const modle = paletteEnterAction("modle", CATALOG, ["slash:effort", "slash:models"], "slash:effort", TYPED);
    expect(modle).toMatchObject({ suggest: ["mode", "models"] });
  });

  test("an unknown name with words after it is not sent either", () => {
    expect(paletteEnterAction("nosuchcommand arg", CATALOG, [], undefined, TYPED)).toEqual({
      suggest: [],
      typed: "nosuchcommand arg",
    });
  });

  test("an exact name, an alias and a full line still run as typed", () => {
    expect(paletteEnterAction("models", CATALOG, SLASH_ROWS, "slash:mode", TYPED)).toEqual({ id: "slash:models" });
    expect(paletteEnterAction("auth", CATALOG, SLASH_ROWS, "slash:tab", TYPED)).toEqual({ id: "slash:login" });
    expect(paletteEnterAction("source add http://ola:11434", CATALOG, [], undefined, TYPED)).toEqual({
      line: "/source add http://ola:11434",
    });
    expect(paletteEnterAction("/mode chat", CATALOG, ["slash:mode"], "slash:mode")).toEqual({ line: "/mode chat" });
  });

  test("the bare '/' list runs its highlighted row; a row moved to always runs", () => {
    expect(paletteEnterAction("", CATALOG, SLASH_ROWS, "slash:fork", TYPED)).toEqual({ id: "slash:fork" });
    expect(paletteEnterAction("new", CATALOG, ["slash:fork", "slash:tab"], "slash:tab", { slash: true, moved: true })).toEqual({
      id: "slash:tab",
    });
  });
});

describe("a search runs the highlighted row (rubric-21)", () => {
  test("'Workflow builder' runs its row, it is not sent as '/workflow builder'", () => {
    expect(paletteEnterAction("Workflow builder", CATALOG, ["ui:pane-builder"], "ui:pane-builder")).toEqual({
      id: "ui:pane-builder",
    });
    expect(paletteEnterAction("Workflows (UMRS)", CATALOG, ["ui:pane-umrs"], "ui:pane-umrs")).toEqual({ id: "ui:pane-umrs" });
    expect(paletteEnterAction("job logs", CATALOG, ["infra:logs", "slash:job"], "infra:logs")).toEqual({ id: "infra:logs" });
  });

  test("'job', Down, Enter runs the row the arrows moved to", () => {
    const rows = ["slash:job", "infra:logs"];
    expect(paletteEnterAction("job", CATALOG, rows, "infra:logs", { moved: true })).toEqual({ id: "infra:logs" });
    // Not moved: the exact name's own row, which the list shows first.
    expect(paletteEnterAction("job", CATALOG, rows, "slash:job")).toEqual({ id: "slash:job" });
  });

  test("earlier fixes hold: a pasted token with no row left, 'mode chat' on its row", () => {
    expect(paletteEnterAction("login eyJhbGciOi.x.y", CATALOG, [], undefined)).toEqual({ line: "/login eyJhbGciOi.x.y" });
    expect(paletteEnterAction("mode chat", CATALOG, ["slash:mode"], "slash:mode")).toEqual({ id: "slash:mode" });
  });

  test("the exact command's row is listed first", () => {
    const rows = [{ id: "infra:logs" }, { id: "slash:job" }, { id: "x" }];
    expect(exactRowFirst(rows, paletteExactRowId("job", CATALOG)).map((r) => r.id)).toEqual(["slash:job", "infra:logs", "x"]);
    expect(exactRowFirst(rows, paletteExactRowId("jo", CATALOG))).toBe(rows);
  });
});

describe("the footer says what Enter does", () => {
  const row = { id: "ui:pane-builder" };
  test("a row, a typed line, and nothing", () => {
    expect(paletteFooter({ action: row, range: "1–1 of 1", width: 76 })).toContain("Enter runs the ▸ row");
    expect(paletteFooter({ action: { line: "/undo" }, range: "1–3 of 3", width: 76 })).toContain("Enter runs /undo");
    const none = paletteFooter({ action: { suggest: ["help"], typed: "hlep" }, range: "1–2 of 2", width: 76 });
    expect(none).toContain("No command /hlep. Did you mean /help? Tab: /help · ↑↓ pick a row · Esc close");
    expect(none).not.toContain("Enter run");
    expect(paletteFooter({ action: { suggest: [], typed: "new" }, range: "1–9 of 9", width: 56 })).toBe(
      "No command /new. ↑↓ pick a row · Esc close",
    );
  });

  test("a narrow card drops words, never the keys or the range", () => {
    for (const width of [56, 36, 26]) {
      const line = paletteFooter({ action: row, range: "10–14 of 90", width });
      expect(line.length).toBeLessThanOrEqual(width);
      expect(line).toContain("10–14 of 90");
      for (const key of ["↑↓", "Enter", "Esc"]) expect(line).toContain(key);
    }
    const none = paletteFooter({ action: { suggest: ["help"], typed: "hlep" }, range: "1–2 of 2", width: 36 });
    expect(none.length).toBeLessThanOrEqual(36);
    expect(none).toContain("/hlep");
    expect(none).toContain("/help");
  });

  test("a typed line: what Enter runs is said at every width, and no row is marked", () => {
    expect(paletteHighlightOff({ line: "/undo" })).toBe(true);
    expect(paletteHighlightOff({ suggest: [], typed: "new" })).toBe(true);
    expect(paletteHighlightOff({ id: "slash:help" })).toBe(false);
    expect(paletteHighlightOff(null)).toBe(false);
    for (const width of [76, 56, 36, 26]) {
      const undo = paletteFooter({ action: { line: "/undo" }, range: "1–11 of 18", width });
      expect(undo.length).toBeLessThanOrEqual(width);
      expect(undo).toContain("Enter runs /undo");
      expect(undo).toContain("Esc");
      const fork = paletteFooter({ action: { line: "/session fork" }, range: "1–3 of 3", width });
      expect(fork.length).toBeLessThanOrEqual(width);
      expect(fork).toContain("Enter runs /session fork");
    }
    // A long line is named by its first two words, then by its command.
    const long = { line: "/source add http://example.invalid/a/very/long/address/v1" };
    expect(paletteFooter({ action: long, range: "1–2 of 2", width: 36 })).toBe("↑↓ · Enter runs /source add · Esc");
    expect(paletteFooter({ action: { line: "/workflow builder-of-many-words x" }, range: "", width: 26 })).toBe(
      "Enter runs /workflow · Esc",
    );
  });

  test("the no-command notice keeps its keys however long the name", () => {
    const cases = [
      { suggest: ["workflows"], typed: "wokflow" },
      { suggest: ["acquisition"], typed: "acquisitoin" },
      { suggest: ["help"], typed: "hlep" },
      { suggest: ["sessions new", "tab new"], typed: "new" },
      { suggest: ["x"], typed: "a-very-long-name-that-is-no-command-at-all" },
    ];
    for (const action of cases) {
      for (const width of [56, 36, 26]) {
        for (const refused of [false, true]) {
          const line = paletteFooter({ action, range: "1–2 of 2", width, refused });
          expect(line.length).toBeLessThanOrEqual(width);
          for (const key of ["Tab", "↑↓", "Esc"]) expect(line).toContain(key);
          expect(line.startsWith("✗ ")).toBe(refused);
          expect(line).toContain("No ");
        }
      }
    }
    // Nothing near and nothing listed: the keys that remain.
    const bare = paletteFooter({ action: { suggest: [], typed: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" }, range: "", width: 26, refused: true });
    expect(bare.length).toBeLessThanOrEqual(26);
    expect(bare).toContain("Esc");
  });

  test("the highlighted row is marked by a character, not only by colour", () => {
    expect(formatPaletteLine(undefined, "Open pane: Tasks", "ui", true).startsWith("▸ ")).toBe(true);
    expect(formatPaletteLine(undefined, "Open pane: Tasks", "ui").startsWith("  ")).toBe(true);
  });

  test("Tab completes to the highlighted command's name, or the nearest name", () => {
    expect(paletteCompletion("slash:help")).toBe("help");
    expect(paletteCompletion("ui:pane-builder")).toBeNull();
    expect(paletteCompletion("slash:health", { suggest: ["help"], typed: "hepl" })).toBe("help");
    expect(paletteCompletion("slash:fork", { suggest: [], typed: "new" })).toBeNull();
  });
});

beforeEach(() => {
  process.env.R4_TUI_BACKEND = "offline";
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  agentActions.resetAgentRuntime();
  resetWorkspace();
  actions.closeAllOverlays();
});

afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
  stopBackendPoller();
  stopKnowledgePoller();
  agentActions.resetAgentRuntime();
  resetWorkspace();
  actions.closeAllOverlays();
});

async function renderAt(width: number, height: number) {
  const setup = await testRender(() => <App forceOffline={true} />, { width, height });
  await setup.renderOnce();
  actions.closeAllOverlays();
  await setup.renderOnce();
  return setup;
}

type Setup = Awaited<ReturnType<typeof renderAt>>;

async function type(setup: Setup, text: string): Promise<void> {
  await setup.mockInput.typeText(text);
  await setup.renderOnce();
}

async function enter(setup: Setup): Promise<string> {
  setup.mockInput.pressEnter();
  await setup.renderOnce();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await setup.renderOnce();
  return setup.captureCharFrame();
}

describe("CommandPaletteOverlay (classic console)", () => {
  for (const [width, height] of [
    [120, 40],
    [80, 24],
  ] as const) {
    it(`'/new' + Enter runs nothing, says so, and Esc returns the text (${width}x${height})`, async () => {
      const setup = await renderAt(width, height);
      const spy = spyOn(actions, "dispatchSlashFromChat").mockImplementation(async () => ({ kind: "handled" }));
      try {
        actions.openCommandPalette("/");
        await setup.renderOnce();
        await type(setup, "new");
        const frame = await enter(setup);
        expect(spy).not.toHaveBeenCalled();
        expect(workspace.commandPaletteOpen).toBe(true);
        expect(frame).toContain("/new");
        expect(frame).toMatch(/✗ No (command )?\/new/);
        // No row is marked as the one Enter runs; the first arrow picks row 1.
        expect(frame).not.toContain("▸");
        setup.mockInput.pressArrow("down");
        await setup.renderOnce();
        expect(setup.captureCharFrame()).toMatch(/▸\s+\/fork/);
        expect(setup.captureCharFrame()).toContain("Enter runs");
        await type(setup, "x");
        await enter(setup);
        setup.mockInput.pressEscape();
        await new Promise((resolve) => setTimeout(resolve, 150));
        await setup.renderOnce();
        expect(workspace.commandPaletteOpen).toBe(false);
        expect(workspace.pendingChatDraft).toBe("/newx ");
        expect(setup.captureCharFrame()).toContain("›/newx");
      } finally {
        spy.mockRestore();
        setup.renderer.destroy();
      }
    });
  }

  for (const [width, height] of [
    [120, 40],
    [80, 24],
  ] as const) {
    it(`'/undo' marks no row and says Enter runs /undo (${width}x${height})`, async () => {
      const setup = await renderAt(width, height);
      const spy = spyOn(actions, "dispatchSlashFromChat").mockImplementation(async () => ({ kind: "handled" }));
      try {
        actions.openCommandPalette("/");
        await setup.renderOnce();
        await type(setup, "undo");
        const frame = setup.captureCharFrame();
        // /undo has no row of its own: rows are listed, none is what runs.
        expect(frame).not.toContain("▸");
        expect(frame).toContain("Enter runs /undo");
        // An arrow picks a row: that row is then marked and is what runs.
        setup.mockInput.pressArrow("down");
        await setup.renderOnce();
        expect(setup.captureCharFrame()).toContain("▸");
        expect(setup.captureCharFrame()).not.toContain("Enter runs /undo");
        await type(setup, "x");
        setup.mockInput.pressBackspace();
        await setup.renderOnce();
        expect(setup.captureCharFrame()).not.toContain("▸");
        await enter(setup);
        expect(spy).toHaveBeenCalledWith("/undo", { typed: true });
      } finally {
        spy.mockRestore();
        setup.renderer.destroy();
      }
    });
  }

  it("a refused Ctrl+P search does not replace the composer's draft", async () => {
    const setup = await renderAt(120, 40);
    const spy = spyOn(actions, "dispatchSlashFromChat").mockImplementation(async () => ({ kind: "handled" }));
    try {
      actions.setChatDraft("a half written question about residuals");
      actions.openCommandPalette();
      await setup.renderOnce();
      await type(setup, "zzbogus pane");
      const frame = await enter(setup);
      expect(spy).not.toHaveBeenCalled();
      expect(frame).toContain("✗ No");
      setup.mockInput.pressEscape();
      await new Promise((resolve) => setTimeout(resolve, 150));
      await setup.renderOnce();
      expect(workspace.commandPaletteOpen).toBe(false);
      expect(workspace.pendingChatDraft ?? "").not.toContain("zzbogus");
      expect(workspace.chatDraft).toBe("a half written question about residuals");
    } finally {
      spy.mockRestore();
      setup.renderer.destroy();
    }
  });

  it("Ctrl+P 'Workflow builder' + Enter runs the listed row, not '/workflow builder'", async () => {
    const setup = await renderAt(120, 40);
    let opened: ReturnType<typeof spyOn> | undefined;
    const spy = spyOn(actions, "dispatchSlashFromChat").mockImplementation(async () => ({ kind: "handled" }));
    try {
      actions.openCommandPalette();
      await setup.renderOnce();
      opened = spyOn(actions, "openPane");
      await type(setup, "Workflow builder");
      expect(setup.captureCharFrame()).toContain("Enter runs the ▸ row");
      await enter(setup);
      expect(spy).not.toHaveBeenCalled();
      expect(workspace.commandPaletteOpen).toBe(false);
      expect(opened).toHaveBeenCalledWith("loop");
    } finally {
      opened?.mockRestore();
      spy.mockRestore();
      setup.renderer.destroy();
    }
  });

  it("Ctrl+P 'job', Down, Enter runs the row moved to, not /job", async () => {
    const setup = await renderAt(120, 40);
    const spy = spyOn(actions, "dispatchSlashFromChat").mockImplementation(async () => ({ kind: "handled" }));
    const prompt = spyOn(actions, "promptSlashArgs").mockImplementation(async () => {});
    try {
      actions.openCommandPalette();
      await setup.renderOnce();
      await type(setup, "job");
      const listed = setup.captureCharFrame();
      // The exact command's own row is first and marked.
      expect(listed).toMatch(/▸\s+\/job …/);
      setup.mockInput.pressArrow("down");
      await setup.renderOnce();
      await enter(setup);
      expect(prompt).not.toHaveBeenCalled();
      expect(workspace.pendingChatDraft ?? "").not.toContain("/job");
      expect(workspace.commandPaletteOpen).toBe(false);
    } finally {
      spy.mockRestore();
      prompt.mockRestore();
      setup.renderer.destroy();
    }
  });

  it("Tab takes the nearest name (it runs nothing); Enter then runs it", async () => {
    const setup = await renderAt(120, 40);
    const spy = spyOn(actions, "dispatchSlashFromChat").mockImplementation(async () => ({ kind: "handled" }));
    try {
      actions.openCommandPalette("/");
      await setup.renderOnce();
      await type(setup, "hepl");
      expect(setup.captureCharFrame()).toContain("Tab");
      setup.mockInput.pressTab();
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain("›help");
      expect(spy).not.toHaveBeenCalled();
      await enter(setup);
      expect(spy).toHaveBeenCalledWith("/help");
    } finally {
      spy.mockRestore();
      setup.renderer.destroy();
    }
  });
});
