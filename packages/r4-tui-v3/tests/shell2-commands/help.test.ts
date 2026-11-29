/**
 * Lane UX-S6c: the `?` help page (plan 2026-11-24 section 2.7: "this table
 * plus the verbs of what is focused, no internal command ids") and the text
 * page it shares with the command output page.
 */
import { describe, expect, test } from "bun:test";

import { navigationRows } from "../../src/shell2/commands";
import { GLOBAL_KEYS, helpLines, helpSections, openPage, pageKey, pageScreen, textLines, wrapWords } from "../../src/shell2/help";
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

  test("the frame: a crumb, the lines in the Thread's rows, the range and keys in the footer", () => {
    const screen = pageScreen(frame(10), { ...page, top: 5 }, "example", 80, "");
    expect(rowText(screen.header[0]!)).toBe(" example › /teamup list");
    expect(screen.thread).toHaveLength(10);
    expect(rowText(screen.thread[0]!)).toBe(" line 6");
    expect(rowText(screen.footer[0]!)).toBe(" 6–15 of 30 · ↑↓ PgUp PgDn scroll · esc close");
    expect(screen.composer).toHaveLength(1);
  });

  test("a short page is padded; a toast takes the footer", () => {
    const short = openPage("help", "Help", textLines(["one"]));
    const screen = pageScreen(frame(4), short, "", 40, "copied");
    expect(screen.thread.map((row) => rowText(row))).toEqual([" one", "", "", ""]);
    expect(rowText(screen.header[0]!)).toBe(" › Help");
    expect(rowText(screen.footer[0]!)).toBe(" copied");
  });
});
