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

export type Shown = { kind: "none" } | { kind: "toast"; text: string } | { kind: "page"; title: string; lines: string[] };

/** One line (or block) of text as the rule shows it. */
export function showText(title: string, lines: readonly string[]): Shown {
  const kept = lines.flatMap((text) => text.split("\n")).filter((text) => text.trim() !== "");
  if (kept.length === 0) return { kind: "none" };
  const only = kept[0] ?? "";
  if (kept.length === 1 && only.length <= TOAST_MAX) return { kind: "toast", text: only.trim() };
  return { kind: "page", title, lines: kept };
}

export class OutputCollector {
  private depth = 0;
  private title = "";
  private lines: string[] = [];

  constructor(private readonly show: (shown: Shown) => void) {}

  /** A command starts: its lines are held until `end`. Nested commands
   * (a command that runs another) join the outer one. The title is the
   * typed line: a credential in it (`/login <token>`) is masked. */
  begin(title: string): void {
    if (this.depth === 0) {
      this.title = redactSlashSecrets(title);
      this.lines = [];
    }
    this.depth += 1;
  }

  /** The command answered: what it printed is shown. */
  end(): void {
    if (this.depth === 0) return;
    this.depth -= 1;
    if (this.depth > 0) return;
    const lines = this.lines;
    this.lines = [];
    this.show(showText(this.title, lines));
  }

  /** True while a command runs (its lines are being held). */
  holding(): boolean {
    return this.depth > 0;
  }

  /** Lines held so far. */
  held(): readonly string[] {
    return this.lines;
  }

  add(text: string): void {
    if (text.trim() === "") return;
    if (this.depth > 0) this.lines.push(text);
    else this.show(showText("command output", [text]));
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
