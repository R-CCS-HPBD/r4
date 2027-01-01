/**
 * One word and one look per stage, on every page.
 *
 * The server's services name the same stage differently (a job is
 * `completed`, a run `succeeded`, a session `ongoing`). The page shows one
 * word; the server's own value stays in the tooltip.
 */

import { NO_VALUE, formatTime, isoTime } from "../companion/format";

export type StatusWord =
  | "queued" | "starting" | "running" | "finished" | "ready" | "degraded" | "failed" | "stopped";

/*
 * `active` is not here: the server says it of registered things (an asset, an
 * account, a grant) that are in use, not of work that is running. It is
 * shown as received.
 */
const WORDS: Record<string, StatusWord> = {
  queued: "queued",
  planned: "queued",
  created: "queued",
  submitted: "queued",
  pending: "queued",
  provisioning: "starting",
  starting: "starting",
  staging: "starting",
  running: "running",
  ongoing: "running",
  completed: "finished",
  succeeded: "finished",
  finished: "finished",
  all_complete: "finished",
  ready: "ready",
  available: "ready",
  degraded: "degraded",
  failed: "failed",
  error: "failed",
  cancelled: "stopped",
  canceled: "stopped",
  stopped: "stopped",
  expired: "stopped",
  terminated: "stopped",
};

/** A mark beside the word, so the stage is not told by colour alone. */
const MARKS: Record<StatusWord, string> = {
  queued: "○",
  starting: "◔",
  running: "▶",
  finished: "✓",
  ready: "●",
  degraded: "▲",
  failed: "✕",
  stopped: "■",
};

function known(raw: string): StatusWord | null {
  return WORDS[raw.trim().toLowerCase()] ?? null;
}

/** The word shown for a server value; a value this console does not know is shown as received. */
export function statusWord(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw.trim() === "") return "";
  return known(raw) ?? raw;
}

export function Status({ value }: { value: string | null | undefined }) {
  const word = statusWord(value);
  if (!word) return <span className="r4-muted">{NO_VALUE}</span>;
  const stage = known(value ?? "");
  return (
    <span
      className={`r4-status r4-status-${stage ?? "other"}`}
      title={stage && stage !== value ? `The server calls this "${value}"` : undefined}
    >
      <span aria-hidden="true" className="r4-status-mark">{stage ? MARKS[stage] : "·"}</span>
      {word}
    </span>
  );
}

/** A date in the reader's zone; the tooltip holds the same moment in UTC. */
export function Time({ value, timeZone, seconds }: {
  value: unknown;
  timeZone?: string;
  /** For lines of a log, where two entries share a minute. */
  seconds?: boolean;
}) {
  const iso = isoTime(value);
  const text = formatTime(value, timeZone, seconds);
  if (!iso) return <span>{text}</span>;
  return <time dateTime={iso} title={`${iso} (UTC)`}>{text}</time>;
}
