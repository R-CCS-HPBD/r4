/**
 * What a card shows and what the rows around it say (UX review 2026-12-30,
 * findings tui-next rubric-03 and rubric-21; decisions D1, D7, D8).
 *
 * - At 80x24 the card of a file edit shows the changed lines and the
 *   policy reason before a preselected Yes: it takes rows from the Thread.
 * - Under a card Esc is the card's, so the live line names Ctrl+C, not
 *   `esc esc stop`.
 * - PgUp/PgDn move by the room the card really has.
 */

import { describe, expect, it } from "bun:test";
import { makeCtx, rowText } from "../../../r4-console-core/src/render/index";
import { chooseHint, dockPage, dockRoom } from "../../src/shell2/dock";
import { initialNav } from "../../src/shell2/state/nav";
import { type ScreenInput, composeScreen, screenRows, threadUi } from "../../src/shell2/state/screen";
import { T0, approval, face, question, viewWith } from "./helpers";

const DIFF = ["--- a/src/fit-policy.ts", "+++ b/src/fit-policy.ts", "@@ -1 +1 @@", '-let gate = "old";', '+let gate = "new"; // DIFF-TAIL-91c2'].join("\n");
const FENCED = "fenced: protected path: per-call policy approval required (this call only)";
const ONCE_OR_NO = [
  { id: "once", label: "Yes, once" },
  { id: "reject", label: "No" },
];

const edit = approval({ prompt: "Apply the reviewed fit-policy change?", preview: DIFF, reason: FENCED, options: ONCE_OR_NO });
const long = approval({ preview: Array.from({ length: 18 }, (_unused, index) => `echo long-cmd-line-${index + 1}`).join("\n"), reason: undefined });

function input(fields: Partial<ScreenInput>): ScreenInput {
  return { view: viewWith({ asks: [edit], blocks: 40 }), width: 80, height: 24, now: T0 + 14_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], ...fields };
}

const text = (rows: readonly Parameters<typeof rowText>[0][]): string => rows.map((row) => rowText(row)).join("\n");

describe("a card shows what it asks about (rubric-03)", () => {
  it("80x24: the changed lines and the fence reason are on the card with the answers", () => {
    const screen = composeScreen(input({ dock: face({ ask: edit }) }));
    const dock = text(screen.dock);
    expect(screenRows(screen)).toHaveLength(24);
    expect(dock).toContain('-let gate = "old";');
    expect(dock).toContain("DIFF-TAIL-91c2");
    expect(dock).toContain("fenced: protected path: per-call policy approval required");
    expect(dock).not.toContain("more lines ↓");
    expect(dock).toContain("▸ 1 Yes, once");
    expect(dock).toContain("2 No");
    // The Thread gave the rows and keeps the tail of the answer.
    expect(screen.thread.length).toBeGreaterThanOrEqual(3);
    expect(text(screen.thread)).toContain("line 40");
  });

  it("80x24: a command of 18 lines shows as many as fit and pages by that room", () => {
    const view = viewWith({ asks: [long], blocks: 40 });
    const frame = input({ view, dock: face({ ask: long }) });
    const screen = composeScreen(frame);
    const dock = text(screen.dock);
    expect(screen.thread).toHaveLength(3);
    expect(dock).toContain("echo long-cmd-line-11");
    expect(dock).toContain("7 more lines ↓");
    expect(dock).toContain("▸ 1 Yes, once");
    // One PgDn shows the rest: the page is the card's real room, not the
    // two lines of the half-screen cap.
    const ui = threadUi(frame);
    const ctx = makeCtx(view, 80, ui);
    const fixed = screen.header.length + screen.live.length + screen.composer.length + screen.footer.length;
    const room = dockRoom(face({ ask: long }), ctx, ui.height ?? 24, fixed);
    expect(room).toBe(screen.dock.length);
    const paged = dockPage(face({ ask: long }), ctx, room, undefined, "pagedown");
    expect(paged?.offset).toBe(7);
    const after = text(composeScreen({ ...frame, dock: face({ ask: long, scroll: paged?.offset }) }).dock);
    expect(after).toContain("echo long-cmd-line-18");
    expect(after).toContain("7 lines above ↑");
  });

  it("120x40: the card takes only the rows it needs", () => {
    const screen = composeScreen(input({ width: 120, height: 40, dock: face({ ask: edit }) }));
    expect(text(screen.dock)).toContain("DIFF-TAIL-91c2");
    expect(screen.thread.length).toBeGreaterThanOrEqual(20);
  });
});

describe("one meaning for Esc under a card (rubric-21)", () => {
  it("the live line of a running turn names Ctrl+C while a card has the keys", () => {
    const screen = composeScreen(input({ dock: face({ ask: edit }) }));
    const live = text(screen.live);
    expect(live).toContain("working");
    expect(live).not.toContain("esc esc");
    expect(live).toEndWith("^C stop");
    expect(rowText(screen.footer[screen.footer.length - 1] as never)).toContain("esc reject");
  });

  it("the Ask as one row leaves the composer the keys, and Esc Esc its meaning", () => {
    const screen = composeScreen(input({ dock: face({ ask: edit, mode: "row" }) }));
    expect(text(screen.live)).toContain("esc esc stop");
  });

  it("no dock: the live line is the core's", () => {
    expect(text(composeScreen(input({ view: viewWith({ blocks: 4 }) })).live)).toContain("esc esc stop");
  });

  it("scrolled up, the count of new rows stays at the right edge", () => {
    const screen = composeScreen(input({ dock: face({ ask: edit }), nav: { ...initialNav(), scroll: 5 } }));
    const live = rowText(screen.live[0] as never);
    expect(live).toContain("^C stop");
    expect(live).not.toContain("esc esc");
    expect(live).toEndWith("new ↓");
    expect(live).toHaveLength(80);
  });

  it("the hint of a key that answers nothing names the same Esc as the footer", () => {
    expect(chooseHint(question())).toBe("answer with 1-2 or ↑↓ enter · tab note · esc dismiss · ^G leaves the card");
    expect(chooseHint(edit)).toContain("esc reject");
  });

  it("a question's footer says dismiss, an approval's reject", () => {
    const asked = question();
    const screen = composeScreen(input({ view: viewWith({ asks: [asked], blocks: 4 }), dock: face({ ask: asked }) }));
    const footer = rowText(screen.footer[screen.footer.length - 1] as never);
    expect(footer).toContain("esc dismiss");
    expect(footer).not.toContain("esc reject");
  });
});
