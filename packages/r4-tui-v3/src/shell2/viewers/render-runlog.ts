/**
 * A run's log as the text viewer shows it (lane runs, 2026-12-24; audit
 * WJ-02): the reply of `workflow.logs { execution_id, step?, tail }`
 * (`bridge_server.workflow_logs`: `{ lines: [{ kind, text }], empty,
 * notice }`, the CLI's per-step projection of status, timing and the error
 * tail). Until now `logs` on a run or a step opened an empty child Thread.
 * Pure; the text is cleaned by `frame.ts` before it is drawn.
 */

type Rec = Record<string, unknown>;

/** What the viewer says when the server has no log line and no notice. */
export const NO_RUN_LOG = "no log recorded for this run yet";
/** Lines asked for (`tail`): the bridge's own default is the CLI's. */
export const RUN_LOG_TAIL = 200;

function rec(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;
}

function lineText(value: unknown): string | null {
  if (typeof value === "string") return value;
  const text = rec(value)?.text;
  return typeof text === "string" ? text : null;
}

/** The log's text, one line per reply line; the server's notice (else
 * `NO_RUN_LOG`) when it has none; null when the reply is not a log. */
export function runLogText(reply: unknown): string | null {
  const record = rec(reply);
  if (record === undefined || !Array.isArray(record.lines)) return null;
  const lines = record.lines.map(lineText).filter((line): line is string => line !== null);
  const notice = typeof record.notice === "string" ? record.notice.trim() : "";
  if (record.empty === true && notice !== "") return [...lines, "", notice].join("\n").trimStart();
  return lines.length > 0 ? lines.join("\n") : notice || NO_RUN_LOG;
}
