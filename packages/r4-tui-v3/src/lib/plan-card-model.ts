/**
 * The plan card's model (UX review 2026-12-30, decision D1): its rows, what
 * a key does, and how it fits a terminal. Pure: the card (components/
 * plan-card) and the composer's key chain (components/chat-card-keys) both
 * read it.
 *
 * The composer stays live under a waiting plan (the next message revises
 * the plan), so NO letter answers the card: a letter is the start of a
 * sentence ("also check…", "more detail…"). The card is answered with
 * ↑/↓ and Enter on an empty composer, Esc, or a click. The marked row
 * starts on the narrowest choice; autopilot is its own row, taken only by
 * marking it and pressing Enter.
 */

import { chromeRowsSaved } from "./chat-chrome";

export type PlanRow = "ask" | "auto" | "edit" | "keep";

/** Top to bottom; the first is preselected. */
export const PLAN_ROWS: readonly PlanRow[] = ["ask", "auto", "edit", "keep"];

/** Row text, widest first; a narrow card takes the next shorter one. */
const ROW_TEXT: Record<PlanRow, string[]> = {
  ask: ["Run the plan, ask me before each tool (mode: chat)", "Run it, ask before each tool", "Run, ask each tool"],
  auto: [
    "Run the plan on autopilot: tools run without asking (mode: autopilot)",
    "Run it on autopilot: tools run without asking",
    "Run on autopilot",
  ],
  edit: ["Edit my request: put it back in the composer, nothing runs", "Edit my request (nothing runs)", "Edit my request"],
  keep: ["Keep planning: nothing runs (Esc)", "Keep planning (Esc)", "Keep planning"],
};

function firstFitting(variants: readonly string[], width: number): string {
  return variants.find((line) => line.length <= width) ?? variants[variants.length - 1]!;
}

/** One row's text for `width` cells (the 2-cell mark is not counted). */
export function planRowText(row: PlanRow, width: number): string {
  return firstFitting(ROW_TEXT[row], width);
}

/** The key line: every key at every width, fewer words when narrow.
 * With text in the composer every key is the composer's (planKeyAction),
 * so the line then says what Enter and Esc do to that text, and how to get
 * back to answering the card. */
export function planLegend(width: number, draftEmpty = true): string {
  if (!draftEmpty) {
    return firstFitting(
      [
        "Enter sends your message and changes the plan \u00b7 Esc clears it \u00b7 with an empty composer \u2191/\u2193 and Enter answer the card",
        "Enter sends your message \u00b7 Esc clears it \u00b7 empty composer: \u2191/\u2193 Enter answer the card",
        "Enter sends your message \u00b7 Esc clears it \u00b7 empty: \u2191/\u2193 Enter answer",
        "Enter sends \u00b7 Esc clears \u00b7 empty: \u2191\u2193 Enter",
        "Enter sends \u00b7 Esc clears",
      ],
      width,
    );
  }
  return firstFitting(
    [
      "\u2191/\u2193 mark a row \u00b7 Enter confirms it \u00b7 Esc keeps planning \u00b7 or type a message to change the plan",
      "\u2191/\u2193 mark \u00b7 Enter confirms \u00b7 Esc keeps planning \u00b7 or type to change the plan",
      "\u2191/\u2193 mark \u00b7 Enter confirms \u00b7 Esc keeps planning",
      "\u2191\u2193 Enter \u00b7 Esc keep",
    ],
    width,
  );
}

/** The composer's placeholder while a plan waits. */
export const PLAN_PLACEHOLDER = "Plan waiting: Enter confirms the marked row, or type to change it";

/** Shown in place of the key line when a key was not taken as an answer. */
export const PLAN_GUARD_HINT = "Not answered: the card had just appeared. Enter again confirms the marked row";

/** The guard hint for `width` cells: fewer words when narrow, Enter always. */
export function planGuardHint(width: number): string {
  return firstFitting(
    [PLAN_GUARD_HINT, "Not answered: the card just appeared. Enter again confirms", "Just appeared: press Enter again", "Enter again"],
    width,
  );
}

/** Shift+Tab while a plan waits changes no mode (2027-01-01: one press
 * cleared the pending plan and a second reached autopilot with no
 * question). The card's own rows are the way to a mode: "ask" runs in
 * chat, autopilot is its own row, Esc keeps planning. (The key is bound
 * on an empty composer only, so the line never competes with a draft.) */
export function planModeHint(width: number): string {
  return firstFitting(
    [
      "Mode not changed: a plan is waiting. \u2191/\u2193 mark a row \u00b7 Enter confirms it (autopilot is its own row) \u00b7 Esc keeps planning",
      "Mode not changed: a plan is waiting \u00b7 \u2191/\u2193 mark \u00b7 Enter confirms \u00b7 Esc keeps planning",
      "Mode not changed \u00b7 \u2191/\u2193 mark \u00b7 Enter confirms \u00b7 Esc keeps",
      "\u2191\u2193 Enter \u00b7 Esc keep",
    ],
    width,
  );
}

/** What one key does while the card waits. */
export type PlanKeyAction =
  /** Enter on the marked row. */
  | { kind: "confirm"; row: PlanRow }
  | { kind: "select"; row: PlanRow }
  /** Enter too soon after the card appeared: the hint, nothing else. */
  | { kind: "ignored" }
  /** The composer's key (text, history, Esc on a draft…). */
  | { kind: "pass" };

export interface PlanKeyContext {
  selected: PlanRow;
  /** The composer holds no text. */
  draftEmpty: boolean;
  /** lib/card-guard: the card just appeared, or the key continues typing. */
  guarded: boolean;
}

const STEP: Record<string, number> = { up: -1, down: 1 };
const ENTER = new Set(["return", "enter"]);

function stepRow(from: PlanRow, delta: number): PlanRow {
  const at = Math.max(0, PLAN_ROWS.indexOf(from));
  return PLAN_ROWS[Math.min(PLAN_ROWS.length - 1, Math.max(0, at + delta))]!;
}

/** Decide one key. With text in the composer every key is the composer's
 * (Enter sends the message, Esc clears it). On an empty composer the
 * arrows mark a row, Esc keeps planning and Enter confirms the marked row,
 * unless the card is guarded. */
export function planKeyAction(name: string, ctx: PlanKeyContext): PlanKeyAction {
  const key = (name ?? "").toLowerCase();
  if (!ctx.draftEmpty) return { kind: "pass" };
  if (key in STEP) return { kind: "select", row: stepRow(ctx.selected, STEP[key]!) };
  if (key === "escape") return { kind: "confirm", row: "keep" };
  if (!ENTER.has(key)) return { kind: "pass" };
  return ctx.guarded ? { kind: "ignored" } : { kind: "confirm", row: ctx.selected };
}

/** Rows the chat column spends around the card at its tightest: tab strip,
 * status bar, panel padding (2), title and its gap (2), the gap under the
 * card, the composer (3). */
export const PLAN_CHROME_ROWS = 11;
/** Heading + the four rows + the key line. */
export const PLAN_FIXED_ROWS = 2 + PLAN_ROWS.length;
/** Plan text rows a roomy card shows at most. */
export const PLAN_TEXT_MAX_ROWS = 8;
/** Below this many terminal rows the composer's hint and receipt rows
 * yield to a waiting plan card (two rows and their gaps). */
export const PLAN_ROOMY_ROWS = 30;
const HINT_ROWS = 4;

/** Do the composer's hint rows yield to the card at this height? */
export function planHidesHints(termRows: number): boolean {
  return termRows < PLAN_ROOMY_ROWS;
}

export interface PlanCardLayout {
  /** Blank rows above and below the content (0 or 1). */
  padding: number;
  /** The request line is shown. */
  request: boolean;
  /** Rows for the plan's text (0: only the choices fit). */
  textRows: number;
}

/** How the card spends a terminal of `termRows`: the heading, every choice
 * and the key line always; then, as room allows, three rows of the plan's
 * text, the request line, the padding, two rows for the transcript above,
 * and more of the plan's text. */
export function planCardLayout(termRows: number): PlanCardLayout {
  const hints = planHidesHints(termRows) ? 0 : HINT_ROWS;
  // A short terminal has no title, padding or blank rows and a one-row
  // message box (lib/chat-chrome): those rows are the card's.
  let spare = termRows - (PLAN_CHROME_ROWS - chromeRowsSaved(termRows)) - hints - PLAN_FIXED_ROWS;
  const take = (rows: number): number => {
    const got = Math.max(0, Math.min(rows, spare));
    spare -= got;
    return got;
  };
  const text = take(3);
  const request = take(1) === 1;
  const padding = take(2) === 2 ? 1 : 0;
  take(2);
  return { padding, request, textRows: text + take(PLAN_TEXT_MAX_ROWS - 3) };
}

/** Wrap the plan's text to `width` cells and keep `rows` of it; a cut
 * names what is left and where it is. */
export function planTextRows(text: string, width: number, rows: number): string[] {
  if (rows <= 0) return [];
  const lines = wrapPlain(text, Math.max(8, width));
  if (lines.length <= rows) return lines;
  const kept = lines.slice(0, Math.max(0, rows - 1));
  const more = lines.length - kept.length;
  return [...kept, `\u2026 ${more} more ${more === 1 ? "line" : "lines"}: the whole plan is in the message above (PgUp)`];
}

function wrapLine(line: string, width: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > width) {
    const cut = rest.lastIndexOf(" ", width);
    const at = cut > width / 2 ? cut : width;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  out.push(rest);
  return out;
}

/** Non-empty lines of `text`, word-wrapped. */
export function wrapPlain(text: string, width: number): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => wrapLine(line, width));
}
