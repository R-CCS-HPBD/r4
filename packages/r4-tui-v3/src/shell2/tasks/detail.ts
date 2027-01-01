/**
 * The focused row's detail lines (2026-12-24, next-shell parity wave, lane
 * teams; the integrator's design note "Tasks rows are terse").
 *
 * A row of the list is one line: at 80 columns a title is cut after twenty
 * characters and what the Task does now after thirty. The rows under the
 * list say the whole of the row the cursor is on: its title, then what it
 * is (kind, the tail of its id, when it started or ended) and what it does
 * now, wrapped, never cut inside a line. A row under Needs you has its
 * question whole.
 *
 * Shown only where the list has room to spare (`DETAIL_MIN_HEIGHT`), and
 * only for the row that has the keys. At most `DETAIL_MAX` lines: what is
 * longer is on the Task's own page (Enter).
 *
 * Pure: lines for `panel.ts` to put in the region's last rows.
 */

import { formatMoment } from "../../../../r4-console-core/src/render/index";
import type { TaskRowRef } from "../../../../r4-console-core/src/tasks/index";
import type { Task } from "../../../../r4-console-core/src/view/index";
import { wrapProseLine } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { idTail } from "../menu/actions";

/** The most detail lines under the list. */
export const DETAIL_MAX = 3;
/** Rows of the region below which the list keeps every row for itself. */
export const DETAIL_MIN_HEIGHT = 14;
/** Columns below which there is no detail (a line would hold three words). */
export const DETAIL_MIN_WIDTH = 30;

export interface DetailLine {
  text: string;
  /** The first line (the title) is plain; the rest are dim. */
  dim: boolean;
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** The clock the times are read by: a time of another day has its day. */
interface Clock {
  tz: number;
  now: number;
}

function when(task: Task, { tz, now }: Clock): string {
  if (task.endedAt !== undefined) return `ended ${formatMoment(task.endedAt, now, tz)}`;
  return task.startedAt === undefined ? "" : `started ${formatMoment(task.startedAt, now, tz)}`;
}

/** `kind · id tail · started 09:00` (`Dec 24 09:00` on another day since
 * 2026-12-25: a loop runs for days): what the row is, and since when. */
function facts(task: Task, clock: Clock): string {
  const tail = idTail(task.id);
  // An id that only repeats the title says nothing more; the plan node's id
  // is the session's.
  const id = tail === task.title || task.kind === "plan" ? "" : tail;
  const kind = task.kind === task.title ? "" : task.kind;
  const progress = task.progress === undefined ? "" : `${task.progress.n}/${task.progress.m}`;
  return [kind, id, progress, when(task, clock)].filter((part) => part !== "").join(" · ");
}

function wrapped(text: string, width: number, dim: boolean): DetailLine[] {
  const flat = oneLine(text);
  if (flat === "") return [];
  return wrapProseLine(flat, Math.max(1, width - 1)).map((row) => ({ text: ` ${row}`, dim }));
}

function taskDetail(task: Task, width: number, clock: Clock): DetailLine[] {
  const now = oneLine(task.activity ?? "");
  const rest = [facts(task, clock), now].filter((part) => part !== "").join(" · ");
  return [...wrapped(task.title === "" ? task.kind : task.title, width, false), ...wrapped(rest, width, true)];
}

/**
 * The detail lines of `ref`, each at most `width` columns, at most
 * `DETAIL_MAX`. `[]` without a row, or at a width under `DETAIL_MIN_WIDTH`.
 *
 * - A Running or Done row: the Task's title whole, then
 *   `<kind> · <id tail> · <n/m> · started|ended <hh:mm> · <activity>`
 *   (the parts that exist), wrapped.
 * - A row under Needs you: who asks, then the question whole.
 */
export function detailLines(ref: TaskRowRef | undefined, width: number, utcOffsetMin = 0, now = Date.now()): DetailLine[] {
  if (!ref || width < DETAIL_MIN_WIDTH) return [];
  const lines = ref.section === "needs" ? [...wrapped(ref.title, width, false), ...wrapped(ref.ask?.prompt ?? ref.node?.task.activity ?? "", width, true)] : taskDetail(ref.node.task, width, { tz: utcOffsetMin, now });
  return lines.slice(0, DETAIL_MAX);
}

/** How many rows of a region `height` tall the detail may take: none in a
 * short one, so a small terminal keeps its list. */
export function detailRoom(height: number): number {
  return height >= DETAIL_MIN_HEIGHT ? DETAIL_MAX : 0;
}
