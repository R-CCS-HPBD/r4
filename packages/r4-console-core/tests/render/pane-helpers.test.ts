/** The helpers every pane shares: the state row, the fits, the time and
 * size formatters, the header summary and the footer's help key. */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import {
  type PaneStateKind,
  EMPTY_WORD,
  HELP_KEY,
  attentionSummary,
  fitEnd,
  fitMiddle,
  fitTail,
  formatBytes,
  formatClockSeconds,
  formatDay,
  formatRelative,
  padColumns,
  parseStamp,
  renderLines,
  rowText,
  spansText,
  spansWidth,
  stateChip,
  stateLine,
  stateRowSpans,
  stateWord,
} from "../../src/render";
import { idleNew } from "./fixtures";

const row = (kind: PaneStateKind, text?: string, retry?: string, width = 80) => spansText(stateRowSpans({ kind, text, retry }, { width }));

describe("state row", () => {
  test("every kind is a glyph and a word", () => {
    expect(row("empty", "no sessions yet")).toBe(" · no sessions yet");
    expect(row("loading")).toBe(" ⠋ loading…");
    expect(row("error", "bridge timeout", "f5 retry")).toBe(" ✗ failed: bridge timeout · f5 retry");
    expect(row("stale", "bridge timeout", "f5 retry")).toBe(" ◦ stale: bridge timeout · f5 retry");
    expect(row("degraded", "skills did not answer", "f5 retry")).toBe(" ⊘ degraded: skills did not answer · f5 retry");
  });

  test("a state without a reason keeps its word; an empty pane has a default", () => {
    expect(row("error")).toBe(" ✗ failed");
    expect(row("error", "", "f5 retry")).toBe(" ✗ failed · f5 retry");
    expect(row("empty")).toBe(` · ${EMPTY_WORD}`);
    expect(row("loading", "loading the form")).toBe(" ⠋ loading the form…");
  });

  test("empty and loading never name a retry key", () => {
    expect(row("empty", "no tasks", "f5 retry")).toBe(" · no tasks");
    expect(row("loading", undefined, "f5 retry")).toBe(" ⠋ loading…");
  });

  test("the ASCII set and the static mark", () => {
    const ascii = (kind: PaneStateKind) => spansText(stateRowSpans({ kind, text: "x" }, { width: 40, ascii: true }));
    expect(ascii("error")).toBe(" x failed: x");
    expect(ascii("stale")).toBe(" o stale: x");
    expect(ascii("degraded")).toBe(" ! degraded: x");
    expect(spansText(stateRowSpans({ kind: "loading" }, { width: 40, reducedMotion: true }))).toBe(" ● loading…");
    expect(spansText(stateRowSpans({ kind: "loading" }, { width: 40, spinnerFrame: 1 }))).toBe(" ⠙ loading…");
  });

  test("the reason is cut before the retry key, then left out", () => {
    const reason = "the bridge did not answer within thirty seconds";
    expect(row("error", reason, "f5 retry", 40)).toBe(" ✗ failed: the bridge did no… · f5 retry");
    expect(row("error", reason, "f5 retry", 22)).toBe(" ✗ failed · f5 retry");
    for (const width of [0, 1, 5, 12, 22, 40, 80]) {
      expect(spansWidth(stateRowSpans({ kind: "error", text: reason, retry: "f5 retry" }, { width }))).toBeLessThanOrEqual(Math.max(0, width));
    }
    expect(stateRowSpans({ kind: "error" }, { width: 0 })).toEqual([]);
  });

  test("width is counted in columns, not characters", () => {
    const spans = stateRowSpans({ kind: "empty", text: "まだセッションがありません" }, { width: 16 });
    expect(spansWidth(spans)).toBeLessThanOrEqual(16);
    expect(spansText(spans).endsWith("…")).toBe(true);
  });

  test("untrusted text is cleaned and made one line", () => {
    expect(row("error", "boom\u001b[31m\nsecond line")).toBe(" ✗ failed: boom second line");
  });

  test("the glyph carries the state style; the indent is the caller's", () => {
    const spans = stateRowSpans({ kind: "error", text: "x" }, { width: 40, indent: 3 });
    expect(spans[0]?.text).toBe("   ");
    expect(spans[1]).toEqual({ text: "✗ ", style: "failed" });
    expect(stateLine({ kind: "empty", text: "none" }, { width: 20 }).spans.map((one) => one.style)).toEqual([undefined, "dim", "dim"]);
  });

  test("the chip of a header", () => {
    expect(spansText(stateChip("loading"))).toBe("⠋ loading");
    expect(spansText(stateChip("stale", { ascii: true }))).toBe("o stale");
    expect(stateChip("empty")).toEqual([]);
    expect((["loading", "error", "stale", "degraded", "empty"] as const).map(stateWord)).toEqual(["loading", "failed", "stale", "degraded", ""]);
  });
});

describe("fits", () => {
  test("fitEnd keeps the start", () => {
    expect(fitEnd("short", 10)).toBe("short");
    expect(fitEnd("a long description", 8)).toBe("a long…");
    expect(fitEnd("abc", 0)).toBe("");
    expect(displayWidth(fitEnd("日本語のタイトルです", 9))).toBeLessThanOrEqual(9);
    expect(fitEnd("日本語のタイトルです", 9)).toBe("日本語の…");
  });

  test("fitTail keeps the end", () => {
    expect(fitTail("short", 10)).toBe("short");
    expect(fitTail("/data/runs/fit.csv", 8)).toBe("…fit.csv");
    expect(fitTail("abc", 0)).toBe("");
    expect(displayWidth(fitTail("解析結果のファイル", 8))).toBeLessThanOrEqual(8);
  });

  test("fitMiddle keeps both ends", () => {
    expect(fitMiddle("short", 10)).toBe("short");
    expect(fitMiddle("/home/me/project/data/picks.csv", 16)).toBe("/home/m…icks.csv");
    expect(displayWidth(fitMiddle("/home/me/project/data/picks.csv", 16))).toBe(16);
    expect(fitMiddle("abcdef", 1)).toBe("…");
  });

  test("no fit splits a grapheme", () => {
    const family = "👨‍👩‍👧";
    for (const cols of [1, 2, 3, 4, 5]) {
      for (const fit of [fitEnd, fitTail, fitMiddle]) {
        const kept = fit(`${family}${family}${family}`, cols).replaceAll("…", "").replaceAll(family, "");
        expect(kept).toBe("");
      }
    }
  });

  test("padColumns pads by columns", () => {
    expect(padColumns("ab", 4)).toBe("ab  ");
    expect(padColumns("日本", 6)).toBe("日本  ");
    expect(padColumns("abcdef", 3)).toBe("abcdef");
  });
});

describe("times and sizes", () => {
  const NOW = Date.UTC(2026, 11, 4, 3, 0, 0);
  const JST = 540;

  test("parseStamp reads ISO strings and epoch numbers; a naive stamp is UTC", () => {
    expect(parseStamp("2026-12-04T03:00:00Z")).toBe(NOW);
    expect(parseStamp("2026-12-04T03:00:00")).toBe(NOW);
    expect(parseStamp("2026-12-04 03:00:00")).toBe(NOW);
    expect(parseStamp("2026-12-04T12:00:00+09:00")).toBe(NOW);
    expect(parseStamp("2026-12-04T03:00:00.123456+00:00")).toBe(NOW + 123);
    expect(parseStamp("2026-12-04")).toBe(Date.UTC(2026, 11, 4));
    expect(parseStamp(NOW)).toBe(NOW);
    expect(parseStamp(NOW / 1000)).toBe(NOW);
  });

  test("parseStamp never guesses", () => {
    for (const bad of ["", "yesterday", "12:00", "2026-13-40T99:00:00Z", null, undefined, -1, 0, Number.NaN, {}, true]) {
      expect(parseStamp(bad)).toBeUndefined();
    }
  });

  test("a relative time", () => {
    const ago = (ms: number) => formatRelative(NOW - ms, NOW, JST);
    expect([0, 59_000, 60_000, 5 * 60_000, 3 * 3_600_000, 4 * 86_400_000].map(ago)).toEqual(["just now", "just now", "1m ago", "5m ago", "3h ago", "4d ago"]);
  });

  test("a week or more ago is the local date, not the UTC one", () => {
    const at = Date.UTC(2026, 10, 23, 20, 0, 0); // Nov 24 05:00 in JST
    expect(formatRelative(at, NOW, JST)).toBe("Nov 24");
    expect(formatRelative(at, NOW, 0)).toBe("Nov 23");
    // Dec 31 16:00 UTC is already Jan 1 of this year in JST: no year is needed.
    expect(formatRelative(Date.UTC(2025, 11, 31, 16, 0, 0), NOW, JST)).toBe("Jan 1");
    expect(formatRelative(Date.UTC(2025, 11, 31, 16, 0, 0), NOW, 0)).toBe("2025-12-31");
    expect(formatRelative(Date.UTC(2025, 5, 1), NOW, 0)).toBe("2025-06-01");
    expect(formatDay(NOW, NOW, -600)).toBe("Dec 3");
  });

  test("a time ahead of the clock does not read as the past", () => {
    expect(formatRelative(NOW + 30_000, NOW)).toBe("soon");
    expect(formatRelative(NOW + 5 * 60_000, NOW)).toBe("in 5m");
    expect(formatRelative(Number.NaN, NOW)).toBe("");
  });

  test("the clock of a log line is local", () => {
    expect(formatClockSeconds(NOW + 4_000, 0)).toBe("03:00:04");
    expect(formatClockSeconds(NOW + 4_000, JST)).toBe("12:00:04");
    expect(formatClockSeconds(NOW, -210)).toBe("23:30:00");
  });

  test("sizes", () => {
    expect([0, 1, 512, 1023].map(formatBytes)).toEqual(["0 B", "1 B", "512 B", "1023 B"]);
    expect([1024, 1536, 10 * 1024, 20 * 1024 * 1024].map(formatBytes)).toEqual(["1.0 KB", "1.5 KB", "10 KB", "20 MB"]);
    expect(formatBytes(3.2 * 1024 ** 3)).toBe("3.2 GB");
    expect(formatBytes(1024 * 1024 - 1)).toBe("1.0 MB");
    expect([-4, Number.NaN, Number.POSITIVE_INFINITY].map(formatBytes)).toEqual(["0 B", "0 B", "0 B"]);
    expect(formatBytes(1024 ** 5 * 5000)).toBe("5000 PB");
  });
});

describe("chrome a pane shares", () => {
  test("the header summary", () => {
    expect(spansText(attentionSummary({ running: 2, needsYou: 1 }))).toBe("2 running · 1 needs you");
    expect(spansText(attentionSummary({ running: 0, needsYou: 3 }))).toBe("3 need you");
    expect(attentionSummary({ running: 0, needsYou: 0 })).toEqual([]);
    expect(attentionSummary({ running: 0, needsYou: 2 })[0]?.style).toBe("needsYou");
  });

  test("the footer ends in `? help` unless the client names another key", () => {
    const { view } = idleNew();
    const footer = (help?: string) => rowText(renderLines(view, 80, { height: 10, ...(help === undefined ? {} : { help }) }).at(-1)!);
    expect(footer().endsWith(HELP_KEY)).toBe(true);
    expect(footer("f1 help").endsWith("f1 help")).toBe(true);
    expect(footer("f1 help")).not.toContain("? help");
  });

  test("keys of a focus that is not the composer outlast the model", () => {
    const { view } = idleNew();
    const keys = ["1-3 or ↑↓ enter", "Pg↑↓ card", "esc reject"];
    const footer = (width: number, help?: string) => rowText(renderLines(view, width, { height: 10, keys, ...(help === undefined ? {} : { help }) }).at(-1)!);
    const model = view.session.model;
    // Room for everything: nothing is dropped either way.
    expect(footer(120, "f1 help")).toContain(model);
    expect(footer(120, "f1 help")).toContain("esc reject · f1 help");
    // Too narrow for both. The composer has the keys: they go first, the model stays.
    expect(footer(68)).toContain(model);
    expect(footer(68)).not.toContain("esc reject");
    // A card (a list, a viewer) has them: its keys stay and the model goes.
    expect(footer(68, "f1 help")).toMatch(/^ chat · ctx 0% +1-3 or ↑↓ enter · Pg↑↓ card · esc reject · f1 help$/u);
    expect(footer(68, "f1 help")).not.toContain(model);
    expect(footer(68, "f1 help")).toHaveLength(68);
  });
});
