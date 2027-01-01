/**
 * Plain mode (`r4 console --plain`, lane UX-S7): the session runtime of
 * shell2 with no renderer. stdin lines are messages and answers; stdout is
 * an append-only log of the same rows the goldens hold. No alternate
 * screen, no spinner, no cursor movement: a screen reader and a pipe read
 * it as text.
 *
 * `PlainSession` is the glue (one runtime, one printer); `runPlain` is the
 * process: the bridge, stdin, stdout, signals and the exit code.
 *
 * Every line goes through `safeText` once more before it is written: the
 * rows are display-safe already (the core cleans the view), and this pass
 * keeps any line a later builder adds from reaching the terminal with a
 * live control sequence.
 *
 * 2026-12-30 (UX review, decision D1): the Asks are the dock's
 * (`plainAsk`): a plan lists `run it — ask before each tool` first and
 * autopilot last, as on the card, so a number means the same answer in
 * both. A standing grant (`always`, autopilot) is not sent by its number
 * alone: the console asks for the number once more (`grantQuestion`), and
 * any other line withdraws it. The number with a note is refused
 * (`grantNoteRefusal`): a note goes with a single answer, as on the card.
 *
 * 2026-12-30 (rubric-22, decision D3): a line queued behind a turn the
 * user stopped (`/stop`, Ctrl+C) is not sent. Plain mode has no composer
 * to give it back to, so it says which line was not sent (`stoppedUnsent`)
 * and the queue is empty: the line no longer leaves by itself ahead of
 * the next one, and input that ends after the stop ends the run.
 *
 * 2026-12-30 (rubric-18, decisions D4 and D8): the start says where the
 * console stands (`plainStatusLine`: model, mode, signed in or out, or
 * offline) and how the mode is used (`PLAIN_HELP`); `/help` prints that
 * again. A line typed on a terminal is on screen already (the terminal
 * echoed it), so its ` › text` row is not printed a second time
 * (`PlainSessionOptions.echoed`); piped input keeps the row, and so does a
 * line that waited behind a turn whose rows were printed after it. A refused
 * send says why: offline, or nothing to send.
 */

import { createInterface } from "node:readline";
import { MARK, asciiText, safeText } from "../../../../r4-console-core/src/render/index";
import { type Ask, type SessionView, askById, openAsks } from "../../../../r4-console-core/src/view/index";
import { resultsUnsent } from "../state/stop-return";
import { userLine } from "../thread/local-rows";
import { CompanionBridgeClient } from "../../bridge/jsonl-client";
import { SHELL_VERSION } from "../brand";
import { answerCalls, runCalls } from "../dock/answer";
import { shapeAsk } from "../dock/shape";
import { type DockEffect, isStanding } from "../dock/types";
import type { A11ySettings } from "../settings/types";
import { type BridgeStatus, SessionRuntime, type SubmitOutcome } from "../state/runtime";
import type { BridgePort } from "../state/wire-tap";
import { askLines } from "./ask";
import { parsePlainLine } from "./input";
import { PLAIN_HELP, PLAIN_HELP_OFFLINE, forgetGone, initialPrinter, plainStartLine, plainStatusLine, printStep, withoutUserLines } from "./printer";
import { activeAccount, activeCredential } from "../state/account";
import { OFFLINE, OFFLINE_NEXT } from "../state/status-words";
import { PLAIN_EXIT, PLAIN_EXIT_NEXT, plainTurns } from "./transcript";
import type { PlainCommand, PlainGlyphs, PlainTurn, PrinterState } from "./types";

/** What `PlainSession` needs of the runtime. */
export type PlainRuntime = Pick<
  SessionRuntime,
  "view" | "busy" | "queued" | "submit" | "stop" | "answerApproval" | "answerQuestion"
> & { readonly status: BridgeStatus };

export interface PlainSessionOptions {
  runtime: PlainRuntime;
  write: (text: string) => void;
  /** Columns of the output; a pipe has none, so the caller picks one. */
  width: () => number;
  now?: () => number;
  glyphs?: PlainGlyphs;
  /** The input is a terminal that shows each typed line itself. Absent:
   * it is not (a pipe, a test), and every user row is printed. */
  echoed?: () => boolean;
}

export const PLAIN_WIDTH = 80;
const SETTLE_POLL_MS = 100;

export const OUTCOME_NOTES: Readonly<Record<SubmitOutcome, string>> = {
  sent: "",
  queued: "queued: it is sent when the turn ends",
  refused: "not sent: there is nothing to send",
  held: "held: it is sent once the open question is answered",
};
/** A message typed with no backend: why, and what to do (decision D3). */
export const OFFLINE_UNSENT = `${OFFLINE}: not sent. To chat, ${OFFLINE_NEXT} (/quit ends this one)`;
/** A message typed after the agent stopped: it starts the agent again. */
export const QUEUED_FOR_AGENT = "the agent is starting again: the message is sent when it is up";
export const STOPPING = "stopping the turn";

/** What to say of a message that did not leave at once; "" when it did.
 * `status`: the agent's state when the line was typed. */
export function unsentNote(outcome: SubmitOutcome, status: BridgeStatus): string {
  if (outcome === "refused" && status === "offline") return OFFLINE_UNSENT;
  return outcome === "queued" && status === "down" ? QUEUED_FOR_AGENT : OUTCOME_NOTES[outcome];
}
export const NOTHING_TO_STOP = "no turn is running";
export const INPUT_ENDED_ASKING = "input ended while a question is open: stopping the turn";

/** A line that waited behind the turn the user stopped: it was not sent. */
export function stoppedUnsent(text: string): string {
  return `stopped · not sent: "${text.trim()}" (type it again to send it)`;
}

/** The input ended with the agent stopped: what is queued never leaves. */
export function bridgeDownUnsent(count: number): string {
  return `the agent stopped: ${count} message${count === 1 ? "" : "s"} not sent`;
}

/** Signed out, with the next step: plain mode has no sign-in of its own. */
export const PLAIN_SIGNED_OUT = "signed out: sign in with `r4 auth login` in a shell, then start this again";
const CREDENTIAL_WORDS: Readonly<Record<string, string>> = { jwt: "signed in", "api-key": "signed in with an API key", none: PLAIN_SIGNED_OUT };

/** How the console is signed in, for the start's status line: `signed in
 * as mnagaso`, `signed out`, `offline: …`; "" while no reply has said. */
export function plainSignIn(status: BridgeStatus, credential: string, account: string): string {
  if (status === "offline") return `${OFFLINE}: no backend, nothing can be sent`;
  if (account !== "" && credential !== "none") return `signed in as ${account}`;
  return CREDENTIAL_WORDS[credential] ?? "";
}

/** Several Asks are open: each printed its own hint, but a typed number
 * answers the oldest one (`parsePlainLine`), not the last one printed. */
export function asksOpen(count: number, oldestPrompt: string): string {
  return `${count} questions are open: a number answers the oldest first, "${oldestPrompt}"`;
}

/** A standing grant was typed once: what to type to confirm it. */
export function grantQuestion(label: string, number: number): string {
  return `"${label}" also answers later requests: type ${number} again to confirm, or another answer`;
}

/** A standing grant typed with a note: nothing is sent and nothing is
 * confirmed (review of slice 1, 2026-12-30: `2 with a note` typed first
 * lost the note without a word, typed second it granted `always`). The
 * card refuses the same (`STANDING_NOTE_HINT`). */
export function grantNoteRefusal(number: number): string {
  return `nothing sent: a note goes with a single answer. Type ${number} alone for this one, or the note after another number`;
}

/** The Ask as plain mode lists it: the dock's order and labels (so `1` is
 * the same answer as on the card). The body stays the request: the plan's
 * text is the turn printed just above, and is not printed twice. */
export function plainAsk(ask: Ask, view: SessionView): Ask {
  const shaped = shapeAsk(ask, view);
  return { ...ask, options: shaped.options };
}

function plainAsks(view: SessionView): Ask[] {
  return openAsks(view).map((ask) => plainAsk(ask, view));
}

/** The standing grant `effect` asks for, as `<ask id> <option id>`; ""
 * for any other answer. */
function grantOf(ask: Ask, effect: DockEffect): string {
  if (effect.kind !== "answer" || !isStanding(ask, effect.optionId)) return "";
  return `${ask.id} ${effect.optionId}`;
}

export class PlainSession {
  private state: PrinterState = initialPrinter();
  private readonly now: () => number;
  /** The Ask a typed number answers, once named by `asksOpen`; "" while at
   * most one Ask is open. */
  private target = "";
  /** The standing grant typed once and not confirmed yet (`grantOf`). */
  private granting = "";
  /** A line was typed on a terminal and sent or queued, and nothing was
   * printed since but the console's own note: the user row of the next new
   * turn is on screen already. Output in between ends it, so a line that
   * waited behind a turn's rows is shown again when its own turn starts. */
  private typed = false;
  /** The agent stopped and is not up again yet (`afterRestart`). */
  private wasDown = false;
  /** That the agent stopped is on the terminal (a turn's error row, or
   * the console's own line); until it is up again. */
  private exitSaid = false;

  constructor(private readonly opts: PlainSessionOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Print what the session holds now and was not printed yet. */
  flush(): void {
    const view = this.opts.runtime.view();
    const glyphs = this.opts.glyphs ?? {};
    const all = plainTurns(view, this.opts.width(), { now: this.now(), ...(glyphs.ascii ? { ascii: true } : {}) });
    this.afterRestart(all);
    const turns = this.unechoed(all);
    const open = plainAsks(view);
    const asks = open.map((ask) => ({ id: ask.id, lines: askLines(ask, glyphs) }));
    const step = printStep(this.state, { turns, asks });
    this.state = step.state;
    // Rows went out after the typed line: its echo is no longer the last thing read.
    if (step.lines.length > 0) this.typed = false;
    this.print(step.lines);
    this.sayExit(step.lines);
    this.nameTarget(open);
  }

  /** The agent stopped with no turn running: no error row says so, and
   * plain mode shows no toast (2026-12-31: the terminal stayed silent
   * until the next line was typed). Said once, in the error row's words. */
  private sayExit(printed: readonly string[]): void {
    if (printed.some((text) => text.includes(PLAIN_EXIT))) this.exitSaid = true;
    if (this.opts.runtime.status !== "down" || this.exitSaid) return;
    this.exitSaid = true;
    this.note(`${PLAIN_EXIT}. ${PLAIN_EXIT_NEXT}`);
  }

  /** From the moment the agent stopped until it is up again: turns that
   * left the session (the new agent started a new one) are forgotten, so
   * a new turn with an old id is printed (`forgetGone`). */
  private afterRestart(turns: readonly PlainTurn[]): void {
    const status = this.opts.runtime.status;
    if (status === "down") this.wasDown = true;
    if (!this.wasDown) return;
    if (status === "up") this.wasDown = this.exitSaid = false;
    this.state = forgetGone(this.state, turns.map((turn) => turn.id));
  }

  /** The turns, the one a typed line just started without its user row. */
  private unechoed(turns: PlainTurn[]): PlainTurn[] {
    if (!this.typed) return turns;
    const fresh = turns.findIndex((turn) => !this.state.users.includes(turn.id));
    if (fresh === -1) return turns;
    this.typed = false;
    return turns.map((turn, index) => (index === fresh ? withoutUserLines(turn) : turn));
  }

  /** The lines under the brand: where the console stands, and how plain
   * mode is used. */
  start(): void {
    const rt = this.opts.runtime;
    const { model, mode } = rt.view().session;
    const status = plainStatusLine({ model, mode, signIn: plainSignIn(rt.status, activeCredential(), activeAccount()) });
    this.print([...(status === "" ? [] : [this.opts.glyphs?.ascii ? asciiText(status) : status]), ...this.helpLines()]);
  }

  /** The help that is true now: with no backend, only what still works. */
  private helpLines(): string[] {
    const lines = this.opts.runtime.status === "offline" ? PLAIN_HELP_OFFLINE : PLAIN_HELP;
    return lines.map((text) => `  ${text}`);
  }

  private help(): void {
    this.print(this.helpLines());
    this.state = { ...this.state, userTail: "" };
  }

  /** A message: sent, queued or refused, and said which when it did not
   * leave at once. */
  private send(text: string): void {
    const rt = this.opts.runtime;
    const before = rt.status;
    this.typed = this.opts.echoed?.() === true;
    const outcome = rt.submit(text);
    // A queued line keeps it (2026-12-31: after the agent stopped the line
    // was printed again right under its own echo); a refused one starts no turn.
    if (outcome !== "sent" && outcome !== "queued") this.typed = false;
    this.note(unsentNote(outcome, before));
  }

  /** With two or more Asks open, say once which one a number answers;
   * again when that changes. */
  private nameTarget(open: readonly Ask[]): void {
    const oldest = open.length > 1 ? open[0] : undefined;
    const next = oldest?.id ?? "";
    if (next === this.target) return;
    this.target = next;
    if (oldest) this.note(asksOpen(open.length, oldest.prompt));
  }

  /** One line of stdin. True: the user asked to quit. */
  line(text: string): boolean {
    const view = this.opts.runtime.view();
    const command = parsePlainLine(text, plainAsks(view)[0]);
    if (command.kind === "quit") return true;
    this.run(command, view);
    this.flush();
    return false;
  }

  /** Nothing runs, nothing waits: the input may end here. */
  settled(): boolean {
    const rt = this.opts.runtime;
    return !rt.busy() && rt.queued().length === 0;
  }

  asking(): boolean {
    return openAsks(this.opts.runtime.view()).length > 0;
  }

  /** The turn the user stopped is over (the runtime's `onStopped`): what
   * waited behind it was not sent; each line is named, after the turn's
   * own last rows. */
  stopped(returned: readonly string[], dropped: readonly string[]): void {
    this.flush();
    for (const text of returned) this.note(stoppedUnsent(text));
    const results = resultsUnsent(dropped.map(userLine));
    if (results !== "") this.note(`stopped · ${results}`);
  }

  /** A line of the console itself (not of the session): `· text`. A turn's
   * blocks printed after it get their empty line (`PrinterState.userTail`). */
  note(text: string): void {
    if (text === "") return;
    this.print([`${this.opts.glyphs?.ascii ? asciiText(MARK.note) : MARK.note} ${text}`]);
    this.state = { ...this.state, userTail: "" };
  }

  private print(lines: readonly string[]): void {
    if (lines.length === 0) return;
    this.opts.write(`${lines.map((line) => safeText(line)).join("\n")}\n`);
  }

  /** `/stop`. `stopping` is said only of a turn that still runs after it
   * (a remote turn is over at once, and its own row says `stopped`). */
  private stop(): void {
    const rt = this.opts.runtime;
    if (!rt.stop()) return this.note(NOTHING_TO_STOP);
    if (rt.busy()) this.note(STOPPING);
  }

  private run(command: PlainCommand, view: SessionView): void {
    // Any line that is not an answer withdraws a grant typed once.
    if (command.kind !== "answer") this.granting = "";
    if (command.kind === "send") this.send(command.text);
    else if (command.kind === "answer") this.answer(command.effect, view);
    else if (command.kind === "stop") this.stop();
    else if (command.kind === "help") this.help();
    else if (command.kind === "refused") this.note(command.why);
  }

  /** True: the answer may go out. False: it is a standing grant typed for
   * the first time, and the console asked for it once more. */
  private granted(ask: Ask, effect: DockEffect): boolean {
    const grant = grantOf(ask, effect);
    if (grant === "" || effect.kind !== "answer") return this.ungranted();
    const index = ask.options.findIndex((option) => option.id === effect.optionId);
    // A note never confirms a grant, and never opens one: it would be lost.
    if (effect.note !== undefined) return this.ungranted(grantNoteRefusal(index + 1));
    const confirmed = grant === this.granting;
    this.granting = confirmed ? "" : grant;
    if (!confirmed) this.note(grantQuestion(ask.options[index]?.label ?? "", index + 1));
    return confirmed;
  }

  /** No grant is waiting any more. With `refusal`: say it, send nothing. */
  private ungranted(refusal?: string): boolean {
    this.granting = "";
    if (refusal !== undefined) this.note(refusal);
    return refusal === undefined;
  }

  private answer(effect: DockEffect, view: SessionView): void {
    const found = askById(view, effect.askId);
    const ask = found ? plainAsk(found, view) : undefined;
    if (!ask || !this.granted(ask, effect)) return;
    const rt = this.opts.runtime;
    runCalls(answerCalls(ask, effect), {
      answerApproval: (id, decision) => rt.answerApproval(id, decision),
      answerQuestion: (id, answer) => rt.answerQuestion(id, answer),
      submit: (text) => this.note(OUTCOME_NOTES[rt.submit(text)]),
      toast: (text) => this.note(text),
    });
  }
}

export interface PlainBoot {
  /** `R4_TUI_BACKEND=offline` or `--demo`: no bridge. */
  forceOffline: boolean;
  a11y: A11ySettings;
  /** Tests pass their own bridge; default: the real bridge client. */
  bridge?: BridgePort | null;
  input?: NodeJS.ReadableStream;
  write?: (text: string) => void;
  columns?: () => number | undefined;
  /** The input echoes what is typed. Default: it does when it is the
   * process's own stdin and a terminal. */
  echoed?: boolean;
}

function echoes(boot: PlainBoot): boolean {
  if (boot.echoed !== undefined) return boot.echoed;
  return boot.input === undefined && process.stdin.isTTY === true;
}

function bridgeOf(boot: PlainBoot): BridgePort | null {
  if (boot.bridge !== undefined) return boot.bridge;
  return boot.forceOffline ? null : new CompanionBridgeClient({});
}

/** The bridge is down and no turn runs: a queued message waits for a
 * restart that only a typed line would start, and the input has ended. */
function strandedQueue(session: PlainSession, runtime: PlainRuntime): boolean {
  if (runtime.status !== "down" || runtime.busy()) return false;
  const count = runtime.queued().length;
  if (count > 0) session.note(bridgeDownUnsent(count));
  return true;
}

/** Resolve once the session settled after the input ended: 0, or 1 when a
 * question was open (it is stopped: nobody is left to answer it) or the
 * bridge is down. */
function afterInput(session: PlainSession, runtime: PlainRuntime): Promise<number> {
  return new Promise((resolve) => {
    const check = (): boolean => {
      if (session.asking()) {
        session.note(INPUT_ENDED_ASKING);
        runtime.stop();
        resolve(1);
        return true;
      }
      if (strandedQueue(session, runtime)) {
        resolve(1);
        return true;
      }
      if (!session.settled()) return false;
      resolve(runtime.status === "down" ? 1 : 0);
      return true;
    };
    if (check()) return;
    const timer = setInterval(() => {
      if (check()) clearInterval(timer);
    }, SETTLE_POLL_MS);
  });
}

/** Run plain mode to its end; the answer is the exit code. */
export async function runPlain(boot: PlainBoot): Promise<number> {
  const write = boot.write ?? ((text: string) => void process.stdout.write(text));
  const columns = boot.columns ?? (() => process.stdout.columns);
  let session: PlainSession | undefined;
  const runtime = new SessionRuntime({
    bridge: bridgeOf(boot),
    onChange: () => session?.flush(),
    onStopped: (_end, returned, dropped) => session?.stopped(returned, dropped),
  });
  session = new PlainSession({
    runtime,
    write,
    width: () => columns() ?? PLAIN_WIDTH,
    glyphs: boot.a11y.ascii ? { ascii: true } : {},
    echoed: () => echoes(boot),
  });
  // Ctrl+C stops the running turn; with none running it ends the console.
  const onInterrupt = (): void => {
    if (!runtime.stop()) void runtime.shutdown().finally(() => process.exit(130));
  };
  process.on("SIGINT", onInterrupt);
  write(`${boot.a11y.ascii ? asciiText(plainStartLine(SHELL_VERSION)) : plainStartLine(SHELL_VERSION)}\n`);
  try {
    await runtime.start();
    session.start();
    session.flush();
    return await readLines(session, runtime, boot.input ?? process.stdin);
  } finally {
    process.off("SIGINT", onInterrupt);
    await runtime.shutdown();
  }
}

function readLines(session: PlainSession, runtime: PlainRuntime, input: NodeJS.ReadableStream): Promise<number> {
  const lines = createInterface({ input, terminal: false });
  return new Promise((resolve) => {
    let done = false;
    const finish = (code: number): void => {
      if (done) return;
      done = true;
      lines.close();
      resolve(code);
    };
    lines.on("line", (text) => {
      if (session.line(text)) finish(0);
    });
    lines.on("close", () => {
      if (!done) void afterInput(session, runtime).then(finish);
    });
  });
}
