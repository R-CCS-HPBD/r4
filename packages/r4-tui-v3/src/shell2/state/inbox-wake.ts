/**
 * ADR-114 D-6 in shell2 (2026-12-04, gap C8): when another R4 session sends
 * this one a message and the session is idle, a turn starts so the agent
 * reads its inbox. The rule and the words are those of the classic shell
 * (`src/commands/session-inbox.ts`): R4's own words, no sender text in the
 * prompt; one wake per arrival; never while a turn runs or a message
 * waits; `R4_SESSION_BUS_WAKE=0` turns the wake off (the Thread note stays,
 * core `project/notes.ts`).
 */

type Rec = Record<string, unknown>;

export const SESSION_INBOX_WAKE_TEXT =
  "New messages from other R4 sessions arrived. Read them with session_inbox and act on them as you judge fit.";

export function wakeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const raw = String(env.R4_SESSION_BUS_WAKE ?? "").trim().toLowerCase();
  return !["0", "off", "false", "no"].includes(raw);
}

export interface WakeContext {
  /** The session on screen. */
  sid: string;
  /** A turn runs or a message waits in the queue. */
  busy: boolean;
  /** The arrival the last wake was for; "" when none. */
  wokenFor: string;
  enabled: boolean;
}

/** The newest arrival id of this session's inbox line; "" when the line
 * is not one or holds nothing unread. */
function arrival(line: Rec, sid: string): string {
  const payload = line.session_inbox;
  if (typeof payload !== "object" || payload === null) return "";
  const row = payload as Rec;
  const unread = typeof row.unread === "number" ? row.unread : 0;
  if (row.session_id !== sid || unread <= 0) return "";
  return typeof row.latest === "string" ? row.latest : "";
}

/** The arrival id to wake for, or "" when this line wakes nothing. */
export function wakeFor(line: Rec, ctx: WakeContext): string {
  const latest = arrival(line, ctx.sid);
  if (latest === "" || !ctx.enabled || ctx.busy || latest === ctx.wokenFor) return "";
  return latest;
}
