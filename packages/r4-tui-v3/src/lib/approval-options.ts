/**
 * ADR-104 D-3: the answers an approval card offers. The companion says which
 * (`options` on the approval_request line); the console renders them and
 * never answers an ask by itself.
 *
 *   once     this call
 *   always   this tool for the session (the companion remembers)
 *   reject   this call; the agent is told the user said no
 *
 * Amendment 1 (2026-11-03): "always this project" (`p`) is gone — one
 * keypress wrote a durable, argument-blind rule; standing rules are
 * deliberate configuration (~/.config/r4/permissions.json, /settings rules).
 */

export type ApprovalOption = "once" | "always" | "reject";

export const ALL_APPROVAL_OPTIONS: readonly ApprovalOption[] = ["once", "always", "reject"];

/** Per-call answers only: a never-auto or fenced ask. */
export const PER_CALL_OPTIONS: readonly ApprovalOption[] = ["once", "reject"];

const KNOWN = new Set<string>(ALL_APPROVAL_OPTIONS);

export function isApprovalOption(value: unknown): value is ApprovalOption {
  return typeof value === "string" && KNOWN.has(value);
}

/** What a card built without `options` derives them from (an older bridge,
 * a remote sandbox intent, a test). */
export interface LegacyApprovalHints {
  options?: readonly unknown[];
  sessionApprovalAllowed?: boolean;
  neverAuto?: boolean;
  fenced?: boolean;
}

/** The server's list, filtered to known words, in canonical order; `once`
 * and `reject` are always there (a person can always answer per call). */
function fromServerList(list: readonly unknown[]): ApprovalOption[] {
  const offered = new Set(list.filter(isApprovalOption));
  offered.add("once");
  offered.add("reject");
  return ALL_APPROVAL_OPTIONS.filter((o) => offered.has(o));
}

/** The options of one ask: the server's word when it sent one, else derived
 * as an older bridge meant it (ADR-104 D-3). */
export function approvalOptionsOf(hints: LegacyApprovalHints): ApprovalOption[] {
  if (Array.isArray(hints.options)) return fromServerList(hints.options);
  const perCall = hints.sessionApprovalAllowed === false || hints.neverAuto === true || hints.fenced === true;
  return perCall ? [...PER_CALL_OPTIONS] : [...ALL_APPROVAL_OPTIONS];
}

/** A card's options; a card written without them (a raw store write in an
 * older test, a pre-ADR-104 snapshot) derives them like an older bridge. */
export function cardOptions(card: {
  options?: readonly unknown[];
  sessionApprovalAllowed?: boolean;
  neverAuto?: boolean;
  fenceReason?: string;
}): ApprovalOption[] {
  if (Array.isArray(card.options)) return fromServerList(card.options);
  return approvalOptionsOf({
    sessionApprovalAllowed: card.sessionApprovalAllowed,
    neverAuto: card.neverAuto,
    fenced: Boolean(card.fenceReason),
  });
}

/** Remote (sandbox) intents answer through session.venue_decide, which takes
 * once | always | reject. */
export function remoteApprovalOptions(fenced: boolean): ApprovalOption[] {
  return fenced ? [...PER_CALL_OPTIONS] : ["once", "always", "reject"];
}

/** Keys that answer a card by themselves. A standing grant is not here
 * (UX review 2026-12-30, D1): `a` only marks the "always this session"
 * row and Enter confirms it; Enter answers the marked row, which starts
 * on "once". */
const KEY_DECISIONS: Record<string, ApprovalOption> = {
  y: "once",
  r: "reject",
  escape: "reject",
};

/** The answer a single key gives, or null when the key is not an answer
 * (`a`, Enter: see approvalKeyAction) or its option is not offered.
 * `n` is not here: it opens the reject-with-feedback stage. */
export function decisionForKey(name: string, options: readonly ApprovalOption[]): ApprovalOption | null {
  const decision = KEY_DECISIONS[(name ?? "").toLowerCase()];
  if (!decision) return null;
  return options.includes(decision) ? decision : null;
}

/** The rows of a card, top to bottom: the answers plus "reject with
 * feedback". One set of words for the card, the tight legend and the help. */
export type ApprovalRow = "once" | "always" | "feedback" | "reject";

export function approvalRows(options: readonly ApprovalOption[]): ApprovalRow[] {
  return options.includes("always") ? ["once", "always", "feedback", "reject"] : ["once", "feedback", "reject"];
}

/** Row text. The key comes first, so a narrow card cuts words, never the
 * key (D1). */
export const APPROVAL_ROW_TEXT: Record<ApprovalRow, string> = {
  once: "[y] Allow once: this call only",
  always: "[a then Enter] Always this session: every call of this tool until the session ends",
  feedback: "[n] Reject with feedback: tell R4 what to do instead",
  reject: "[r/Esc] Reject",
};

/** What a row does when it is confirmed (Enter, click). */
export type ApprovalRowAction = { kind: "answer"; decision: ApprovalOption } | { kind: "feedback" };

const ROW_ACTIONS: Record<ApprovalRow, ApprovalRowAction> = {
  once: { kind: "answer", decision: "once" },
  always: { kind: "answer", decision: "always" },
  feedback: { kind: "feedback" },
  reject: { kind: "answer", decision: "reject" },
};

export function approvalRowAction(row: ApprovalRow): ApprovalRowAction {
  return ROW_ACTIONS[row];
}

/** What one key press does on a waiting card. */
export type ApprovalKeyAction =
  | ApprovalRowAction
  /** Mark another row; nothing is answered. */
  | { kind: "select"; row: ApprovalRow }
  /** A printable key that answers nothing: kept for the composer, and the
   * card shows its hint. */
  | { kind: "text" }
  /** Enter while guarded: nothing happens but the hint. */
  | { kind: "ignored" }
  /** Not a card key (a chord, a function key, a scroll key). */
  | { kind: "pass" };

export interface ApprovalKeyContext {
  /** The marked row. */
  selected: ApprovalRow;
  /** lib/card-guard: the card just appeared, or the key continues typing. */
  guarded: boolean;
  /** The key would insert a character in a text input. */
  printable: boolean;
  /** The option rows are hidden (a very short terminal): the arrows then
   * scroll the command instead of marking a row. */
  rowsHidden?: boolean;
}

const ENTER = new Set(["return", "enter"]);
const STEP: Record<string, number> = { up: -1, down: 1 };

function stepRow(rows: readonly ApprovalRow[], from: ApprovalRow, delta: number): ApprovalRow {
  const at = Math.max(0, rows.indexOf(from));
  return rows[Math.min(rows.length - 1, Math.max(0, at + delta))]!;
}

function arrowAction(rows: readonly ApprovalRow[], ctx: ApprovalKeyContext, delta: number): ApprovalKeyAction {
  if (ctx.rowsHidden) return { kind: "pass" };
  return { kind: "select", row: stepRow(rows, ctx.selected, delta) };
}

function guardedAction(key: string, printable: boolean): ApprovalKeyAction {
  if (ENTER.has(key)) return { kind: "ignored" };
  return printable ? { kind: "text" } : { kind: "pass" };
}

function letterAction(key: string, rows: readonly ApprovalRow[], printable: boolean): ApprovalKeyAction {
  if (key === "n") return { kind: "feedback" };
  if (key === "a" && rows.includes("always")) return { kind: "select", row: "always" };
  return printable ? { kind: "text" } : { kind: "pass" };
}

/** Decide one key (D1): arrows mark a row, Esc always rejects, a guarded
 * key answers nothing, Enter confirms the marked row, y / r answer, n opens
 * the feedback stage, `a` marks the standing grant, and any other
 * printable key is text the person meant for the composer. */
export function approvalKeyAction(name: string, options: readonly ApprovalOption[], ctx: ApprovalKeyContext): ApprovalKeyAction {
  const key = (name ?? "").toLowerCase();
  const rows = approvalRows(options);
  if (key in STEP) return arrowAction(rows, ctx, STEP[key]!);
  if (key === "escape") return { kind: "answer", decision: "reject" };
  if (ctx.guarded) return guardedAction(key, ctx.printable);
  if (ENTER.has(key)) return approvalRowAction(rows.includes(ctx.selected) ? ctx.selected : "once");
  const decision = decisionForKey(key, options);
  if (decision) return { kind: "answer", decision };
  return letterAction(key, rows, ctx.printable);
}

export interface ApprovalLegendState {
  /** Text cells the legend may use. */
  width: number;
  /** The marked row. */
  selected?: ApprovalRow;
  /** Rows of the command that were never on screen (0: all shown). */
  unread?: number;
  /** All rows of the command; with `unread` it makes the scroll note. */
  total?: number;
}

const LEGEND_KEYS: Record<ApprovalRow, string[]> = {
  once: ["y allow once", "y once", "y"],
  always: ["a then Enter always this session", "a+Enter always", "a+Enter"],
  feedback: ["n reject with feedback", "n feedback", "n"],
  reject: ["r/Esc reject", "r/Esc reject", "r/Esc"],
};

/** Enter answers the marked row, so the legend names it there: beside `y`
 * while "once" is marked, as its own loud entry on the standing grant. */
const ENTER_ONCE = ["y/Enter allow once", "y/Enter once", "y/Enter"];

function legendRow(row: ApprovalRow, words: number, state: ApprovalLegendState): string {
  if (row === "once" && state.selected !== "always") return ENTER_ONCE[words]!;
  return LEGEND_KEYS[row][words]!;
}

function scrollNote(state: ApprovalLegendState): string[] {
  const unread = state.unread ?? 0;
  if (unread <= 0) return ["", "", "", ""];
  return [
    `PgDn: ${unread} of ${state.total ?? unread} rows not shown yet`,
    `PgDn ${unread} more rows`,
    `PgDn +${unread}`,
    `PgDn+${unread}`,
  ];
}

function legendHead(state: ApprovalLegendState): string[] {
  if (state.selected !== "always") return ["", "", ""];
  return ["Enter = ALWAYS this session", "Enter = ALWAYS", "Enter=ALWAYS"];
}

function firstFitting(variants: string[], width: number): string {
  return variants.find((line) => line.length <= width) ?? variants[variants.length - 1]!;
}

/** Legend variants, widest first: [words of the keys, words of the scroll
 * note, separator]. The scroll note shrinks before the keys lose their
 * words; the last variant is the bare keys with single spaces. */
const DOT = " \u00b7 ";
const LEGEND_VARIANTS: ReadonlyArray<readonly [number, number, string]> = [
  [0, 0, DOT],
  [1, 1, DOT],
  [1, 2, DOT],
  [2, 2, DOT],
  [2, 3, " "],
];

/** The rows the legend lists. With the standing grant marked its entry is
 * left out: the head already says what Enter grants, and "a+Enter" beside
 * it only pushed the words of the other keys off the line. */
function legendRows(options: readonly ApprovalOption[], state: ApprovalLegendState): ApprovalRow[] {
  const rows = approvalRows(options);
  return state.selected === "always" ? rows.filter((row) => row !== "always") : rows;
}

/** The legend of a card whose option rows are hidden (a short terminal):
 * every offered key at every width, Enter included. A narrow card gets
 * fewer words, never fewer keys (D1). It names the marked row when that is
 * the standing grant, and how much of the command was never on screen. */
export function approvalLegend(options: readonly ApprovalOption[], state: ApprovalLegendState = { width: 200 }): string {
  const rows = legendRows(options, state);
  const head = legendHead(state);
  const tail = scrollNote(state);
  const variants = LEGEND_VARIANTS.map(([words, note, sep]) =>
    [head[words]!, ...rows.map((row) => legendRow(row, words, state)), tail[note]!].filter(Boolean).join(sep),
  );
  return firstFitting(variants, state.width);
}

/** The line under the option rows (the rows name the answer keys). */
export function approvalRowsLegend(state: ApprovalLegendState): string {
  const tail = scrollNote(state);
  const variants = [
    ["\u2191/\u2193 mark a row", "Enter answers the marked row", tail[0]!],
    ["\u2191/\u2193 mark", "Enter answers", tail[1]!],
    ["\u2191\u2193 Enter", tail[2]!],
  ].map((parts) => parts.filter(Boolean).join(" \u00b7 "));
  return firstFitting(variants, state.width);
}

/** Why a key was not an answer: typed text, the guard, rows of the command
 * still not shown, or the last rows shown by this very key press. "marked":
 * an arrow marked a row while text is kept, and the hint says what Enter
 * does now. */
export type ApprovalHintReason = "text" | "marked" | "guard" | "unread" | "shown";

export interface ApprovalHintState {
  /** Text cells the hint may use. */
  width: number;
  /** Text typed at the card and kept for the composer. */
  typed?: string;
  /** The marked row: Enter answers it, so a hint that names Enter says
   * what it grants when that is the standing grant. */
  selected?: ApprovalRow;
  /** The option rows are on screen, so the arrows mark a row: with text
   * kept, an arrow then Enter answers and leaves the text alone. */
  arrows?: boolean;
}

function tailOf(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ");
  return flat.length <= max ? flat : `\u2026${flat.slice(flat.length - max + 1)}`;
}

/** The answer keys in a hint, long and short. The hint can be the only
 * line that names them (it replaces the legend of a card too short for its
 * option rows), so every variant carries them: fewer words, never fewer
 * keys (D1). */
function hintKeys(options: readonly ApprovalOption[]): { long: string; short: string } {
  return options.includes("always")
    ? { long: "y / a+Enter / n / r", short: "y a+Enter n r" }
    : { long: "y / n / r", short: "y n r" };
}

/** What allows once the command has been read, long and short. On the
 * standing grant Enter is not the same answer as `y`, and the hint says so. */
function allowWords(standing: boolean): { again: string; then: string; short: string; keys: string } {
  if (standing) {
    return {
      again: "Enter again grants ALWAYS this session \u00b7 y allows once",
      then: "then Enter grants ALWAYS this session \u00b7 y allows once",
      short: "Enter = ALWAYS \u00b7 y once",
      keys: "Enter=ALWAYS y",
    };
  }
  return { again: "y or Enter allows", then: "then y or Enter allows", short: "y/Enter allow", keys: "y/Enter" };
}

function readHints(reason: "unread" | "shown", standing: boolean): string[] {
  const allow = allowWords(standing);
  if (reason === "shown") {
    return [
      `Not answered: the rest of the command is on screen now. Read it, then ${allow.again} \u00b7 n r/Esc reject`,
      `Now shown to the end. Read it, then ${allow.again} \u00b7 n r/Esc reject`,
      `Now shown to the end: read it, then ${allow.short} \u00b7 n r/Esc reject`,
      `Shown to the end: ${allow.short} \u00b7 n r/Esc`,
      `Shown: ${allow.keys} n r/Esc`,
    ];
  }
  return [
    `Read to the end first: PgDn shows the rows not shown yet, ${allow.then} \u00b7 n r/Esc reject`,
    `Read to the end first (PgDn), ${allow.then} \u00b7 n r/Esc reject`,
    `Read to the end first (PgDn), then ${allow.short} \u00b7 n r/Esc reject`,
    `PgDn first, then ${allow.short} \u00b7 n r/Esc`,
    `PgDn \u00b7 ${allow.keys} n r/Esc`,
  ];
}

function guardHints(keys: { long: string; short: string }): string[] {
  return [
    `Not answered: the card had just appeared. Press the key again (${keys.long} \u00b7 Esc rejects)`,
    `Not answered: the card just appeared. Press again: ${keys.short} \u00b7 Esc`,
    `Press again: ${keys.short} \u00b7 Esc`,
    `Again: ${keys.short} Esc`,
  ];
}

/** Text kept on a card with its option rows on screen: the rows name the
 * letter keys, so the hint names the way forward that keeps the text (an
 * arrow, then Enter) and the two that do not need it. */
function textHintsWithRows(typed: string): string[] {
  const kept = `"${tailOf(typed, 18)}"`;
  const way = "\u2191/\u2193 then Enter answers";
  return [
    `Nothing answered. Your text is kept for the composer: ${kept}. ${way} the marked row and keeps it \u00b7 Backspace removes it \u00b7 Esc rejects`,
    `Not answered, text kept: ${kept} \u00b7 ${way} \u00b7 Backspace removes it \u00b7 Esc rejects`,
    `Kept ${kept} \u00b7 ${way} \u00b7 Bksp \u00b7 Esc rejects`,
    `Kept "${tailOf(typed, 6)}" \u00b7 \u2191/\u2193 then Enter \u00b7 Bksp \u00b7 Esc`,
    "Kept \u00b7 \u2191/\u2193 Enter \u00b7 Bksp \u00b7 Esc",
  ];
}

/** What Enter does on each row, long and short. */
const ENTER_DOES: Record<ApprovalRow, readonly [string, string]> = {
  once: ["Enter allows once", "Enter = once"],
  always: ["Enter grants ALWAYS this session", "Enter = ALWAYS"],
  feedback: ["Enter opens reject with feedback", "Enter = feedback"],
  reject: ["Enter rejects", "Enter = reject"],
};

/** Text is kept and an arrow marked a row: Enter answers it now, and the
 * text stays in the composer. */
function markedHints(typed: string, selected: ApprovalRow): string[] {
  const kept = `"${tailOf(typed, 18)}"`;
  const [long, short] = ENTER_DOES[selected];
  return [
    `Your text ${kept} stays in the composer \u00b7 ${long} \u00b7 \u2191/\u2193 mark another row \u00b7 Esc rejects`,
    `Kept ${kept} \u00b7 ${long} \u00b7 \u2191/\u2193 \u00b7 Esc rejects`,
    `Kept "${tailOf(typed, 6)}" \u00b7 ${short} \u00b7 \u2191/\u2193 \u00b7 Esc`,
    `Kept \u00b7 ${short} \u00b7 \u2191\u2193 Esc`,
  ];
}

function textHints(typed: string, keys: { long: string; short: string }): string[] {
  const kept = `"${tailOf(typed, 18)}"`;
  return [
    `Nothing answered. Your text is kept for the composer: ${kept}. Backspace removes it, then ${keys.long} answer \u00b7 Esc rejects`,
    `Not answered, text kept: ${kept}. Backspace, then ${keys.long} \u00b7 Esc rejects`,
    `Kept ${kept} \u00b7 Bksp, then ${keys.short} \u00b7 Esc rejects`,
    `Kept "${tailOf(typed, 6)}" \u00b7 Bksp, ${keys.short} \u00b7 Esc`,
    `Kept \u00b7 Bksp, ${keys.short} Esc`,
  ];
}

/** The hint a card shows when a key was not an answer (D1: never silent).
 * It quotes the kept text (on a short terminal the composer is hidden) and
 * names the keys that answer at every width. */
export function approvalHint(
  options: readonly ApprovalOption[],
  reason: ApprovalHintReason,
  state: ApprovalHintState = { width: 200 },
): string {
  return firstFitting(hintVariants(options, reason, state), state.width);
}

function hintVariants(options: readonly ApprovalOption[], reason: ApprovalHintReason, state: ApprovalHintState): string[] {
  const typed = state.typed ?? "";
  if (reason === "marked") return markedHints(typed, state.selected ?? "once");
  if (reason === "text") return state.arrows ? textHintsWithRows(typed) : textHints(typed, hintKeys(options));
  if (reason === "guard") return guardHints(hintKeys(options));
  return readHints(reason, state.selected === "always");
}

/** The line over the feedback input: it says, before anything is sent,
 * that the note goes with a REJECTION (D1). */
export function feedbackPrompt(width: number): string {
  return firstFitting(
    [
      "Rejecting this call. Tell R4 what to do instead (Enter rejects and sends your note \u00b7 Esc back, nothing sent):",
      "Rejecting. What should R4 do instead? Enter rejects + sends \u00b7 Esc back",
      "Rejecting: your note (Enter sends \u00b7 Esc back)",
    ],
    width,
  );
}
