/**
 * When a Thread keeps its newest row in view (UX review 2026-12-30,
 * web-next-rubric-23): it follows new output while the reader is at the
 * end, stops as soon as they scroll up by more than about a row, and
 * follows again once they are back at the end. Pure.
 */

import type { Row } from "../ui";
import type { ThreadParts } from "../types";

/** How far from the end, in px, still counts as "at the end": about one row. */
export const FOLLOW_SLACK_PX = 24;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Is the end of the content within `slack` px of the bottom edge? */
export function atEnd(metrics: ScrollMetrics, slack: number = FOLLOW_SLACK_PX): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= slack;
}

function rowKey(row: Row | undefined): string {
  if (row === undefined) return "";
  return `${row.id ?? ""}\u0001${row.spans.map((span) => span.text).join("")}`;
}

/**
 * What the end of a Thread shows, as one string: it changes when a row is
 * added at the end, when the last row's text grows, when the live line
 * changes and when the Ask card appears or goes. It does NOT change when a
 * block further up is opened or closed, so opening a block never moves the
 * Thread under the reader.
 */
export function tailKey(parts: ThreadParts): string {
  const live = parts.live.map(rowKey).join("\u0002");
  return [parts.phase === "ready" ? "" : parts.phase, rowKey(parts.thread.at(-1)), live, parts.ask?.id ?? ""].join("\u0003");
}
