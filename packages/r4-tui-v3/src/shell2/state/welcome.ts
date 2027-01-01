/**
 * The first screen says how the console is connected (UX review
 * 2026-12-30, decision D4; findings persona-16, rubric-11, rubric-12):
 * one row under `R4 · <model> via <venue>`.
 *
 * - signed in: `signed in as <account> · project <project>`;
 * - signed out: that it is, what needs a sign-in, and the command that
 *   signs in (until then only a red `signed out` in the footer said so);
 * - offline: one word for it, what works, and what to do. The core's own
 *   row (`OFFLINE_WELCOME`, "demo: no backend — …") is dropped and the
 *   keys row no longer starts with the invitation to chat.
 *
 * The welcome's rows are the core's (`render/chrome.ts` `welcomeLines`),
 * which this lane does not edit: the rows are found by asking the core for
 * them again (never by a copy of its strings) and rewritten in place. The
 * Thread region keeps its height: the new row takes a blank row under the
 * welcome, or, on a screen with none, the place of the keys row.
 */

import { type Line, type RenderCtx, type Row, type Span, SEP, placed, rowText, span, welcomeLines, wrapSpans } from "../../../../r4-console-core/src/render/index";
import { OFFLINE, OFFLINE_NEXT } from "./status-words";

export interface WelcomeFacts {
  /** Started with no backend. */
  offline: boolean;
  /** `jwt`, `api-key`, `none`; "" while no reply has said. */
  credential: string;
  /** The account signed in; "" when the credential names none. */
  account: string;
  project: string;
}

export const OFFLINE_ROW = `${OFFLINE}: no backend. /tour and /help work. To chat, ${OFFLINE_NEXT}`;
export const SIGNED_OUT_ROW = "signed out: the platform's models, runs and data need a sign-in. Type /connect to sign in, or /login for the steps";

const CREDENTIAL_WORDS: Readonly<Record<string, string>> = { jwt: "a login token", "api-key": "an API key" };

/** `signed in as mnagaso · project example`; with a credential that names
 * no account, `signed in with an API key · …`. */
function signedInRow(facts: WelcomeFacts): string {
  const how = CREDENTIAL_WORDS[facts.credential] ?? "";
  const who = facts.account !== "" ? `signed in as ${facts.account}` : how === "" ? "" : `signed in with ${how}`;
  if (who === "") return "";
  return facts.project === "" ? who : `${who}${SEP}project ${facts.project}`;
}

/** The status row of the first screen; "" while nothing is known yet. */
export function welcomeStatus(facts: WelcomeFacts): { text: string; style?: Span["style"] } {
  if (facts.offline) return { text: OFFLINE_ROW, style: "failed" };
  if (facts.credential === "none") return { text: SIGNED_OUT_ROW, style: "failed" };
  return { text: signedInRow(facts), style: "dim" };
}

/** The core's welcome with no logo and no recent sessions, as text: the
 * name row, the keys rows and, with `offline`, its offline rows. */
function coreHead(ctx: RenderCtx, offline: boolean): string[] {
  const { brand: _brand, recent: _recent, offline: _offline, ...ui } = ctx.ui;
  const lines = welcomeLines({ ...ctx, ui: offline ? { ...ui, offline: true } : ui });
  return lines.map((one) => rowText(one).trim());
}

/** Do the rows from `at` read as `texts`, in order? */
function runAt(rows: readonly string[], at: number, texts: readonly string[]): boolean {
  return texts.length > 0 && texts.every((text, index) => rows[at + index] === text);
}

function wrapped(text: string, style: Span["style"], ctx: RenderCtx): Row[] {
  const lines: Line[] = wrapSpans([span(text, style)], ctx.avail).map((spans) => ({ spans }));
  return placed(lines, ctx);
}

/** The keys row without its first part, the invitation to chat: offline
 * there is nobody to chat with. Read from the core's row at a width that
 * never wraps it. */
function keysWithoutInvite(ctx: RenderCtx): Row[] {
  const whole = coreHead({ ...ctx, avail: 10_000 }, false)[1] ?? "";
  return wrapped(whole.split(SEP).slice(1).join(SEP), "dim", ctx);
}

/** `rows` cut or filled to `height` rows: blank rows at the end go first.
 * null when the rows that say something do not fit. */
function fitted(rows: Row[], height: number): Row[] | null {
  const out = [...rows];
  while (out.length > height && out.at(-1)?.spans.length === 0) out.pop();
  if (out.length > height) return null;
  while (out.length < height) out.push({ region: "thread", spans: [] });
  return out;
}

/** Where the rows `texts` stand in `rows`, in order; -1: nowhere. */
function runIndex(rows: readonly string[], texts: readonly string[]): number {
  return rows.findIndex((_text, index) => runAt(rows, index, texts));
}

interface Found {
  /** The rows before the welcome's keys (and offline) rows, and after. */
  before: Row[];
  after: Row[];
  /** The core's keys rows as they stand; [] when the region cut them off. */
  keys: Row[];
}

/** The core's keys rows and, offline, its own offline rows, wherever the
 * region shows them (a short screen shows the welcome's last rows only). */
function findWelcome(thread: readonly Row[], ctx: RenderCtx, offline: boolean): Found | null {
  const texts = thread.map((one) => rowText(one).trim());
  const keys = coreHead(ctx, false).slice(1);
  const stale = offline ? coreHead(ctx, true).slice(1 + keys.length) : [];
  const keysAt = runIndex(texts, keys);
  const staleAt = runIndex(texts, stale);
  if (keysAt === -1 && staleAt === -1) return null;
  const from = keysAt === -1 ? staleAt : keysAt;
  const to = staleAt === -1 ? keysAt + keys.length : staleAt + stale.length;
  return { before: thread.slice(0, from), after: thread.slice(to), keys: keysAt === -1 ? [] : thread.slice(keysAt, keysAt + keys.length) };
}

/**
 * The Thread region with the status row on the welcome. The same rows
 * when the region does not show the welcome, or nothing is known to say.
 */
export function withWelcomeStatus(thread: Row[], ctx: RenderCtx, facts: WelcomeFacts): Row[] {
  const status = welcomeStatus(facts);
  if (status.text === "") return thread;
  const found = findWelcome(thread, ctx, facts.offline);
  if (found === null) return thread;
  const mine = wrapped(status.text, status.style, ctx);
  const keys = facts.offline && found.keys.length > 0 ? keysWithoutInvite(ctx) : found.keys;
  const room = thread.length;
  // No blank row to give up: the status takes the place of the keys row,
  // and on a screen shorter still it is cut to the rows there are.
  const short = [...found.before, ...mine, ...found.after];
  return fitted([...found.before, ...mine, ...keys, ...found.after], room) ?? fitted(short, room) ?? short.slice(0, room);
}
