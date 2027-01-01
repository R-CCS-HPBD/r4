/**
 * A unified diff as styled lines (2026-12-24, next-shell parity rows G01,
 * G04, G05, G38). Pure text rules, the ones of the classic shell's
 * `lib/diff-highlight.ts`: `+` added, `-` removed, `@@` a hunk head, the
 * `---` / `+++` / `diff ` / `index ` lines dim. No colour is needed to read
 * the result: every mark is the first character of its line.
 */

import type { Style } from "./spans";

/** The style of one line of a diff; undefined for a context line. */
export function diffLineStyle(source: string): Style | undefined {
  if (source.startsWith("@@")) return "diffHunk";
  if (isDiffMeta(source)) return "dim";
  if (source.startsWith("+")) return "diffAdd";
  if (source.startsWith("-")) return "diffDel";
  return undefined;
}

const META = ["+++", "---", "diff ", "index "];

function isDiffMeta(source: string): boolean {
  return META.some((prefix) => source.startsWith(prefix));
}

export interface DiffStat {
  added: number;
  removed: number;
}

/** Lines added and removed, the file header lines not counted. */
export function diffStat(text: string): DiffStat {
  const stat: DiffStat = { added: 0, removed: 0 };
  for (const source of text.split("\n")) {
    const style = diffLineStyle(source);
    if (style === "diffAdd") stat.added += 1;
    else if (style === "diffDel") stat.removed += 1;
  }
  return stat;
}

/** `+12 −3`, the words of the fold row (`fold.ts`). */
export function diffStatText(stat: DiffStat): string {
  return `+${stat.added} −${stat.removed}`;
}

/** Text that is a unified diff: a hunk head and a changed line (a new file
 * has only added ones), or a file header with an added and a removed line.
 * A `- item` list in prose has neither and is not one. */
export function isDiffShaped(text: string): boolean {
  const lines = text.split("\n");
  const styles = new Set(lines.map(diffLineStyle));
  if (styles.has("diffHunk")) return styles.has("diffAdd") || styles.has("diffDel");
  return lines.some(isDiffMeta) && styles.has("diffAdd") && styles.has("diffDel");
}

export interface NumberedLine {
  /** The line's number in its file, as text; "" for a head or meta line. */
  no: string;
  source: string;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

interface Counters {
  old: number;
  now: number;
}

/** The number of one diff line, and the counters moved past it: a removed
 * line has its number in the old file, every other line in the new one. */
function numberOf(source: string, at: Counters): string {
  const style = diffLineStyle(source);
  if (style === "diffHunk" || style === "dim") return "";
  if (style === "diffDel") return String(at.old++);
  if (style !== "diffAdd") at.old += 1;
  return String(at.now++);
}

/** A diff's lines with their file line numbers, from its hunk heads. Lines
 * before the first hunk head have none. */
export function numberDiff(lines: readonly string[]): NumberedLine[] {
  const at: Counters = { old: 0, now: 0 };
  let inHunk = false;
  return lines.map((source) => {
    const head = HUNK.exec(source);
    if (head) {
      at.old = Number(head[1]);
      at.now = Number(head[2]);
      inHunk = true;
    }
    return { no: inHunk ? numberOf(source, at) : "", source };
  });
}
