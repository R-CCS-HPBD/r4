/**
 * Lane UX-S6c: what a command printed and where it shows. One short line
 * is a toast, more is the output page; nothing is a Thread row.
 */
import { describe, expect, test } from "bun:test";

import { OutputCollector, type Shown, TOAST_MAX, cardLines, errorCardLines, showText } from "../../src/shell2/commands";
import { outputLines, textLines } from "../../src/shell2/help";
import { rowText } from "../../src/shell2/sessions/render-kit";

function collector(): { out: OutputCollector; shown: Shown[] } {
  const shown: Shown[] = [];
  return { out: new OutputCollector((one) => shown.push(one)), shown };
}

describe("showText", () => {
  test("one short line is a toast; blank lines are dropped", () => {
    expect(showText("/x", ["  done  ", ""])).toEqual({ kind: "toast", text: "done" });
  });

  test("two lines, or one long line, is a page", () => {
    expect(showText("/x", ["a\nb"])).toEqual({ kind: "page", title: "/x", lines: ["a", "b"] });
    const long = "x".repeat(TOAST_MAX + 1);
    expect(showText("/x", [long]).kind).toBe("page");
  });

  test("nothing printed shows nothing", () => {
    expect(showText("/x", [" ", ""])).toEqual({ kind: "none" });
  });
});

describe("OutputCollector", () => {
  test("lines of one command are held until it answers", () => {
    const { out, shown } = collector();
    out.begin("/teamup list");
    out.add("team a");
    out.add("team b");
    expect(shown).toEqual([]);
    expect(out.held()).toEqual(["team a", "team b"]);
    out.end();
    expect(shown).toEqual([{ kind: "page", title: "/teamup list", lines: ["team a", "team b"] }]);
    expect(out.holding()).toBe(false);
  });

  test("a command that runs another joins it: one page", () => {
    const { out, shown } = collector();
    out.begin("/outer");
    out.add("one");
    out.begin("/inner");
    out.add("two");
    out.end();
    expect(shown).toEqual([]);
    out.end();
    expect(shown).toEqual([{ kind: "page", title: "/outer", lines: ["one", "two"] }]);
  });

  test("a line while no command runs is shown at once; an extra end is ignored", () => {
    const { out, shown } = collector();
    out.add("job 7 done");
    out.end();
    expect(shown).toEqual([{ kind: "toast", text: "job 7 done" }]);
  });
});

describe("shell2 parity (lane L2, 2026-12-04)", () => {
  test("CN2: the output page's title never shows a /login token", () => {
    const { out, shown } = collector();
    out.begin("/login aaaa.bbbbSECRET.cccc");
    out.add("signed in as x");
    out.add("project: demo");
    out.end();
    const page = shown[0] as Extract<Shown, { kind: "page" }>;
    expect(page.kind).toBe("page");
    expect(page.title).not.toContain("SECRET");
    expect(page.title.startsWith("/login ")).toBe(true);
  });

  test("S15: output lines wrap to the width at words, under their indent; a line that fits keeps its spacing", () => {
    const long = `  ${"word ".repeat(30).trim()}`;
    const lines = textLines([long, "a  b"], 40).map((line) => rowText(line));
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(39);
    expect(lines[0]?.startsWith("   word")).toBe(true);
    expect(lines[1]?.startsWith("   word")).toBe(true);
    expect(lines.at(-1)).toBe(" a  b");
    // The last word of a long theme list is whole, not cut with `…`.
    const themes = textLines(["themes: dark light high-contrast solarized-dark catppuccin-mocha"], 40).map((line) => rowText(line));
    expect(themes.join(" ")).toContain("catppuccin-mocha");
    // No width: as before (one row per line).
    expect(textLines([long]).map((line) => rowText(line))).toEqual([` ${long}`]);
  });
});

describe("cards", () => {
  test("a known card uses the classic formatters, without its frame", () => {
    const lines = cardLines("wf-list", { workflows: [{ workflow_name: "fit", description: "fit the residuals" }], count: 1 });
    expect(lines[0]).toBe("UMRS workflows");
    expect(lines.join("\n")).toContain("fit");
    expect(lines.at(-1)).toBe("1 workflow(s) total");
  });

  test("an unknown card shows its plain fields, never a JSON dump", () => {
    const lines = cardLines("new-kind", { status: "ok", count: 2, nested: { a: 1 } });
    expect(lines).toEqual(["new-kind", "status: ok", "count: 2"]);
    expect(lines.join("\n")).not.toContain("{");
  });

  test("an error card is a ✗ line and its detail", () => {
    expect(errorCardLines({ what: "queue append failed", detail: "timeout" })).toEqual(["✗ queue append failed", "timeout"]);
    expect(errorCardLines({})).toEqual(["✗ error"]);
  });
});

describe("outputLines (QA 2026-12-14: /tour map output should be composed/styled)", () => {
  const TOUR = ["— core flows —", "  1. chat with registered endpoints — type a message", "— project lifecycle —", "  /project — Project lifecycle", "    · list — List the projects you can open", "  quit: /quit"];

  test("a title is bold with a blank line above; a command row has its name in the key column", () => {
    const lines = outputLines(TOUR, 80);
    expect(lines.map((line) => rowText(line))).toEqual([
      " core flows",
      "   1. chat with registered endpoints — type a message",
      "",
      " project lifecycle",
      `  ${"/project".padEnd(24)} Project lifecycle`,
      `  ${"  · list".padEnd(24)} List the projects you can open`,
      "   quit: /quit",
    ]);
    expect(lines[0]?.spans[0]?.style).toBe("bold");
    expect(lines[4]?.spans[1]).toEqual({ text: "/project".padEnd(24), style: "code" });
  });

  test("a long command text wraps under its own column, never under the name", () => {
    const lines = outputLines([`  /workflow — ${"word ".repeat(30).trim()}`], 60).map((line) => rowText(line));
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(1)) expect(line.startsWith(" ".repeat(27))).toBe(true);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(60);
  });

  test("plain output is what textLines gives, and control characters never pass", () => {
    const plain = ["themes: dark light", "a  b"];
    expect(outputLines(plain, 40)).toEqual(textLines(plain, 40));
    expect(rowText(outputLines(["  /x\x1b[2J — y"], 40)[0] ?? { spans: [] })).not.toContain("\x1b");
  });
});
