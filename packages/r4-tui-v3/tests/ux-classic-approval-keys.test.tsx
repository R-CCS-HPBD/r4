/**
 * UX review 2026-12-30: the tool-approval card (tui-classic-rubric-02, -12,
 * -13; decision D1).
 *
 * On the base, typing "actually wait" at the card was read as `a`: the tool
 * was granted for the whole session and ran, and the composer held "ctually
 * wait"; other letters were swallowed; Enter meant "allow"; the key line
 * said "n reject with feedback" above a row "[N]o — reject"; and "y/Enter
 * allow once" was offered while rows of the command had never been shown,
 * under a marker that never changed.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { setWorkspace, workspace } from "../src/stores";
import { LETTER_WINDOW_MS, resetCardGuardForTests, setLetterTimerForTests, settleCardGuardForTests } from "../src/lib/card-guard";
import { approvalCardPaste } from "../src/components/approval-card-keys";
import {
  APPROVAL_ROW_TEXT,
  approvalHint,
  approvalKeyAction,
  approvalLegend,
  approvalRows,
  approvalRowsLegend,
  feedbackPrompt,
} from "../src/lib/approval-options";
import { previewMarker, previewRead } from "../src/lib/approval-preview";
import { tightShowsRows } from "../src/lib/approval-fit";
import { HELP_CHORDS } from "../src/lib/help-rows";
import { installStabHarness, mountApp, recordingBridge, settle, type Setup } from "./helpers/stab-focus-harness";

installStabHarness();

const ALL = ["once", "always", "reject"] as const;
const LONG = Array.from({ length: 18 }, (_, i) => `echo long-cmd-line-${i + 1}`).join("\n");

async function withCard(
  description = "Run shell command: echo fixture-approval-probe",
  size: [number, number] = [120, 40],
): Promise<{ setup: Setup; calls: string[] }> {
  const calls: string[] = [];
  recordingBridge(calls);
  resetCardGuardForTests();
  const setup = await mountApp(size[0], size[1]);
  setWorkspace("toolApproval", { id: "t1", tool: "shell_exec", description, options: [...ALL] });
  await settle(setup);
  return { setup, calls };
}

/** Long enough for a lone letter's window to end on the real clock. */
const LETTER_WAIT_MS = LETTER_WINDOW_MS + 150;

const answers = (calls: string[]) => calls.filter((c) => c.startsWith("respondApproval"));

/** The letter window driven by hand: `elapse()` is "LETTER_WINDOW_MS went
 * by with no key"; until then a held letter has answered nothing. */
function manualLetterWindow() {
  let due: (() => void) | null = null;
  const asked: number[] = [];
  setLetterTimerForTests((fn, ms) => {
    due = fn;
    asked.push(ms);
    return () => {
      if (due === fn) due = null;
    };
  });
  return {
    asked,
    waiting: () => due !== null,
    elapse: () => {
      const fn = due;
      due = null;
      fn?.();
    },
  };
}

describe("text typed at the card", () => {
  it("'actually wait' approves nothing and is kept for the composer", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    await setup.mockInput.typeText("actually wait");
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    expect(workspace.chatDraft).toBe("actually wait");
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Not answered, text kept: \"actually wait\"");
    // Typing never leaves the standing grant marked.
    expect(frame).toContain("> [y] Allow once");
    setup.renderer.destroy();
  });

  it("with text kept, neither y nor Enter answers; Backspace takes it back and y answers again", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    setup.mockInput.pressKey("w");
    await settle(setup);
    settleCardGuardForTests(); // a slow typist: no burst
    setup.mockInput.pressKey("y");
    await settle(setup);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("wy");
    setup.mockInput.pressBackspace();
    setup.mockInput.pressBackspace();
    await settle(setup);
    expect(workspace.chatDraft).toBe("");
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup, LETTER_WAIT_MS); // a lone letter answers when its window ends
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    setup.renderer.destroy();
  });

  it("a key in the first 600 ms is kept as text, not taken as the answer", async () => {
    const { setup, calls } = await withCard();
    setup.mockInput.pressKey("y");
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("y");
    setup.renderer.destroy();
  });
});

describe("answering with text kept (review round 2)", () => {
  // Before: once text was kept, only Esc (reject) or deleting the text led
  // on; Down then Enter was ignored, so allowing cost the person the message.
  it("an arrow then Enter answers the marked row and the text stays in the draft", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    await setup.mockInput.typeText("also check the header");
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("\u2191/\u2193 then Enter answers");
    settleCardGuardForTests(); // the typing gap has passed
    setup.mockInput.pressArrow("down");
    await settle(setup);
    let frame = setup.captureCharFrame();
    expect(frame).toContain("> [a then Enter] Always this session");
    expect(frame).toContain("Enter grants ALWAYS this session");
    setup.mockInput.pressArrow("up");
    await settle(setup);
    frame = setup.captureCharFrame();
    expect(frame).toContain("> [y] Allow once");
    expect(frame).toContain('check the header" stays in the composer \u00b7 Enter allows once');
    expect(answers(calls)).toEqual([]);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    expect(workspace.chatDraft).toBe("also check the header");
    setup.renderer.destroy();
  });

  it("without an arrow, Enter right after the text answers nothing", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    await setup.mockInput.typeText("actually wait");
    setup.mockInput.pressEnter();
    await settle(setup);
    settleCardGuardForTests();
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("actually wait");
    setup.renderer.destroy();
  });

  it("an arrow and Enter inside the typing burst answer nothing; a letter after the arrow is text", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    await setup.mockInput.typeText("wait");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup);
    settleCardGuardForTests();
    setup.mockInput.pressEnter(); // the mark is gone with the new text
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("waity");
    expect(setup.captureCharFrame()).toContain("> [y] Allow once");
    setup.renderer.destroy();
  });

  it("a capital first letter is kept as typed", async () => {
    // Before: "Actually" came back as "actually" (the marking `a` was
    // re-inserted as a literal lowercase letter).
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    setup.mockInput.pressKey("A", { shift: true });
    await setup.mockInput.typeText("ctually Wait");
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("Actually Wait");
    setup.renderer.destroy();
  });

  it("pasted text answers nothing and is kept for the composer", async () => {
    // Before: a paste at the card was dropped without a trace.
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    await setup.mockInput.pasteBracketedText("yes and also the header");
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    expect(workspace.chatDraft).toBe("yes and also the header");
    expect(setup.captureCharFrame()).toContain("text kept");
    expect(approvalCardPaste("")).toBe(false);
    setup.renderer.destroy();
  });
});

describe("a resize while the card waits (review round 2)", () => {
  it("a narrower terminal wraps the command again: nothing is cut", async () => {
    // Before: the rows kept the wrap of the old width and were cut at the
    // new edge, with the card still approvable.
    const command = Array.from({ length: 9 }, (_, i) => `part${i + 1}-abcde`).join(" ");
    const { setup } = await withCard(`Run shell command: echo ${command}`, [100, 40]);
    // Every character of the command is in the frame (wrapped rows joined).
    const shown = () => setup.captureCharFrame().replace(/[\u2500-\u257f\s]/g, "");
    const whole = `echo ${command}`.replace(/\s/g, "");
    expect(shown()).toContain(whole);
    setup.resize(50, 40);
    await settle(setup, 250);
    expect(setup.captureCharFrame().split("\n")[0]!.length).toBe(50);
    expect(shown()).toContain(whole);
    setup.renderer.destroy();
  });
});

describe("a word that starts with `a` (review round 1)", () => {
  // On the first fix `a` only marked the row, so the next letter was read
  // unguarded: "ay caramba" allowed the call, "and also…" opened the
  // feedback stage and sent a clipped note, "are you sure" rejected.
  for (const text of ["ay caramba", "and also check the header", "are you sure"]) {
    it(`'${text}' typed in one go answers nothing and is kept whole`, async () => {
      const { setup, calls } = await withCard();
      settleCardGuardForTests();
      await setup.mockInput.typeText(text);
      await settle(setup);
      expect(answers(calls)).toEqual([]);
      expect(workspace.toolApproval).not.toBeNull();
      expect(workspace.chatDraft).toBe(text);
      const frame = setup.captureCharFrame();
      // No feedback stage, and the standing grant is not left marked.
      expect(frame).not.toContain("Rejecting this call");
      expect(frame).toContain("> [y] Allow once");
      setup.mockInput.pressEnter();
      await settle(setup);
      expect(answers(calls)).toEqual([]);
      setup.renderer.destroy();
    });
  }

  it("`a` then Enter still grants the session (Enter is not text)", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    setup.mockInput.pressKey("a");
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(always)"]);
    setup.renderer.destroy();
  });
});

describe("a card too short for its option rows (review round 1)", () => {
  // 10 rows: the option rows of a one-line command stay down to 11 rows
  // (rubric-28: at 12 the card kept six blank rows and folded its answers
  // into one line); below that the one line names every key.
  it("80x12: a one-line command keeps its option rows, and no blank rows", async () => {
    const { setup } = await withCard("Run shell command: echo fixture-approval-probe", [80, 12]);
    const rows = setup.captureCharFrame().split("\n");
    const at = (text: string) => rows.findIndex((row) => row.includes(text));
    for (const text of ["> [y] Allow once", "[a then Enter] Always", "[n] Reject with feedback", "[r/Esc] Reject", "Enter answers"]) {
      expect(at(text)).toBeGreaterThan(0);
    }
    // The command, one blank row, then the answers: nothing in between.
    expect(at("> [y] Allow once") - at("echo fixture-approval-probe")).toBe(2);
    expect(at("F12 help")).toBeGreaterThan(at("Enter answers"));
    setup.renderer.destroy();
  });

  it("80x10: after typed text the one line still names every answer key", async () => {
    const { setup, calls } = await withCard("Run shell command: echo fixture-approval-probe", [80, 10]);
    const before = setup.captureCharFrame();
    expect(before).not.toContain("[y] Allow once");
    for (const key of ["y/Enter once", "a+Enter always", "n feedback", "r/Esc reject"]) expect(before).toContain(key);
    settleCardGuardForTests();
    await setup.mockInput.typeText("hm");
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    const frame = setup.captureCharFrame();
    expect(frame).toContain('Kept "hm" · Bksp, then y a+Enter n r · Esc rejects');
    setup.renderer.destroy();
  });

  it("every hint names the answer keys at every width", () => {
    // The key groups as written (review round 2: single letters also occur
    // in the hint's ordinary words, so `toContain("n")` proved nothing).
    for (const width of [30, 32, 36, 44, 60, 72, 112, 200]) {
      for (const reason of ["text", "guard"] as const) {
        const hint = approvalHint(ALL, reason, { width, typed: "wait" });
        expect(hint.length).toBeLessThanOrEqual(width);
        expect(hint).toMatch(/y \/ a\+Enter \/ n \/ r\b|y a\+Enter n r\b/);
        expect(hint).toContain("Esc");
      }
      for (const reason of ["unread", "shown"] as const) {
        const hint = approvalHint(ALL, reason, { width });
        expect(hint.length).toBeLessThanOrEqual(width);
        expect(hint).toMatch(/n r\/Esc/);
        expect(hint).toMatch(/y or Enter|y\/Enter/);
        const standing = approvalHint(ALL, reason, { width, selected: "always" });
        expect(standing.length).toBeLessThanOrEqual(width);
        expect(standing).toMatch(/n r\/Esc/);
        expect(standing).toMatch(/Enter (again )?grants ALWAYS|Enter ?= ?ALWAYS/);
        expect(standing).toMatch(/y allows once|y once|ALWAYS y n r\/Esc/);
      }
    }
    expect(approvalHint(ALL, "unread", { width: 36, selected: "always" })).toBe("PgDn \u00b7 Enter=ALWAYS y n r/Esc");
    expect(approvalHint(ALL, "text", { width: 30, typed: "wait" })).toBe("Kept \u00b7 Bksp, y a+Enter n r Esc");
    expect(approvalHint(ALL, "guard", { width: 30 })).toBe("Again: y a+Enter n r Esc");
    expect(approvalHint(["once", "reject"], "text", { width: 60, typed: "wait" })).not.toContain("a+Enter");
  });

  it("with the standing grant marked the legend keeps the words of the other keys (review round 2)", () => {
    // Before: `Enter=ALWAYS \u00b7 y \u00b7 a+Enter \u00b7 n \u00b7 r/Esc \u00b7 PgDn +13` at 80 columns
    // (y, n and r without a word), and cut before n and r/Esc on narrow cards.
    const standing = { selected: "always" as const, unread: 13, total: 18 };
    expect(approvalLegend(ALL, { width: 72, ...standing })).toBe(
      "Enter = ALWAYS \u00b7 y once \u00b7 n feedback \u00b7 r/Esc reject \u00b7 PgDn 13 more rows",
    );
    expect(approvalLegend(ALL, { width: 36, ...standing })).toBe("Enter=ALWAYS y n r/Esc PgDn+13");
    expect(approvalLegend(ALL, { width: 36, selected: "always" })).toBe("Enter=ALWAYS \u00b7 y \u00b7 n \u00b7 r/Esc");
    expect(approvalLegend(ALL, { width: 36, unread: 13, total: 18 })).toBe("y/Enter a+Enter n r/Esc PgDn+13");
  });

  it("the rows-hidden legend names Enter with the row it answers", () => {
    for (const width of [40, 72, 200]) {
      expect(approvalLegend(ALL, { width })).toContain("y/Enter");
      const standing = approvalLegend(ALL, { width, selected: "always" });
      expect(standing).toMatch(/^Enter ?= ?ALWAYS/);
      expect(standing).not.toContain("y/Enter");
    }
    // 80 columns with rows unread: the keys keep their words.
    expect(approvalLegend(ALL, { width: 72, unread: 6, total: 18 })).toBe(
      "y/Enter once · a+Enter always · n feedback · r/Esc reject · PgDn +6",
    );
  });
});

describe("the standing grant", () => {
  it("on a long command, the hint after `a` + Enter says Enter grants the session", async () => {
    const { setup, calls } = await withCard(`Run shell command: ${LONG}`);
    await settle(setup, 250);
    settleCardGuardForTests();
    setup.mockInput.pressKey("a");
    await settle(setup, 450);
    setup.mockInput.pressEnter();
    await settle(setup, 250);
    expect(answers(calls)).toEqual([]);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Enter again grants ALWAYS this session · y allows once");
    expect(frame).not.toContain("y or Enter allows");
    settleCardGuardForTests(); // the person read the rows just shown
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(always)"]);
    setup.renderer.destroy();
  });

  it("the read hints differ by the marked row", () => {
    expect(approvalHint(ALL, "unread", { width: 200 })).toContain("then y or Enter allows");
    expect(approvalHint(ALL, "unread", { width: 200, selected: "always" })).toContain("then Enter grants ALWAYS this session · y allows once");
    expect(approvalHint(ALL, "shown", { width: 60, selected: "always" })).toContain("Enter = ALWAYS · y once");
  });

  it("`a` alone grants nothing: it marks the row, Enter confirms", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    setup.mockInput.pressKey("a");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    expect(setup.captureCharFrame()).toContain("> [a then Enter] Always this session");
    settleCardGuardForTests();
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(always)"]);
    setup.renderer.destroy();
  });

  it("Enter answers the preselected row: once", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    setup.renderer.destroy();
  });

  it("the arrows mark a row; Enter on 'Reject' rejects", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    for (let i = 0; i < 3; i += 1) setup.mockInput.pressArrow("down");
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("> [r/Esc] Reject");
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(reject)"]);
    setup.renderer.destroy();
  });
});

describe("one set of words (rubric-12)", () => {
  it("rows, legends and help agree: n is reject with feedback, r/Esc is reject", () => {
    expect(approvalRows(ALL)).toEqual(["once", "always", "feedback", "reject"]);
    expect(approvalRows(["once", "reject"])).toEqual(["once", "feedback", "reject"]);
    expect(APPROVAL_ROW_TEXT.feedback).toStartWith("[n] Reject with feedback");
    expect(APPROVAL_ROW_TEXT.reject).toStartWith("[r/Esc] Reject");
    const legend = approvalLegend(ALL, { width: 200 });
    expect(legend).toBe("y/Enter allow once · a then Enter always this session · n reject with feedback · r/Esc reject");
    const help = HELP_CHORDS.map((row) => `${row.key} ${row.meaning}`).join("\n");
    expect(help).toContain("allow once / reject with feedback / reject");
    expect(help).toContain("always this session");
    expect(help).not.toContain("always this project");
    expect(help).not.toContain("y·a·p·n·r");
  });

  it("a narrow legend drops words, never a key, and says what is unread", () => {
    for (const width of [20, 50, 76, 200]) {
      const legend = approvalLegend(ALL, { width, unread: 3, total: 18 });
      for (const key of ["y", "a", "Enter", "n", "r/Esc", "PgDn"]) expect(legend).toContain(key);
      expect(legend).toContain("3");
    }
    expect(approvalLegend(ALL, { width: 76, unread: 3, total: 18 }).length).toBeLessThanOrEqual(76);
    expect(approvalLegend(ALL, { width: 200, selected: "always" })).toStartWith("Enter = ALWAYS this session");
    expect(approvalRowsLegend({ width: 200 })).toBe("↑/↓ mark a row · Enter answers the marked row");
    expect(approvalLegend(["once", "reject"], { width: 200 })).not.toContain("always");
  });

  it("the feedback stage says, before sending, that the note goes with a rejection", async () => {
    expect(feedbackPrompt(200)).toContain("Rejecting this call");
    expect(feedbackPrompt(60)).toContain("Rejecting");
    const { setup, calls } = await withCard();
    settleCardGuardForTests();
    setup.mockInput.pressKey("n");
    await settle(setup, LETTER_WAIT_MS);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Reject with feedback");
    expect(frame).toContain("Rejecting this call");
    // The answer rows are gone: nothing on the card offers "allow" now.
    expect(frame).not.toContain("Allow once");
    expect(answers(calls)).toEqual([]);
    setup.renderer.destroy();
  });

  it("80x24: the option rows stay on screen with every key", async () => {
    const { setup } = await withCard("Run shell command: echo fixture-approval-probe", [80, 24]);
    const frame = setup.captureCharFrame();
    for (const text of ["> [y] Allow once", "[a then Enter] Always", "[n] Reject with feedback", "[r/Esc] Reject", "Enter answers"]) {
      expect(frame).toContain(text);
    }
    expect(tightShowsRows(24, 4)).toBe(true);
    // A long command at 12 rows: the one line names the keys instead.
    expect(tightShowsRows(12, 4)).toBe(false);
    expect(tightShowsRows(12, 4, 0, 1)).toBe(true);
    expect(tightShowsRows(10, 4, 0, 1)).toBe(false);
    setup.renderer.destroy();
  });
});

describe("a command with rows not shown yet (rubric-13)", () => {
  it("the marker says what is unread and changes when scrolled", () => {
    const start = previewRead(0, 12, 18);
    expect(start).toEqual({ first: 1, last: 12, total: 18, seen: 12, unread: 6 });
    expect(previewMarker(start)).toContain("rows 1–12 of 18 · 6 not shown yet");
    const end = previewRead(6, 12, 18, start.seen);
    expect(end.unread).toBe(0);
    expect(previewMarker(end)).toContain("rows 7–18 of 18 · every row has been shown");
    // Scrolling back up does not make read rows unread again.
    expect(previewRead(0, 12, 18, end.seen).unread).toBe(0);
  });

  it("y and Enter do not allow before the end was shown: the first press scrolls", async () => {
    const { setup, calls } = await withCard(`Run shell command: ${LONG}`);
    await settle(setup, 250);
    settleCardGuardForTests();
    expect(setup.captureCharFrame()).toContain("rows 1–12 of 18 · 6 not shown yet");
    setup.mockInput.pressKey("y");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual([]);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("long-cmd-line-18");
    expect(frame).toContain("every row has been shown");
    expect(frame).toContain("the rest of the command is on screen now");
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    setup.renderer.destroy();
  });

  it("a double press does not allow rows shown a moment ago (review round 2)", async () => {
    // Before: y, y 100 ms apart ran the tool; the second y allowed rows
    // that had been on screen for a tenth of a second.
    const { setup, calls } = await withCard(`Run shell command: ${LONG}`);
    await settle(setup, 250);
    // 2027-01-01: a lone letter answers when its window ends, so the two
    // presses are each followed by the end of their window (by hand: two
    // `y` inside one window are text now, which is tested further down).
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup, 50);
    clock.elapse();
    await settle(setup, 50);
    setup.mockInput.pressKey("y");
    await settle(setup, 50);
    clock.elapse();
    await settle(setup, 50);
    setLetterTimerForTests(null);
    setup.mockInput.pressEnter();
    await settle(setup, 100);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    expect(workspace.chatDraft ?? "").toBe("");
    expect(setup.captureCharFrame()).toContain("the rest of the command is on screen now");
    await settle(setup, 650); // the real guard runs out
    setup.mockInput.pressKey("y");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    setup.renderer.destroy();
  });

  it("rejecting never waits for the rows", async () => {
    const { setup, calls } = await withCard(`Run shell command: ${LONG}`);
    await settle(setup, 250);
    settleCardGuardForTests();
    setup.mockInput.pressKey("r");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual(["respondApproval(reject)"]);
    setup.renderer.destroy();
  });
});

describe("the key model", () => {
  const ctx = { selected: "once" as const, guarded: false, printable: true };
  it("a guarded key is text or nothing, never an answer; Esc always rejects", () => {
    const guarded = { ...ctx, guarded: true };
    for (const key of ["y", "a", "n", "r", "x"]) expect(approvalKeyAction(key, ALL, guarded)).toEqual({ kind: "text" });
    expect(approvalKeyAction("return", ALL, { ...guarded, printable: false })).toEqual({ kind: "ignored" });
    expect(approvalKeyAction("escape", ALL, { ...guarded, printable: false })).toEqual({ kind: "answer", decision: "reject" });
  });
  it("with the option rows hidden the arrows are the scroll's, not a mark", () => {
    expect(approvalKeyAction("down", ALL, { ...ctx, printable: false, rowsHidden: true })).toEqual({ kind: "pass" });
    expect(approvalKeyAction("down", ALL, { ...ctx, printable: false })).toEqual({ kind: "select", row: "always" });
  });
  it("`a` on a per-call card is text; hints name the keys and fit the width", () => {
    expect(approvalKeyAction("a", ["once", "reject"], ctx)).toEqual({ kind: "text" });
    expect(approvalHint(ALL, "text", { width: 60, typed: "wait" }).length).toBeLessThanOrEqual(60);
    expect(approvalHint(ALL, "text", { width: 200, typed: "wait" })).toContain('"wait"');
    expect(approvalHint(ALL, "guard", { width: 200 })).toContain("y / a+Enter / n / r");
  });
});

describe("a sentence that starts with an answer letter, typed at a card that was read (verifier, 2027-01-01)", () => {
  // On b1eb606fa: two seconds after the card appeared, "you should not"
  // gave "approved once" and the tool ran with "ou should not" in the
  // composer; "run it later" rejected; "no stop" opened the feedback stage
  // holding "o stop". The opening guard was over, so the first letter was
  // an answer.
  afterEach(() => setLetterTimerForTests(null));

  for (const text of ["you should not", "yes but", "run it later", "no stop", "Run it later", "a b"]) {
    it(`'${text}' answers nothing and is kept whole`, async () => {
      const { setup, calls } = await withCard();
      const clock = manualLetterWindow();
      settleCardGuardForTests(); // the card was read, nobody is typing
      await setup.mockInput.typeText(text);
      await settle(setup);
      clock.elapse(); // nothing is left to fire
      await settle(setup);
      expect(answers(calls)).toEqual([]);
      expect(workspace.toolApproval).not.toBeNull();
      expect(workspace.chatDraft).toBe(text);
      const frame = setup.captureCharFrame();
      expect(frame).not.toContain("Rejecting this call");
      expect(frame).toContain("Not answered, text kept");
      expect(frame).toContain("> [y] Allow once");
      // The Enter that was meant to send the sentence answers nothing.
      setup.mockInput.pressEnter();
      await settle(setup);
      expect(answers(calls)).toEqual([]);
      setup.renderer.destroy();
    });
  }

  it("the window is one constant, about a third of a second", async () => {
    const { setup } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup);
    expect(LETTER_WINDOW_MS).toBe(350);
    expect(clock.asked).toEqual([LETTER_WINDOW_MS]);
    setup.renderer.destroy();
  });

  it("a single `y` approves once when the window ends, with no extra key", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup);
    expect(answers(calls)).toEqual([]); // inside the window: not yet
    expect(clock.waiting()).toBe(true);
    clock.elapse();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    expect(workspace.chatDraft ?? "").toBe("");
    setup.renderer.destroy();
  });

  it("a single `r` rejects, after the window", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("r");
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    clock.elapse();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(reject)"]);
    setup.renderer.destroy();
  });

  it("a single `n` opens the feedback stage, after the window", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("n");
    await settle(setup);
    expect(setup.captureCharFrame()).not.toContain("Rejecting this call");
    clock.elapse();
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("Rejecting this call");
    expect(answers(calls)).toEqual([]);
    setup.renderer.destroy();
  });

  it("Enter inside the window takes the letter at once: `r` Enter rejects, never allows", async () => {
    const { setup, calls } = await withCard();
    manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("r");
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(reject)"]);
    setup.renderer.destroy();
  });

  it("Backspace inside the window takes the letter back", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    setup.mockInput.pressBackspace();
    await settle(setup);
    expect(clock.waiting()).toBe(false);
    clock.elapse();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft ?? "").toBe("");
    expect(workspace.toolApproval).not.toBeNull();
    setup.renderer.destroy();
  });

  it("an arrow, Ctrl+U or Tab inside the window takes the letter back: it allows nothing", async () => {
    const presses: ((m: Awaited<ReturnType<typeof withCard>>["setup"]["mockInput"]) => void)[] = [
      (m) => m.pressArrow("down"),
      (m) => m.pressArrow("left"),
      (m) => m.pressKey("u", { ctrl: true }),
      (m) => m.pressTab(),
    ];
    for (const press of presses) {
      const { setup, calls } = await withCard();
      const clock = manualLetterWindow();
      settleCardGuardForTests();
      setup.mockInput.pressKey("y");
      press(setup.mockInput);
      await settle(setup);
      clock.elapse();
      await settle(setup);
      expect(answers(calls)).toEqual([]);
      expect(workspace.toolApproval).not.toBeNull();
      setup.renderer.destroy();
    }
  });

  it("a key already waiting when a busy frame runs past the window still comes first", async () => {
    const { setup, calls } = await withCard();
    settleCardGuardForTests(); // the real timer
    setup.mockInput.pressKey("y");
    setTimeout(() => setImmediate(() => setup.mockInput.pressKey("o")), LETTER_WINDOW_MS - 20);
    Bun.sleepSync(LETTER_WINDOW_MS + 100); // both are due in the same turn
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("yo");
    setup.renderer.destroy();
  });

  it("Esc inside the window rejects, and the letter allows nothing", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    setup.mockInput.pressEscape();
    await settle(setup);
    clock.elapse();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(reject)"]);
    setup.renderer.destroy();
  });

  it("a paste inside the window is text, with the letter before it", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup);
    await setup.mockInput.pasteBracketedText("es but check the header");
    await settle(setup);
    clock.elapse();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("yes but check the header");
    setup.renderer.destroy();
  });

  it("a letter held on one card never answers the next card", async () => {
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup);
    setWorkspace("toolApproval", { id: "t2", tool: "shell_exec", description: "Run shell command: rm -rf build", options: [...ALL] });
    await settle(setup);
    clock.elapse();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval?.id).toBe("t2");
    setup.renderer.destroy();
  });

  it("a word that starts with `a`, typed slowly, keeps its first letter", async () => {
    // Before: `a` marked the row, and a letter more than 400 ms later was
    // kept without it ("ctually").
    const { setup, calls } = await withCard();
    const clock = manualLetterWindow();
    settleCardGuardForTests();
    setup.mockInput.pressKey("A", { shift: true });
    await settle(setup);
    clock.elapse(); // the window ended: the row is marked
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("> [a then Enter] Always this session");
    settleCardGuardForTests(); // a slow typist: no burst
    setup.mockInput.pressKey("c");
    await settle(setup);
    expect(workspace.chatDraft).toBe("Ac");
    expect(setup.captureCharFrame()).toContain("> [y] Allow once");
    expect(answers(calls)).toEqual([]);
    setup.renderer.destroy();
  });

  it("`a`, a pause, then `y` / `n` / `r` is a word, not an answer", async () => {
    for (const letter of ["y", "n", "r"]) {
      const { setup, calls } = await withCard();
      const clock = manualLetterWindow();
      settleCardGuardForTests();
      setup.mockInput.pressKey("a");
      await settle(setup);
      clock.elapse();
      await settle(setup);
      settleCardGuardForTests();
      setup.mockInput.pressKey(letter);
      await settle(setup);
      clock.elapse();
      await settle(setup);
      expect(answers(calls)).toEqual([]);
      expect(workspace.chatDraft).toBe(`a${letter}`);
      expect(setup.captureCharFrame()).not.toContain("Rejecting this call");
      setup.renderer.destroy();
    }
  });
});
