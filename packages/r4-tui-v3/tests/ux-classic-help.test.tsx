/**
 * UX review 2026-12-30, tui-classic-rubric-24 (decision D8): help answers
 * "what can I do here" for the current screen, whole at every size, and can
 * be searched.
 *
 * On the base help was one list, the same wherever it was opened ("Main
 * chords:", "Slash catalog (69 verbs — live table, same rows as /tour
 * map):", a raw key table "ctrl+g → transcript.cursor.enter", "errors here
 * NEVER stand in for input"), rows were cut at the right edge at 80 and at
 * 120 columns, and typing in it did nothing.
 */
import { describe, expect, it } from "bun:test";
import { actions, setScopedField, workspace } from "../src/stores";
import { localSlashCommands, PROJECT_SUBCOMMANDS } from "../src/commands/slash";
import { HELP_CHORDS, HELP_SECTIONS, HELP_TITLE, buildHelpRows, wrapWords, type HelpContext } from "../src/lib/help-rows";
import { helpFilterAfterKey, helpFooter, helpRowCols, helpSearchLine } from "../src/components/help-overlay";
import { helpSearch } from "../src/lib/help-search";
import { infraKeyHints } from "../src/components/help-context";
import { displayWidth } from "../src/lib/markdown-wrap";
import { installStabHarness, mountApp, settle } from "./helpers/stab-focus-harness";

installStabHarness();

const KEY_ROWS = ["◇ transcript", "  ctrl+g → transcript.cursor.enter", "◇ tasks", "  k → tasks.knowledge"];

function build(extra: { context?: HelpContext; filter?: string; width?: number } = {}) {
  return buildHelpRows({ entries: localSlashCommands(), keyRows: KEY_ROWS, projectSubs: PROJECT_SUBCOMMANDS, ...extra });
}

function texts(extra: Parameters<typeof build>[0] = {}): string[] {
  return build(extra).map((row) => row.text);
}

/** The rows of one section: from its heading to the next blank row. */
function section(rows: string[], title: string): string[] {
  const start = rows.indexOf(title);
  const end = rows.indexOf("", start);
  return rows.slice(start + 1, end < 0 ? undefined : end);
}

describe("help rows: what can I do here", () => {
  it("the first section is 'On this screen', before the keys and the commands", () => {
    const rows = texts();
    const headings = rows.filter((row) => (Object.values(HELP_SECTIONS) as string[]).some((h) => row.startsWith(h)));
    expect(headings[0]).toBe("On this screen");
    expect(headings[1]).toBe("Keys");
    expect(headings.at(-1)).toBe("All key bindings (advanced)");
  });

  it("it differs between the idle message box, a running reply, a card and a focused pane", () => {
    const here = (context: HelpContext) => section(texts({ context }), "On this screen").join("\n");
    const idle = here({ state: "idle" });
    expect(idle).toContain("The message box is empty");
    expect(idle).toContain("rewind");
    const streaming = here({ state: "streaming", stopKeys: "Esc Esc" });
    expect(streaming).toContain("R4 is replying");
    expect(streaming).toMatch(/Esc Esc\s+stop the reply/);
    expect(streaming).not.toContain("rewind");
    const card = here({ state: "card", card: "approval" });
    expect(card).toMatch(/a then Enter\s+allow this tool for the rest of the session/);
    expect(card).toMatch(/r or Esc\s+reject/);
    const pane = here({ state: "idle", pane: "Infrastructure", paneFocused: true, paneHints: ["s stop", "Tab → Jobs"] });
    expect(pane).toContain("The Infrastructure pane is open; the keys are in it");
    expect(pane).toMatch(/F8\s+move the keys back to the message box/);
    expect(pane).toContain("s stop · Tab → Jobs");
    // The keys are in the pane: the message box's rows are not offered.
    expect(pane).not.toContain("send a message to R4");
    expect(new Set([idle, streaming, card, pane]).size).toBe(4);
  });

  it("Esc has one sentence in the keys legend", () => {
    const esc = HELP_CHORDS.filter((row) => row.key === "Esc");
    expect(esc).toHaveLength(1);
    expect(esc[0]!.meaning).toContain("close what is on top");
    expect(esc[0]!.meaning).toContain("in the message box, clear the text");
  });

  it("no internal wording, and commands in plain words", () => {
    const text = texts().join("\n");
    for (const gone of ["Main chords", "Slash catalog", "live table", "/tour map)", "NEVER stand in", "Project lifecycle (Bun)", "activate menu idx"]) {
      expect(text).not.toContain(gone);
    }
    expect(text).toContain("/project — Projects: list, create, switch");
    expect(text).toContain("gateway / UMRS / HPC: the three services R4 talks to");
  });

  it("the raw key table is not listed: a row says how to search it", () => {
    const rows = texts();
    expect(rows.join("\n")).not.toContain("transcript.cursor.enter");
    expect(section(rows, "All key bindings (advanced)").join(" ")).toContain("Type a key (ctrl+g) or a word");
  });
});

describe("help rows: whole at every size", () => {
  for (const width of [28, 40, 64, 99, 150]) {
    it(`no row is wider than ${width} cells, and no word is lost`, () => {
      const contexts: HelpContext[] = [
        { state: "idle" },
        { state: "card", card: "plan" },
        { state: "idle", pane: "Work", paneFocused: false, paneHints: ["↑↓ select", "Enter detail"] },
      ];
      for (const context of contexts) {
        const wrapped = texts({ context, width });
        for (const row of wrapped) expect(displayWidth(row)).toBeLessThanOrEqual(width);
        const words = (list: string[]) => list.join(" ").split(/\s+/).filter(Boolean).join(" ");
        if (width >= 64) expect(words(wrapped)).toBe(words(texts({ context })));
      }
    });
  }

  it("the rows that were cut at 80 and 120 columns are whole", () => {
    for (const termCols of [80, 120]) {
      const text = texts({ width: helpRowCols(termCols) }).join("\n").replace(/\s+/g, " ");
      expect(text).toContain("mode chat → plan → autopilot (in Research: graph / agents / verify)");
      expect(text).toContain("close what is on top: a menu, an overlay, then the pane");
      expect(text).toContain("stop a running reply; with nothing running and an empty message box, rewind");
    }
  });

  it("wrapWords cuts a word wider than the row across rows", () => {
    expect(wrapWords("ab cdefghij k", 4)).toEqual(["ab", "cdef", "ghij", "k"]);
    expect(wrapWords("", 10)).toEqual([""]);
  });
});

describe("help rows: search", () => {
  it("'job' leaves only rows that contain it, under their headings", () => {
    const rows = build({ filter: "job" });
    const body = rows.filter((row) => row.tone !== "accent" && row.text.trim() !== "");
    expect(body.length).toBeGreaterThan(2);
    // A command row stays with its matching sub rows: every kept row, or
    // the command row above it, contains the word.
    const plain = texts({ filter: "job" }).join("\n").toLowerCase();
    expect(plain).toContain("/job ");
    expect(plain).not.toContain("/theme");
    expect(plain).not.toContain("ctrl+q");
  });

  it("the search is not case sensitive and reaches the key table", () => {
    expect(texts({ filter: "CTRL+G" }).map((row) => row.trim())).toContain("ctrl+g → transcript.cursor.enter");
    expect(texts({ filter: "tasks.knowledge" }).map((row) => row.trim())).toContain("k → tasks.knowledge");
  });

  it("a sub row that matches keeps its command row", () => {
    const rows = texts({ filter: "readiness" });
    expect(rows.some((row) => row.startsWith("  /project"))).toBe(true);
    expect(rows.some((row) => row.includes("· readiness —"))).toBe(true);
    expect(rows.some((row) => row.includes("· findings —"))).toBe(false);
  });

  it("nothing found says so and how to go on", () => {
    const rows = texts({ filter: "zzzz" });
    expect(rows.join("\n")).toContain('Nothing in help contains "zzzz"');
  });

  it("typed keys build the search text", () => {
    const key = (name: string, extra: object = {}) => ({ name, sequence: name.length === 1 ? name : "", ...extra }) as never;
    expect(helpFilterAfterKey("", key("j"))).toBe("j");
    expect(helpFilterAfterKey("jo", key("backspace"))).toBe("j");
    expect(helpFilterAfterKey("job", key("u", { ctrl: true }))).toBe("");
    expect(helpFilterAfterKey("", key("space", { sequence: " " }))).toBeNull();
    expect(helpFilterAfterKey("", key("pagedown"))).toBeNull();
    expect(helpSearchLine("")).toContain("type a word");
    expect(helpSearchLine("job")).toBe("Search: job▏");
    expect(helpFooter("", 80)).toContain("Esc closes");
    expect(helpFooter("job", 80)).toContain("Esc clears the search");
    expect(helpFooter("", 30).length).toBeLessThan(helpFooter("", 80).length);
  });
});

describe("the Infrastructure pane's keys in help", () => {
  it("the selected row's kind and state are not listed as keys", () => {
    expect(infraKeyHints("Endpoint · ready · [s] stop · Tab → Jobs")).toEqual(["↑↓ selects", "[s] stop", "Tab → Jobs"]);
    expect(infraKeyHints("Job · running · [c] cancel · [Enter] details")).toEqual(["↑↓ selects", "[c] cancel", "[Enter] details"]);
  });

  it("with no row selected the pane's sentence stays whole", () => {
    const line = "Select an endpoint or job (Tab / ↑↓) · then s/c/r/Enter";
    expect(infraKeyHints(line)).toEqual([line]);
  });
});

describe("the help overlay on screen", () => {
  for (const [width, height] of [[80, 24], [120, 40]] as const) {
    it(`${width}x${height}: opens on this screen, rows whole, typing searches, Esc clears then closes`, async () => {
      const setup = await mountApp(width, height);
      actions.openHelp();
      await settle(setup);
      let frame = setup.captureCharFrame();
      expect(frame).toContain("On this screen");
      expect(frame).toContain("The message box is empty");
      expect(frame).toContain("Search: type a word");
      await setup.mockInput.typeText("job");
      await settle(setup);
      frame = setup.captureCharFrame();
      expect(helpSearch()).toBe("job");
      expect(frame).toContain("Search: job");
      expect(frame).toContain("/job ");
      expect(frame).not.toContain("On this screen");
      // Nothing typed into help reaches the message box.
      expect(workspace.chatDraft ?? "").toBe("");
      setup.mockInput.pressEscape();
      await settle(setup, 250);
      expect(workspace.helpOpen).toBe(true);
      expect(helpSearch()).toBe("");
      expect(setup.captureCharFrame()).toContain("On this screen");
      setup.mockInput.pressEscape();
      await settle(setup, 250);
      expect(workspace.helpOpen).toBe(false);
      setup.renderer.destroy();
    });
  }

  // Review round 2: at 80x12 three rows of help showed, two of them the
  // title line and a blank; a search showed a heading and no match.
  it("80x12: the list starts on 'On this screen' and a search shows its first match", async () => {
    const setup = await mountApp(80, 12);
    actions.openHelp();
    await settle(setup);
    let rows = setup.captureCharFrame().split("\n");
    const at = (text: string) => rows.findIndex((row) => row.includes(text));
    expect(at("Search: type a word")).toBeGreaterThanOrEqual(0);
    // Straight under the search line, with rows of it under the heading.
    expect(at("On this screen")).toBe(at("Search: type a word") + 1);
    expect(at("The message box is empty")).toBe(at("On this screen") + 1);
    expect(at("Ctrl+P")).toBeGreaterThan(0);
    expect(rows.join("\n")).not.toContain(HELP_TITLE);
    await setup.mockInput.typeText("job");
    await settle(setup);
    rows = setup.captureCharFrame().split("\n");
    expect(at("Search: job")).toBeGreaterThanOrEqual(0);
    expect(at("Commands: Projects")).toBe(at("Search: job") + 1);
    expect(at("/project — Projects")).toBe(at("Commands: Projects") + 1);
    expect(at("Esc clears the search")).toBeGreaterThan(at("/project — Projects"));
    actions.closeHelp();
    setup.renderer.destroy();
  });

  it("a short terminal's rows have no title row and no blank first row", () => {
    const compact = buildHelpRows({ entries: localSlashCommands(), keyRows: KEY_ROWS, projectSubs: PROJECT_SUBCOMMANDS, compact: true });
    expect(compact[0]!.text).toBe("On this screen");
    expect(texts()[0]).toBe(HELP_TITLE);
  });

  it("opened while a reply runs, it says how to stop it", async () => {
    const setup = await mountApp(120, 40);
    setScopedField("chatStreaming", true);
    actions.openHelp();
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("R4 is replying");
    expect(frame).toMatch(/Esc Esc\s+stop the reply/);
    setScopedField("chatStreaming", false);
    actions.closeHelp();
    setup.renderer.destroy();
  });

  it("opened from a focused pane, it starts with the pane's keys", async () => {
    const setup = await mountApp(120, 40);
    actions.openPane("work");
    actions.togglePaneFocus();
    await settle(setup);
    actions.openHelp();
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The Work pane is open; the keys are in it");
    expect(frame).toContain("jobs: r retry");
    expect(frame).not.toContain("The message box is empty");
    actions.closeHelp();
    setup.renderer.destroy();
  });
});
