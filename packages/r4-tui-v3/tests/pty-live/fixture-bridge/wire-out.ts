/**
 * The fixture bridge's output line, clock and recorder (lane UX-F1).
 *
 * R4_PTY_FIXTURE_FROZEN=<ISO time>: a frozen run. The clock starts at that
 * instant and moves only by the scripted waits, which then cost no real
 * time; the session id is `fx-frozen`. Two frozen runs of the same client
 * script therefore write the same bytes, which is what makes a recording a
 * committed file (recordings/).
 *
 * R4_PTY_FIXTURE_RECORD=<file>: append every line of the wire, both ways, as
 * `{"t": <ms since start>, "dir": "in" | "out", "line": {...}}`. `in` is
 * what the console sent (requests, approval and ask_user answers), `out`
 * what the bridge wrote (replies, events, control envelopes).
 */

import { appendFileSync } from "node:fs";

type Json = Record<string, unknown>;

const FROZEN_AT = process.env.R4_PTY_FIXTURE_FROZEN ?? "";
const RECORD = process.env.R4_PTY_FIXTURE_RECORD ?? "";
const START_MS = FROZEN_AT ? Date.parse(FROZEN_AT) : Date.now();

/** Scripted time since the start, frozen runs only. */
let virtualMs = 0;

export const FROZEN = FROZEN_AT !== "";

/** The fixture session's id: fixed in a frozen run, per process otherwise. */
export const SESSION_ID = FROZEN ? "fx-frozen" : `fx-${process.pid}`;

/** The workspace the bridge reports: a fixed path in a frozen run. */
export const WORKSPACE_ROOT = FROZEN ? "/fx-workspace" : process.cwd();

function elapsedMs(): number {
  return FROZEN ? virtualMs : Date.now() - START_MS;
}

/** The bridge's wall clock as an ISO string. */
export function nowIso(): string {
  return new Date(START_MS + elapsedMs()).toISOString();
}

/** A scripted wait: real time, or a step of the frozen clock. */
export function sleep(ms: number): Promise<void> {
  if (!FROZEN) return new Promise((resolve) => setTimeout(resolve, ms));
  virtualMs += ms;
  // Still yield: a reply written by the caller's caller goes out first.
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function record(dir: "in" | "out", line: unknown): void {
  if (RECORD) appendFileSync(RECORD, `${JSON.stringify({ t: elapsedMs(), dir, line })}\n`);
}

/** Note one parsed line the console sent. */
export function noteInbound(line: Json): void {
  record("in", line);
}

/** Write one line to the console. */
export function emit(line: Json): void {
  record("out", line);
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

/** The legacy `{event: {type, message, data}}` line (_forward_event). */
export function emitEvent(type: string, message = "", data: Json = {}): void {
  emit({ event: { type, message, data } });
}

/** A control-schema envelope `{type, payload}` (control_schema.to_dict). */
export function emitControl(type: string, payload: Json): void {
  emit({ type, payload: { version: 1, ...payload } });
}
