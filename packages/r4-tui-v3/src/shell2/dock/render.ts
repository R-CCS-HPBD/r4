/**
 * The dock as rows (plan sections 2.2 and 2.3). Pure. Every row is drawn
 * by the core renderer (`r4-console-core/src/render/dock.ts`): this module
 * only decides which of its functions to call and with what. It draws no
 * border and wraps no text itself.
 */

import {
  type RenderCtx,
  type Row,
  CARD_MIN_ROWS,
  askCard,
  dockRows,
  queuedRows,
  rowText,
} from "../../../../r4-console-core/src/render/index";
import { askCardScroll } from "../../../../r4-console-core/src/render/dock";
import { KEY, TERSE_CARD_PAGE, choiceKeys, terseKey } from "../keys-vocab";
import { dockCap } from "./cap";
import { fittedConfirmAsk } from "./confirm";
import {
  type Ask,
  type DockFace,
  type DockScrollPosition,
  ANSWER_LEAD,
  CARET,
  NOTE_KEYS,
  NOTE_LEAD,
  NOTE_ONCE_KEYS,
  NOTE_ONCE_LEAD,
  NOTE_REJECT_KEYS,
  NOTE_REJECT_LEAD,
  NONE_SELECTED,
  noteAllowed,
} from "./types";
import { escapeKey } from "./hint";
import { isRewind } from "./rewind";

/**
 * The rows of the dock, at most `maxRows` of them (`maxRows` may be
 * `Infinity`; a value below 0 counts as 0). Let `room` be that number.
 *
 * - `face.mode` `none`: `queuedRows(ctx, room)`.
 * - `face.mode` `row`: `dockRows(c, room)` where `c` is `ctx` with
 *   `ui.answering` removed and `ui.input` set to `" "` when it is empty or
 *   absent. (The core then draws the oldest open Ask of `ctx.view` as one
 *   row, `? approval waiting — ^G to answer`, and the queued messages.)
 * - `face.mode` `card`: first `queued = queuedRows(ctx, room -
 *   Math.min(room, CARD_MIN_ROWS))`, then `cardRoom = room - queued.length`.
 *   - `cardRoom < CARD_MIN_ROWS`: `dockRows(c, room)` where `c` is `ctx`
 *     with `ui.answering` set to the Ask's id (the core falls back to the
 *     one row).
 *   - otherwise: `[...askCard(shown, c, cardRoom), ...queued]` where `c`
 *     is `ctx` with `ui.askSelected` set to `face.selected`, and `shown`
 *     is the Ask of the stage:
 *     - `choose`: `face.ask` with `allowNote` set to `noteAllowed(face.ask)`.
 *     - `note`: `face.ask` with `options` `[]`, `allowNote` false,
 *       `preview` `NOTE_LEAD + face.note + CARET` (`ANSWER_LEAD` instead
 *       of `NOTE_LEAD` when `face.pending` is undefined; a note taller
 *       than `cardRoom` is drawn as `…` and its longest tail that fits,
 *       so the caret stays in view), and `reason`
 *       `NOTE_KEYS`, or `for "<label>" · ` + `NOTE_KEYS` when
 *       `face.pending` is the id of one of the Ask's options (`<label>`
 *       is that option's label). The note of an approval names the answer
 *       Enter sends: lead `NOTE_ONCE_LEAD` / `NOTE_REJECT_LEAD`, reason
 *       `NOTE_ONCE_KEYS` / `NOTE_REJECT_KEYS`.
 *     - `confirm` (`confirm.ts`): `face.ask` with `options` `[]`,
 *       `allowNote` false, `preview` `CONFIRM_REJECT` (`CONFIRM_DISMISS`
 *       when the Ask's kind is `question`, `CONFIRM_REVISE` for a plan),
 *       `reason` `CONFIRM_KEYS`. With `face.pending` the id of an option
 *       (a standing grant): `confirmAlways(<label>)` and
 *       `CONFIRM_ALWAYS_KEYS`; `CONFIRM_AUTOPILOT` and
 *       `CONFIRM_AUTOPILOT_KEYS` for a plan. The preview is wrapped
 *       between words to the card; when the two do not fit `cardRoom`
 *       the reason is left out, so the question is never the row cut.
 *
 * `prompt`, `taskId` and every other field of the Ask stay, so the core
 * draws the same title and origin label (`from reviewer › …`) in every
 * stage. The function never changes `face`, `face.ask` or `ctx`.
 */
export function dockFaceRows(face: DockFace, ctx: RenderCtx, maxRows: number): Row[] {
  const room = Math.max(0, maxRows);
  const ask = face.ask;
  if (face.mode === "none" || ask === undefined) return queuedRows(ctx, room);
  if (face.mode === "row") return dockRows(rowContext(ctx), room);
  return cardRows(face, ask, ctx, room);
}

/** The rows the dock may take for `face` on a screen of `height` rows of
 * which `fixed` are the header, the live line, the composer and the footer
 * (`dockCap`). A focused card on its choices may take what it needs to show
 * all of what it asks about; every other face keeps the Thread its half.
 * The frame (`state/screen.ts`) and PgUp/PgDn (`app.tsx`) both ask here, so
 * a page moves by the room the card really has. */
export function dockRoom(face: DockFace, ctx: RenderCtx, height: number, fixed: number): number {
  return dockCap(height, fixed, cardNeed(face, ctx));
}

/** Every row of the card with nothing cut; undefined for a face that is
 * not a card on its choices or on a confirm (a note is one line and keeps
 * its caret in view by itself). A confirm is counted since 2026-12-31
 * (review of rubric-25): the question of a standing grant is two rows
 * under about 78 columns, and half of a 15-row screen had one for it. */
function cardNeed(face: DockFace, ctx: RenderCtx): number | undefined {
  if (face.mode !== "card" || face.stage === "note" || face.ask === undefined) return undefined;
  return dockFaceRows({ ...face, scroll: 0 }, ctx, Number.POSITIVE_INFINITY).length;
}

/** Apply local scroll only to the same focused card in its choose stage. */
export function withDockScroll(face: DockFace, position: DockScrollPosition | undefined): DockFace {
  if (!position || face.mode !== "card" || face.stage !== "choose" || face.ask?.id !== position.askId) return face;
  return { ...face, scroll: position.offset };
}

/** PgUp/PgDn on the evidence of the focused card; no answer effect exists. */
export function dockPage(
  face: DockFace,
  ctx: RenderCtx,
  maxRows: number,
  position: DockScrollPosition | undefined,
  chord: string,
): DockScrollPosition | undefined {
  const ask = face.ask;
  if (face.mode !== "card" || face.stage !== "choose" || !ask) return undefined;
  if (chord !== "pageup" && chord !== "pagedown") return undefined;
  const room = Math.max(0, maxRows);
  const queued = queuedRows(ctx, room - Math.min(room, CARD_MIN_ROWS));
  const cardRoom = room - queued.length;
  if (cardRoom < CARD_MIN_ROWS) return { askId: ask.id, offset: 0 };
  const cardCtx = { ...ctx, ui: { ...ctx.ui, askSelected: marked(face.selected) } };
  const range = askCardScroll(shownAsk(face, ask, cardCtx, cardRoom), cardCtx, cardRoom);
  const current = position?.askId === ask.id ? position.offset : 0;
  const bounded = Math.min(range.maxOffset, Math.max(0, Math.floor(current)));
  const delta = chord === "pageup" ? -range.page : range.page;
  const offset = Math.min(range.maxOffset, Math.max(0, bounded + delta));
  return { askId: ask.id, offset };
}

/** The option the core marks. It clamps a number into the options; NaN
 * equals no index, so a card with nothing picked marks none (2026-12-25). */
function marked(selected: number): number {
  return selected === NONE_SELECTED ? Number.NaN : selected;
}

/** The one row, never a card: no `answering`, and a composer that is not
 * empty (the core draws a card for an empty composer of the same Thread). */
function rowContext(ctx: RenderCtx): RenderCtx {
  const { answering: _answering, ...ui } = ctx.ui;
  return { ...ctx, ui: { ...ui, input: ctx.ui.input || " " } };
}

/** The card, or the Ask's one row when the queued rows leave no room for
 * even the smallest card. */
function cardRows(face: DockFace, ask: Ask, ctx: RenderCtx, room: number): Row[] {
  const queued = queuedRows(ctx, room - Math.min(room, CARD_MIN_ROWS));
  const cardRoom = room - queued.length;
  if (cardRoom < CARD_MIN_ROWS) {
    return dockRows({ ...ctx, ui: { ...ctx.ui, answering: ask.id } }, room);
  }
  const cardCtx = { ...ctx, ui: { ...ctx.ui, askSelected: marked(face.selected) } };
  const shown = shownAsk(face, ask, cardCtx, cardRoom);
  return [...askCard(shown, cardCtx, cardRoom, face.scroll ?? 0), ...queued];
}

/** The Ask as the stage draws it: title and origin stay, the body changes. */
function shownAsk(face: DockFace, ask: Ask, ctx: RenderCtx, room: number): Ask {
  if (face.stage === "note") return fittedNoteAsk(face, ask, ctx, room);
  if (face.stage === "confirm") return fittedConfirmAsk(face, ask, ctx, room);
  return { ...ask, allowNote: noteAllowed(ask) };
}

/** What a note goes with, in the words of the answer Enter sends
 * (2026-12-30, finding persona-04: `note › not now` + Enter approved a
 * command; the stage now says which answer it is at every moment). */
interface NoteWords {
  lead: string;
  /** The reason line; undefined: `noteReason` names the option. */
  keys?: string;
  footer: string;
}

const APPROVAL_NOTE: Readonly<Record<string, NoteWords>> = {
  once: { lead: NOTE_ONCE_LEAD, keys: NOTE_ONCE_KEYS, footer: KEY.approveOnce },
  reject: { lead: NOTE_REJECT_LEAD, keys: NOTE_REJECT_KEYS, footer: KEY.rejectNote },
};

function noteWords(face: DockFace): NoteWords {
  const pending = face.pending;
  if (pending === undefined) return { lead: ANSWER_LEAD, footer: KEY.send };
  const approval = face.ask?.kind === "approval" && Object.hasOwn(APPROVAL_NOTE, pending) ? APPROVAL_NOTE[pending] : undefined;
  return approval ?? { lead: NOTE_LEAD, footer: KEY.send };
}

/** The note stage: one input line, and what the note is for. */
function noteAsk(face: DockFace, ask: Ask, text: string): Ask {
  const lead = noteWords({ ...face, ask }).lead;
  return {
    ...ask,
    options: [],
    allowNote: false,
    preview: `${lead}${text}${CARET}`,
    reason: noteReason(face, ask),
  };
}

/** The core cuts a preview from below, which would hide the caret: a note
 * taller than the card shows `…` and the longest tail that fits, so what
 * is being typed stays in view. */
function fittedNoteAsk(face: DockFace, ask: Ask, ctx: RenderCtx, room: number): Ask {
  const whole = noteAsk(face, ask, face.note);
  if (fits(whole, ctx, room)) return whole;
  const chars = [...face.note];
  const tail = (kept: number): Ask => noteAsk(face, ask, `${ELLIPSIS}${chars.slice(chars.length - kept).join("")}`);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(tail(mid), ctx, room)) low = mid;
    else high = mid - 1;
  }
  return tail(low);
}

/** The caret is drawn: the core cut nothing of the note's end. */
function fits(shown: Ask, ctx: RenderCtx, room: number): boolean {
  return askCard(shown, ctx, room).some((row) => rowText(row).includes(CARET));
}

const ELLIPSIS = "…";

/** `for "No" · enter sends · esc back`; the keys alone when `pending` is no
 * option of the Ask (a free answer, or an option that is gone). */
function noteReason(face: DockFace, ask: Ask): string {
  const keys = noteWords({ ...face, ask }).keys;
  if (keys !== undefined) return keys;
  const option = ask.options.find((one) => one.id === face.pending);
  return option === undefined ? NOTE_KEYS : `for "${option.label}" · ${NOTE_KEYS}`;
}

/**
 * The keys the footer names for the dock; undefined: the footer keeps its
 * own (`face.mode` `none`).
 *
 * - `row`: `["^G answer"]`
 * - `card`, stage `choose`: `["1-<n> or ↑↓ enter", "esc reject"]` where
 *   `<n>` is the number of options, at most 9 (`1-3 or ↑↓ enter`); Esc is
 *   `esc revise` on a plan and `esc dismiss` on a question (`escapeKey`);
 *   `["1 or enter", "esc reject"]` for a single option; the choose stage
 *   also names `"Pg↑↓ card"` to distinguish evidence from Thread scrolling
 * - `card`, stage `note`: `["enter send", "esc back"]`; the note of an
 *   approval names its answer: `enter approve once`, `enter reject`
 * - `card`, stage `confirm`: `["enter confirm", "esc back"]`
 *
 * Every label is the vocabulary's (`../keys-vocab.ts`): a stage of the card
 * is a step inside it, so its Esc is `back`; on the choose stage Esc asks
 * to reject (to revise a plan, to dismiss a question) and says so.
 *
 * `fits` (2026-12-30, decision D1: "every key that answers a card is named
 * on the card at every size; if space is short, show fewer words, not fewer
 * keys"): the caller says whether the footer row can show a set of keys.
 * The first of these that fits is returned, else the last:
 *
 * 1. the keys above;
 * 2. the answers in fewer words (`terseKey`), the page key whole:
 *    `1-3 ↑↓ ↵ · Pg↑↓ card · esc reject`;
 * 3. the page key without its word: `1-3 ↑↓ ↵ · Pg↑↓ · esc reject` (a
 *    narrow card is the one whose command is cut and needs paging, so the
 *    page key goes after the words, not before them);
 * 4. without the page key (it scrolls, it answers nothing):
 *    `1-3 ↑↓ ↵`, `↵ confirm`, `↵ approve once`;
 * 5. `↵ once` for `↵ approve once` (the card's own line says the rest).
 *
 * `ascii`: the ASCII set is in use, which has no mark for `↵`: the fewer
 * words keep `enter` (`1-3 ↑↓ enter`, `enter once`).
 *
 * When not even the last fits, the screen draws it on a row of its own
 * above the footer (`state/screen.ts`, `cardKeysRow`).
 */
export function dockFooterKeys(
  face: DockFace,
  fits: (keys: readonly string[]) => boolean = () => true,
  ascii = false,
): string[] | undefined {
  const full = fullFooterKeys(face);
  if (full === undefined || face.mode !== "card") return full;
  const tiers = footerTiers(full, ascii);
  return tiers.find((keys) => fits(keys)) ?? tiers[tiers.length - 1];
}

function footerTiers(full: readonly string[], ascii: boolean): string[][] {
  const terse = (key: string): string => (key === KEY.cardPage ? key : terseKey(key, ascii));
  const paged = full.map(terse);
  const pagedShort = paged.map((key) => (key === KEY.cardPage ? TERSE_CARD_PAGE : key));
  const answers = paged.filter((key) => key !== KEY.cardPage);
  const once = terse(KEY.approveOnce);
  const tersest = answers.map((key) => (key === once ? once.replace("approve once", "once") : key));
  return [[...full], paged, pagedShort, answers, tersest];
}

function fullFooterKeys(face: DockFace): string[] | undefined {
  if (face.mode === "none") return undefined;
  if (face.mode === "row") return [KEY.answer];
  if (face.stage === "note") return [noteWords(face).footer, KEY.back];
  if (face.stage === "confirm") return [KEY.confirm, KEY.back];
  // Esc rejects nothing on the rewind card: it closes it.
  if (isRewind(face.ask?.id)) return [rewindKeys(face.ask?.options.length ?? 0), KEY.close];
  return [choiceKeys(face.ask?.options.length ?? 0), KEY.cardPage, escapeKey(face.ask ?? { kind: "approval" })];
}

/** No prompt is selected when the rewind card opens: Enter needs a digit
 * or an arrow first, with one prompt too (`1 or enter` elsewhere). */
function rewindKeys(count: number): string {
  return count === 1 ? "1 or ↑↓ enter" : choiceKeys(count);
}
