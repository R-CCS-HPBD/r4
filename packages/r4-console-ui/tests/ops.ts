/**
 * Op logs for the tests of this package, folded by the core reducer. Plain
 * data, no test runner import. Names and values are made up; none belongs
 * to a deployment.
 */

import { type Session, type ViewState, applyOps, emptyViewState } from "../src/core";

/** 2026-11-24 12:00:00 UTC. */
export const T0 = Date.UTC(2026, 10, 24, 12, 0, 0);

type Fields = Record<string, unknown>;

export function sessionRow(sid: string, fields: Partial<Session> = {}): Session {
  return {
    id: sid,
    project: "demo",
    title: `session ${sid}`,
    venue: "local",
    model: "test-model",
    mode: "chat",
    state: "idle",
    ctxPct: 0,
    detail: "full",
    ...fields,
  };
}

/** An op log of one session; seq counts from 1, `at` is T0 + ms. */
export class Ops {
  readonly list: Fields[] = [];

  constructor(
    readonly sid: string,
    session: Partial<Session> = {},
    firstSeq = 1,
  ) {
    this.seq = firstSeq - 1;
    this.op(0, "session.snapshot", { session: sessionRow(sid, session), turns: [], tasks: [], asks: [], artifacts: [] });
  }

  private seq: number;

  op(ms: number, name: string, fields: Fields = {}): this {
    this.seq += 1;
    this.list.push({ v: 1, sid: this.sid, seq: this.seq, at: T0 + ms, op: name, ...fields });
    return this;
  }

  turn(ms: number, id: string, user = "hello"): this {
    return this.op(ms, "turn.open", { turn: { id, user } });
  }

  endTurn(ms: number, id: string): this {
    return this.op(ms, "turn.close", { turnId: id, status: "done" });
  }

  task(ms: number, task: Fields): this {
    return this.op(ms, "task.upsert", { task });
  }

  ask(ms: number, id: string, prompt: string, extra: Fields = {}): this {
    const options = [
      { id: "once", label: "Yes, once" },
      { id: "always", label: "Yes, always" },
      { id: "reject", label: "No" },
    ];
    return this.op(ms, "ask.open", { ask: { id, kind: "approval", prompt, options, allowNote: true, ...extra } });
  }

  resolve(ms: number, id: string): this {
    return this.op(ms, "ask.resolve", { askId: id, answer: "once" });
  }

  /** Skip `count` seq numbers (a lost op). */
  skip(count = 1): this {
    this.seq += count;
    return this;
  }
}

export function fold(...logs: Ops[]): ViewState {
  return applyOps(
    emptyViewState(),
    logs.flatMap((log) => log.list),
  );
}
