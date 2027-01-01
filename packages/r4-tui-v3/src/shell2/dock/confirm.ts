/**
 * The confirm stage of a card as the Ask the core draws (`render.ts`
 * `shownAsk`): the question Enter answers, and under it what Esc does.
 * Pure.
 *
 * - **The question is never the row that goes** (UX review 2026-12-30,
 *   review of rubric-25, decision D1: "the card shows what is being
 *   approved"). `Yes, and do not ask again for shell commands this
 *   session? enter confirms` is 73 columns: from about 61 to 78 columns it
 *   needs two rows, and on a terminal of 16 rows or fewer the dock had one
 *   row for it, so the core drew `… 2 more lines` in its place and the card
 *   asked for Enter without saying for what. Two things keep it on screen:
 *   the dock gives a confirm stage the rows it needs (`render.ts`
 *   `cardNeed`, down to `THREAD_MIN_ROWS` of Thread), and where it still
 *   does not fit, the line under the question goes first
 *   (`fittedConfirmAsk`): the footer names `enter confirm · esc back`. A
 *   question taller than the card keeps its first rows and ends in `…`.
 * - **It wraps between words** (`wrapWords`): the core cuts a long preview
 *   line where the row ends (`shel ↪ l commands`), which is right for a
 *   command and wrong for a sentence.
 */

import { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { type RenderCtx, CARD_MAX_WIDTH, CARD_MIN_ROWS, askCard } from "../../../../r4-console-core/src/render/index";
import {
  type Ask,
  type DockFace,
  CONFIRM_ALWAYS_KEYS,
  CONFIRM_AUTOPILOT,
  CONFIRM_AUTOPILOT_KEYS,
  CONFIRM_DISMISS,
  CONFIRM_KEYS,
  CONFIRM_REJECT,
  CONFIRM_REVISE,
  confirmAlways,
} from "./types";

/** The columns of a card's body at this width (the core's `askCard`: the
 * card is the width less 2, at most `CARD_MAX_WIDTH`, at least 24; its
 * border and padding take 4). */
export function cardInner(width: number): number {
  return Math.max(24, Math.min(width - 2, CARD_MAX_WIDTH)) - 4;
}

/** `text` in lines of at most `width` columns, broken at blanks. A word
 * wider than a line stays whole on a line of its own (the core cuts it). */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ").filter((one) => one !== "")) {
    const joined = line === "" ? word : `${line} ${word}`;
    if (line !== "" && displayWidth(joined) > width) {
      lines.push(line);
      line = word;
    } else line = joined;
  }
  return line === "" ? lines : [...lines, line];
}

/** A standing grant asks for itself, never for a reject (2026-12-30). */
function grantWords(face: DockFace, ask: Ask): { preview: string; reason: string } | undefined {
  const option = ask.options.find((one) => one.id === face.pending);
  if (option === undefined) return undefined;
  if (ask.kind === "plan") return { preview: CONFIRM_AUTOPILOT, reason: CONFIRM_AUTOPILOT_KEYS };
  return { preview: confirmAlways(option.label), reason: CONFIRM_ALWAYS_KEYS };
}

const QUESTION: Readonly<Record<string, string>> = { plan: CONFIRM_REVISE, question: CONFIRM_DISMISS };

/** The action named by Esc is the action entering this stage will request. */
function confirmWords(face: DockFace, ask: Ask): { preview: string; reason: string } {
  return grantWords(face, ask) ?? { preview: QUESTION[ask.kind] ?? CONFIRM_REJECT, reason: CONFIRM_KEYS };
}

/** The confirm stage with nothing left out: the question, wrapped between
 * words for a card `ctx.width` columns wide, and the line under it. */
export function confirmAsk(face: DockFace, ask: Ask, ctx: Pick<RenderCtx, "width">): Ask {
  const { preview, reason } = confirmWords(face, ask);
  return { ...ask, options: [], allowNote: false, preview: wrapWords(preview, cardInner(ctx.width)).join("\n"), reason };
}

/** Rows of a card that are not its body: the title and the border. */
const CARD_FRAME = CARD_MIN_ROWS - 1;
const CUT = "…";

/** The first `rows` lines of the question, the last one ending in `…` in
 * `inner` columns: the core would draw `… 2 more lines` in place of all of
 * them, and the start of the question says what Enter is asked for. */
function cutQuestion(lines: readonly string[], rows: number, inner: number): string {
  const kept = lines.slice(0, rows);
  const words = (kept.pop() ?? "").split(" ");
  while (words.length > 1 && displayWidth(`${words.join(" ")} ${CUT}`) > inner) words.pop();
  return [...kept, `${words.join(" ")} ${CUT}`].join("\n");
}

/** The confirm stage in `room` rows: all of it when it fits, else without
 * the line under the question, so the question has every row; and a
 * question taller than that keeps its first rows. */
export function fittedConfirmAsk(face: DockFace, ask: Ask, ctx: RenderCtx, room: number): Ask {
  const whole = confirmAsk(face, ask, ctx);
  if (askCard(whole, ctx).length <= room) return whole;
  const { reason: _reason, ...question } = whole;
  const lines = (question.preview ?? "").split("\n");
  const body = Math.max(1, room - CARD_FRAME);
  return lines.length <= body ? question : { ...question, preview: cutQuestion(lines, body, cardInner(ctx.width)) };
}
