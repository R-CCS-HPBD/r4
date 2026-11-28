/**
 * UX-S2: the default ports on the kept libraries, and the pure pieces
 * around the text surface (buffer editor, textarea port, rows).
 * The history file is in the scratch config home of the test preload.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  NO_EDITOR_HINT,
  type TextareaLike,
  caretCell,
  composerLines,
  createBufferEditor,
  createComposerHarness,
  externalEditorPort,
  fileHistoryPort,
  keyOf,
  textareaEditor,
} from "../../src/shell2/composer";
import { configHome } from "../../src/lib/config-home";

describe("fileHistoryPort", () => {
  test("writes the shared history file in the (scratch) config home and refuses a credential", () => {
    expect(process.env["R4_TEST_DEFAULT_CONFIG_HOME"]).toBeTruthy();
    const port = fileHistoryPort();
    const prompt = `ux-s2 history probe ${Date.now()}`;
    expect(port.append(prompt)).toBe(true);
    expect(port.list().at(-1)).toBe(prompt);
    expect(existsSync(join(configHome(), "prompt-history.jsonl"))).toBe(true);
    expect(port.append("/login eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl")).toBe(false);
    expect(port.list().at(-1)).toBe(prompt);
  });

  test("a credential typed into the composer is dispatched but never recallable", () => {
    const h = createComposerHarness({ ports: { history: fileHistoryPort() } });
    const line = "/login eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ5In0.c2lnbmF0dXJl";
    h.type(line);
    h.press("enter");
    expect(h.log).toEqual([]);
    expect(fileHistoryPort().list()).not.toContain(line);
  });
});

describe("externalEditorPort", () => {
  const terminal = { suspend: () => undefined, resume: () => undefined };

  test("no $VISUAL or $EDITOR: refuses by name", () => {
    expect(externalEditorPort(terminal, () => ({})).edit("x")).toEqual({ ok: false, error: NO_EDITOR_HINT });
  });

  test("runs the editor on the draft with the terminal released, and returns the edited text", () => {
    const calls: string[] = [];
    const port = externalEditorPort(
      { suspend: () => calls.push("suspend"), resume: () => calls.push("resume") },
      () => ({ EDITOR: "true" }),
    );
    expect(port.edit("unchanged draft")).toEqual({ ok: true, text: "unchanged draft" });
    expect(calls).toEqual(["suspend", "resume"]);
  });

  test("an editor that fails is an error, with the terminal taken back", () => {
    const calls: string[] = [];
    const port = externalEditorPort(
      { suspend: () => calls.push("suspend"), resume: () => calls.push("resume") },
      () => ({ VISUAL: "false" }),
    );
    const result = port.edit("draft");
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("external editor failed");
    expect(calls).toEqual(["suspend", "resume"]);
  });
});

describe("buffer editor", () => {
  test("types at the caret, deletes, and moves by line", () => {
    const editor = createBufferEditor("ab\ncdef");
    editor.key(keyOf("up"));
    expect(editor.caret()).toBe(2);
    editor.key(keyOf("home"));
    editor.key(keyOf("X"));
    expect(editor.text()).toBe("Xab\ncdef");
    editor.key(keyOf("down"));
    editor.key(keyOf("end"));
    editor.key(keyOf("backspace"));
    expect(editor.text()).toBe("Xab\ncde");
    editor.key(keyOf("home"));
    editor.key(keyOf("delete"));
    expect(editor.text()).toBe("Xab\nde");
    expect(editor.key(keyOf("f5"))).toBe(false);
  });

  test("setText puts the caret at the end, or where asked (clamped)", () => {
    const editor = createBufferEditor();
    editor.setText("hello");
    expect(editor.caret()).toBe(5);
    editor.setText("hello", 2);
    editor.insert("X");
    expect(editor.text()).toBe("heXllo");
    editor.setText("hi", 99);
    expect(editor.caret()).toBe(2);
  });
});

describe("textarea port", () => {
  test("a caret index becomes a row and a display column (CJK is two wide)", () => {
    expect(caretCell("abc", 2)).toEqual({ row: 0, col: 2 });
    expect(caretCell("漢字abc", 2)).toEqual({ row: 0, col: 4 });
    expect(caretCell("one\n漢b", 5)).toEqual({ row: 1, col: 2 });
  });

  test("setText places the caret; without a textarea it reads empty and does nothing", () => {
    const calls: string[] = [];
    const fake: TextareaLike = {
      plainText: "old",
      setText: (text) => calls.push(`set:${text}`),
      insertText: (text) => calls.push(`insert:${text}`),
      gotoBufferEnd: () => calls.push("end"),
      setCursor: (row, col) => calls.push(`cursor:${row},${col}`),
    };
    const port = textareaEditor(() => fake);
    expect(port.text()).toBe("old");
    port.setText("new");
    port.setText("a\n漢b", 3);
    port.insert("x");
    expect(calls).toEqual(["set:new", "end", "set:a\n漢b", "cursor:1,2", "insert:x"]);
    const none = textareaEditor(() => undefined);
    expect(none.text()).toBe("");
    none.setText("x");
    none.insert("y");
  });
});

describe("rows", () => {
  test("idle: one prompt row with the constant placeholder", () => {
    const h = createComposerHarness();
    expect(h.lines(80)).toEqual([" › Message R4…"]);
    h.state.busy = true;
    expect(h.lines(80)).toEqual([" › Message R4…"]);
  });

  test("a multi-line draft: the prompt mark once, then indented rows, at most eight", () => {
    const h = createComposerHarness();
    h.type("one\ntwo");
    expect(h.lines(80)).toEqual([" › one", "   two"]);
    h.type("\n3\n4\n5\n6\n7\n8\n9\n10");
    expect(h.lines(80)).toHaveLength(8);
    expect(h.lines(80).at(-1)).toBe("   10");
  });

  test("no row is wider than the terminal, at 40 columns too", () => {
    const view = createComposerHarness({
      state: { busy: true, queued: ["a very long queued message that cannot fit in forty columns at all"] },
      commands: [{ name: "status", help: "a help text that is far longer than forty columns can show", needsArgs: false }],
    });
    view.type("/st");
    for (const row of view.lines(40)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(40);
    expect(view.lines(40)[0]).toContain("(queued · ↑ to edit)");
  });

  test("composerLines is the harness's lines", () => {
    const h = createComposerHarness({ state: { queued: ["q"] } });
    expect(composerLines({ view: h.model.view(), text: "", queued: ["q"], width: 60 })).toEqual(h.lines(60));
  });
});
