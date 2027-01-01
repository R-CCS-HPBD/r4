/** The one frame of a full-width pane (`src/shell2/pane.ts`, lane ux 2026-12-04). */

import { setActiveAccount } from "../../src/shell2/state/account";
import { describe, expect, it } from "bun:test";
import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { type Row, rowText, span } from "../../../r4-console-core/src/render/index";
import { KEY } from "../../src/shell2/keys-vocab";
import {
  type Pane,
  type PaneChrome,
  READ_ONLY,
  bareChrome,
  crumbPath,
  hintPrompt,
  paneBody,
  paneFooterRow,
  paneHeaderRow,
  paneRoom,
  paneScreen,
  positionText,
} from "../../src/shell2/pane";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { PANE_PROMPT, type Screen, composeScreen, screenRows } from "../../src/shell2/state/screen";
import { FakeBridge, T0, initResult } from "./helpers";

const CHROME: PaneChrome = {
  project: "physics",
  model: "glm-5.3",
  mode: "chat",
  ctxPct: 9,
  attention: { running: 2, needsYou: 1 },
  exceptions: [],
  toast: "",
};

const line = (text: string): Row => ({ region: "thread", spans: [span(text)] });

function pane(over: Partial<Pane> = {}): Pane {
  return { crumbs: ["Settings", "Models"], body: [line(" MODELS (1)"), line(" ▌ glm-5.3")], keys: [KEY.choose, KEY.reload, KEY.back], help: KEY.helpF1, ...over };
}

async function base(width = 80, height = 24): Promise<Screen> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T0 });
  await runtime.start();
  return composeScreen({ view: runtime.view(), width, height, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
}

describe("the signed-in account in the headers (QA 2026-12-14)", () => {
  it("a pane's header says account@project while an account is known", () => {
    setActiveAccount("someone");
    try {
      expect(rowText(paneHeaderRow(pane(), bareChrome("physics"), 80))).toMatch(/^ someone@physics › Settings › Models/u);
      expect(rowText(paneHeaderRow(pane(), bareChrome(""), 80))).toMatch(/^ someone › Settings › Models/u);
    } finally {
      setActiveAccount();
    }
    expect(rowText(paneHeaderRow(pane(), bareChrome("physics"), 80))).toMatch(/^ physics › Settings › Models/u);
  });
});

describe("paneHeaderRow", () => {
  it("the project and the crumbs; at the right the state and the summary", () => {
    expect(rowText(paneHeaderRow(pane({ state: "loading" }), CHROME, 80))).toMatch(/^ physics › Settings › Models +⠋ loading · 2 running · 1 needs you$/u);
    expect(rowText(paneHeaderRow(pane(), CHROME, 80))).toMatch(/^ physics › Settings › Models +2 running · 1 needs you$/u);
    expect(rowText(paneHeaderRow(pane({ state: "error" }), bareChrome("physics"), 80))).toMatch(/^ physics › Settings › Models +✗ failed$/u);
    expect(displayWidth(rowText(paneHeaderRow(pane({ state: "stale" }), CHROME, 80)))).toBe(80);
  });

  it("an empty read and a pane without a project say nothing extra", () => {
    expect(rowText(paneHeaderRow(pane({ state: "empty" }), bareChrome("physics"), 40)).trimEnd()).toBe(" physics › Settings › Models");
    expect(rowText(paneHeaderRow(pane({ crumbs: ["Help"] }), bareChrome(""), 40)).trimEnd()).toBe(" › Help");
  });

  it("the state glyph follows the glyph options; wire text is cleaned", () => {
    expect(rowText(paneHeaderRow(pane({ state: "error" }), { ...bareChrome("p"), glyphs: { ascii: true } }, 60))).toMatch(/x failed$/u);
    expect(rowText(paneHeaderRow(pane({ crumbs: ["a\x1b[31mb"] }), bareChrome("p\x07"), 60))).not.toMatch(/[\x07\x1b]/u);
  });

  it("the right side is never cut before the left", () => {
    const narrow = rowText(paneHeaderRow(pane({ state: "loading" }), CHROME, 44));
    expect(displayWidth(narrow)).toBeLessThanOrEqual(44);
    expect(narrow.endsWith("⠋ loading · 2 running · 1 needs you")).toBe(true);
  });
});

describe("paneFooterRow", () => {
  const footer = (width: number, chrome: Partial<PaneChrome> = {}, over: Partial<Pane> = {}): string => rowText(paneFooterRow(pane(over), { ...CHROME, ...chrome }, width));

  it("the session at the left; exceptions, the keys and the help key at the right", () => {
    expect(footer(80)).toMatch(/^ glm-5\.3 · chat · ctx 9% +enter choose · f5 reload · esc back · f1 help$/u);
    expect(footer(100, { exceptions: ["umrs down"] })).toMatch(/^ glm-5\.3 · chat · ctx 9% +umrs down · enter choose · f5 reload · esc back · f1 help$/u);
    expect(displayWidth(footer(80))).toBe(80);
  });

  it("at most three keys, then the help key; no help key where none works", () => {
    const many = footer(120, {}, { keys: [KEY.open, KEY.actions, KEY.reload, KEY.close] });
    expect(many.endsWith("enter open · . actions · esc close · f1 help")).toBe(true);
    expect(footer(80, {}, { help: "" }).endsWith("f5 reload · esc back")).toBe(true);
  });

  it("the model, then ctx, then the keys yield; the mode chip never does", () => {
    expect(footer(62)).toMatch(/^ chat · ctx 9% +enter choose · f5 reload · esc back · f1 help$/u);
    expect(footer(52)).toMatch(/^ chat +enter choose · f5 reload · esc back · f1 help$/u);
    // The keys go one by one from the front: Esc, the way out, is the last.
    expect(footer(46)).toMatch(/^ chat · ctx 9% +f5 reload · esc back · f1 help$/u);
    expect(footer(30)).toMatch(/^ chat +esc back · f1 help$/u);
    expect(footer(20)).toMatch(/^ chat +f1 help$/u);
    expect(footer(8)).toBe(" chat");
    for (const width of [8, 20, 30, 46, 52, 62, 80]) {
      expect(displayWidth(footer(width))).toBeLessThanOrEqual(width);
      expect(footer(width)).toMatch(/^ (?:.* · )?chat(?: |$)/u);
    }
  });

  it("an exception never yields to a key or to the model", () => {
    const offline = { exceptions: ["offline: no bridge"] };
    expect(footer(62, offline)).toMatch(/^ chat +offline: no bridge · f5 reload · esc back · f1 help$/u);
    expect(footer(40, offline)).toMatch(/^ chat +offline: no bridge · f1 help$/u);
    expect(footer(24, offline)).toBe(" chat offline: no bridge");
    // Not even the two fit: the mode stays whole, the exception is cut.
    expect(footer(12, offline)).toBe(" chat offli…");
  });

  it("a toast is kept whole before the mode: the keys stay when both fit, else they yield", () => {
    expect(footer(80, { toast: "copied" })).toMatch(/^ copied · chat · ctx 9% +enter choose · f5 reload · esc back · f1 help$/u);
    expect(footer(60, { toast: "copied" })).toMatch(/^ copied · chat +enter choose · f5 reload · esc back · f1 help$/u);
    const long = "project bridge accepted mouse, but session reload failed";
    expect(footer(80, { toast: long })).toMatch(new RegExp(`^ ${long} · chat +f1 help$`, "u"));
    expect(footer(66, { toast: long }).trimEnd()).toBe(` ${long} · chat`);
    expect(footer(80, { toast: long, exceptions: ["umrs down"] })).toMatch(new RegExp(`^ ${long} · chat +umrs down$`, "u"));
    // Too narrow for the whole toast: only the toast is cut, its mode tail stays.
    expect(footer(60, { toast: long })).toBe(" project bridge accepted mouse, but session reload… · chat");
    expect(footer(40, { toast: long, exceptions: ["umrs down"] })).toBe(" project bridge accept… · chat umrs down");
    for (const width of [12, 30, 40, 60]) expect(displayWidth(footer(width, { toast: long }))).toBeLessThanOrEqual(width);
  });

  it("review: the Tasks keys under 120 columns keep the mode and the exception", () => {
    const list = { keys: [KEY.open, KEY.actions, KEY.close] };
    const auto = { mode: "autopilot" };
    expect(footer(80, { ...auto, toast: "copied the task id" }, list)).toMatch(/^ copied the task id · autopilot +enter open · \. actions · esc close · f1 help$/u);
    expect(footer(60, { ...auto, exceptions: ["offline: no bridge"] }, list)).toMatch(/^ autopilot · ctx 9% +offline: no bridge · esc close · f1 help$/u);
    expect(footer(50, auto, list)).toMatch(/^ autopilot +\. actions · esc close · f1 help$/u);
  });

  it("a caller without the session has the keys alone, and a toast alone", () => {
    expect(rowText(paneFooterRow(pane(), bareChrome("p"), 60))).toMatch(/^ +enter choose · f5 reload · esc back · f1 help$/u);
    expect(rowText(paneFooterRow(pane(), { ...bareChrome("p"), toast: "copied" }, 60))).toMatch(/^ copied +enter choose · f5 reload · esc back · f1 help$/u);
    expect(rowText(paneFooterRow(pane(), { ...bareChrome("p"), toast: "copied the whole of it" }, 12))).toBe(" copied th…");
  });
});

describe("the body and the prompt row", () => {
  it("paneBody is exactly the room: padded below, cut at the end", () => {
    expect(paneBody([line("a")], 3).map(rowText)).toEqual(["a", "", ""]);
    expect(paneBody([line("a"), line("b"), line("c")], 2).map(rowText)).toEqual(["a", "b"]);
    expect(paneBody([line("a")], 0)).toEqual([]);
    expect(paneBody([line("a")], -2)).toEqual([]);
  });

  it("a pane that takes no text says so, and where its window is", () => {
    expect(positionText(0, 20, 20)).toBe("");
    expect(positionText(5, 10, 30)).toBe("6–15 of 30");
    expect(positionText(25, 10, 30)).toBe("26–30 of 30");
    expect(hintPrompt(READ_ONLY, "").map((one) => one.text).join("")).toBe("   read-only");
    expect(hintPrompt(READ_ONLY, "6–15 of 30").map((one) => one.text).join("")).toBe("   read-only · 6–15 of 30");
  });
});

describe("paneScreen", () => {
  it("the same rows as the frame under it: header, body, one prompt row, footer", async () => {
    for (const [width, height] of [[80, 24], [120, 40], [180, 50]] as const) {
      const under = await base(width, height);
      const screen = paneScreen(under, pane({ prompt: hintPrompt(READ_ONLY) }), CHROME, width);
      const rows = screenRows(screen).map(rowText);
      expect(rows).toHaveLength(height);
      expect(screen.header).toHaveLength(1);
      expect(screen.footer).toHaveLength(1);
      expect(screen.composer).toHaveLength(1);
      expect(screen.live).toEqual([]);
      expect(screen.thread).toHaveLength(paneRoom(under));
      expect(rows[0]).toMatch(/^ physics › Settings › Models/u);
      expect(rows[1]).toBe(" MODELS (1)");
      expect(rows[height - 2]).toBe("   read-only");
      expect(rows[height - 1]?.endsWith("f1 help")).toBe(true);
      for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(width);
    }
  });

  it("its own prompt row stands in the composer's place and tells the layout", async () => {
    const under = await base();
    const own = paneScreen(under, pane({ prompt: [span(" › "), span("glm")] }), CHROME, 80);
    expect(own[PANE_PROMPT]).toBe(true);
    expect(own.composer.map(rowText)).toEqual([" › glm"]);
    const without = paneScreen(under, pane(), CHROME, 80);
    expect(without[PANE_PROMPT]).toBeUndefined();
    expect(without.composer).toEqual(under.composer);
  });

  it("an open menu takes its rows from the body, not from the chrome", async () => {
    const under = await base();
    const menu: Row[] = [{ region: "dock", spans: [span(" 1 stop")] }, { region: "dock", spans: [span(" 2 logs")] }];
    const screen = paneScreen(under, pane({ dock: menu, prompt: hintPrompt(READ_ONLY) }), CHROME, 80);
    expect(screen.dock).toHaveLength(2);
    expect(screen.thread).toHaveLength(paneRoom(under) - 2);
    expect(screenRows(screen)).toHaveLength(24);
  });
});

// UX review 2026-12-30, finding tui-next rubric-06.
describe("a path of crumbs too long for the header", () => {
  it("loses its first parts, never the name of the page on screen", () => {
    const parts = ["fixture-alpha", "› Library", "› Workflows", "› Workflow fit-residuals"];
    expect(crumbPath(parts, 80)).toBe("fixture-alpha › Library › Workflows › Workflow fit-residuals");
    expect(crumbPath(parts, 44)).toBe("… › Workflows › Workflow fit-residuals");
    expect(crumbPath(parts, 30)).toBe("… › Workflow fit-residuals");
    // Nothing shorter exists: the last part is what the row cuts.
    expect(crumbPath(parts, 10)).toBe("… › Workflow fit-residuals");
    expect(crumbPath([], 10)).toBe("");
  });

  it("the header of a page beside the chat names the page, not only the project", () => {
    const row = rowText(paneHeaderRow({ crumbs: ["Library", "Workflows", "Workflow fit-residuals"] }, bareChrome("fixture-alpha"), 44));
    expect(row.trimEnd()).toBe(" … › Workflows › Workflow fit-residuals");
  });
});

describe("a key of the page beside the keys of the focus (`^W wide`, rubric-06)", () => {
  const chrome = { ...bareChrome("p"), model: "fixture-model", mode: "chat" };
  const pane = { keys: ["enter choose", ". actions", "esc close"], help: "f1 help", also: "^W wide" };

  it("stands after the three keys and before the help key when the row has room", () => {
    expect(rowText(paneFooterRow(pane, chrome, 120))).toMatch(/enter choose · \. actions · esc close · \^W wide · f1 help$/u);
  });

  it("is the first to go on a short row: no key of the focus yields to it", () => {
    expect(rowText(paneFooterRow(pane, chrome, 58))).toMatch(/ enter choose · \. actions · esc close · f1 help$/u);
  });
});
