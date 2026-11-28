/**
 * The frozen contract, v1 (lane UX-C3): `contracts/view/v1/view.schema.json`
 * against the generated types, the reducer, `project()` and the fixtures.
 *
 * The fixtures under `contracts/view/v1/fixtures/` are the corpus a native
 * emitter is checked with too (plan section 3.4). The four `fx-*.ops.jsonl`
 * files are what `project()` gives for the recordings of lane UX-F1; refresh
 * them after an intended change of the projection, then read the diff:
 *   R4_GOLDEN_UPDATE=1 bun test tests/view/contract-v1.test.ts
 *
 * The byte-for-byte check of the generated files is the Python test
 * `tests/test_view_contract_drift.py` (repository root); the digest test
 * here catches a schema edited without a regeneration in this package's job.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type SessionSnapshotOp,
  type SessionView,
  type ViewOp,
  ARTIFACT_KINDS,
  BLOCK_KINDS,
  OP_NAMES,
  SESSION_PATCH_KEYS,
  TASK_KINDS,
  VIEW_VERSION,
  applyOps,
  emptyViewState,
  sessionView,
  tableList,
} from "../../src/view";
import { RECORDING_NAMES, recording, replay } from "../project/helpers";
import { FIXTURES, REPO, fixtureLines, loadSchema, schemaDigest, violations } from "./schema";

const UPDATE = process.env.R4_GOLDEN_UPDATE === "1";
const schema = loadSchema();
const ADDITIONS = "v1-additions.ops.jsonl";

const strings = (list: readonly string[]): string[] => [...list];

function fold(ops: ViewOp[], sid: string): SessionView {
  return sessionView(applyOps(emptyViewState(), ops), sid) as SessionView;
}

/** The fixture of a recording, rewritten first under R4_GOLDEN_UPDATE=1. */
function recordedOps(name: string, actual: ViewOp[]): ViewOp[] {
  const file = `${name}.ops.jsonl`;
  if (UPDATE) writeFileSync(join(FIXTURES, file), actual.map((op) => `${JSON.stringify(op)}\n`).join(""));
  return existsSync(join(FIXTURES, file)) ? fixtureLines<ViewOp>(file) : [];
}

/** A view as the snapshot an emitter would send for it. */
function snapshotOf(view: SessionView, seq: number, at: number): SessionSnapshotOp {
  return {
    v: 1,
    sid: view.session.id,
    seq,
    at,
    op: "session.snapshot",
    session: view.session,
    turns: tableList(view.turns),
    tasks: tableList(view.tasks),
    asks: tableList(view.asks),
    artifacts: tableList(view.artifacts),
  };
}

describe("generated types and the schema", () => {
  test("types.gen.ts was generated from this schema file", () => {
    const generated = readFileSync(join(REPO, "packages", "r4-console-core", "src", "view", "types.gen.ts"), "utf8");
    expect(generated).toContain(`// schema sha256: ${schemaDigest()}\n`);
  });

  test("the exported lists are the schema's", () => {
    const defs = schema.$defs as Record<string, Record<string, unknown>>;
    const ops = (defs.ViewOp?.oneOf as { $ref: string }[]).map((branch) => branch.$ref.replace("#/$defs/", ""));
    const names = ops.map((name) => (defs[name]?.properties as { op: { const: string } }).op.const);
    expect(strings(OP_NAMES)).toEqual(names);
    expect(VIEW_VERSION).toBe(schema["x-view-version"] as number);
    expect(strings(BLOCK_KINDS)).toEqual(defs.BlockKind?.["x-known"] as string[]);
    expect(strings(TASK_KINDS)).toEqual(defs.TaskKind?.["x-known"] as string[]);
    expect(strings(ARTIFACT_KINDS)).toEqual(defs.ArtifactKind?.["x-known"] as string[]);
    expect(strings(SESSION_PATCH_KEYS)).toEqual(Object.keys(defs.SessionPatch?.properties as object));
  });
});

describe("the recordings, projected", () => {
  test.each([...RECORDING_NAMES])("%s: every op is valid, and the fixture holds them", (name) => {
    const { ops } = replay(recording(name));
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.flatMap((op) => violations(schema, op).map((text) => `seq ${op.seq} ${op.op}${text}`))).toEqual([]);
    expect(recordedOps(name, ops)).toEqual(JSON.parse(JSON.stringify(ops)));
  });

  test.each([...RECORDING_NAMES])("%s: the folded state goes through a snapshot unchanged", (name) => {
    const { view } = replay(recording(name));
    const snapshot = snapshotOf(view, view.lastSeq + 1, 1);
    expect(violations(schema, JSON.parse(JSON.stringify(snapshot)))).toEqual([]);
    expect(fold([snapshot], view.session.id)).toEqual({ ...view, lastSeq: snapshot.seq });
  });
});

describe("the fields added at the freeze (2026-11-26)", () => {
  const ops = fixtureLines<ViewOp>(ADDITIONS);
  const s1 = fold(ops, "s1");
  const s2 = fold(ops, "s2");

  test("the fixture is valid and folds without a dropped op", () => {
    expect(ops.flatMap((op) => violations(schema, op).map((text) => `seq ${op.seq} ${op.op}${text}`))).toEqual([]);
    expect([s1.dropped, s1.stale, s1.lastSeq]).toEqual([0, false, 14]);
    expect([s2.dropped, s2.stale, s2.lastSeq]).toEqual([0, false, 1]);
  });

  test("Session.liveTok: the running turn's tokens, by session.patch and by snapshot", () => {
    expect(fold(ops.slice(0, 3), "s1").session.liveTok).toBe(1200);
    expect(fold(ops.slice(0, 8), "s1").session.liveTok).toBe(5200);
    expect(s1.session.liveTok).toBe(0);
    expect(s2.session.liveTok).toBe(880);
  });

  test("Block.runAt: when an approved tool began to run, apart from startedAt", () => {
    const block = s1.turns.byId.t1?.blocks[0];
    expect(block).toMatchObject({ startedAt: 1795478401000, runAt: 1795478409010, endedAt: 1795478415000, state: "ok" });
    expect(s2.turns.byId.t7?.blocks[0]?.runAt).toBe(1795478495000);
  });

  test("TurnUsage.ttftMs and rounds: per-round usage at turn.close", () => {
    expect(s1.turns.byId.t1?.usage).toEqual({
      tokIn: 5000,
      tokOut: 640,
      cost: 0.012,
      cited: 1,
      ttftMs: 420,
      rounds: [{ tokIn: 2100, tokOut: 90, ttftMs: 420 }, { tokIn: 2900, tokOut: 550 }],
    });
  });

  test("a round without its counts rejects the list, not the usage", () => {
    const close = { ...ops[12], usage: { tokIn: 1, tokOut: 2, rounds: [{ ttftMs: 3 }] } } as unknown as ViewOp;
    const view = fold([...ops.slice(0, 12), close], "s1");
    expect(view.turns.byId.t1?.usage).toEqual({ tokIn: 1, tokOut: 2 });
  });

  test("Turn.attachments and Ask.openedAt", () => {
    expect(s1.turns.byId.t1?.attachments).toEqual(["picks.csv", "notes.md"]);
    expect(s1.asks.byId["approval:c1"]?.openedAt).toBe(1795478401010);
    expect(s2.asks.byId["question:1"]?.openedAt).toBe(1795478460000);
    expect(s2.asks.byId["question:2"]?.openedAt).toBe(1795478500000);
  });

  test("task.upsert: null removes an optional field", () => {
    const task = s1.tasks.byId["loop:1"];
    expect(task).toMatchObject({ state: "running", progress: { n: 3, m: 10 } });
    expect(Object.keys(task ?? {})).not.toContain("wakeAt");
    expect(Object.keys(task ?? {})).not.toContain("activity");
  });

  test.each(["s1", "s2"])("%s goes through a snapshot unchanged", (sid) => {
    const view = fold(ops, sid);
    const snapshot = snapshotOf(view, view.lastSeq + 1, 1);
    expect(violations(schema, JSON.parse(JSON.stringify(snapshot)))).toEqual([]);
    expect(fold([snapshot], sid)).toEqual({ ...view, lastSeq: snapshot.seq });
  });
});

describe("what the schema refuses", () => {
  const cases = fixtureLines<{ why: string; op: unknown }>("invalid.jsonl");

  test.each(cases.map((row) => [row.why, row.op] as const))("%s", (_why, op) => {
    expect(violations(schema, op)).not.toEqual([]);
  });

  test("each case is one fault away from a valid op", () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.map((row) => row.why)).size).toBe(cases.length);
  });
});
