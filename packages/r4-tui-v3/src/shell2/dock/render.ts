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
import {
  type Ask,
  type DockFace,
  type DockScrollPosition,
  ANSWER_LEAD,
  CARET,
  CONFIRM_DISMISS,
  CONFIRM_KEYS,
  CONFIRM_REJECT,
  CONFIRM_REVISE,
  NOTE_KEYS,
  NOTE_LEAD,
  noteAllowed,
} from "./types";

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
 *       is that option's label).
 *     - `confirm`: `face.ask` with `options` `[]`, `allowNote` false,
 *       `preview` `CONFIRM_REJECT` (`CONFIRM_DISMISS` when the Ask's kind
 *       is `question`), `reason` `CONFIRM_KEYS`.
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
  const cardCtx = { ...ctx, ui: { ...ctx.ui, askSelected: face.selected } };
  const range = askCardScroll(shownAsk(face, ask, cardCtx, cardRoom), cardCtx, cardRoom);
  const current = position?.askId === ask.id ? position.offset : 0;
  const bounded = Math.min(range.maxOffset, Math.max(0, Math.floor(current)));
  const delta = chord === "pageup" ? -range.page : range.page;
  const offset = Math.min(range.maxOffset, Math.max(0, bounded + delta));
  return { askId: ask.id, offset };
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
  const cardCtx = { ...ctx, ui: { ...ctx.ui, askSelected: face.selected } };
  const shown = shownAsk(face, ask, cardCtx, cardRoom);
  return [...askCard(shown, cardCtx, cardRoom, face.scroll ?? 0), ...queued];
}

/** The Ask as the stage draws it: title and origin stay, the body changes. */
function shownAsk(face: DockFace, ask: Ask, ctx: RenderCtx, room: number): Ask {
  if (face.stage === "note") return fittedNoteAsk(face, ask, ctx, room);
  if (face.stage === "confirm") return confirmAsk(ask);
  return { ...ask, allowNote: noteAllowed(ask) };
}

/** The note stage: one input line, and what the note is for. */
function noteAsk(face: DockFace, ask: Ask, text: string): Ask {
  const lead = face.pending === undefined ? ANSWER_LEAD : NOTE_LEAD;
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
  const option = ask.options.find((one) => one.id === face.pending);
  return option === undefined ? NOTE_KEYS : `for "${option.label}" · ${NOTE_KEYS}`;
}

/** The action named by Esc is the action entering this stage will request. */
function confirmAsk(ask: Ask): Ask {
  const preview = ask.kind === "plan" ? CONFIRM_REVISE : ask.kind === "question" ? CONFIRM_DISMISS : CONFIRM_REJECT;
  return { ...ask, options: [], allowNote: false, preview, reason: CONFIRM_KEYS };
}

/**
 * The keys the footer names for the dock; undefined: the footer keeps its
 * own (`face.mode` `none`).
 *
 * - `row`: `["^G answer"]`
 * - `card`, stage `choose`: `["1-<n> or ↑↓ enter", "esc reject"]` where
 *   `<n>` is the number of options, at most 9 (`1-3 or ↑↓ enter`);
 *   `["1 or enter", "esc reject"]` for a single option; the choose stage
 *   also names `"Pg↑↓ card"` to distinguish evidence from Thread scrolling
 * - `card`, stage `note`: `["enter send", "esc back"]`
 * - `card`, stage `confirm`: `["enter confirm", "esc back"]`
 */
export function dockFooterKeys(face: DockFace): string[] | undefined {
  if (face.mode === "none") return undefined;
  if (face.mode === "row") return ["^G answer"];
  const keys = Object.hasOwn(STAGE_KEYS, face.stage) ? STAGE_KEYS[face.stage] : undefined;
  if (keys !== undefined) return [...keys];
  const escape = face.ask?.kind === "plan" ? "esc revise" : "esc reject";
  return [choiceKeys(face.ask?.options.length ?? 0), "Pg↑↓ card", escape];
}

/** Only 1 to 9 answer by digit (`keys.ts`): a card of 12 options says
 * `1-9`, so nobody types `1` meaning 12. One option: `1 or enter`. */
function choiceKeys(count: number): string {
  if (count <= 1) return "1 or enter";
  return `1-${Math.min(count, 9)} or ↑↓ enter`;
}

/** The footer keys of the stages that do not list options. */
const STAGE_KEYS: Record<string, readonly string[]> = {
  note: ["enter send", "esc back"],
  confirm: ["enter confirm", "esc back"],
};
