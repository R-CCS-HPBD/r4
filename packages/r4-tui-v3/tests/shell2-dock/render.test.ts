/**
 * The dock as rows (lane UX-S3, task s3-05): the card of plan mockup 80-C,
 * its note and confirm stages, the one row that takes no focus, the origin
 * label, and the row budget. Every row is the core renderer's.
 */

import { describe, expect, it } from "bun:test";
import { CARD_MIN_ROWS, askCard, dockRows, queuedRows } from "../../../r4-console-core/src/render/index";
import { dockFaceRows, dockFooterKeys } from "../../src/shell2/dock/render";
import { CARET, CONFIRM_DISMISS, CONFIRM_KEYS, CONFIRM_REJECT, NOTE_KEYS } from "../../src/shell2/dock/types";
import { approval, ask, ctxOf, face, freeQuestion, frozen, question, texts, viewWith } from "./helpers";

const NONE = face({ mode: "none" });

describe("dockFaceRows: no Ask", () => {
  it("nothing open, nothing queued: no row", () => {
    expect(dockFaceRows(NONE, ctxOf(viewWith()), Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it("the queued messages, under the row budget", () => {
    const ctx = ctxOf(viewWith(), 80, { queued: ["one", "two", "three"] });
    expect(dockFaceRows(NONE, ctx, 8)).toEqual(queuedRows(ctx, 8));
    expect(dockFaceRows(NONE, ctx, 8)).toHaveLength(3);
    expect(dockFaceRows(NONE, ctx, 2)).toEqual(queuedRows(ctx, 2));
    expect(dockFaceRows(NONE, ctx, 0)).toEqual([]);
    expect(dockFaceRows(NONE, ctx, -3)).toEqual([]);
  });
});

describe("dockFaceRows: the card (choose)", () => {
  const asked = approval();
  const view = viewWith({ asks: [asked] });

  it("the card of mockup 80-C at 80 columns", () => {
    const rows = texts(dockFaceRows(face({ ask: asked }), ctxOf(view), Number.POSITIVE_INFINITY));
    expect(rows).toEqual([
      " ┌ Run this command? ─────────────────────────────────────────────────────────┐",
      " │ python fit.py --input data/picks.csv                                       │",
      " │ asked because: shell commands ask in chat                                  │",
      " │ ▸ 1 Yes, once                                                              │",
      " │   2 Yes, always for shell_exec this session                                │",
      " │   3 No                                                     tab adds a note │",
      " └────────────────────────────────────────────────────────────────────────────┘",
    ]);
  });

  it("the selected option has the mark", () => {
    const rows = texts(dockFaceRows(face({ ask: asked, selected: 2 }), ctxOf(view), Number.POSITIVE_INFINITY));
    expect(rows[3]).toContain("  1 Yes, once");
    expect(rows[5]).toContain("▸ 3 No");
  });

  it("is the core's card for the Ask with its note hint decided by noteAllowed", () => {
    const ctx = ctxOf(view, 120);
    const expected = askCard({ ...asked, allowNote: true }, { ...ctx, ui: { ...ctx.ui, askSelected: 1 } }, 9);
    expect(dockFaceRows(face({ ask: asked, selected: 1 }), ctx, 9)).toEqual(expected);
  });

  it("the card is at most 100 columns wide", () => {
    const rows = texts(dockFaceRows(face({ ask: asked }), ctxOf(view, 120), Number.POSITIVE_INFINITY));
    expect([...(rows[0] as string)].length).toBe(101);
  });

  it("an Ask that takes no note has no hint", () => {
    const gate = ask({ id: "plan:1", kind: "plan", prompt: "Start the plan?", options: [{ id: "approve", label: "Approve" }, { id: "revise", label: "Revise" }] });
    const rows = texts(dockFaceRows(face({ ask: gate }), ctxOf(viewWith({ asks: [gate] })), Number.POSITIVE_INFINITY));
    expect(rows.join("\n")).not.toContain("tab adds a note");
    expect(rows[0]).toContain("┌ Start the plan? ");
    expect(rows).toHaveLength(4);
  });

  it("a question card lists its options", () => {
    const asked2 = question();
    const rows = texts(dockFaceRows(face({ ask: asked2, selected: 1 }), ctxOf(viewWith({ asks: [asked2] })), Number.POSITIVE_INFINITY));
    expect(rows[0]).toContain("┌ Which velocity model? ");
    expect(rows[1]).toContain("  1 1-D ak135");
    expect(rows[2]).toContain("▸ 2 3-D local");
  });

  it("the origin label names the Task of an Ask from another Thread", () => {
    const other = approval({ taskId: "rev", prompt: "write_file results/fit.md" });
    const tasks = [{ id: "rev", kind: "role", title: "reviewer", state: "waiting" }];
    const rows = texts(dockFaceRows(face({ ask: other }), ctxOf(viewWith({ asks: [other], tasks })), Number.POSITIVE_INFINITY));
    expect(rows[0]).toContain("┌ from reviewer › write_file results/fit.md ");
  });

  it("a card taller than its room scrolls inside itself", () => {
    const tall = approval({ preview: Array.from({ length: 30 }, (_unused, index) => `line ${index + 1}`).join("\n") });
    const ctx = ctxOf(viewWith({ asks: [tall] }));
    const rows = dockFaceRows(face({ ask: tall }), ctx, 8);
    expect(rows).toHaveLength(8);
    expect(rows).toEqual(askCard({ ...tall, allowNote: true }, { ...ctx, ui: { ...ctx.ui, askSelected: 0 } }, 8));
    expect(texts(rows).join("\n")).toContain("▸ 1 Yes, once");
    const bottom = texts(dockFaceRows(face({ ask: tall, scroll: 1_000 }), ctx, 8)).join("\n");
    expect(bottom).toContain("line 30");
    expect(bottom).toContain("asked because: shell commands ask in chat");
    expect(bottom).toContain("lines above ↑");
    expect(bottom).toContain("▸ 1 Yes, once");
  });

  it("queued messages follow the card; the card gets what they leave", () => {
    const ctx = ctxOf(view, 80, { queued: ["first", "second"] });
    const rows = dockFaceRows(face({ ask: asked }), ctx, 8);
    const queued = queuedRows(ctx, 8 - CARD_MIN_ROWS);
    expect(queued).toHaveLength(2);
    expect(rows).toHaveLength(8);
    expect(rows.slice(6)).toEqual(queued);
    expect(rows.slice(0, 6)).toEqual(askCard({ ...asked, allowNote: true }, { ...ctx, ui: { ...ctx.ui, askSelected: 0 } }, 6));
  });

  it("the smallest card is kept before a queued row", () => {
    const ctx = ctxOf(view, 80, { queued: ["first", "second"] });
    const rows = texts(dockFaceRows(face({ ask: asked }), ctx, 4));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("┌ Run this command?");
    expect(rows[2]).toContain("└");
    expect(rows[3]).toContain("second");
  });

  it("no room for a card: the one row of that Ask", () => {
    const second = question();
    const both = viewWith({ asks: [asked, second] });
    const ctx = ctxOf(both);
    const rows = dockFaceRows(face({ ask: second, more: 1 }), ctx, 2);
    expect(rows).toEqual(dockRows({ ...ctx, ui: { ...ctx.ui, answering: "question:3" } }, 2));
    expect(rows).toHaveLength(1);
    expect(dockFaceRows(face({ ask: second, more: 1 }), ctx, 0)).toEqual([]);
  });
});

describe("dockFaceRows: the note stage", () => {
  const asked = approval();
  const ctx = ctxOf(viewWith({ asks: [asked] }));

  it("a note for an option: the input, then what it is for and the keys", () => {
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "note", selected: 2, pending: "reject", note: "use the venv" }), ctx, 8));
    expect(rows).toEqual([
      " ┌ Run this command? ─────────────────────────────────────────────────────────┐",
      ` │ note › use the venv${CARET}                                                       │`,
      ` │ for "No" · ${NOTE_KEYS}                                          │`,
      " └────────────────────────────────────────────────────────────────────────────┘",
    ]);
  });

  it("a note taller than the card shows its tail: the caret stays in view (review of UX-S3)", () => {
    const long = `${"a".repeat(150)}${"日".repeat(50)}`;
    for (const room of [3, 4, 5, 6]) {
      const rows = texts(dockFaceRows(face({ ask: asked, stage: "note", pending: "once", note: long }), ctx, room));
      expect(rows.length).toBeLessThanOrEqual(room);
      expect(rows.join("\n")).toContain(`日日${CARET}`);
      expect(rows.join("\n")).toContain("note › …");
      expect(rows.join("\n")).not.toContain("more lines");
    }
  });

  it("a note that fits is drawn whole, with no ellipsis", () => {
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "note", pending: "once", note: "x".repeat(100) }), ctx, 8));
    expect(rows.join("\n")).toContain(`note › ${"x".repeat(60)}`);
    expect(rows.join("\n")).not.toContain("…");
  });

  it("an empty note shows the caret alone", () => {
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "note", pending: "once", note: "" }), ctx, 8));
    expect(rows[1]).toContain(`│ note › ${CARET} `);
    expect(rows[2]).toContain(`│ for "Yes, once" · ${NOTE_KEYS} `);
  });

  it("a free answer: its own lead, and the keys alone", () => {
    const free = freeQuestion();
    const rows = texts(dockFaceRows(face({ ask: free, stage: "note", note: "KMI" }), ctxOf(viewWith({ asks: [free] })), 8));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("┌ What is the station code? ");
    expect(rows[1]).toContain(`│ answer › KMI${CARET} `);
    expect(rows[2]).toContain(`│ ${NOTE_KEYS} `);
  });

  it("a pending id that is no option of the Ask: the keys alone", () => {
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "note", pending: "gone", note: "x" }), ctx, 8));
    expect(rows[1]).toContain(`│ note › x${CARET} `);
    expect(rows[2]).toContain(`│ ${NOTE_KEYS} `);
  });

  it("the options, the command and the note hint are not drawn", () => {
    const text = texts(dockFaceRows(face({ ask: asked, stage: "note", pending: "reject", note: "" }), ctx, 8)).join("\n");
    expect(text).not.toContain("Yes, once");
    expect(text).not.toContain("python fit.py");
    expect(text).not.toContain("tab adds a note");
  });

  it("the origin label stays in the title", () => {
    const other = approval({ taskId: "rev", prompt: "write_file results/fit.md" });
    const tasks = [{ id: "rev", kind: "role", title: "reviewer", state: "waiting" }];
    const rows = texts(dockFaceRows(face({ ask: other, stage: "note", pending: "once", note: "" }), ctxOf(viewWith({ asks: [other], tasks })), 8));
    expect(rows[0]).toContain("┌ from reviewer › write_file results/fit.md ");
  });

  it("in the smallest card the input is the row that stays", () => {
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "note", pending: "reject", note: "abc" }), ctx, CARD_MIN_ROWS));
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain(`note › abc${CARET}`);
  });
});

describe("dockFaceRows: the confirm stage", () => {
  it("an approval asks reject?", () => {
    const asked = approval();
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "confirm", selected: 1 }), ctxOf(viewWith({ asks: [asked] })), 8));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("┌ Run this command? ");
    expect(rows[1]).toContain(`│ ${CONFIRM_REJECT} `);
    expect(rows[2]).toContain(`│ ${CONFIRM_KEYS} `);
    expect(rows.join("\n")).not.toContain("Yes, once");
  });

  it("a question asks dismiss?", () => {
    const asked = question();
    const rows = texts(dockFaceRows(face({ ask: asked, stage: "confirm" }), ctxOf(viewWith({ asks: [asked] })), 8));
    expect(rows[1]).toContain(`│ ${CONFIRM_DISMISS} `);
    expect(rows[2]).toContain(`│ ${CONFIRM_KEYS} `);
  });

  it("a plan truthfully asks revise? rather than reject?", () => {
    const gate = ask({ id: "plan:s1", kind: "plan", prompt: "Plan awaiting confirmation", options: [] });
    const rows = texts(dockFaceRows(face({ ask: gate, stage: "confirm" }), ctxOf(viewWith({ asks: [gate] })), 8));
    expect(rows[1]).toContain("│ revise? enter confirms ");
    expect(rows.join("\n")).not.toContain("reject?");
  });
});

describe("dockFaceRows: the row that takes no focus", () => {
  const asked = approval();
  const view = viewWith({ asks: [asked] });

  it("one row, whatever the composer holds", () => {
    for (const input of [undefined, "", "half a message"]) {
      const ctx = ctxOf(view, 80, input === undefined ? {} : { input });
      const rows = texts(dockFaceRows(face({ mode: "row", ask: asked }), ctx, 8));
      expect(rows).toEqual([" ? approval waiting — ^G to answer"]);
    }
  });

  it("an `answering` left in the UI state does not make it a card", () => {
    const ctx = ctxOf(view, 80, { answering: "approval:7" });
    expect(dockFaceRows(face({ mode: "row", ask: asked }), ctx, 8)).toHaveLength(1);
  });

  it("more open Asks are counted, and the queued messages follow", () => {
    const both = viewWith({ asks: [asked, question()] });
    const ctx = ctxOf(both, 80, { queued: ["first"] });
    const rows = texts(dockFaceRows(face({ mode: "row", ask: asked, more: 1 }), ctx, 8));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe(" ? approval waiting — ^G to answer (+1 more)");
    expect(rows[1]).toContain("first");
  });

  it("the row of an Ask from another Thread carries the origin label", () => {
    const other = approval({ taskId: "rev", prompt: "write_file results/fit.md" });
    const tasks = [{ id: "rev", kind: "role", title: "reviewer", state: "waiting" }];
    const rows = texts(dockFaceRows(face({ mode: "row", ask: other }), ctxOf(viewWith({ asks: [other], tasks })), 8));
    expect(rows).toEqual([" ? from reviewer › write_file results/fit.md — ^G to answer"]);
  });

  it("no room: no row", () => {
    expect(dockFaceRows(face({ mode: "row", ask: asked }), ctxOf(view), 0)).toEqual([]);
  });
});

describe("dockFaceRows: purity", () => {
  it("does not change the face, the Ask or the context", () => {
    const asked = approval();
    const view = viewWith({ asks: [asked] });
    const ctx = frozen(ctxOf(view, 80, { queued: ["one"], answering: "approval:7" }));
    for (const mode of ["none", "row", "card"] as const) {
      for (const stage of ["choose", "note", "confirm"] as const) {
        const drawn = frozen(face({ mode, ask: asked, stage, pending: "once", note: "n" }));
        expect(() => dockFaceRows(drawn, ctx, 8)).not.toThrow();
      }
    }
  });

  it("every row is a dock row", () => {
    const asked = approval();
    const ctx = ctxOf(viewWith({ asks: [asked] }), 80, { queued: ["one"] });
    const rows = dockFaceRows(face({ ask: asked, stage: "note", pending: "once" }), ctx, 8);
    expect(rows.every((row) => row.region === "dock")).toBe(true);
  });
});

describe("dockFooterKeys", () => {
  const asked = approval();

  it("no Ask: the footer keeps its own keys", () => {
    expect(dockFooterKeys(NONE)).toBeUndefined();
  });

  it("the row names Ctrl+G", () => {
    expect(dockFooterKeys(face({ mode: "row", ask: asked }))).toEqual(["^G answer"]);
    expect(dockFooterKeys(face({ mode: "row", ask: asked, stage: "note" }))).toEqual(["^G answer"]);
  });

  it("the card names the keys of its stage", () => {
    expect(dockFooterKeys(face({ ask: asked }))).toEqual(["1-3 or ↑↓ enter", "Pg↑↓ card", "esc reject"]);
    expect(dockFooterKeys(face({ ask: question() }))).toEqual(["1-2 or ↑↓ enter", "Pg↑↓ card", "esc reject"]);
    expect(dockFooterKeys(face({ ask: asked, stage: "note" }))).toEqual(["enter send", "esc back"]);
    expect(dockFooterKeys(face({ ask: asked, stage: "confirm" }))).toEqual(["enter confirm", "esc back"]);
  });

  it("names revision for a plan without changing approval or question wording", () => {
    const gate = ask({ id: "plan:s1", kind: "plan", options: [{ id: "keep_planning", label: "keep planning" }] });
    expect(dockFooterKeys(face({ ask: gate }))).toEqual(["1 or enter", "Pg↑↓ card", "esc revise"]);
    expect(dockFooterKeys(face({ ask: gate, stage: "confirm" }))).toEqual(["enter confirm", "esc back"]);
    expect(dockFooterKeys(face({ ask: asked }))).toContain("esc reject");
    expect(dockFooterKeys(face({ ask: question() }))).toContain("esc reject");
  });

  it("names only the digits that answer: 1 to 9 (review of UX-S3)", () => {
    const many = Array.from({ length: 12 }, (_unused, index) => ({ id: `m${index}`, label: `model ${index}` }));
    // "1-12" would invite typing 1 then 2: the 1 alone answers option 1.
    expect(dockFooterKeys(face({ ask: question({ options: many }) }))).toEqual(["1-9 or ↑↓ enter", "Pg↑↓ card", "esc reject"]);
    expect(dockFooterKeys(face({ ask: question({ options: [{ id: "ok", label: "ok" }] }) }))).toEqual(["1 or enter", "Pg↑↓ card", "esc reject"]);
  });

  it("returns a new array each time", () => {
    const first = dockFooterKeys(face({ ask: asked, stage: "note" }));
    first?.push("x");
    expect(dockFooterKeys(face({ ask: asked, stage: "note" }))).toEqual(["enter send", "esc back"]);
  });
});
