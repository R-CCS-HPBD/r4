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

describe("help sections", () => {
  test("what has the focus comes first, then the global table", () => {
    expect(helpSections("ask")[0]?.title).toContain("Ask card");
    expect(helpSections("ask")[0]?.rows.find((row) => row.keys === "PgUp, PgDn")?.action).toContain("preview and reason");
    expect(helpSections("tasks")[0]?.title).toBe("Tasks");
    expect(helpSections("composer")[1]).toBe(GLOBAL_KEYS);
  });

  test("evidence paging is scoped to choose; note and confirm keep Thread paging", () => {
    const global = GLOBAL_KEYS.rows.find((row) => row.keys === "PgUp, PgDn")?.action ?? "";
    const ask = helpSections("ask")[0]?.rows.find((row) => row.keys === "PgUp, PgDn")?.action ?? "";
    for (const action of [global, ask]) {
      expect(action).toContain("choose");
      expect(action).toContain("note/confirm");
      expect(action).toContain("Thread");
    }
  });

  test("Thread-object help mirrors the wired keys and the supported-action menu", () => {
    const objects = helpSections("objects")[0];
    expect(objects?.title).toBe("Thread objects");
    for (const binding of OBJECT_KEY_BINDINGS) {
      expect(objects?.rows.some((row) => row.keys === binding.keys && row.action === binding.action)).toBe(true);
    }
    expect(objects?.rows.some((row) => row.keys === "1…9" && row.action.includes("supported action"))).toBe(true);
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
    expect(all).not.toMatch(/\bF[2-7]\b/u);
  });

  test("the commands section names where each verb goes", () => {
    const all = text(120).join("\n");
    expect(all).toContain("COMMANDS THAT TAKE YOU SOMEWHERE");
    expect(all).toContain("/tasks /work /workflows");
    expect(all).toContain("Tasks (^T)");
  });

  test("the accessibility section names the existing invocations", () => {
    const accessibility = helpSections("composer").find((section) => section.title === "Accessibility");
    expect(accessibility?.rows.map((row) => row.keys)).toEqual([
      "r4 console --plain",
      "NO_COLOR=1 r4 console --shell next",
      "r4 console --shell next --reduced-motion",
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
      sections: [...helpSections("composer"), FOCUS_KEYS, WHERE_MOVED, GETTING_STARTED],
      commands,
      catalog: catalogSection(catalog),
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
    // The catalog is last: after the commands that take you somewhere.
    expect(all.indexOf("ALL COMMANDS")).toBeGreaterThan(all.indexOf("COMMANDS THAT TAKE YOU SOMEWHERE"));
  });

  test("before the catalog has loaded the section says so", () => {
    expect(page([]).join("\n")).toContain("loading the command catalog");
  });

  test("where things moved, getting started, and lane L4's key words", () => {
    const all = page(CATALOG).join("\n");
    expect(all).toContain("WHERE THINGS MOVED");
    for (const key of ["F2", "F9", "F12", "Alt+W", "Ctrl+Q", "/log", "Tab, Esc"]) expect(all).toContain(key);
    expect(all).toContain("Getting started: a guided tour");
    expect(all).toContain("/tour, /tour map");
    for (const words of ["tab chat", "tab tasks", "tab pane", "copy selection", "mouse on/off", "Thread top/tail", "wheel scroll", "click focus"]) {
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
    expect(rows.find((row) => row.keys.startsWith("/infra"))?.action).toBe("→ Compute (/infra)");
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
    expect(rowText(screen.composer[0]!)).toBe("   read-only");
    // A toast is kept whole: the keys yield to it.
    const long = "copied 2,304 characters to the clipboard";
    expect(rowText(pageScreen(frame(4), short, "", 50, long).footer[0]!)).toBe(` ${long}`);
  });
});
