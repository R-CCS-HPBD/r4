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
    expect(shell2PaletteRow(row("ui:goto-workflows", "Open pane: Workflows (UMRS)"))?.title).toBe("Open Tasks (^T)");
    expect(shell2PaletteRow(row("ui:goto-infrastructure", "Open pane: Infrastructure"))?.title).toBe("Open Compute (/infra)");
  });

  it("a row whose pane is gone, an infrastructure row, a research tab and Close overlay are not shown", () => {
    for (const id of ["ui:goto-research", "ui:terminal", "infrastructure:cancel-job", "infrastructure:provision-endpoint", "research:tab-ops", "ui:close-overlay"]) {
      expect(shell2PaletteRow(row(id, id))).toBeNull();
    }
  });

  it("a removed key is not shown, and titles do not name one", () => {
    expect(shell2Shortcut("ctrl+q")).toBeUndefined();
    expect(shell2Shortcut("F12")).toBeUndefined();
    expect(shell2Shortcut("ctrl+p")).toBe("ctrl+p");
    expect(shell2PaletteRow(row("ui:quit", "Quit", "ctrl+q"))).toMatchObject({ title: "Quit (Ctrl+C twice, /quit)", shortcut: undefined });
    expect(shell2PaletteRow(row("ui:help", "Help overlay (F12)"))?.title).toBe("Help (? or F1)");
  });

  it("over the real classic registry: no [ctrl+q], no F12, no Research pane, no infra row; undone on close", () => {
    const list = getCommands();
    const before = list.map((one) => one.title);
    const undo = adaptPalette(list);
    const text = list.map((one) => `${one.shortcut ? `[${one.shortcut}] ` : ""}${one.title}`).join("\n");
    expect(text).not.toContain("[ctrl+q]");
    expect(text).not.toContain("F12");
    expect(text).not.toContain("Open pane: Research");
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
