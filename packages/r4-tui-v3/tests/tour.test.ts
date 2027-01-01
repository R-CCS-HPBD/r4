/**
 * /tour function-map contract: curated core-flow intro + EVERY catalog
 * command derived live — the map can never silently drop a new command.
 */
import { afterEach, describe, it, expect } from "bun:test";
import { buildTourLines } from "../src/lib/tour";
import { localSlashCommands, PROJECT_SUBCOMMANDS, ENDPOINT_SUBCOMMANDS } from "../src/commands/slash";
import { setTourShell, tourShell } from "../src/lib/tour-shell";
import { TOUR_CHAPTERS, TOUR_STEPS, setTourTrack, tourChapterPosition, tourChapterStart, tourStepAt } from "../src/lib/tour-steps";

function lines() {
  return buildTourLines({
    entries: localSlashCommands(),
    projectSubs: PROJECT_SUBCOMMANDS,
    endpointSubs: ENDPOINT_SUBCOMMANDS,
  });
}

describe("/tour function map", () => {
  it("opens with the four core flows", () => {
    const text = lines().join("\n");
    for (const flow of [
      "chat with registered endpoints",
      "project-oriented knowledge build-up",
      "agentic work control, local+remote",
      "umrs workflow control",
    ]) {
      expect(text).toContain(flow);
    }
  });

  it("lists the guided tour's chapters at the top, each with its key and first step", () => {
    const all = lines();
    const flows = all.findIndex((line) => line.includes("core flows"));
    const head = all.slice(0, flows);
    expect(head[0]).toContain("guided tour");
    const rows = head.filter((line) => /^\s+\d+\. /.test(line));
    expect(rows.length).toBe(TOUR_CHAPTERS.length);
    TOUR_CHAPTERS.forEach((chapter, i) => {
      const first = tourChapterStart(chapter.id);
      expect(TOUR_STEPS[first]!.chapter).toBe(chapter.id);
      expect(rows[i]).toContain(`${i + 1}. ${chapter.title}: /tour ${chapter.id} (step ${first + 1})`);
    });
  });

  it("covers EVERY catalog command at least once", () => {
    const text = lines().join("\n");
    const missing = localSlashCommands()
      .map((e) => e.name)
      .filter((name) => !text.includes(`/${name}`));
    expect(missing).toEqual([]);
  });

  it("expands the project and endpoint subcommand families", () => {
    const text = lines().join("\n");
    for (const sub of PROJECT_SUBCOMMANDS) {
      expect(text).toContain(`· ${sub.name} — ${sub.help}`);
    }
    for (const sub of ENDPOINT_SUBCOMMANDS) {
      expect(text).toContain(`· ${sub.name} — ${sub.help}`);
    }
  });

  it("carries the keyboard grammar footer (approvals ask-once; /theme; /work)", () => {
    const text = lines().join("\n");
    expect(text).toContain("remembers for session");
    expect(text).toContain("/theme");
    expect(text).toContain("/work");
  });

  it("order is deterministic (sorted groups, fixed group order)", () => {
    const a = lines().join("\n");
    const b = lines().join("\n");
    expect(a).toBe(b);
  });
});

/** The tour speaks for the shell it runs in (2026-12-04): shell2 has no
 * F12, Alt+W, Ctrl+Q, Tab pane focus or Work view. */
describe("/tour in each shell", () => {
  afterEach(() => {
    setTourShell("classic");
    setTourTrack(null);
  });

  // 2027-01-01 (UX review 2026-12-30, tui-next-rubric-24): the next shell's
  // bare /tour walks the short first-run tour; these tests read the product
  // tour, which `/tour <chapter>` selects.
  const nextShellProductTour = (): void => {
    setTourShell("next");
    setTourTrack("full");
  };

  const stepBody = (id: string): string => {
    const index = TOUR_STEPS.findIndex((step) => step.id === id);
    return tourStepAt(index).body.join("\n");
  };

  it("defaults to the classic shell", () => {
    expect(tourShell()).toBe("classic");
  });

  it("classic: the help step names F12, the graph step Alt+W, the map ends in Ctrl+Q", () => {
    expect(stepBody("help")).toContain("/help (or F12)");
    expect(stepBody("pipeline-graph")).toContain("Alt+W opens the same view from anywhere.");
    expect(tourStepAt(TOUR_STEPS.findIndex((step) => step.id === "help"))).toBe(
      TOUR_STEPS.find((step) => step.id === "help")!,
    );
    const text = lines().join("\n");
    expect(text).toContain("Tab pane focus");
    expect(text).toContain("quit: /quit or Ctrl+Q");
  });

  it("next: /help (or ?), no F12, no Alt+W; the graph by /workflow graph", () => {
    nextShellProductTour();
    expect(stepBody("help")).toContain("/help (or ?)");
    expect(stepBody("help")).not.toContain("F12");
    expect(stepBody("pipeline-graph")).not.toContain("Alt+W");
    expect(stepBody("pipeline-graph")).toContain("/workflow graph");
  });

  it("next: the everywhere block names shell2's keys", () => {
    setTourShell("next");
    // The catalog rows above are slash.ts's own help (gate-frozen): only the
    // tour's own closing block is checked here.
    const all = lines();
    const text = all.slice(all.indexOf("— everywhere —")).join("\n");
    expect(text).toContain("Esc Esc stop · ^T tasks · ^K sessions · ^G next Ask · quit: /quit or Ctrl+C twice");
    expect(text).not.toContain("Ctrl+Q");
    expect(text).not.toContain("Tab pane focus");
    expect(text).not.toContain("/work opens the Work view");
  });

  it("next: the chapter position still counts from the shared step list", () => {
    nextShellProductTour();
    const index = TOUR_STEPS.findIndex((step) => step.id === "help");
    const position = tourChapterPosition(index);
    expect(position.stepInChapter).toBeGreaterThan(0);
    expect(position.stepInChapter).toBeLessThanOrEqual(position.stepsInChapter);
  });
});
