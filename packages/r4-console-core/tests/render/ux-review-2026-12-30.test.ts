/** The shared-code findings of the UX review of 2026-12-30: what the web
 * app and the terminal both draw from this package. */

import { describe, expect, test } from "bun:test";

import {
  type Row,
  type ThreadUi,
  ASCII_MARKS,
  ASCII_TURN_END,
  TERMINAL_WELCOME_KEYS,
  arrowKeys,
  asciiRow,
  asciiText,
  blockLines,
  defaultKeys,
  linesText,
  makeCtx,
  queuedRows,
  renderLines,
  rowText,
  turnRows,
  welcomeLines,
} from "../../src/render";
import { type Ask, type Block, type SessionView, type Turn, blockById, tableGet } from "../../src/view";
import { Log, approval, rejected } from "./fixtures";

function turnText(view: SessionView, ui: ThreadUi = {}, width = 80): string[] {
  return turnRows(tableGet(view.turns, "t1") as Turn, makeCtx(view, width, ui)).map(rowText);
}

function rowsOf(view: SessionView, id: string, ui: ThreadUi = {}): string[] {
  return linesText(blockLines(blockById(view, id) as Block, makeCtx(view, 80, ui)));
}

const footerOf = (view: SessionView, ui: ThreadUi = {}): string => turnText(view, ui).at(-1) as string;

describe("the turn footer counts what did not succeed under its own name (web-next-rubric-13)", () => {
  test("the user's own No is `refused`, not a failed tool", () => {
    expect(footerOf(rejected().view)).toBe("   └ ■ stopped · 15s · 2 tools, ⊘ 1 refused");
  });

  test("failed, blocked and refused are three counts, each with the mark of its row", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .tool([0, 100], "t1/ok", "read_file", "a.csv", "1 line")
      .tool([100, 200], "t1/bad", "python_exec", "import fit", undefined, "failed")
      .tool([200, 300], "t1/pol", "web_fetch", "https://example.org/ak135.json", undefined, "blocked")
      .add(300, "t1/no", "tool", { tool: { name: "shell_exec", primaryArg: "rm -r out" }, state: "waiting", ref: { askId: "a1" } })
      .op(300, "ask.open", { ask: { id: "a1", kind: "approval", prompt: "Run?", options: [{ id: "once", label: "Yes, once" }, { id: "reject", label: "No" }], allowNote: false, blockId: "t1/no" } })
      .op(400, "ask.resolve", { askId: "a1", answer: "reject" })
      .close(400, "t1/no", "blocked")
      .endTurn(1000, "t1", "done")
      .view();
    expect(footerOf(view)).toBe("   └ ✓ 1.0s · 4 tools, ✗ 1 failed, ⊘ 1 blocked, ⊘ 1 refused");
    const drawn = (ui: ThreadUi) => turnRows(tableGet(view.turns, "t1") as Turn, makeCtx(view, 80, ui)).at(-1) as Row;
    expect(rowText(asciiRow(drawn({ ascii: true })))).toBe("   L + 1.0s - 4 tools, x 1 failed, ! 1 blocked, ! 1 refused");
    const row = drawn({});
    expect(row.spans.filter((one) => one.style === "failed" || one.style === "blocked").map((one) => one.text)).toEqual(["✗ 1 failed", "⊘ 1 blocked", "⊘ 1 refused"]);
  });

  test("a turn whose tools all ran has the plain count", () => {
    const view = new Log().turn(0, "t1", "go").tool([0, 100], "t1/ok", "read_file", "a.csv", "1 line").endTurn(1000, "t1", "done").view();
    expect(footerOf(view)).toBe("   └ ✓ 1.0s · 1 tool");
  });
});

describe("what is written for the model is not in the open block (web-next-rubric-26)", () => {
  const CONTRACT = "[tool_contract:execution_error for 'python_exec' case] Tool execution failed. Do not loop on the exact same call.";
  const failed = () =>
    new Log()
      .turn(0, "t1", "go")
      .add(0, "t1/py", "tool", { tool: { name: "python_exec", primaryArg: "import fit" } })
      .close(120_000, "t1/py", "failed", { summary: "timeout after 120s", body: `timeout after 120s\n${CONTRACT}` })
      .done([0, 0], "t1/c", "context", { summary: "3 passages · skills code, residual-report · 31/125 tools", body: "125 tool schemas in request (~18.9k tokens), 31 callable (family)\nmodel: fixture-model" })
      .done([0, 0], "t1/only", "context", { summary: "31/125 tools", body: "125 tool schemas in request (~18.9k tokens), 31 callable (family)" })
      .view();

  test("an open failed tool shows the error, not the instruction to the model", () => {
    const open = rowsOf(failed(), "t1/py", { detail: true });
    expect(open).toEqual(["✗ python_exec import fit — timeout after 120s", "  │ timeout after 120s"]);
    const whole = rowsOf(failed(), "t1/py", { expand: { "t1/py": 2 } }).join("\n");
    expect(whole).toContain("[tool_contract:execution_error");
  });

  test("the context row and its detail do not count tool schemas", () => {
    expect(rowsOf(failed(), "t1/c")).toEqual(["· context: 3 passages · skills code, residual-report"]);
    expect(rowsOf(failed(), "t1/c", { detail: true })).toEqual(["· context: 3 passages · skills code, residual-report", "  │ model: fixture-model"]);
    expect(rowsOf(failed(), "t1/c", { expand: { "t1/c": 2 } }).join("\n")).toContain("125 tool schemas in request");
  });

  test("a context that holds only the count has no row", () => {
    expect(rowsOf(failed(), "t1/only")).toEqual([]);
    expect(rowsOf(failed(), "t1/only", { detail: true })).toEqual([]);
  });
});

describe("one meaning per sign in the ASCII set (tui-next-rubric-19)", () => {
  test("the ellipsis and the interruption mark are two signs; the turn's end is no quote", () => {
    expect(ASCII_MARKS["…"]).not.toBe(ASCII_MARKS["┄"]);
    expect(asciiText("slow-part-4  ┄ interrupted")).toBe("slow-part-4  / interrupted");
    expect(asciiText("Message R4…")).toBe("Message R4~");
    expect(["`", "'", '"']).not.toContain(ASCII_TURN_END);
    expect(asciiText("└ ✓ 0.1s")).toBe("L + 0.1s");
  });

  test("no two marks of one row family share a sign with Ctrl's `^` when they name a key", () => {
    expect(arrowKeys("↑", true)).toBe("up");
    expect(arrowKeys("↑↓", true)).toBe("up/down");
    expect(arrowKeys("↑↓", false)).toBe("↑↓");
    expect(arrowKeys("↑↓", undefined)).toBe("↑↓");
  });

  test("the queued hint and the card's keys spell the arrow keys", () => {
    const view = new Log().turn(0, "t1", "go").view();
    const queued = (ui: ThreadUi) => renderLines(view, 80, { queued: ["next message"], ...ui }).map(rowText).find((text) => text.includes("queued")) as string;
    expect(queued({})).toContain("(queued · ↑ to edit)");
    expect(queued({ ascii: true })).toContain("(queued - up to edit)");
    expect(queued({ ascii: true })).not.toContain("^");
    expect(queuedRows(makeCtx(view, 80, { ascii: true, queued: ["a"] })).map(rowText).join("")).toContain("up to edit");
    const { view: asking, ui } = approval();
    const card = Object.values(asking.asks.byId)[0] as Ask;
    expect(defaultKeys(makeCtx(asking, 80, ui), card)).toEqual([`1-${card.options.length} or ↑↓ enter`]);
    expect(defaultKeys(makeCtx(asking, 80, { ...ui, ascii: true }), card)).toEqual([`1-${card.options.length} or up/down enter`]);
  });
});

describe("the welcome names the keys of the client that draws it (web-next-rubric-05, web-next-persona-14)", () => {
  const idle = new Log().view();
  const welcome = (ui: ThreadUi): string[] => linesText(welcomeLines(makeCtx(idle, 100, ui)));

  test("the terminal's keys are the default", () => {
    expect(welcome({})[1]).toBe(TERMINAL_WELCOME_KEYS.join(" · "));
    expect(welcome({})[1]).toContain("^K sessions");
  });

  test("a client's own keys replace them; none is no line", () => {
    const web = welcome({ welcomeKeys: ["Type to chat", "Ctrl+K find a conversation"] });
    expect(web[1]).toBe("Type to chat · Ctrl+K find a conversation");
    expect(web.join("\n")).not.toContain("^K");
    expect(web.join("\n")).not.toContain("sessions");
    expect(welcome({ welcomeKeys: [] })).toHaveLength(1);
  });
});
