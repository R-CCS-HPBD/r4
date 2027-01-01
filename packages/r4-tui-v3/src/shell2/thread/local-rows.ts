/**
 * Rows the Thread draws that the view does not carry (UX review 2026-12-30,
 * findings tui-next persona-06 and rubric-15). Pure: `withLocalRows(view)`
 * returns the view the screen draws; the view the runtime holds, and
 * everything that acts on it (rewind, retry, the bridge), is not changed.
 *
 * 1. What the user answered. An approval whose tool call has a row of its
 *    own shows the decision there (`✓ file_edit … (approved)`, the core).
 *    One that has no such row (a gate, a call the agent never listed) left
 *    nothing: after "No" the Thread read `Understood` and a tick. Such an
 *    answered approval gets one row where it was asked:
 *
 *      · you approved once: Run shell command: echo fixture-approval-probe
 *      ⊘ you refused: Run shell command: echo fixture-approval-probe
 *
 *    A refusal of many lines has all of them one row below (`· what was
 *    asked · 18 lines`): a warning row has no detail of its own.
 *
 *    Derived from the Ask in the view (`state`, `answer`, `openedAt`), so
 *    it is there for an answer given anywhere (the card, the Tasks list)
 *    and after a session is resumed. A plan and a question are left out: a
 *    question has its own row (`? … → answer`), and the one plan Ask of a
 *    session opens again for each plan, so a row for it would move.
 *
 * 2. The result of a `!command`. The console sends it to the agent as a
 *    message written for the model (`lib/shell-relay.ts`
 *    `formatShellForAgent`), and the Thread showed that text as the user's
 *    own words. The turn is drawn as what happened instead:
 *
 *      › !ls /nonexistent
 *        · shell result · exit 1 · 70ms · sent to R4
 *          │ ls: /nonexistent: No such file or directory
 *
 * The rows are `notice` blocks with ids that start with `local:`: no
 * bridge call knows such an id, and a notice is not counted as work of the
 * turn (`no reply` stays true).
 *
 * A result that waits behind a running turn is in the queue, not in the
 * view yet: `queuedLine` is what the queued row says of it, and `userLine`
 * is what comes back to the composer (the command, never the message).
 */

import { type Ask, type Block, type SessionView, type Turn, turnsOf } from "../../../../r4-console-core/src/view/index";
import { tableList } from "../../../../r4-console-core/src/view/state";

/** Every block this module adds has an id that starts with this. */
export const LOCAL_PREFIX = "local:";

export function isLocalBlock(id: string | undefined): boolean {
  return id !== undefined && id.startsWith(LOCAL_PREFIX);
}

// ── the result of a `!command` ──────────────────────────────────────────────

/** The message `formatShellForAgent` writes (`lib/shell-relay.ts`; the same
 * test as `SHELL_RELAY` of `lib/tui-parity.ts`), taken apart. */
const RELAY =
  /^I ran `!([\s\S]*?)` in [^\n]*? — it did not run through your tools, so it is not in your tool history\.\nExit code: (\S+) \((\d+)ms\)\. Respond to the output below\.\n\n--- stdout ---\n([\s\S]*?)\n\n--- stderr ---\n([\s\S]*)$/u;

const EMPTY = "(empty)";
export const SENT_TO_AGENT = "sent to R4";
export const NO_OUTPUT = "(no output)";

export interface ShellRelay {
  command: string;
  exit: string;
  ms: number;
  stdout: string;
  stderr: string;
}

/** The parts of a relayed `!command` result; undefined for any other text. */
export function parseShellRelay(user: string): ShellRelay | undefined {
  const found = RELAY.exec(user);
  if (!found) return undefined;
  const [, command = "", exit = "", ms = "0", out = "", err = ""] = found;
  const stream = (text: string): string => (text.trim() === EMPTY ? "" : text.replace(/\n+$/u, ""));
  return { command, exit, ms: Number(ms), stdout: stream(out), stderr: stream(err) };
}

/** A user line as the user wrote it: `!ls` for the relayed result of
 * `!ls`, any other text as it is. The rewind card lists it, and a prompt
 * that comes back to the composer comes back as this. */
export function userLine(text: string): string {
  const relay = parseShellRelay(text);
  return relay ? `!${relay.command}` : text;
}

/** A turn that is the result of a `!command`: in the session's view (the
 * text that was sent) and in the view as drawn (the command, with the
 * result's row first). */
export function isShellTurn(turn: Pick<Turn, "id" | "user"> & Partial<Pick<Turn, "blocks">>): boolean {
  return parseShellRelay(turn.user) !== undefined || turn.blocks?.[0]?.id === shellBlockId(turn.id);
}

/** A queued message as its row above the composer says it: a `!command`'s
 * result that waits for the running turn is `!ls /nonexistent · shell
 * result, exit 1`, any other message is itself. */
export function queuedLine(text: string): string {
  const relay = parseShellRelay(text);
  if (!relay) return text;
  const [first = "", ...rest] = relay.command.split("\n");
  return `!${first}${rest.length > 0 ? " …" : ""} · shell result, exit ${relay.exit}`;
}

/** Toast: Up took a `!command`'s waiting result out of the queue. */
export function shellNotSent(command: string): string {
  return `${command.split("\n")[0] ?? ""}: its result is not sent to R4 · enter runs it again`;
}

/** What Up on the empty composer gets for a queued message, and what to
 * say of it: the command of a waiting result (its result is dropped: a
 * result goes to R4 as it was, or not at all), any other message as typed. */
export function takenBack(text: string): { text: string; toast?: string } {
  const line = userLine(text);
  return line === text ? { text } : { text: line, toast: shellNotSent(line) };
}

function duration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** `shell result · exit 1 · 70ms · sent to R4` */
export function shellSummary(relay: ShellRelay): string {
  return ["shell result", `exit ${relay.exit}`, duration(relay.ms), SENT_TO_AGENT].join(" · ");
}

/** The output as the row's body: stdout, then stderr under its own line
 * when both wrote something. */
export function shellBody(relay: ShellRelay): string {
  if (relay.stdout === "" && relay.stderr === "") return NO_OUTPUT;
  if (relay.stdout === "" || relay.stderr === "") return relay.stdout || relay.stderr;
  return `${relay.stdout}\n--- stderr ---\n${relay.stderr}`;
}

export function shellBlockId(turnId: string): string {
  return `${LOCAL_PREFIX}shell:${turnId}`;
}

function notice(id: string, turn: Turn, at: number, fields: Pick<Block, "summary"> & Partial<Block>): Block {
  return { id, turnId: turn.id, kind: "notice", state: "ok", startedAt: at, endedAt: at, ...fields };
}

/** The turn of a relayed `!command` as it is drawn; `turn` itself for any
 * other turn. */
function shellTurn(turn: Turn): Turn {
  const relay = parseShellRelay(turn.user);
  if (!relay) return turn;
  const block = notice(shellBlockId(turn.id), turn, turn.startedAt, { summary: shellSummary(relay), body: shellBody(relay) });
  return { ...turn, user: userLine(turn.user), blocks: [block, ...turn.blocks] };
}

// ── what the user answered ──────────────────────────────────────────────────

const APPROVED: Readonly<Record<string, string>> = {
  once: "you approved once",
  always: "you approved this and later calls of the tool this session",
};
export const REFUSED = "you refused";
export const NOT_ANSWERED = "not answered";
/** The person closed the question without answering (`Ask.dismissed`,
 * 2027-01-01; UX review 2026-12-30, web-next-rubric-12: a dismissed
 * question read like one that had timed out). */
export const DISMISSED = "you dismissed";
/** The row under a refusal that left words out: its detail is all of it. */
export const WHAT_WAS_ASKED = "what was asked";

/** The row names at most this many code points of what was asked; the
 * whole of it is the row's detail. */
const ASKED_MAX = 160;

function textLines(text: string | undefined): string[] {
  return (text ?? "").split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

function cut(text: string): string {
  const chars = [...text];
  return chars.length <= ASKED_MAX ? text : `${chars.slice(0, ASKED_MAX - 1).join("")}…`;
}

interface Asked {
  /** One line: what the row says was asked. */
  line: string;
  /** The whole of it, when the line leaves something out. */
  whole?: string;
}

/** What the row is written from: the prompt alone when it names what it
 * is about (or there is nothing else), else the prompt's first line and
 * the lines of the preview (the command, the diff). */
function askedSource(ask: Ask): { said: string; lines: number; whole: string } {
  const prompt = textLines(ask.prompt);
  const preview = textLines(ask.preview);
  const head = prompt[0] ?? "";
  const first = preview[0];
  if (first === undefined || ask.prompt.includes(first)) return { said: head, lines: prompt.length, whole: ask.prompt };
  return { said: `${head} — ${first}`, lines: preview.length, whole: ask.preview ?? "" };
}

function moreLines(rest: number): string {
  if (rest <= 0) return "";
  return ` (+${rest} more ${rest === 1 ? "line" : "lines"})`;
}

/** What was asked: the first line of the prompt, and the first line of
 * what it is about when the prompt does not say it. `(+17 more lines)`
 * counts what the line leaves out. */
function askedAbout(ask: Ask): Asked {
  const { said, lines, whole } = askedSource(ask);
  const short = cut(said);
  const line = `${short}${moreLines(lines - 1)}`;
  return line === said ? { line } : { line, whole };
}

function answerWords(ask: Ask): { words: string; refused: boolean } {
  if (ask.state === "expired") return { words: ask.dismissed === true ? DISMISSED : NOT_ANSWERED, refused: false };
  const answer = ask.answer ?? "";
  if (answer === "reject") return { words: REFUSED, refused: true };
  const known = Object.hasOwn(APPROVED, answer) ? APPROVED[answer] : undefined;
  return { words: known ?? `you answered ${answer}`, refused: false };
}

export function answerBlockId(askId: string): string {
  return `${LOCAL_PREFIX}answer:${askId}`;
}

export function askedBlockId(askId: string): string {
  return `${LOCAL_PREFIX}asked:${askId}`;
}

/** Block ids an Ask of the view is shown at: such an Ask has its row. */
function shownAsks(turns: readonly Turn[]): Set<string> {
  const ids = new Set<string>();
  for (const turn of turns) for (const block of turn.blocks) if (block.ref?.askId !== undefined) ids.add(block.ref.askId);
  return ids;
}

/** The approvals that were answered (or ended unanswered) and have no row
 * of their own in the Thread. */
function recordedAsks(view: SessionView, turns: readonly Turn[]): Ask[] {
  const shown = shownAsks(turns);
  return tableList(view.asks).filter((ask) => ask.kind === "approval" && ask.state !== "open" && !shown.has(ask.id));
}

/** The turn an Ask was asked in: the newest of its thread that had begun. */
function turnOfAsk(turns: readonly Turn[], ask: Ask): Turn | undefined {
  const own = turns.filter((turn) => turn.taskId === ask.taskId);
  return own.findLast((turn) => turn.startedAt <= ask.openedAt) ?? own.at(-1);
}

/** The row of an answer. A refusal is a warning row, which the core draws
 * as its one wrapped sentence with no detail to open: when that sentence
 * leaves lines out, a second row under it holds all that was asked
 * (`· what was asked · 18 lines`, opened as any row is). */
function answerBlocks(turn: Turn, ask: Ask): Block[] {
  const { words, refused } = answerWords(ask);
  const asked = askedAbout(ask);
  const summary = `${words}: ${asked.line}`;
  if (!refused) return [notice(answerBlockId(ask.id), turn, ask.openedAt, { summary, ...(asked.whole === undefined ? {} : { body: asked.whole }) })];
  const row = notice(answerBlockId(ask.id), turn, ask.openedAt, { summary, state: "blocked" });
  if (asked.whole === undefined) return [row];
  const count = textLines(asked.whole).length;
  const size = count > 1 ? ` · ${count} lines` : "";
  return [row, notice(askedBlockId(ask.id), turn, ask.openedAt, { summary: `${WHAT_WAS_ASKED}${size}`, body: asked.whole })];
}

/** `blocks` with `added` after the last block that had begun when the Ask
 * opened: the row stands where the question was put. */
function placed(blocks: readonly Block[], added: Block): Block[] {
  const after = blocks.findLastIndex((block) => block.startedAt <= added.startedAt);
  return [...blocks.slice(0, after + 1), added, ...blocks.slice(after + 1)];
}

function withAnswers(turn: Turn, asks: readonly Ask[]): Turn {
  if (asks.length === 0) return turn;
  const rows = asks.flatMap((ask) => answerBlocks(turn, ask));
  return { ...turn, blocks: rows.reduce<Block[]>((blocks, row) => placed(blocks, row), [...turn.blocks]) };
}

// ── the view as drawn ───────────────────────────────────────────────────────

function asksByTurn(view: SessionView, turns: readonly Turn[]): Map<string, Ask[]> {
  const byTurn = new Map<string, Ask[]>();
  for (const ask of recordedAsks(view, turns)) {
    const turn = turnOfAsk(turns, ask);
    if (turn) byTurn.set(turn.id, [...(byTurn.get(turn.id) ?? []), ask]);
  }
  return byTurn;
}

function drawn(view: SessionView): SessionView {
  const turns = tableList(view.turns);
  const answers = asksByTurn(view, turns);
  const next = turns.map((turn) => withAnswers(shellTurn(turn), answers.get(turn.id) ?? []));
  const changed = next.filter((turn, index) => turn !== turns[index]);
  if (changed.length === 0) return view;
  const byId = { ...view.turns.byId };
  const blockTurn = { ...view.blockTurn };
  for (const turn of changed) {
    byId[turn.id] = turn;
    for (const block of turn.blocks) if (isLocalBlock(block.id)) blockTurn[block.id] = turn.id;
  }
  return { ...view, turns: { ...view.turns, byId }, blockTurn };
}

const DRAWN = new WeakMap<SessionView, SessionView>();

/** The view with the local rows. The same object for the same `view` (a
 * frame is composed several times), and `view` itself when it has nothing
 * to add. `view` is never changed. */
export function withLocalRows(view: SessionView): SessionView {
  const known = DRAWN.get(view);
  if (known) return known;
  const next = drawn(view);
  DRAWN.set(view, next);
  return next;
}

/** The local rows that are drawn open: the output of a `!command` is what
 * the row is for. A level the user set for the row wins (`objects`). */
export function localExpand(view: SessionView, taskId?: string): Record<string, number> {
  const open: Record<string, number> = {};
  for (const turn of turnsOf(view, taskId)) {
    const first = turn.blocks[0];
    if (first !== undefined && first.id === shellBlockId(turn.id)) open[first.id] = 1;
  }
  return open;
}

/** `expand` with the rows of `localExpand` that it says nothing about; the
 * same object when there is nothing to add. The shell keeps the result as
 * its own state, so Enter on such a row closes it at the first press. */
export function seededExpand(expand: Readonly<Record<string, number>>, view: SessionView, taskId?: string): Readonly<Record<string, number>> {
  const missing = Object.entries(localExpand(view, taskId)).filter(([id]) => !Object.hasOwn(expand, id));
  return missing.length === 0 ? expand : { ...expand, ...Object.fromEntries(missing) };
}
