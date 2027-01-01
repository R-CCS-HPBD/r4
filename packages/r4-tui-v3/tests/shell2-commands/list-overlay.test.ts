/**
 * Plan 2026-12-04: the classic list overlay is mounted in shell2 (gaps CN1,
 * CN4, J3, S14), and the classic palette shows shell2's rows (gap S17).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { getCommands } from "../../src/commands";
import { CLASSIC_OVERLAYS, adaptPalette, shell2PaletteRow, shell2Shortcut } from "../../src/shell2/commands/classic-overlays";
import { openOverlays } from "../../src/shell2/commands/overlays";
import { actions, resetWorkspace, workspace } from "../../src/stores";
import type { Command } from "../../src/types";

afterEach(() => resetWorkspace());

const row = (id: string, title: string, shortcut?: string): Command => ({ id, namespace: id.split(":")[0] ?? "", title, shortcut, run: () => undefined });

describe("the list overlay in shell2", () => {
  it("is mounted, open while the classic store names a kind, closed by the modal sweep", () => {
    resetWorkspace();
    expect(openOverlays(CLASSIC_OVERLAYS)).toEqual([]);
    actions.openListOverlay("connect");
    expect(openOverlays(CLASSIC_OVERLAYS)).toEqual(["list overlay"]);
    actions.openListOverlay("jobgraph", "fx-job-1");
    expect(workspace.overlayTargetId).toBe("fx-job-1");
    actions.closeModalOverlays();
    expect(openOverlays(CLASSIC_OVERLAYS)).toEqual([]);
  });
});

describe("the palette's rows in shell2", () => {
  it("a pane row names the place it opens in shell2", () => {
    expect(shell2PaletteRow(row("ui:goto-settings", "Open pane: Settings"))?.title).toBe("Open Settings (/settings)");
    expect(shell2PaletteRow(row("ui:goto-tasks", "Open pane: Tasks"))?.title).toBe("Open Tasks (^T)");
    // 2026-12-30 (persona-08): the Workflows page, not one more `Open Tasks`.
    expect(shell2PaletteRow(row("ui:goto-workflows", "Open pane: Workflows (UMRS)"))?.title).toBe("Open the workflows (/workflows)");
    expect(shell2PaletteRow(row("ui:goto-infrastructure", "Open pane: Infrastructure"))?.title).toBe("Open Compute (/compute)");
  });

  it("an infrastructure row, a research tab and Close overlay are not shown", () => {
    for (const id of ["infrastructure:cancel-job", "infrastructure:provision-endpoint", "research:tab-ops", "ui:close-overlay"]) {
      expect(shell2PaletteRow(row(id, id))).toBeNull();
    }
  });

  // UX review 2026-12-30, rubric-08.
  it("the palette does not list itself or the command list, and no row carries the registry's group", () => {
    expect(shell2PaletteRow(row("ui:command-palette", "Open command palette", "ctrl+p"))).toBeNull();
    expect(shell2PaletteRow(row("ui:slash-bar", "Open slash command surface", "ctrl+. · type /"))).toBeNull();
    expect(shell2PaletteRow(row("ui:goto-settings", "Open pane: Settings"))?.namespace).toBe("");
    expect(shell2PaletteRow(row("ui:clear-chat", "Clear chat"))).toMatchObject({ title: "Clear chat", namespace: "" });
    const list = getCommands();
    const undo = adaptPalette(list);
    try {
      expect(list.map((one) => one.id)).not.toContain("ui:command-palette");
      expect(list.map((one) => one.id)).not.toContain("ui:slash-bar");
      expect(list.filter((one) => one.namespace !== "")).toEqual([]);
      // The page is `/compute` wherever it is named.
      expect(list.map((one) => one.title)).toContain("Open Compute (/compute)");
      expect(list.map((one) => one.title).join("\n")).not.toContain("/infra");
    } finally {
      undo();
    }
    expect(getCommands().some((one) => one.id === "ui:command-palette" && one.namespace === "ui")).toBe(true);
  });

  it("the terminal's row is back: /term opens the terminal viewer (lane knowledge, audit slash D, 2026-12-24)", () => {
    expect(shell2PaletteRow(row("ui:terminal", "Open pane: Terminal (interactive shell)"))?.title).toBe("Open the terminal (/term)");
  });

  it("a removed key is not shown, and titles do not name one", () => {
    expect(shell2Shortcut("ctrl+q")).toBeUndefined();
    expect(shell2Shortcut("F12")).toBeUndefined();
    expect(shell2Shortcut("ctrl+p")).toBe("ctrl+p");
    expect(shell2PaletteRow(row("ui:quit", "Quit", "ctrl+q"))).toMatchObject({ title: "Quit (Ctrl+C twice, /quit)", shortcut: undefined });
    expect(shell2PaletteRow(row("ui:help", "Help overlay (F12)"))?.title).toBe("Help (? or F1)");
  });

  it("over the real classic registry: no [ctrl+q], no F12, the Research page, no infra row; undone on close", () => {
    const list = getCommands();
    const before = list.map((one) => one.title);
    const undo = adaptPalette(list);
    const text = list.map((one) => `${one.shortcut ? `[${one.shortcut}] ` : ""}${one.title}`).join("\n");
    expect(text).not.toContain("[ctrl+q]");
    expect(text).not.toContain("F12");
    // 2026-12-25 (teams RES-1): the Research page is back, under its command.
    expect(text).toContain("Open Research (/research)");
    expect(list.some((one) => one.id.startsWith("infrastructure:"))).toBe(false);
    expect(text).toContain("Open Settings (/settings)");
    // R8: one row per title (five classic panes open Tasks here), no research rows.
    const titles = list.map((one) => one.title);
    expect(titles.filter((title) => title === "Open Tasks (^T)")).toHaveLength(1);
    expect(new Set(titles).size).toBe(titles.length);
    expect(list.some((one) => one.id.startsWith("research:"))).toBe(false);
    undo();
    expect(list.map((one) => one.title)).toEqual(before);
  });
});
