/**
 * UX-S2: the composer's slash port over the frozen `commands/slash.ts`.
 * The adapter is tested on a stand-in backend, then on the real frozen
 * catalog (offline: local rows only, no bridge).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import {
  type SlashBackend,
  type SlashEntryLike,
  createComposerHarness,
  createSlashAdapter,
} from "../../src/shell2/composer";

const ROWS: SlashEntryLike[] = [
  { name: "status", help: "health", takesArgs: false },
  { name: "login", help: "sign in <token>", takesArgs: true },
  { name: "secret", help: "hidden row", takesArgs: false, hidden: true },
];

function fakeBackend(log: string[]): SlashBackend {
  return {
    loadCatalog: async () => ROWS,
    filter: (catalog, query) => catalog.filter((row) => row.name.startsWith(query.replace(/^\//, ""))),
    exact: (catalog, name) => catalog.find((row) => row.name === name),
    needsArgs: (entry) => entry.takesArgs,
    manifestKnows: (name) => name === "undo",
    dispatch: async (line) => {
      log.push(line);
      return { kind: "handled" };
    },
  };
}

describe("createSlashAdapter", () => {
  test("before the catalog is loaded there are no rows and nothing is exact", () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    expect(adapter.suggest("/st")).toEqual([]);
    expect(adapter.isExact("status")).toBe(false);
  });

  test("after prime: rows from the catalog filter, hidden rows left out, needsArgs from the backend", async () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    await adapter.prime?.();
    expect(adapter.suggest("/")).toEqual([
      { name: "status", help: "health", needsArgs: false },
      { name: "login", help: "sign in <token>", needsArgs: true },
    ]);
    expect(adapter.suggest("/st").map((row) => row.name)).toEqual(["status"]);
  });

  test("exact: a catalog row, any case, or a manifest command without a row", async () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    await adapter.prime?.();
    expect(adapter.isExact("STATUS")).toBe(true);
    expect(adapter.isExact("undo")).toBe(true);
    expect(adapter.isExact("stat")).toBe(false);
  });

  test("dispatch passes the line through as typed, loading the backend once", async () => {
    const log: string[] = [];
    let loads = 0;
    const adapter = createSlashAdapter(async () => {
      loads += 1;
      return fakeBackend(log);
    });
    expect(await adapter.dispatch("/teamup list")).toEqual({ kind: "handled" });
    await adapter.dispatch("/login  eyJ.tok");
    await adapter.prime?.();
    expect(log).toEqual(["/teamup list", "/login  eyJ.tok"]);
    expect(loads).toBe(1);
  });
});

describe("on the frozen slash.ts (offline catalog)", () => {
  const previous = process.env["R4_TUI_BACKEND"];
  beforeAll(() => {
    process.env["R4_TUI_BACKEND"] = "offline";
  });
  afterAll(() => {
    if (previous === undefined) delete process.env["R4_TUI_BACKEND"];
    else process.env["R4_TUI_BACKEND"] = previous;
  });

  test("the real catalog: exact names, sub rows, and rows that are NOT what was typed", async () => {
    const adapter = createSlashAdapter();
    await adapter.prime?.();
    expect(adapter.isExact("teamup")).toBe(true);
    expect(adapter.isExact("undo")).toBe(true);
    expect(adapter.isExact("not-a-command")).toBe(false);
    expect(adapter.suggest("/project st").map((row) => row.name)).toEqual(["project status"]);
    // The catalog lists only the parent for `/teamup list`, and a fuzzy
    // row for the row-less `/undo`: why the typed line must win on Enter.
    expect(adapter.suggest("/teamup list").map((row) => row.name)).toEqual(["teamup"]);
    expect(adapter.suggest("/undo")[0]?.name).not.toBe("undo");
  });

  test("journey on the real catalog: typed `/teamup list` + Enter dispatches exactly `/teamup list`", async () => {
    const real = createSlashAdapter();
    await real.prime?.();
    const dispatched: string[] = [];
    // The catalog and the exact test are the frozen ones; only the dispatch
    // is recorded instead of run (running it belongs to the command lane).
    const h = createComposerHarness({
      ports: {
        slash: {
          suggest: real.suggest,
          isExact: real.isExact,
          dispatch: (line) => {
            dispatched.push(line);
          },
        },
      },
    });
    h.type("/teamup list");
    // The highlighted completion is the bare parent; the typed line wins.
    expect(h.model.view().popup?.rows[0]?.label).toBe("/teamup");
    h.press("enter");
    h.type("/undo");
    h.press("enter");
    expect(dispatched).toEqual(["/teamup list", "/undo"]);
    expect(h.sent).toEqual([]);
  });

  test("the real dispatcher answers an unknown command with an error the composer shows as a toast", async () => {
    const h = createComposerHarness({ ports: { slash: createSlashAdapter() } });
    h.type("/definitely-not-a-command-xyz");
    h.press("enter");
    for (let i = 0; i < 200 && h.toasts.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.toasts).toEqual(["Unknown slash command: /definitely-not-a-command-xyz"]);
  });
});
