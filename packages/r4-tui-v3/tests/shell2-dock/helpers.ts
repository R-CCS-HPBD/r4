/**
 * Fixtures of the dock tests (lane UX-S3): Asks as the projection makes
 * them, and a session view folded from ops by the core reducer.
 */

import { type RenderCtx, type Row, type ThreadUi, makeCtx, rowText } from "../../../r4-console-core/src/render/index";
import { type Ask, type SessionView, applyOps, emptyViewState, sessionView } from "../../../r4-console-core/src/view/index";
import { type DockFace, type DockState, initialDock } from "../../src/shell2/dock/types";

export const SID = "s1";
export const T0 = Date.UTC(2026, 10, 24, 11, 14, 0);

type Fields = Record<string, unknown>;

export function ask(fields: Partial<Ask> & { id: string }): Ask {
  return { sessionId: SID, kind: "approval", prompt: "Run this command?", options: [], allowNote: false, state: "open", openedAt: T0, ...fields };
}

export const APPROVAL_OPTIONS = [
  { id: "once", label: "Yes, once" },
  { id: "always", label: "Yes, always for shell_exec this session" },
  { id: "reject", label: "No" },
];

/** `approval:7`: a shell command, three options. */
export function approval(fields: Partial<Ask> = {}): Ask {
  return ask({
    id: "approval:7",
    preview: "python fit.py --input data/picks.csv",
    reason: "asked because: shell commands ask in chat",
    options: APPROVAL_OPTIONS,
    ...fields,
  });
}

/** `question:3`: two options. */
export function question(fields: Partial<Ask> = {}): Ask {
  return ask({
    id: "question:3",
    kind: "question",
    prompt: "Which velocity model?",
    options: [
      { id: "1-D ak135", label: "1-D ak135" },
      { id: "3-D local", label: "3-D local" },
    ],
    ...fields,
  });
}

/** A question with no option: it is answered by text. */
export function freeQuestion(fields: Partial<Ask> = {}): Ask {
  return question({ id: "question:4", prompt: "What is the station code?", options: [], ...fields });
}

/** The state with the card of `target` focused. */
export function focusedOn(target: Ask, fields: Partial<DockState> = {}): DockState {
  return { ...initialDock(), focus: target.id, seen: [target.id], ...fields };
}

export function face(fields: Partial<DockFace>): DockFace {
  return { mode: "card", stage: "choose", selected: 0, note: "", more: 0, ...fields };
}

interface ViewOptions {
  asks?: readonly Ask[];
  tasks?: readonly Fields[];
  /** Assistant text blocks in the one turn: the Thread has this many rows and more. */
  blocks?: number;
}

function askOp(one: Ask): Fields {
  const { state: _state, sessionId: _sid, ...wire } = one;
  return { op: "ask.open", ask: wire };
}

function blockOps(count: number): Fields[] {
  return Array.from({ length: count }, (_unused, index) => [
    { op: "block.add", block: { id: `t1/b${index}`, turnId: "t1", kind: "text", body: `line ${index + 1}` } },
    { op: "block.close", blockId: `t1/b${index}`, state: "ok" },
  ]).flat();
}

/** A session with one running turn, the given Tasks and the given open Asks. */
export function viewWith(options: ViewOptions = {}): SessionView {
  const session = { id: SID, project: "example", title: "fit residuals", venue: "local", model: "glm-5.3", mode: "chat", state: "needs_you", ctxPct: 11, detail: "full" };
  const rows: Fields[] = [
    { op: "session.snapshot", session, turns: [], tasks: [], asks: [], artifacts: [] },
    { op: "turn.open", turn: { id: "t1", user: "fit the residuals" } },
    ...blockOps(options.blocks ?? 0),
    ...(options.tasks ?? []).map((task) => ({ op: "task.upsert", task: { steerable: false, ...task } })),
    ...(options.asks ?? []).map(askOp),
  ];
  const ops = rows.map((row, index) => ({ v: 1, sid: SID, seq: index + 1, at: T0 + index, ...row }));
  return sessionView(applyOps(emptyViewState(), ops), SID) as SessionView;
}

export function ctxOf(view: SessionView, width = 80, ui: ThreadUi = {}): RenderCtx {
  return makeCtx(view, width, { now: T0 + 14_000, ...ui });
}

export function texts(rows: readonly Row[]): string[] {
  return rows.map((row) => rowText(row).trimEnd());
}

/** A deep copy that is also frozen: a function that changes it throws. */
export function frozen<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    Object.freeze(node);
    Object.values(node).forEach(freeze);
  };
  freeze(copy);
  return copy;
}
