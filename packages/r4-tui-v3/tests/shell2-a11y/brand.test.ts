/**
 * The R4 logo of shell2's idle welcome under the accessibility settings
 * (shell2 parity, maintainer 2026-12-04): NO_COLOR keeps the bold and
 * drops the colour, the ASCII set draws the ASCII twin, every logo glyph is
 * one cell in a terminal emulator, and plain mode prints one start line,
 * never the art. Also the screen's brand fields: version, offline row and
 * the `/statusline` footer segment.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { Terminal } from "@xterm/headless";
import { R4_LOGO, R4_LOGO_ASCII, renderLines, rowText } from "../../../r4-console-core/src/render/index";
import { idleNew } from "../../../r4-console-core/tests/render/fixtures";
import { SHELL_VERSION } from "../../src/shell2/brand";
import { plainStartLine } from "../../src/shell2/plain/printer";
import { runPlain } from "../../src/shell2/plain/run";
import { DEFAULT_A11Y, setActiveA11y } from "../../src/shell2/settings";
import { blockLogoFits, logoGlyphs, wideGlyphs } from "../../src/shell2/settings/glyph-width";
import { initialNav } from "../../src/shell2/state/nav";
import { type ScreenInput, composeScreen, resetStatusline, statuslineSegment, threadUi } from "../../src/shell2/state/screen";
import { rowStyledText } from "../../src/shell2/thread/styles";
import { FakeBridge, initResult, settle } from "../shell2/helpers";
import pkg from "../../package.json" with { type: "json" };

afterEach(() => setActiveA11y());

function idleInput(over: Partial<ScreenInput> = {}): ScreenInput {
  const fixture = idleNew();
  return {
    view: fixture.view,
    width: 80,
    height: 24,
    now: fixture.ui.now ?? 0,
    spinnerFrame: 0,
    nav: initialNav(),
    queued: [],
    exceptions: [],
    statusline: "",
    ...over,
  };
}

function screenText(input: ScreenInput): string {
  return renderLines(input.view, input.width, threadUi(input)).map(rowText).join("\n");
}

describe("the brand on shell2's idle screen", () => {
  test("SHELL_VERSION is the package's version", () => {
    expect(SHELL_VERSION).toBe(pkg.version);
  });

  test("the thread UI carries the brand: the block logo and the tagline with the version", () => {
    const input = idleInput();
    expect(threadUi(input).brand).toEqual({ version: SHELL_VERSION });
    const text = screenText(input);
    expect(text).toContain(R4_LOGO[0] as string);
    expect(text).toContain(`Research Companion Console · v${SHELL_VERSION}`);
  });

  test("ASCII (NO_COLOR implies it): the ASCII twin, no block glyph", () => {
    setActiveA11y({ ...DEFAULT_A11Y, color: false, ascii: true });
    const text = screenText(idleInput());
    expect(text).toContain(R4_LOGO_ASCII[1]?.trimEnd() as string);
    expect(text).not.toContain("█");
  });

  test("the offline exception: the welcome says chat is off", () => {
    const text = screenText(idleInput({ exceptions: ["offline: no bridge"] }));
    expect(text).toContain("demo: no backend — /tour and /help work, chat is off");
    expect(screenText(idleInput())).not.toContain("chat is off");
  });

  test("with the dock the app always passes (an empty one): the logo is still drawn", () => {
    // The app gives `dock` on every frame; that path draws the whole Thread,
    // which once dropped the height and with it the logo's budget.
    const dock = { mode: "none" as const, stage: "choose" as const, selected: 0, note: "", more: 0 };
    const screen = composeScreen(idleInput({ dock }));
    expect(screen.thread.map(rowText).join("\n")).toContain(R4_LOGO[0] as string);
  });

  test("the logo is in the Thread region, the header stays one row", () => {
    const screen = composeScreen(idleInput());
    expect(screen.header).toHaveLength(1);
    expect(screen.header.map(rowText).join("")).not.toContain("█");
    expect(screen.thread.map(rowText).join("\n")).toContain(R4_LOGO[0] as string);
  });
});

describe("the logo under NO_COLOR", () => {
  const logoRow = { spans: [{ text: R4_LOGO[0] as string, style: "brand" as const }] };

  test("default: the logo has a colour and is bold", () => {
    const [chunk] = rowStyledText(logoRow).chunks;
    expect(chunk?.fg).toBeDefined();
    expect(chunk?.attributes ?? 0).not.toBe(0);
  });

  test("no colour: no fg, the bold stays", () => {
    setActiveA11y({ ...DEFAULT_A11Y, color: false, ascii: true });
    const [chunk] = rowStyledText(logoRow).chunks;
    expect(chunk?.fg).toBeUndefined();
    expect(chunk?.attributes ?? 0).not.toBe(0);
  });
});

describe("the logo glyphs", () => {
  test("cover every character of the block art", () => {
    expect(logoGlyphs().sort()).toEqual(["█", "╗", "╔", "═", "╝", "╚", "║"].sort());
  });

  test("each is one cell in a terminal emulator", async () => {
    const term = new Terminal({ cols: 20, rows: 2, allowProposedApi: true });
    const widths = new Map<string, number>();
    for (const glyph of logoGlyphs()) {
      await new Promise<void>((done) => term.write(`\x1b[H\x1b[2J${glyph}`, done));
      widths.set(glyph, term.buffer.active.cursorX);
    }
    term.dispose();
    expect(wideGlyphs(logoGlyphs(), (g) => widths.get(g) ?? -1)).toEqual([]);
    expect(blockLogoFits((g) => widths.get(g) ?? -1)).toBe(true);
  });

  test("a terminal that draws █ two cells wide does not fit the block logo", () => {
    expect(blockLogoFits((g) => (g === "█" ? 2 : 1))).toBe(false);
  });
});

describe("plain mode", () => {
  test("one start line: R4 · Research Companion Console v<version>", () => {
    expect(plainStartLine("0.3.0")).toBe("R4 · Research Companion Console v0.3.0");
  });

  test("runPlain prints the start line first and never the art", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const input = new PassThrough();
    const out: string[] = [];
    const done = runPlain({ forceOffline: false, a11y: DEFAULT_A11Y, bridge, input, write: (text) => out.push(text), columns: () => 80 });
    await settle();
    input.end("");
    expect(await done).toBe(0);
    const text = out.join("");
    expect(text.split("\n")[0]).toBe(`R4 · Research Companion Console v${SHELL_VERSION}`);
    expect(text).not.toContain("█");
    expect(text).not.toContain("|_|");
  });
});

describe("the /statusline footer segment", () => {
  afterEach(() => resetStatusline());

  test("given: after the model in the footer", () => {
    const footer = composeScreen(idleInput({ statusline: "hi" })).footer.map(rowText).join("");
    expect(footer).toMatch(/ctx 0% · hi\s/u);
  });

  test("none configured: no segment, and the cache reads empty", () => {
    const footer = composeScreen(idleInput()).footer.map(rowText).join("");
    expect(footer).not.toContain(" · hi");
    expect(statuslineSegment(idleNew().view)).toBe("");
  });
});
