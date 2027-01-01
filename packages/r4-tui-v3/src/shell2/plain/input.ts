/**
 * One line typed in plain mode, read as a command (lane UX-S7). Pure.
 *
 * TASK ux-s7-06 implements `parsePlainLine`; the doc comment is the spec.
 */

import type { AskInputRef, PlainCommand } from "./types";

/** A command plain mode does not have: it names the ones it has, `/help`
 * first (UX review 2026-12-30, rubric-18: `/help` itself was refused). */
export const NOT_IN_PLAIN = "that command is not in plain mode. It has /help, /stop, /reject and /quit";
export const NO_ASK = "nothing to reject: no question is open";

/** `/name` or `/name args`. A path (`/home/me/x.csv …`) is not a command. */
export const COMMAND_SHAPE = /^\/[A-Za-z][\w-]*(?:\s|$)/u;

/**
 * What `line` asks for. `ask` is the oldest open Ask of the session, if any.
 * `t` below is `line.trim()`. First match wins:
 *
 * 1. `t === ""` → `{ kind: "none" }`.
 * 2. `t` is `/quit` or `/exit` → `{ kind: "quit" }`; `t` is `/help` or
 *    `/?` → `{ kind: "help" }` (2026-12-30).
 * 3. `t` is `/stop` → `{ kind: "stop" }`.
 * 4. `t` is `/reject`: with an `ask`,
 *    `{ kind: "answer", effect: { kind: "reject", askId: ask.id } }`;
 *    without, `{ kind: "refused", why: NO_ASK }`.
 * 5. `t` matches `COMMAND_SHAPE` → `{ kind: "refused", why: NOT_IN_PLAIN }`.
 * 6. No `ask` → `{ kind: "send", text: line }` (the line as typed, not trimmed).
 * 7. `ask` with options (n = `ask.options.length` > 0):
 *    a. `t` matches `/^(\d+)(?:\s+(.*))?$/` and the number k is 1..n →
 *       `{ kind: "answer", effect: { kind: "answer", askId: ask.id, optionId: ask.options[k - 1].id } }`,
 *       plus `note` (the second group, trimmed) only when that is non-empty.
 *    b. anything else → `{ kind: "refused", why: "answer with 1-<n>, or /reject" }`
 *       (`"answer with 1, or /reject"` when n is 1).
 * 8. `ask` without options →
 *    `{ kind: "answer", effect: { kind: "answer", askId: ask.id, note: t } }`.
 *
 * The returned objects have exactly the keys named here (no `note: undefined`).
 */
export function parsePlainLine(line: string, ask?: AskInputRef): PlainCommand {
  const t = line.trim();
  if (t === "") return { kind: "none" };
  const fixed = fixedCommand(t, ask);
  if (fixed) return fixed;
  if (COMMAND_SHAPE.test(t)) return { kind: "refused", why: NOT_IN_PLAIN };
  if (!ask) return { kind: "send", text: line };
  return ask.options.length > 0 ? numberedAnswer(t, ask) : freeAnswer(t, ask);
}

/** Rules 2–4: quit, help, stop and reject. Absent: the line is none of them. */
function fixedCommand(t: string, ask?: AskInputRef): PlainCommand | undefined {
  if (t === "/quit" || t === "/exit") return { kind: "quit" };
  if (t === "/help" || t === "/?") return { kind: "help" };
  if (t === "/stop") return { kind: "stop" };
  if (t !== "/reject") return undefined;
  return ask
    ? { kind: "answer", effect: { kind: "reject", askId: ask.id } }
    : { kind: "refused", why: NO_ASK };
}

/** Rule 7a: `k` or `k note`, k in 1..n. Absent: not a numbered answer. */
function numberedAnswer(t: string, ask: AskInputRef): PlainCommand {
  const m = /^(\d+)(?:\s+(.*))?$/u.exec(t);
  const k = m ? Number(m[1]) : 0;
  if (!m || k < 1 || k > ask.options.length) {
    const range = ask.options.length === 1 ? "1" : `1-${ask.options.length}`;
    return { kind: "refused", why: `answer with ${range}, or /reject` };
  }
  const note = m[2]?.trim();
  return {
    kind: "answer",
    effect: {
      kind: "answer",
      askId: ask.id,
      optionId: ask.options[k - 1].id,
      ...(note ? { note } : {}),
    },
  };
}

/** Rule 8: an Ask without options takes the whole trimmed line as its note. */
function freeAnswer(t: string, ask: AskInputRef): PlainCommand {
  return { kind: "answer", effect: { kind: "answer", askId: ask.id, note: t } };
}
