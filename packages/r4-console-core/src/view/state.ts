/**
 * The folded view state: one SessionView per session id.
 *
 * Plain JSON-shaped data, replaced (never mutated) by the reducer, so any
 * store (Solid, React, a test) can hold it and compare by identity.
 */

import type { Artifact, Ask, Session, Task, Turn } from "./types";

/** Rows by id plus their arrival order. Ids come off the wire, so every
 * lookup goes through `tableHas` (an id such as `__proto__` is not a row). */
export interface Table<T> {
  byId: Record<string, T>;
  order: string[];
}

export function emptyTable<T>(): Table<T> {
  return { byId: {}, order: [] };
}

export function tableHas<T>(table: Table<T>, id: string): boolean {
  return Object.hasOwn(table.byId, id);
}

export function tableGet<T>(table: Table<T>, id: string): T | undefined {
  return tableHas(table, id) ? table.byId[id] : undefined;
}

/** A new table with `value` at `id`; a new id is appended to the order. */
export function tablePut<T>(table: Table<T>, id: string, value: T): Table<T> {
  const order = tableHas(table, id) ? table.order : [...table.order, id];
  return { byId: { ...table.byId, [id]: value }, order };
}

export function tableList<T>(table: Table<T>): T[] {
  return table.order.map((id) => table.byId[id] as T);
}

export interface SessionView {
  session: Session;
  /** Seq of the last op applied: 0 before any, and again after
   * `expectSnapshot`, when the next stream may count from 1. */
  lastSeq: number;
  /** A gap in seq was seen, or nothing but a snapshot can start this session:
   * ops are dropped until a `session.snapshot` newer than `lastSeq`. */
  stale: boolean;
  /** Ops consumed without effect because they named an unknown turn, block
   * or ask, or lacked a field the op needs. A diagnostic, not an error state. */
  dropped: number;
  turns: Table<Turn>;
  /** Block id → the id of the turn that holds it. */
  blockTurn: Record<string, string>;
  tasks: Table<Task>;
  asks: Table<Ask>;
  artifacts: Table<Artifact>;
}

export interface ViewState {
  sessions: Record<string, SessionView>;
  /** Session ids in the order they were first seen. */
  order: string[];
}

export function emptyViewState(): ViewState {
  return { sessions: {}, order: [] };
}

/** The session a client shows before the first snapshot arrives. */
export function placeholderSession(sid: string): Session {
  return {
    id: sid,
    project: "",
    title: "",
    venue: "",
    model: "",
    mode: "chat",
    state: "idle",
    ctxPct: 0,
    detail: "full",
  };
}

/** A session known only by id: stale, so the client asks for a snapshot. */
export function staleSessionView(sid: string): SessionView {
  return {
    session: placeholderSession(sid),
    lastSeq: 0,
    stale: true,
    dropped: 0,
    turns: emptyTable(),
    blockTurn: {},
    tasks: emptyTable(),
    asks: emptyTable(),
    artifacts: emptyTable(),
  };
}

export function getSessionView(state: ViewState, sid: string): SessionView | undefined {
  return Object.hasOwn(state.sessions, sid) ? state.sessions[sid] : undefined;
}

export function putSessionView(state: ViewState, sid: string, view: SessionView): ViewState {
  const order = Object.hasOwn(state.sessions, sid) ? state.order : [...state.order, sid];
  return { sessions: { ...state.sessions, [sid]: view }, order };
}
