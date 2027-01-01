/**
 * The rows the Thread gained on 2026-12-24 (next-shell parity wave, lane
 * chat). Each test names the audit row it holds, and fails on the renderer
 * before it.
 */

import { describe, expect, test } from "bun:test";

import { type Line, type Row, type Span, type ThreadUi, askCard, blockLines, isExpandable, linesText, makeCtx, parseInline, rowText, spansText, turnRows } from "../../src/render";
import { diffStat, isDiffShaped, numberDiff } from "../../src/render/diff";
import { TEXT_CAPS, USER_CAPS, windowLines } from "../../src/render/window";
import { type Ask, type Block, type SessionView, type Turn, blockById, tableGet } from "../../src/view";
import { Log, T0 } from "./fixtures";

const DIFF = ["--- a/src/fit.py", "+++ b/src/fit.py", "@@ -10,3 +10,4 @@", " import numpy", "-rms = 0", "+rms = fit(picks)", "+print(rms)", " done()"].join("\n");

function lines(view: SessionView, id: string, ui: ThreadUi = {}, width = 80): Line[] {
  return blockLines(blockById(view, id) as Block, makeCtx(view, width, ui));
}

function texts(view: SessionView, id: string, ui: ThreadUi = {}, width = 80): string[] {
  return linesText(lines(view, id, ui, width));
}

function turnText(view: SessionView, ui: ThreadUi = {}, width = 80, id = "t1"): string[] {
  const turns = Object.values(view.turns.byId) as Turn[];
  const turn = tableGet(view.turns, id) as Turn;
  return turnRows(turn, makeCtx(view, width, ui), turns[turns.indexOf(turn) - 1]).map(rowText);
}

/** The styles of the spans of one line that hold `text`. */
function styleOf(line: Line | Row | undefined, text: string): string | undefined {
  return line?.spans.find((span: Span) => span.text.includes(text))?.style;
}

function editView(body?: string, path = "src/fit.py"): SessionView {
  return new Log()
    .turn(0, "t1", "edit")
    .op(1, "artifact.add", { artifact: { id: `diff:${path}`, kind: "diff", title: path, ref: path } })
    .done([1, 1], "t1/edit", "artifact", { summary: path, body, ref: { artifactId: `diff:${path}` } })
    .endTurn(20, "t1", "done")
    .view();
}

describe("G01: one row per edited file", () => {
  test("the path and the counted lines, each count in its diff style", () => {
    const [head] = lines(editView(DIFF), "t1/edit");
    expect(spansText(head?.spans ?? [])).toBe("▤ src/fit.py · +2 −1");
    expect(styleOf(head, "+2")).toBe("diffAdd");
    expect(styleOf(head, "−1")).toBe("diffDel");
  });

  test("an edit that reported no diff says `edited`; a diff the tool cut says `and more`", () => {
    expect(texts(editView(), "t1/edit")).toEqual(["▤ src/fit.py · edited"]);
    expect(texts(editView(`${DIFF}\n…[diff truncated, 84 total lines]`), "t1/edit")[0]).toBe("▤ src/fit.py · +2 −1 and more");
  });

  test("open, the diff is under the bar in diff styles, without its file header", () => {
    const open = lines(editView(DIFF), "t1/edit", { expand: { "t1/edit": 1 } });
    expect(linesText(open).slice(1)).toEqual(["  │ @@ -10,3 +10,4 @@", "  │  import numpy", "  │ -rms = 0", "  │ +rms = fit(picks)", "  │ +print(rms)", "  │  done()"]);
    expect(styleOf(open[1], "@@")).toBe("diffHunk");
    expect(styleOf(open[3], "-rms")).toBe("diffDel");
    expect(styleOf(open[4], "+rms")).toBe("diffAdd");
    expect(isExpandable(blockById(editView(DIFF), "t1/edit") as Block)).toBe(true);
  });

  test("a long path is cut on the left, so the file name stays; the counts are never cut", () => {
    const path = "packages/r4-console-core/src/render/a/very/deep/folder/blocks.ts";
    const [row] = texts(editView(DIFF, path), "t1/edit", {}, 40);
    expect(row?.startsWith("▤ …")).toBe(true);
    expect(row?.endsWith("folder/blocks.ts · +2 −1")).toBe(true);
  });

  test("the diff rules: counts skip the file header; a list in prose is not a diff", () => {
    expect(diffStat(DIFF)).toEqual({ added: 2, removed: 1 });
    expect(isDiffShaped(DIFF)).toBe(true);
    expect(isDiffShaped("@@ -0,0 +1,2 @@\n+a\n+b")).toBe(true);
    expect(isDiffShaped("- first item\n- second item\n+ a plus")).toBe(false);
  });
});

describe("G02: the address of a link is on screen", () => {
  test("a labelled link shows its address after the label; both carry the target", () => {
    const spans = parseInline("see [the model](https://example.org/ak135).");
    expect(spansText(spans)).toBe("see the model (https://example.org/ak135).");
    expect(spans.filter((span) => span.href).map((span) => [span.text, span.style])).toEqual([
      ["the model", "link"],
      ["https://example.org/ak135", "dim"],
    ]);
  });

  test("a bare address is a link; a label that is the address is not doubled", () => {
    const bare = parseInline("docs at https://example.org/docs, and more");
    expect(bare.find((span) => span.href)).toEqual({ text: "https://example.org/docs", style: "link", href: "https://example.org/docs" });
    expect(spansText(bare)).toBe("docs at https://example.org/docs, and more");
    expect(spansText(parseInline("[https://example.org](https://example.org)"))).toBe("https://example.org");
  });

  test("an address inside code stays code", () => {
    expect(parseInline("run `curl https://example.org`").some((span) => span.href)).toBe(false);
  });
});

describe("G03, G38: code fences", () => {
  const view = new Log()
    .turn(0, "t1", "code")
    .done([1, 2], "t1/py", "text", { body: "```python\ndef fit(x):\n    return x\n```" })
    .done([2, 3], "t1/diff", "text", { body: `\`\`\`diff\n${DIFF}\n\`\`\`` })
    .done([3, 4], "t1/bare", "text", { body: `\`\`\`\n${DIFF}\n\`\`\`` })
    .endTurn(20, "t1", "done")
    .view();

  test("a code row names its language, for the client's tokenizer", () => {
    const rows = lines(view, "t1/py");
    expect(rows.map((row) => row.lang)).toEqual(["python", "python", "python"]);
    expect(styleOf(rows[1], "def fit")).toBe("code");
  });

  test("a diff fence, and a fence without a language that holds a diff, are in diff styles", () => {
    for (const id of ["t1/diff", "t1/bare"]) {
      const rows = lines(view, id);
      expect(styleOf(rows.find((row) => spansText(row.spans).includes("@@")), "@@")).toBe("diffHunk");
      expect(styleOf(rows.find((row) => spansText(row.spans).includes("+rms")), "+rms")).toBe("diffAdd");
      expect(styleOf(rows.find((row) => spansText(row.spans).includes("-rms")), "-rms")).toBe("diffDel");
      expect(styleOf(rows.find((row) => spansText(row.spans).includes("import numpy")), "import")).toBe("code");
    }
  });
});

describe("G04: an open tool row", () => {
  const view = new Log()
    .turn(0, "t1", "tools")
    .add(1, "t1/sh", "tool", { tool: { name: "shell_exec", primaryArg: "ls", args: "command: ls -la" }, body: "total 0\nerror: no such file\nTraceback (most recent call last):" })
    .add(2, "t1/py", "tool", { tool: { name: "python_exec", primaryArg: "import fit", args: "import fit\nfit.run()" }, body: "ok" })
    .add(3, "t1/patch", "tool", { tool: { name: "apply_patch", primaryArg: "a.py" }, body: DIFF })
    .add(4, "t1/read", "tool", { tool: { name: "file_read", primaryArg: "a.py", args: "path: a.py" }, body: "x = 1" })
    .endTurn(20, "t1", "done")
    .view();
  const open = (id: string): Line[] => lines(view, id, { expand: { [id]: 1 } });

  test("a command and code rows name their language", () => {
    expect(open("t1/sh")[1]?.lang).toBe("sh");
    expect(open("t1/py")[1]?.lang).toBe("py");
    expect(open("t1/read")[1]?.lang ?? "").toBe("");
  });

  test("an error line of the output is in the failed style, the rest dim", () => {
    const rows = open("t1/sh");
    expect(styleOf(rows.find((row) => spansText(row.spans).includes("error: no such file")), "error:")).toBe("failed");
    expect(styleOf(rows.find((row) => spansText(row.spans).includes("Traceback")), "Traceback")).toBe("failed");
    expect(styleOf(rows.find((row) => spansText(row.spans).includes("total 0")), "total")).toBe("dim");
  });

  test("an output that is a diff is drawn as one", () => {
    const rows = open("t1/patch");
    expect(styleOf(rows.find((row) => spansText(row.spans).includes("+rms")), "+rms")).toBe("diffAdd");
    expect(styleOf(rows.find((row) => spansText(row.spans).includes("-rms")), "-rms")).toBe("diffDel");
  });
});

describe("G05: the approval card", () => {
  const ask = (fields: Partial<Ask>): Ask => ({ id: "a1", sessionId: "s1", kind: "approval", prompt: "Apply the edit?", options: [{ id: "once", label: "Yes, once" }], allowNote: false, state: "open", openedAt: T0, ...fields });
  const view = new Log().view();
  const body = (card: Row[]): Row[] => card.slice(1, -1);

  test("a diff is numbered by the lines of its file and drawn in diff styles", () => {
    const rows = body(askCard(ask({ preview: DIFF }), makeCtx(view, 80, {})));
    const text = rows.map(rowText);
    expect(text.find((row) => row.includes("-rms = 0"))).toContain("11 -rms = 0");
    expect(text.find((row) => row.includes("+rms = fit"))).toContain("11 +rms = fit(picks)");
    expect(text.find((row) => row.includes("+print"))).toContain("12 +print(rms)");
    expect(text.find((row) => row.includes("done()"))).toContain("13  done()");
    expect(styleOf(rows.find((row) => rowText(row).includes("+print")), "+print")).toBe("diffAdd");
    expect(styleOf(rows.find((row) => rowText(row).includes("-rms")), "-rms")).toBe("diffDel");
  });

  test("line numbers: a removed line counts in the old file, the others in the new", () => {
    expect(numberDiff(DIFF.split("\n")).map((row) => row.no)).toEqual(["", "", "", "10", "11", "11", "12", "13"]);
  });

  test("a command is not numbered; the reason is under it, wrapped", () => {
    const reason = "asked by reviewer · never approved for the session: you answer this one each time · fenced: outside the project (this call only)";
    const rows = body(askCard(ask({ preview: "$ rm -rf build", reason }), makeCtx(view, 60, {}))).map(rowText);
    expect(rows.some((row) => /^ │ \$ rm -rf build/.test(row))).toBe(true);
    const drawn = rows.map((row) => row.replace(/^ │ /, "").replace(/\s*│$/, "")).join(" ");
    expect(drawn).toContain(reason);
  });

  test("a long diff line is never cut: it continues after the wrap mark", () => {
    const long = `@@ -1,1 +1,1 @@\n-x\n+${"y".repeat(200)}`;
    const rows = body(askCard(ask({ preview: long }), makeCtx(view, 60, {}))).map(rowText);
    expect(rows.join("").split("y").length - 1).toBe(200);
    expect(rows.some((row) => row.includes("↪"))).toBe(true);
  });
});

describe("G06, G07, G23: the turn footer", () => {
  const context = { summary: "31/125 tools", body: "125 tool schemas\nmodel: fx-model-b" };
  const view = (usage: Record<string, unknown>): SessionView =>
    new Log()
      .turn(0, "t1", "one")
      .done([1, 1], "t1/ctx", "context", { summary: "31/125 tools", body: "model: fx-model-a" })
      .endTurn(1300, "t1", "done", { tokIn: 100, tokOut: 10, cost: 0.002 })
      .turn(60_000, "t2", "two")
      .done([60_001, 60_001], "t2/ctx", "context", context)
      .endTurn(61_300, "t2", "done", usage)
      .view();
  const open = { expand: { "footer:t2": 1 } };

  test("open: the split, the time to the first token, the rounds; then the start and the model", () => {
    const usage = { tokIn: 21_400, tokOut: 1_600, cost: 0.012, ttftMs: 850, rounds: [{ tokIn: 1, tokOut: 0 }, { tokIn: 2, tokOut: 0 }, { tokIn: 3, tokOut: 0 }] };
    const rows = turnText(view(usage), open, 80, "t2");
    expect(rows.slice(-2)).toEqual(["       in 21.4k tok · out 1.6k tok · ttft 850ms · 3 rounds", "       started 11:15:00 · fx-model-b"]);
    const slow = turnText(view({ tokIn: 1, tokOut: 1, ttftMs: 1240, rounds: [{ tokIn: 1, tokOut: 0 }] }), open, 80, "t2");
    expect(slow.at(-2)).toBe("       in 1 tok · out 1 tok · ttft 1.2s");
  });

  test("zero and absent costs add no synthetic `free` or currency suffix", () => {
    expect(turnText(view({ tokIn: 900, tokOut: 100, cost: 0 }), {}, 80, "t2").at(-1)).not.toContain("free");
    expect(turnText(view({ tokIn: 900, tokOut: 100 }), {}, 80, "t2").at(-1)).not.toContain("$");
  });

  test("a turn another model answered names it in its folded footer, once", () => {
    const rows = turnText(view({ tokIn: 900, tokOut: 100, cost: 0.01 }), {}, 80, "t2");
    expect(rows.at(-1)).toBe("   └ ✓ 1.3s · 1.0k tok · $0.010 · fx-model-b");
    expect(turnText(view({ tokIn: 1, tokOut: 1 }), {}, 80, "t1").at(-1)).not.toContain("fx-model-a");
  });

  test("section C item 2: a restored turn with no times has no `0.0s`", () => {
    const restored = new Log().op(1, "session.snapshot", {
      session: { id: "s1", project: "example", title: "t", venue: "rccs", model: "m", mode: "chat", state: "idle", ctxPct: 0, detail: "full" },
      turns: [{ id: "h1", user: "first", status: "done", startedAt: T0, endedAt: T0, blocks: [{ id: "h1:b1", kind: "text", state: "ok", body: "answer", startedAt: T0, endedAt: T0 }] }],
      tasks: [],
      asks: [],
      artifacts: [],
    });
    const rows = turnText(restored.view(), {}, 80, "h1");
    expect(rows.at(-1)).toBe("   └ ✓");
    expect(rows.join("\n")).not.toContain("0.0s");
  });
});

describe("G15: the to-do list in the Thread", () => {
  const view = new Log()
    .turn(0, "t1", "plan")
    .add(1, "t1/todo", "plan", { state: "running", summary: "1/4 done · ▶ fit the residuals", body: "[x] read the picks\n[>] fit the residuals\n[ ] write the report\n[!] plot by hand" })
    .view();

  test("folded: one row with the count and the current item", () => {
    expect(texts(view, "t1/todo")).toEqual(["☑ plan 1/4 done · ▶ fit the residuals"]);
  });

  test("open: one line per item, the state as a glyph, the current item bold", () => {
    const open = lines(view, "t1/todo", { expand: { "t1/todo": 1 } });
    expect(linesText(open).slice(1)).toEqual(["  ✓ read the picks", "  ▶ fit the residuals", "  ◦ write the report", "  ✗ plot by hand"]);
    expect(styleOf(open[2], "fit the residuals")).toBe("bold");
    expect(styleOf(open[1], "read the picks")).toBe("dim");
  });

  test("ASCII glyphs when asked", () => {
    const open = texts(view, "t1/todo", { expand: { "t1/todo": 1 }, ascii: true });
    expect(open.slice(1, 2)).toEqual(["  + read the picks"]);
  });
});

describe("G17, G14, G25, Ci2: rows that say more", () => {
  test("G17: the server's hint and the registry line are under the head without opening it", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .done([1, 1], "t1/err", "error", { summary: "quota exceeded", error: { kind: "model" }, body: "wait a minute\n? R4-E-012: raise the quota (/explain)" }, "failed")
      .endTurn(2, "t1", "failed")
      .view();
    expect(texts(view, "t1/err")).toEqual(["✗ quota exceeded", "  wait a minute", "  ? R4-E-012: raise the quota (/explain)", "  R4 and your session are fine"]);
    expect(isExpandable(blockById(view, "t1/err") as Block)).toBe(false);
  });

  test("G14: a notice in state blocked is a warning row, wrapped, not dim", () => {
    const warning = "the answer reports a change, but no tool that changes anything ran in this turn: ask it to verify before you rely on it";
    const view = new Log().turn(0, "t1", "go").done([1, 1], "t1/warn", "notice", { summary: warning }, "blocked").endTurn(2, "t1", "done").view();
    const rows = lines(view, "t1/warn", {}, 60);
    expect(rows.length).toBeGreaterThan(1);
    expect(linesText(rows).join(" ").replace(/\s+/g, " ")).toBe(`⊘ ${warning}`);
    expect(styleOf(rows[0], "the answer")).toBe("blocked");
  });

  test("G25: a running thought shows its text when it is opened", () => {
    const view = new Log().turn(0, "t1", "go").add(1, "t1/think", "thinking", { state: "running", body: "The picks come first." }).view();
    expect(texts(view, "t1/think", { now: T0 + 2000 })).toHaveLength(1);
    expect(texts(view, "t1/think", { now: T0 + 2000, expand: { "t1/think": 1 } }).join("\n")).toContain("The picks come first.");
    expect(texts(view, "t1/think", { now: T0 + 2000, detail: true }).join("\n")).toContain("The picks come first.");
  });

  test("Ci2, Ci3: a passage that was only retrieved says so; open, a citation shows its preview", () => {
    const view = new Log()
      .turn(0, "t1", "cite")
      .op(1, "artifact.add", { artifact: { id: "cite:a1", kind: "citation", title: "[S1] picks.csv", ref: "S1" } })
      .done([1, 1], "t1/c1", "artifact", { summary: "[S1] picks.csv", body: "station phase\nsource: src-9", ref: { artifactId: "cite:a1" } })
      .op(2, "artifact.add", { artifact: { id: "cite:S2", kind: "citation", title: "[S2] notes.md", ref: "S2" } })
      .done([2, 2], "t1/c2", "artifact", { summary: "[S2] notes.md (retrieved, not cited)", ref: { artifactId: "cite:S2" } })
      .endTurn(3, "t1", "done")
      .view();
    expect(texts(view, "t1/c1")).toEqual(["▤ [S1] picks.csv · citation"]);
    expect(texts(view, "t1/c2")).toEqual(["▤ [S2] notes.md · retrieved, not cited"]);
    expect(texts(view, "t1/c1", { expand: { "t1/c1": 1 } })).toEqual(["▤ [S1] picks.csv · citation", "  │ station phase"]);
  });
});

describe("section C item 12: the row cap of one long text", () => {
  const numbered = (count: number): string => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

  test("an answer over the cap is its head, a count, its tail; Enter opens it", () => {
    const view = new Log().turn(0, "t1", "long").done([1, 2], "t1/text", "text", { body: numbered(2000) }).endTurn(3, "t1", "done").view();
    const folded = texts(view, "t1/text");
    expect(folded).toHaveLength(TEXT_CAPS.head + 1 + TEXT_CAPS.tail);
    expect(folded[TEXT_CAPS.head]).toBe("… 1,840 more lines");
    expect(folded.at(-1)).toBe("line 2000");
    expect(isExpandable(blockById(view, "t1/text") as Block)).toBe(true);
    const open = texts(view, "t1/text", { expand: { "t1/text": 1 } });
    expect(open).toHaveLength(TEXT_CAPS.open + 1);
    expect(open.at(-1)).toBe("… 1,000 more lines");
  });

  test("an answer under the cap is whole and has nothing to open", () => {
    const view = new Log().turn(0, "t1", "short").done([1, 2], "t1/text", "text", { body: numbered(TEXT_CAPS.cap) }).endTurn(3, "t1", "done").view();
    expect(texts(view, "t1/text")).toHaveLength(TEXT_CAPS.cap);
    expect(isExpandable(blockById(view, "t1/text") as Block)).toBe(false);
  });

  test("a pasted prompt over its cap is cut the same way; the turn's footer opens it", () => {
    const view = new Log().turn(0, "t1", numbered(500), { attachments: ["Image 1"] }).done([1, 2], "t1/text", "text", { body: "ok" }).endTurn(3, "t1", "done").view();
    const rows = turnText(view);
    expect(rows[0]).toBe(" › line 1");
    expect(rows[USER_CAPS.head - 1]).toBe(`   line ${USER_CAPS.head}`);
    expect(rows[USER_CAPS.head]).toBe(`   … ${500 - USER_CAPS.head - USER_CAPS.tail} more lines`);
    expect(rows[USER_CAPS.head + USER_CAPS.tail]).toBe("   line 500 [Image 1]");
    const footer = turnRows(tableGet(view.turns, "t1") as Turn, makeCtx(view, 80, {})).find((row) => row.id === "footer:t1");
    expect(footer?.expandable).toBe(true);
    const open = turnText(view, { expand: { "footer:t1": 1 } });
    expect(open.filter((row) => /^\s+(› )?line \d+/.test(row))).toHaveLength(500);
  });

  test("the window rule", () => {
    const sources = numbered(50).split("\n");
    expect(windowLines(sources, 0, USER_CAPS)).toMatchObject({ hidden: 50 - USER_CAPS.head - USER_CAPS.tail });
    expect(windowLines(sources.slice(0, USER_CAPS.cap), 0, USER_CAPS).hidden).toBe(0);
    expect(windowLines(sources, 1, USER_CAPS).hidden).toBe(0);
  });
});
