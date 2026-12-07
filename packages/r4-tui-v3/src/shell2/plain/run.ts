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
 */

import { createInterface } from "node:readline";
import { MARK, safeText } from "../../../../r4-console-core/src/render/index";
import { type Ask, type SessionView, askById, openAsks } from "../../../../r4-console-core/src/view/index";
import { CompanionBridgeClient } from "../../bridge/jsonl-client";
import { SHELL_VERSION } from "../brand";
import { answerCalls, runCalls } from "../dock/answer";
import type { DockEffect } from "../dock/types";
import type { A11ySettings } from "../settings/types";
import { type BridgeStatus, SessionRuntime, type SubmitOutcome } from "../state/runtime";
import type { BridgePort } from "../state/wire-tap";
import { askLines } from "./ask";
import { parsePlainLine } from "./input";
import { initialPrinter, plainStartLine, printStep } from "./printer";
import { plainTurns } from "./transcript";
import type { PlainCommand, PlainGlyphs, PrinterState } from "./types";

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
}

export const PLAIN_WIDTH = 80;
const SETTLE_POLL_MS = 100;

export const OUTCOME_NOTES: Readonly<Record<SubmitOutcome, string>> = {
  sent: "",
  queued: "queued: it is sent when the turn ends",
  refused: "not sent: there is no bridge, or nothing to send",
  held: "held: it is sent once the open question is answered",
};
export const STOPPING = "stopping the turn";
export const NOTHING_TO_STOP = "no turn is running";
export const INPUT_ENDED_ASKING = "input ended while a question is open: stopping the turn";

/** The input ended with the bridge down: what is queued never leaves. */
export function bridgeDownUnsent(count: number): string {
  return `the bridge is down: ${count} message${count === 1 ? "" : "s"} not sent`;
}

/** Several Asks are open: each printed its own hint, but a typed number
 * answers the oldest one (`parsePlainLine`), not the last one printed. */
export function asksOpen(count: number, oldestPrompt: string): string {
  return `${count} questions are open: a number answers the oldest first, "${oldestPrompt}"`;
}

export class PlainSession {
  private state: PrinterState = initialPrinter();
  private readonly now: () => number;
  /** The Ask a typed number answers, once named by `asksOpen`; "" while at
   * most one Ask is open. */
  private target = "";

  constructor(private readonly opts: PlainSessionOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Print what the session holds now and was not printed yet. */
  flush(): void {
    const view = this.opts.runtime.view();
    const glyphs = this.opts.glyphs ?? {};
    const turns = plainTurns(view, this.opts.width(), { now: this.now(), ...(glyphs.ascii ? { ascii: true } : {}) });
    const open = openAsks(view);
    const asks = open.map((ask) => ({ id: ask.id, lines: askLines(ask, glyphs) }));
    const step = printStep(this.state, { turns, asks });
    this.state = step.state;
    this.print(step.lines);
    this.nameTarget(open);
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
    const command = parsePlainLine(text, openAsks(view)[0]);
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

  /** A line of the console itself (not of the session): `· text`. A turn's
   * blocks printed after it get their empty line (`PrinterState.userTail`). */
  note(text: string): void {
    if (text === "") return;
    this.print([`${MARK.note} ${text}`]);
    this.state = { ...this.state, userTail: "" };
  }

  private print(lines: readonly string[]): void {
    if (lines.length === 0) return;
    this.opts.write(`${lines.map((line) => safeText(line)).join("\n")}\n`);
  }

  private run(command: PlainCommand, view: SessionView): void {
    const rt = this.opts.runtime;
    if (command.kind === "send") this.note(OUTCOME_NOTES[rt.submit(command.text)]);
    else if (command.kind === "answer") this.answer(command.effect, view);
    else if (command.kind === "stop") this.note(rt.stop() ? STOPPING : NOTHING_TO_STOP);
    else if (command.kind === "refused") this.note(command.why);
  }

  private answer(effect: DockEffect, view: SessionView): void {
    const ask = askById(view, effect.askId);
    if (!ask) return;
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
  const runtime = new SessionRuntime({ bridge: bridgeOf(boot), onChange: () => session?.flush() });
  session = new PlainSession({
    runtime,
    write,
    width: () => columns() ?? PLAIN_WIDTH,
    glyphs: boot.a11y.ascii ? { ascii: true } : {},
  });
  // Ctrl+C stops the running turn; with none running it ends the console.
  const onInterrupt = (): void => {
    if (!runtime.stop()) void runtime.shutdown().finally(() => process.exit(130));
  };
  process.on("SIGINT", onInterrupt);
  write(`${plainStartLine(SHELL_VERSION)}\n`);
  try {
    await runtime.start();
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
