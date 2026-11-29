/** Builders for the Sessions lane tests (UX-S5): entries, live sessions,
 * inbox rows, and a folded view from an op log. */

import { type SessionView, type ViewState, applyOps, emptyViewState, sessionView } from "../../../r4-console-core/src/view/index";
import type { InboxRow, InboxState, LiveSession, SessionEntry } from "../../src/shell2/sessions/types";

/** 2026-11-24T00:00:00Z. */
export const T0 = Date.UTC(2026, 10, 24, 0, 0, 0);
export const SEC = 1000;
export const MIN = 60 * SEC;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export function entry(id: string, over: Partial<SessionEntry> = {}): SessionEntry {
  return {
    id,
    title: `title ${id}`,
    project: "example",
    model: "fixture-model",
    venue: "local",
    state: "completed",
    updatedAt: T0,
    turns: 3,
    pinned: false,
    archived: false,
    ...over,
  };
}

export function live(id: string, over: Partial<LiveSession> = {}): LiveSession {
  return { id, title: `live ${id}`, project: "example", running: 0, needsYou: 0, question: "", askFrom: "", askAt: undefined, ...over };
}

export function row(id: string, over: Partial<InboxRow> = {}): InboxRow {
  return {
    id,
    title: `title ${id}`,
    project: "example",
    group: "recent",
    state: "done",
    open: false,
    current: false,
    counts: "",
    question: "",
    detail: "",
    at: undefined,
    ...over,
  };
}

export function inboxState(over: Partial<InboxState> = {}): InboxState {
  return { open: true, selectedId: "", filter: "", rename: null, ...over };
}

type Rec = Record<string, unknown>;

/** An op log of one session: `seq` counts up, `at` is given per op. */
export class Log {
  readonly ops: Rec[] = [];

  constructor(
    readonly sid: string,
    session: Rec = {},
  ) {
    const base = { id: sid, project: "example", title: "fit residuals", venue: "local", model: "fixture-model", mode: "chat", state: "idle", ctxPct: 0, detail: "full" };
    this.push("session.snapshot", T0, { session: { ...base, ...session }, turns: [], tasks: [], asks: [], artifacts: [] });
  }

  push(op: string, at: number, fields: Rec): this {
    this.ops.push({ v: 1, sid: this.sid, seq: this.ops.length + 1, at, op, ...fields });
    return this;
  }

  task(task: Rec, at = T0): this {
    return this.push("task.upsert", at, { task: { kind: "agent", state: "running", steerable: false, ...task } });
  }

  ask(id: string, at: number, prompt: string, taskId?: string): this {
    const options = [{ id: "y", label: "Yes, once" }, { id: "n", label: "No" }];
    return this.push("ask.open", at, { ask: { id, kind: "approval", prompt, options, allowNote: true, ...(taskId === undefined ? {} : { taskId }) } });
  }

  resolve(id: string, at: number): this {
    return this.push("ask.resolve", at, { askId: id, answer: "y" });
  }

  turn(id: string, at: number): this {
    return this.push("turn.open", at, { turn: { id, user: "hello" } });
  }

  view(): SessionView {
    const view = sessionView(applyOps(emptyViewState(), this.ops), this.sid);
    if (!view) throw new Error(`no session ${this.sid}`);
    return view;
  }
}

/** Two sessions in one reducer frame. The first is left on screen: its
 * sleeping root still runs, and its waiting child owns an open Ask. The
 * current session is quiet, which reproduced the old `idle` header beside
 * Tasks' `RUNNING (1)` and hid the retained session from Sessions. */
export function retainedAttention(): { state: ViewState; current: SessionView } {
  const retained = new Log("retained", { title: "paper review" })
    .task({ id: "team", kind: "teamup", title: "paper review", state: "sleeping" })
    .task({ id: "reviewer", kind: "role", title: "reviewer", parentId: "team", state: "waiting", askId: "question" })
    .ask("question", T0 + SEC, "write results/fit.md?", "reviewer");
  const current = new Log("current", { title: "mouse" });
  const state = applyOps(applyOps(emptyViewState(), retained.ops), current.ops);
  const view = sessionView(state, "current");
  if (!view) throw new Error("no current session");
  return { state, current: view };
}
