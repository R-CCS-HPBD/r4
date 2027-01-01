/**
 * What a command printed, and where shell2 shows it (lane UX-S6c). The
 * frozen dispatcher prints through the classic store (`sendSystemNotice`,
 * `sendMgmtCard`, `sendErrorCard`); `sinks.ts` hands each to this
 * collector instead, so nothing lands in the Thread (plan principle 4: the
 * Thread is the conversation).
 *
 * The rule: the lines of one command are gathered until it answers. One
 * short line is a toast; more is the command output page (`page.ts`).
 * A line that arrives while no command runs (a long job reporting later)
 * is shown on its own by the same rule. Pure.
 */

import { redactSlashSecrets } from "../../lib/secret-redact";
import { failedMark } from "../settings/active";
import {
  type MgmtRow,
  knowledgeGraphContentRows,
  knowledgeGraphListRows,
  knowledgeInventoryRows,
  knowledgeStatusRows,
  loopListRows,
  loopStatusRows,
  sessionViewRows,
  wfDescribeRows,
  wfDetailSteps,
  wfListRows,
  wfResultsRows,
  wfStatusRows,
} from "../../lib/mgmt-card-format";

/** A toast is one line of at most this many characters. */
export const TOAST_MAX = 72;

/** `keep`: an update of the page this collector showed last. It replaces
 * that page's lines where it is scrolled; it never opens a page (the caller
 * drops it when the page is closed). */
export type Shown = { kind: "none" } | { kind: "toast"; text: string } | { kind: "page"; title: string; lines: string[]; keep?: true };

/** One line (or block) of text as the rule shows it. */
export function showText(title: string, lines: readonly string[]): Shown {
  const kept = lines.flatMap((text) => text.split("\n")).filter((text) => text.trim() !== "");
  if (kept.length === 0) return { kind: "none" };
  const only = kept[0] ?? "";
  if (kept.length === 1 && only.length <= TOAST_MAX) return { kind: "toast", text: only.trim() };
  return { kind: "page", title, lines: kept };
}

/** The title of lines no command is running for (a long job reporting later). */
export const LATE_TITLE = "command output";
/** Lines that arrive with no command running are shown together when they
 * come within this time of each other (audit slash.md E, 2026-12-24: each
 * replaced the one before, so only the last line of a burst was read). */
export const LATE_BURST_MS = 30;

/** One printed thing: a line or block; a keyed one (`upsertSystemNotice`)
 * is replaced by the next of its key, and may carry detail rows
 * (`setNoticeDetails`). */
interface Entry {
  key?: string;
  text: string;
  details: readonly string[];
}

/** What one command printed, and how it was shown. `late`: no command
 * was running (a job reporting, a team's progress). */
interface Printed {
  title: string;
  entries: Entry[];
  as: Shown["kind"];
  late?: true;
}

export interface CollectorOptions {
  /** The output page this collector showed last is still on screen. */
  pageOpen?: () => boolean;
  /** Run `flush` once the burst of late lines is over. Absent: at once
   * (each late line is shown by itself, as before 2026-12-24). */
  defer?: (flush: () => void) => void;
}

/** The console's burst timer (`LATE_BURST_MS`). */
export function burstDefer(flush: () => void): void {
  const timer = setTimeout(flush, LATE_BURST_MS);
  (timer as { unref?: () => void }).unref?.();
}

const entryLines = (entry: Entry): string[] => [entry.text, ...entry.details];
const printedLines = (printed: Printed): string[] => printed.entries.flatMap(entryLines);
/** The lines of a page as `showText` keeps them. */
const pageLines = (printed: Printed): string[] =>
  printedLines(printed)
    .flatMap((line) => line.split("\n"))
    .filter((line) => line.trim() !== "");
const sameLines = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((line, index) => line === right[index]);

function keyed(entries: readonly Entry[], key: string): Entry | undefined {
  return entries.find((entry) => entry.key === key);
}

export class OutputCollector {
  private depth = 0;
  /** The command that runs: its lines are held. */
  private current: Printed = { title: "", entries: [], as: "none" };
  /** What was shown last: a keyed notice of it is updated where it is. */
  private shown: Printed | null = null;
  /** Lines that came while no command ran, until the burst ends. */
  private late: Entry[] = [];
  private flushing = false;

  constructor(
    private readonly show: (shown: Shown) => void,
    private readonly opts: CollectorOptions = {},
  ) {}

  /** A command starts: its lines are held until `end`. Nested commands
   * (a command that runs another) join the outer one. The title is the
   * typed line: a credential in it (`/login <token>`) is masked. */
  begin(title: string): void {
    if (this.depth === 0) {
      // Late lines belong to what ran before, not to this command.
      this.flushLate();
      this.current = { title: redactSlashSecrets(title), entries: [], as: "none" };
    }
    this.depth += 1;
  }

  /** The command answered: what it printed is shown. */
  end(): void {
    if (this.depth === 0) return;
    this.depth -= 1;
    if (this.depth > 0) return;
    this.present(this.current);
    this.current = { title: "", entries: [], as: "none" };
  }

  /** True while a command runs (its lines are being held). */
  holding(): boolean {
    return this.depth > 0;
  }

  /** Lines held so far. */
  held(): readonly string[] {
    return printedLines(this.current);
  }

  add(text: string): void {
    if (text.trim() === "") return;
    this.put({ text, details: [] });
  }

  /** Say a line the running command printed in other words (the port's
   * `Command not handled`, 2026-12-30). True: a held line was `from`. */
  reword(from: string, to: string): boolean {
    const entry = this.depth > 0 ? this.current.entries.find((one) => one.text === from) : undefined;
    if (entry) entry.text = to;
    return entry !== undefined;
  }

  /** A keyed notice (`upsertSystemNotice`, audit slash.md E and teams D8,
   * 2026-12-24): the next text of a key replaces the one before, in the
   * command that runs or on the page already shown. A key that was shown
   * and whose page is closed stays closed: a poller that repeats its
   * notice every few seconds never opens a page again. */
  upsert(key: string, text: string): void {
    if (text.trim() === "") return;
    const held = this.heldEntry(key);
    if (held) {
      held.text = text;
      return;
    }
    const old = this.depth === 0 ? this.shownEntry(key) : undefined;
    if (!old) return this.put({ key, text, details: [] });
    if (old.text === text) return;
    old.text = text;
    this.refresh();
  }

  /** The detail rows of a keyed notice (`setNoticeDetails`): they follow
   * its text, and are replaced as a whole. A key nothing printed: dropped. */
  details(key: string, lines: readonly string[]): void {
    const kept = lines.filter((line) => line.trim() !== "");
    const held = this.heldEntry(key);
    if (held) {
      held.details = kept;
      return;
    }
    const old = this.shownEntry(key);
    if (!old || sameLines(old.details, kept)) return;
    old.details = kept;
    this.refresh(false);
  }

  /** The keyed notice is on the output page on screen (a poller may go on
   * refreshing it; one that is not shown has nothing to refresh). */
  showing(key: string): boolean {
    return this.shown?.as === "page" && this.shownEntry(key) !== undefined && this.pageOpen();
  }

  private pageOpen(): boolean {
    return this.opts.pageOpen?.() ?? false;
  }

  /** The entry of `key` that is still held: the running command's, else a
   * late one of the burst that has not been shown. */
  private heldEntry(key: string): Entry | undefined {
    return this.depth > 0 ? keyed(this.current.entries, key) : keyed(this.late, key);
  }

  private shownEntry(key: string): Entry | undefined {
    return this.shown ? keyed(this.shown.entries, key) : undefined;
  }

  /** A new entry: the running command's, else a late one. */
  private put(entry: Entry): void {
    if (this.depth > 0) {
      this.current.entries.push(entry);
      return;
    }
    this.late.push(entry);
    if (this.late.length > 1) return;
    if (this.opts.defer) this.opts.defer(() => this.flushLate());
    else this.flushLate();
  }

  /** The burst is over. Its lines join the output page on screen, if this
   * collector's page is still there; else they are shown by the rule. */
  private flushLate(): void {
    if (this.flushing || this.late.length === 0) return;
    this.flushing = true;
    const entries = this.late;
    this.late = [];
    const page = this.shown;
    if (page && page.as === "page" && this.pageOpen()) {
      page.entries.push(...entries);
      this.show({ kind: "page", title: page.title, lines: pageLines(page), keep: true });
    } else this.present({ title: LATE_TITLE, entries, as: "none", late: true });
    this.flushing = false;
  }

  /** Show what a command printed, and remember it as the last shown. Late
   * lines are judged by their texts alone: the detail rows of a keyed
   * notice (a team's last events) never open a page over what the user is
   * doing; they are on the page when its text opens one. */
  private present(printed: Printed): void {
    const heads = showText(printed.title, printed.entries.map((entry) => entry.text));
    const shown = printed.late && heads.kind !== "page" ? heads : showText(printed.title, printedLines(printed));
    printed.as = shown.kind;
    this.shown = printed;
    this.show(shown);
  }

  /** A keyed notice of the last shown output changed. A page is updated
   * where it is, and only while it is open; a toast is said again when its
   * text changed (`details` alone says nothing new on a toast). */
  private refresh(textChanged = true): void {
    const printed = this.shown;
    if (!printed) return;
    if (printed.as !== "page") {
      if (textChanged) this.present(printed);
      return;
    }
    if (this.pageOpen()) this.show({ kind: "page", title: printed.title, lines: pageLines(printed), keep: true });
  }
}

const kv = (rows: readonly MgmtRow[]): string[] => rows.map((row) => `${row.key}: ${row.value}`);
const cells = (rows: readonly string[][]): string[] => rows.map((row) => row.filter((cell) => cell !== "").join("  "));

/** One management card as lines of text, by its type (the formatters of the
 * classic card, `lib/mgmt-card-format.ts`, without the card's frame). */
const CARD_LINES: Readonly<Record<string, (payload: unknown) => string[]>> = {
  "wf-list": (payload) => {
    const list = wfListRows(payload);
    return ["UMRS workflows", ...cells(list.rows), `${list.total} workflow(s) total`];
  },
  "wf-run": (payload) => {
    const run = wfDetailSteps(payload);
    return ["workflow run", ...kv(run.header), ...run.steps.map((step) => `${step.status} ${step.name} ${step.duration ?? ""}`.trim())];
  },
  "wf-status": (payload) => ["workflow status", ...kv(wfStatusRows(payload))],
  "wf-results": (payload) => ["workflow results", ...kv(wfResultsRows(payload))],
  "wf-show": (payload) => ["workflow", ...kv(wfDescribeRows(payload))],
  "loop-list": (payload) => {
    const loops = loopListRows(payload);
    return [`research loops (${loops.active} active)`, ...cells(loops.rows)];
  },
  "loop-status": (payload) => ["research loop", ...kv(loopStatusRows(payload))],
  "session-view": (payload) => ["research session", ...kv(sessionViewRows(payload))],
  "knowledge-status": (payload) => ["knowledge graph — this project", ...kv(knowledgeStatusRows(payload))],
  "knowledge-detail": (payload) => ["knowledge inventory", ...kv(knowledgeInventoryRows(payload))],
  "knowledge-graph": (payload) => ["registered knowledge graphs", ...cells(knowledgeGraphListRows(payload))],
  "knowledge-graph-content": (payload) => {
    const graph = knowledgeGraphContentRows(payload);
    return ["knowledge graph", ...kv(graph.header), ...cells(graph.nodes)];
  },
};

/** A card of a type this table does not know: its top-level fields that are
 * plain values, never a JSON dump. */
function plainFields(type: string, payload: unknown): string[] {
  const fields = payload !== null && typeof payload === "object" ? Object.entries(payload as Record<string, unknown>) : [];
  const plain = fields.filter(([, value]) => ["string", "number", "boolean"].includes(typeof value));
  return [type, ...plain.map(([key, value]) => `${key}: ${String(value)}`)];
}

export function cardLines(type: string, payload: unknown): string[] {
  const lines = Object.hasOwn(CARD_LINES, type) ? CARD_LINES[type] : undefined;
  return lines ? lines(payload) : plainFields(type, payload);
}

/** The classic error card (`types.ts` `ErrorCard`) as lines. */
export function errorCardLines(card: { what?: unknown; detail?: unknown }): string[] {
  const what = typeof card.what === "string" ? card.what : "error";
  const detail = typeof card.detail === "string" && card.detail.trim() !== "" ? [card.detail] : [];
  return [`${failedMark()} ${what}`, ...detail];
}
