/**
 * Shared-code findings of the UX review of 2026-12-30 that both terminal
 * shells draw from the same files:
 *  - tui-next-rubric-24: `New here? /tour` opened `step 1 of 43` about R4
 *    and UMRS; the box was painted over the docked Tasks column and its
 *    text was wrapped twice;
 *  - tui-next-rubric-07: the theme picker had two key legends in two
 *    vocabularies (`Esc restores`, `Esc cancel`);
 *  - tui-next-rubric-08: the palette listed `/palette`, and every slash row
 *    ended in an unexplained `slash/<group>`.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { formatPaletteLine } from "../src/components/command-palette";
import { SlashPickerOverlay } from "../src/components/slash-picker";
import { TourWizardOverlay, tourBox } from "../src/components/tour-wizard";
import { handleTourCommand } from "../src/commands/tour-command";
import { localSlashCommands } from "../src/commands/slash";
import { THEME_LEGEND, themePicker } from "../src/commands/slash-pickers";
import { pickerLegend } from "../src/lib/picker-legend";
import { buildSlashPaletteCommands } from "../src/lib/slash-palette";
import { setTourColumn, setTourShell, tourColumn } from "../src/lib/tour-shell";
import { FIRST_STEPS, FIRST_TOUR_TITLE, TOUR_STEPS, setTourTrack, tourChapterPosition, tourParagraphs, tourProgressBar, tourStepAt, tourStepCount, tourTrack } from "../src/lib/tour-steps";
import { FIRST_ACTIONS, ROUTE_ROWS } from "../src/shell2/composer/slash-order";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { setUmrsWorkflowStore } from "../src/stores/umrs-workflow";

function reset(): void {
  resetWorkspace();
  actions.closeAllOverlays();
  setUmrsWorkflowStore({ catalog: [], lastError: null, loading: false });
  setTourShell("classic");
  setTourTrack(null);
  setTourColumn(null);
}

beforeEach(reset);
afterEach(reset);

async function mountWizard(size = { width: 120, height: 30 }) {
  const setup = await testRender(() => <TourWizardOverlay loadCatalog={async () => {}} />, size);
  await setup.renderOnce();
  await new Promise((r) => setTimeout(r, 10));
  await setup.renderOnce();
  return setup;
}

describe("the first-run tour of the next shell (tui-next-rubric-24)", () => {
  it("the next shell's bare /tour is a handful of steps; the classic shell keeps the product tour", () => {
    expect([tourTrack(), tourStepCount()]).toEqual(["full", TOUR_STEPS.length]);
    setTourShell("next");
    expect(tourTrack()).toBe("first");
    expect(tourStepCount()).toBe(FIRST_STEPS.length);
    expect(FIRST_STEPS.length).toBeGreaterThanOrEqual(3);
    expect(FIRST_STEPS.length).toBeLessThanOrEqual(6);
  });

  it("its first step is something to do, in a researcher's words, not a description of the product", () => {
    const first = FIRST_STEPS[0]!;
    expect(first.command).toBe("What is in this folder, and what could I do with it?");
    const said = `${first.title} ${first.body.join(" ")}`;
    for (const word of ["UMRS", "agent client", "durable", "scheduling"]) expect(said).not.toContain(word);
  });

  it("every slash command it offers is one the next shell lists first or answers itself", () => {
    const known = new Set([...FIRST_ACTIONS.map(([name]) => name), ...ROUTE_ROWS, ...localSlashCommands().map((entry) => entry.name)]);
    const slash = FIRST_STEPS.map((step) => step.command ?? "").filter((command) => command.startsWith("/"));
    expect(slash.length).toBe(FIRST_STEPS.length - 1);
    for (const command of slash) expect(known.has(command.slice(1).split(" ")[0]!), command).toBe(true);
  });

  it("the product tour stays reachable by chapter, by number and as /tour full; /tour first comes back", () => {
    setTourShell("next");
    handleTourCommand("");
    expect([tourTrack(), workspace.tourStep, tourStepAt(workspace.tourStep).id]).toEqual(["first", 0, "first-ask"]);
    expect(FIRST_STEPS.at(-1)!.body.join(" ")).toContain("/tour project");
    handleTourCommand("hpc");
    expect(tourTrack()).toBe("full");
    expect(tourStepAt(workspace.tourStep).chapter).toBe("hpc");
    expect(tourStepCount()).toBe(TOUR_STEPS.length);
    handleTourCommand("full");
    expect([tourTrack(), workspace.tourStep]).toEqual(["full", 0]);
    handleTourCommand("3");
    expect([tourTrack(), workspace.tourStep]).toEqual(["full", 2]);
    handleTourCommand("first");
    expect([tourTrack(), workspace.tourStep]).toEqual(["first", 0]);
  });

  it("the header counts the short tour and names no chapter number; no chapter bar", async () => {
    setTourShell("next");
    expect(tourChapterPosition(1)).toEqual({ number: 0, title: FIRST_TOUR_TITLE, stepInChapter: 2, stepsInChapter: FIRST_STEPS.length });
    expect(tourProgressBar(0)).toBe("");
    handleTourCommand("");
    const setup = await mountWizard({ width: 80, height: 24 });
    const frame = setup.captureCharFrame();
    setup.renderer.destroy();
    expect(frame).toContain(`tour · step 1 of ${FIRST_STEPS.length} · ${FIRST_TOUR_TITLE}`);
    expect(frame).toContain("Ask R4 something");
    expect(frame).toContain("Enter = put this question in the composer");
    expect(frame).not.toContain("of 43");
  });

  it("Enter on the first step puts the question in the composer and n on the last step closes the tour", async () => {
    setTourShell("next");
    handleTourCommand("");
    const setup = await mountWizard();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(workspace.pendingChatDraft).toBe(FIRST_STEPS[0]!.command ?? null);
    expect([workspace.tourOpen, workspace.tourStep]).toEqual([false, 1]);
    actions.openTour(FIRST_STEPS.length - 1);
    await setup.renderOnce();
    setup.mockInput.pressKey("n" as never);
    await setup.renderOnce();
    expect(workspace.tourOpen).toBe(false);
    setup.renderer.destroy();
  });
});

describe("the tour box (tui-next-rubric-24)", () => {
  it("is as wide as 76 columns where the column has them, and never wider than the column", () => {
    expect(tourBox(80)).toEqual({ width: 76, left: 2 });
    expect(tourBox(120)).toEqual({ width: 86, left: 17 });
    expect(tourBox(60)).toEqual({ width: 56, left: 2 });
    for (const columns of [40, 60, 80, 100, 140, 200]) {
      const box = tourBox(columns);
      expect(box.left + box.width).toBeLessThanOrEqual(columns);
    }
  });

  it("stays inside the chat column when a side column is docked", async () => {
    // 200 columns, 40 of them the docked Tasks column: the chat has 160.
    setTourColumn(() => 160);
    expect(tourColumn(200)).toBe(160);
    actions.openTour(0);
    const setup = await mountWizard({ width: 200, height: 50 });
    const rows = setup.captureCharFrame().split("\n");
    setup.renderer.destroy();
    const painted = rows.filter((row) => row.trim() !== "");
    expect(painted.length).toBeGreaterThan(3);
    for (const row of painted) expect(row.trimEnd().length, row).toBeLessThanOrEqual(160);
    setTourColumn(null);
    expect(tourColumn(200)).toBe(200);
  });

  it("wraps a body once: a line that ends inside a sentence is joined with the next", () => {
    const welcome = TOUR_STEPS[0]!.body;
    expect(welcome[0]!.endsWith("and")).toBe(true);
    const paragraphs = tourParagraphs(welcome);
    expect(paragraphs[0]).toContain("It builds project knowledge and guides research.");
    expect(paragraphs.join(" ")).toBe(welcome.join(" "));
    // A list of one-line items stays a list.
    const modes = TOUR_STEPS.find((step) => step.id === "modes")!.body;
    expect(tourParagraphs(modes)).toEqual(modes);
  });

  it("at 80x24 no sentence of step 1 is broken twice", async () => {
    actions.openTour(0);
    const setup = await mountWizard({ width: 80, height: 24 });
    const frame = setup.captureCharFrame();
    setup.renderer.destroy();
    const rows = frame.split("\n").map((row) => row.trim());
    // The review saw "It builds / project knowledge and / guides research."
    expect(rows).not.toContain("project knowledge and");
    // Wrapped once: every row of the paragraph but its last is filled to
    // the box (no word of the next row would have fitted).
    const inner = tourBox(80).width - 4;
    const words = tourParagraphs(TOUR_STEPS[0]!.body)[0]!.split(" ");
    const first = rows.findIndex((row) => row.startsWith("R4 is an optional agent client"));
    const body = rows.slice(first, first + 3);
    expect(body.join(" ")).toBe(words.join(" "));
    for (const [at, row] of body.slice(0, -1).entries()) {
      const next = body[at + 1]!.split(" ")[0]!;
      expect(row.length + 1 + next.length, row).toBeGreaterThan(inner);
    }
  });
});

describe("one key legend per picker (tui-next-rubric-07)", () => {
  it("the theme picker's title names no keys; its legend says preview, keep and close", () => {
    const request = themePicker();
    expect(request.title).toBe("Choose a color theme");
    expect(request.legend).toEqual(THEME_LEGEND);
    const legend = pickerLegend("1–13 of 13", 120, request.legend);
    expect(legend).toBe("1–13 of 13 · ↑↓ preview · PgUp/PgDn · Home/End · Enter keep · Esc close: the theme stays as it was");
    expect(legend).not.toMatch(/Esc (restores|cancel)/);
  });

  it("a plain picker says scroll, select and close; a narrow one keeps Enter and Esc", () => {
    expect(pickerLegend("1–6 of 6", 80)).toBe("1–6 of 6 · ↑↓ scroll · PgUp/PgDn · Home/End · Enter select · Esc close");
    for (const width of [20, 30, 46, 60, 74]) {
      const legend = pickerLegend("1–16 of 40", width, THEME_LEGEND);
      expect(legend.length, legend).toBeLessThanOrEqual(Math.max(width, "↑↓ · Enter · Esc close".length));
      expect(legend).toContain("Enter");
      expect(legend).toContain("Esc close");
    }
  });

  it("the picker on screen shows one legend, whole at 80 columns", async () => {
    actions.openSlashPicker(themePicker());
    const setup = await testRender(() => <SlashPickerOverlay />, { width: 80, height: 24 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    setup.renderer.destroy();
    expect(frame).toContain("Choose a color theme (");
    expect(frame).not.toContain("Esc restores");
    expect(frame).not.toContain("Esc cancel");
    expect(frame.match(/Esc close/g)?.length).toBe(1);
    expect(frame).toContain("Enter keep");
  });
});

describe("the palette's slash rows (tui-next-rubric-08)", () => {
  const deps = { dispatch: () => {}, insertDraft: () => {} };

  it("the palette does not list the command that opens the palette", () => {
    const entries = localSlashCommands();
    expect(entries.some((entry) => entry.name === "palette")).toBe(true);
    const rows = buildSlashPaletteCommands(entries, deps, { includeHidden: true });
    expect(rows.map((row) => row.id)).not.toContain("slash:palette");
    expect(rows.map((row) => row.id)).toContain("slash:help");
  });

  it("a slash row ends with its title, not with its catalog group", () => {
    expect(formatPaletteLine(undefined, "/status — Show session status", "slash/ui")).toBe("      /status — Show session status");
    expect(formatPaletteLine(undefined, "/status — Show session status", "slash/ui", true)).toBe("▸     /status — Show session status");
  });
});
