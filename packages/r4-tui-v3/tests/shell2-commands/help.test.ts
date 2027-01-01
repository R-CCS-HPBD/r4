/**
 * Lane UX-S6c: the `?` help page (plan 2026-11-24 section 2.7: "this table
 * plus the verbs of what is focused, no internal command ids") and the text
 * page it shares with the command output page.
 */
import { describe, expect, test } from "bun:test";

import { navigationRows } from "../../src/shell2/commands";
import { routedHelp } from "../../src/shell2/composer/slash-adapter";
import {
  type CatalogEntry,
  FOCUS_KEYS,
  GETTING_STARTED,
  GLOBAL_KEYS,
  WHERE_MOVED,
  catalogSection,
  helpLines,
  helpPageLines,
  helpSections,
  openPage,
  pageKey,
  pageScreen,
  textLines,
  topicLine,
  typesText,
  wrapWords,
} from "../../src/shell2/help";
import { OBJECT_KEY_BINDINGS } from "../../src/shell2/objects";
import { rowText } from "../../src/shell2/sessions/render-kit";
import type { Screen } from "../../src/shell2/state/screen";
import { AGENT_STOPPED } from "../../src/shell2/state/status-words";

const commands = { title: "Commands that take you somewhere", rows: navigationRows() };
const text = (width: number, focus: Parameters<typeof helpSections>[0] = "composer"): string[] =>
  helpLines(helpSections(focus), commands, width).map((line) => rowText(line));

function frame(threadRows: number): Screen {
  const row = (region: "header" | "thread" | "composer" | "footer") => ({ region, spans: [] });
  return {
    header: [row("header")],
    thread: Array.from({ length: threadRows }, () => row("thread")),
    live: [],
    dock: [],
    composer: [row("composer")],
    footer: [row("footer")],
  };
}

describe("typing on the help page (2026-12-25)", () => {
  const help = (width = 80) => openPage("help", "Help", helpLines(helpSections("tasks"), commands, width));
  const typed = (...chords: string[]) => chords.reduce((page, chord) => pageKey(page!, chord, 20), help() as ReturnType<typeof pageKey>);
  const shown = (page: ReturnType<typeof pageKey>): string[] => pageScreen(frame(20), page!, "example", 80, "").thread.map((row) => rowText(row)).filter((line) => line !== "");

  test("narrows the page to the rows with every word, whole, under their titles", () => {
    const page = typed(..."rewind")!;
    expect(shown(page)[0]).toBe(" EVERYWHERE");
    expect(shown(page).join(" ").replace(/\s+/gu, " ")).toContain("Esc Esc stop the running turn (queued messages come back to the composer); on an idle, empty composer: rewind to an earlier prompt");
    expect(shown(page).length).toBeLessThan(12);
    expect(shown(typed(..."TASKS")).slice(0, 2)).toEqual([" TASKS", expect.stringContaining("Up, Down, PgUp, PgDn")]);
    expect(shown(typed(..."zzz"))).toEqual([' nothing here matches "zzz"']);
  });

  test("Esc clears, then closes; the prompt and the footer are a list's", () => {
    const row = (page: ReturnType<typeof pageKey>, part: "composer" | "footer"): string => rowText(pageScreen(frame(20), page!, "example", 80, "")[part][0]!);
    expect(row(help(), "composer")).toMatch(/^ › type to filter +1–20 of \d+$/u);
    const page = typed("e", "s", "c", "space", "b", "?", "backspace");
    expect(page?.filter).toBe("esc b");
    expect(row(page, "composer")).toMatch(/^ › esc b/u);
    expect(row(page, "footer")).toMatch(/↑↓ scroll · esc clear$/u);
    const cleared = pageKey(page!, "escape", 20);
    expect(cleared?.filter).toBe("");
    expect(shown(cleared)).toEqual(shown(help()));
    expect(pageKey(cleared!, "escape", 20)).toBeNull();
    expect(pageKey(help(), "?", 20)).toBeNull();
    expect(pageKey(page!, "f1", 20)).toBeNull();
  });

  test("the keys say what they do: Enter in Tasks, Esc in a viewer, `.` on a page", () => {
    const action = (focus: Parameters<typeof helpSections>[0], keys: string): string => helpSections(focus)[0]?.rows.find((one) => one.keys === keys)?.action ?? "";
    expect(action("tasks", "Enter")).toContain("a run's graph");
    expect(action("viewer", "Esc")).toContain("back to where it was opened from");
    expect(action("page", ".")).toContain("actions of the selected row");
    expect(action("objects", ".")).not.toContain("owner");
  });
});

describe("help sections", () => {
  test("what has the focus comes first, then the global table", () => {
    expect(helpSections("ask")[0]?.title).toBe("A question or approval card");
    expect(helpSections("ask")[0]?.rows.find((row) => row.keys === "PgUp, PgDn")?.action).toContain("what is being approved");
    expect(helpSections("tasks")[0]?.title).toBe("Tasks");
    // 2026-12-24: an open viewer has its own section (the page showed the Tasks keys).
    expect(helpSections("viewer")[0]?.title).toContain("viewer");
    expect(helpSections("viewer")[0]?.rows.find((row) => row.keys === "Enter")?.action).toContain("whole page");
    expect(helpSections("composer")[1]).toBe(GLOBAL_KEYS);
  });

  test("PgUp and PgDn page what a card asks about, in both tables", () => {
    const global = GLOBAL_KEYS.rows.find((row) => row.keys === "PgUp, PgDn")?.action ?? "";
    const ask = helpSections("ask")[0]?.rows.find((row) => row.keys === "PgUp, PgDn")?.action ?? "";
    expect(global).toBe("scroll the conversation; on a question card: page through what is being approved");
    expect(ask).toContain("page through what is being approved");
  });

  // UX review 2026-12-30, rubric-20.
  test("every place's keys are on the page from every screen: the place the user came from first", () => {
    const places = ["composer", "ask", "objects", "tasks", "sessions", "page", "viewer"] as const;
    const titles = places.map((focus) => helpSections(focus)[0]?.title ?? "");
    expect(new Set(titles).size).toBe(places.length);
    for (const focus of places) {
      const shown = helpSections(focus).map((section) => section.title);
      expect(shown[0]).toBe(titles[places.indexOf(focus)] as string);
      expect(shown[1]).toBe("Everywhere");
      for (const title of titles) expect(shown.filter((one) => one === title)).toHaveLength(1);
    }
    // The card's keys, with no card up (the old page had them only under one).
    const card = helpSections("composer").find((section) => section.title === "A question or approval card");
    expect(card?.rows.map((row) => row.keys)).toEqual(["1…9", "Up, Down, Enter", "PgUp, PgDn", "Tab", "Esc", "Ctrl+C", "letters", "Ctrl+G", "always, autopilot"]);
  });

  test("in a researcher's words: no name of the console's insides, and no note on the previous console outside its own section", () => {
    // Review of the slice: `shell2`, `verb menu`, `focus bar` and `Task level`
    // stood outside the sections it had reworded, and the arrows had two names.
    const inside = /Thread object|\bthe bridge\b|\bDAG\b|durable lane|choose stage|\bAsk\b|shell2|verb menu|\bverbs\b|focus bar|Task level|Arrow(?:Up|Down|Left|Right)/u;
    const migration = /no longer|\bremoved\b|\bare gone\b|\bis gone\b|was the |used to/u;
    for (const focus of ["composer", "ask", "page"] as const) {
      const all = text(120, focus).join("\n");
      expect(all).not.toMatch(inside);
      expect(all).not.toMatch(migration);
    }
    const moved = WHERE_MOVED.rows.map((row) => `${row.keys} ${row.action}`).join("\n");
    expect(WHERE_MOVED.title).toBe("Changes from the previous console");
    expect(moved).toContain("was the Logs pane");
    expect(moved).toContain("the activity tabs are gone");
    expect(moved).not.toMatch(inside);
  });

  test("the help of an item in the conversation mirrors the wired keys and the list of actions", () => {
    const objects = helpSections("objects")[0];
    expect(objects?.title).toBe("An item in the conversation (a message, a tool call, a result)");
    for (const binding of OBJECT_KEY_BINDINGS) {
      expect(objects?.rows.some((row) => row.keys === binding.keys && row.action === binding.action)).toBe(true);
    }
    expect(objects?.rows.some((row) => row.keys === "1…9" && row.action === "in the list of actions: run that one")).toBe(true);
    expect(helpSections("composer")[0]?.rows.find((row) => row.keys === "Tab")?.action).toContain("empty composer");
  });

  test("the global table has the shell's working keys", () => {
    const keys = GLOBAL_KEYS.rows.map((row) => row.keys).join(" | ");
    for (const key of ["Ctrl+T", "Ctrl+K", "Ctrl+G", "Ctrl+O", "Ctrl+P", "Esc Esc", "Ctrl+C", "?, F1"]) {
      expect(keys).toContain(key);
    }
  });

  test("the mode cycle is advertised, unavailable shell execution is omitted, and the run form keeps Shift+Tab", () => {
    const composer = text(120).join("\n");
    expect(composer).toContain("mode: chat → plan → autopilot");
    expect(composer).not.toContain("run a shell command");
    expect(composer).toContain("mention a file");
    expect(text(120, "page").join("\n")).toContain("the run form's next or previous field");
  });

  test("no internal command id, no pane key", () => {
    const all = text(120).join("\n");
    expect(all).not.toMatch(/\b(?:palette\.open|help\.toggle|todos\.toggle|space\.goto|transcript\.\w+)\b/u);
    // F5 is a key of the lists and the viewers, whose sections are on the
    // page from every screen now; the pane keys F2 to F4, F6 and F7 are not.
    expect(all).not.toMatch(/\bF[23467]\b/u);
  });

  test("the commands section names where each verb goes", () => {
    const all = text(120).join("\n");
    expect(all).toContain("COMMANDS THAT TAKE YOU SOMEWHERE");
    expect(all).toContain("/tasks /work /team");
    expect(all).toContain("/workflow /workflows");
    expect(all).toContain("Tasks (^T)");
  });

  test("the accessibility section names the existing invocations", () => {
    const accessibility = helpSections("composer").find((section) => section.title === "Accessibility");
    expect(accessibility?.rows.map((row) => row.keys)).toEqual([
      "r4 console --plain",
      "NO_COLOR=1 r4 console --shell next",
      // 2026-12-24 (parity wave, lane pages, IC-18): the two switches that had no row.
      "r4 console --shell next --ascii",
      "r4 console --shell next --reduced-motion",
      "r4 console --shell next --no-mouse",
      "/theme high-contrast",
    ]);
    expect(text(120).join("\n")).toContain("ACCESSIBILITY");
  });

  test("at 80 columns no line is wider than the screen once cut, and actions wrap under their column", () => {
    const lines = text(80);
    const wrapped = lines.findIndex((line) => line.includes("on an empty composer: take back"));
    expect(wrapped).toBeGreaterThan(0);
    expect(lines[wrapped + 1]?.startsWith(" ".repeat(26))).toBe(true);
  });
});

describe("shell2 parity: the whole help page (lane L2, S6)", () => {
  const CATALOG: CatalogEntry[] = [
    { name: "theme", help: "switch the colour theme", takesArgs: true, argsHint: "<name>" },
    { name: "models", help: "the model list", takesArgs: true, aliases: ["model"] },
    { name: "project", help: "projects", takesArgs: true, subcommands: ["list", "switch"] },
    { name: "secret", help: "hidden", takesArgs: false, hidden: true },
  ];
  const page = (catalog: CatalogEntry[], width = 120): string[] =>
    helpPageLines({
      version: "0.3.0",
      sections: [...helpSections("composer"), FOCUS_KEYS, GETTING_STARTED],
      commands,
      catalog: catalogSection(catalog),
      last: [WHERE_MOVED],
      width,
    }).map((line) => rowText(line));

  test("the version first, then the keys, then every catalog command with its aliases and subcommands", () => {
    const lines = page(CATALOG);
    expect(lines[0]).toBe(" r4 console v0.3.0");
    expect(lines[1]).toBe(" THE COMPOSER");
    const all = lines.join("\n");
    expect(all).toContain("ALL COMMANDS");
    expect(all).toMatch(/\/theme <name> +switch the colour theme/u);
    expect(all).toMatch(/\/models … +the model list \(also \/model\)/u);
    expect(all).toContain("projects · list switch");
    expect(all).not.toContain("/secret");
    // The catalog comes after the commands that take you somewhere; what
    // changed from the previous console is the page's last section.
    expect(all.indexOf("ALL COMMANDS")).toBeGreaterThan(all.indexOf("COMMANDS THAT TAKE YOU SOMEWHERE"));
    expect(all.indexOf("CHANGES FROM THE PREVIOUS CONSOLE")).toBeGreaterThan(all.indexOf("ALL COMMANDS"));
    expect(lines.filter((line) => /^ [A-Z]/u.test(line)).at(-1)).toBe(" CHANGES FROM THE PREVIOUS CONSOLE");
    // One name for the list of workflows, and its runs are Tasks (2026-12-31:
    // these rows said `/workflow (workflows)` and `workflows are Tasks`).
    expect(all).toContain("/workflows (workflows)");
    expect(all).toContain("loops and workflow runs are Tasks: Ctrl+T");
    expect(all).not.toContain("/workflow (workflows)");
  });

  test("before the catalog has loaded the section says so", () => {
    expect(page([]).join("\n")).toContain("loading the command catalog");
  });

  test("where things moved, getting started, and lane L4's key words", () => {
    const all = page(CATALOG).join("\n");
    expect(all).toContain("CHANGES FROM THE PREVIOUS CONSOLE");
    expect(all).not.toContain("WHERE THINGS MOVED");
    for (const key of ["F2", "F9", "F12", "Alt+W", "Ctrl+Q", "/log", "Tab, Esc"]) expect(all).toContain(key);
    expect(all).toContain("Getting started: a guided tour");
    expect(all).toContain("/tour, /tour map");
    for (const words of ["tab chat", "tab tasks", "tab pane", "copy selection", "mouse on/off", "the start and the end of the conversation", "wheel scroll", "click focus"]) {
      expect(all).toContain(words);
    }
    for (const key of ["Ctrl+Y", "Ctrl+Alt+M", "Home, End"]) expect(all).toContain(key);
  });

  test("K1 and C5 rows: Ctrl+C stops a turn; Esc Esc idle rewinds; Ctrl+N a new session", () => {
    const all = page(CATALOG).join("\n");
    expect(all).toContain("during a turn, stop it");
    expect(all).toContain("rewind to an earlier prompt");
    expect(all).toContain("Ctrl+N");
  });

  test("S-topic: the first catalog row of a topic", () => {
    const lines = helpPageLines({ version: "0", sections: [], commands, catalog: catalogSection(CATALOG), width: 120 });
    const at = topicLine(lines, "theme");
    expect(rowText(lines[at]!)).toMatch(/^ {2}\/theme <name>/u);
    expect(topicLine(lines, "/models")).toBeGreaterThan(0);
    expect(topicLine(lines, "nothing-like-it")).toBe(-1);
  });

  test("R9: a navigation verb's catalog row says where shell2 goes, not the classic pane", () => {
    const classic: CatalogEntry[] = [
      { name: "infra", help: "Open detail pane → infrastructure", takesArgs: false },
      { name: "theme", help: "switch theme", takesArgs: true },
    ];
    const rows = catalogSection(classic, routedHelp).rows;
    expect(rows.find((row) => row.keys.startsWith("/infra"))?.action).toBe("→ Compute (/compute)");
    expect(rows.find((row) => row.keys.startsWith("/theme"))?.action).toBe("switch theme");
    expect(helpSections("composer").flatMap((section) => section.rows).some((row) => row.keys === "!cmd")).toBe(true);
  });

  test("at 80 columns the catalog wraps under its column", () => {
    const long: CatalogEntry[] = [{ name: "worktree", help: "word ".repeat(40).trim(), takesArgs: false }];
    const lines = page(long, 80);
    const at = lines.findIndex((line) => line.startsWith("  /worktree"));
    expect(lines[at + 1]?.startsWith(" ".repeat(26))).toBe(true);
  });
});

describe("wrapWords", () => {
  test("lines of at most the width; a long word stands alone", () => {
    expect(wrapWords("one two three four", 9)).toEqual(["one two", "three", "four"]);
    expect(wrapWords("abcdefghijkl x", 5)).toEqual(["abcdefghijkl", "x"]);
    expect(wrapWords("   ", 5)).toEqual([]);
  });
});

describe("the text page", () => {
  const page = openPage("output", "/teamup list", textLines(Array.from({ length: 30 }, (_, n) => `line ${n + 1}`)));

  test("arrows and pages scroll, clamped; Esc, ? and F1 close", () => {
    expect(pageKey(page, "down", 10)?.top).toBe(1);
    expect(pageKey(page, "up", 10)?.top).toBe(0);
    expect(pageKey(page, "pagedown", 10)?.top).toBe(9);
    expect(pageKey(page, "end", 10)?.top).toBe(20);
    expect(pageKey({ ...page, top: 20 }, "down", 10)?.top).toBe(20);
    for (const chord of ["escape", "?", "f1"]) expect(pageKey(page, chord, 10)).toBeNull();
    expect(pageKey(page, "x", 10)).toBe(page);
  });

  test("S15: a key that types (not a close key, not a named key) is one the output page hands on", () => {
    for (const chord of ["/", "a", "Z", "1"]) expect(typesText(chord)).toBe(true);
    for (const chord of ["?", "escape", "down", "pagedown", "ctrl+t", "enter", "space"]) expect(typesText(chord)).toBe(false);
  });

  test("the frame: a crumb, the lines in the Thread's rows, the range and keys in the footer", () => {
    const screen = pageScreen(frame(10), { ...page, top: 5 }, "example", 80, "");
    expect(rowText(screen.header[0]!)).toBe(" example › /teamup list");
    expect(screen.thread).toHaveLength(10);
    expect(rowText(screen.thread[0]!)).toBe(" line 6");
    // Lane ux (2026-12-04): the pane frame. The range stands in the prompt
    // row (the composer's place); the footer has the keys, at the right.
    expect(rowText(screen.footer[0]!)).toMatch(/^ +↑↓ scroll · esc close$/u);
    expect(rowText(screen.footer[0]!)).toHaveLength(80);
    expect(screen.composer).toHaveLength(1);
    expect(rowText(screen.composer[0]!)).toBe("   read-only · 6–15 of 30");
  });

  test("a short page is padded; a toast takes the footer", () => {
    const short = openPage("help", "Help", textLines(["one"]));
    const screen = pageScreen(frame(4), short, "", 40, "copied");
    expect(screen.thread.map((row) => rowText(row))).toEqual([" one", "", "", ""]);
    expect(rowText(screen.header[0]!)).toBe(" › Help");
    expect(rowText(screen.footer[0]!)).toMatch(/^ copied +↑↓ scroll · esc close$/u);
    expect(rowText(screen.composer[0]!)).toBe(" › type to filter");
    const output = openPage("output", "/usage", textLines(["one"]));
    expect(rowText(pageScreen(frame(4), output, "", 40, "").composer[0]!)).toBe("   read-only");
    // A toast is kept whole: the keys yield to it.
    const long = "copied 2,304 characters to the clipboard";
    expect(rowText(pageScreen(frame(4), short, "", 50, long).footer[0]!)).toBe(` ${long}`);
  });
});

// ── next-shell parity 2026-12-24, lane chrome ───────────────────────────────

describe("the help page after the parity wave (lane chrome)", () => {
  const page = (focus: Parameters<typeof helpSections>[0] = "composer"): string => text(180, focus).join("\n");

  test("every word the footer may show at its right has a row that says what to do", async () => {
    const { EXCEPTION_ORDER } = await import("../../../r4-console-core/src/render/chrome");
    const rows = helpSections("composer").find((section) => section.title === "The footer's exceptions")?.rows ?? [];
    const named = rows.map((row) => row.keys).join(" | ");
    for (const rule of EXCEPTION_ORDER) {
      const word = (rule.starts ?? rule.ends ?? "").trim();
      // 2026-12-30 (rubric-13): shell2 says `✗ agent stopped` for the
      // core's `✗ bridge down`, and never shows the latter.
      expect(named).toContain(word === "✗ bridge down" ? AGENT_STOPPED : word.replace(/:$/u, ""));
    }
    for (const row of rows) expect(row.action.length).toBeGreaterThan(8);
    // Only commands that exist: the lease row once named `/venue extend`.
    expect(page()).not.toContain("/venue extend");
    expect(page()).toContain("sandbox unavailable");
  });

  test("the keys that came back are listed, and no row promises less than the key does", () => {
    const all = page();
    for (const key of ["Ctrl+Enter", "Ctrl+B", "Ctrl+S", "Ctrl+Up"]) expect(all).toContain(key);
    expect(all).toContain("stop a running !command first");
    expect(all).toContain("else clear the draft");
  });
});
