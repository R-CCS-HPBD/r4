/**
 * Lane UX-S6c: shell2's bridge provider wins over the one the classic
 * store registers when it loads. This file imports nothing of the classic
 * store itself, so the store loads inside `loadClassic` (as in the console),
 * after the provider would have been set: registered first, the store's tab
 * provider replaced it, and the frozen code's bridge calls went to a tab
 * runtime that starts a second bridge.
 */
import { afterAll, expect, test } from "bun:test";

import { type Classic, OutputCollector, createCommandPort, loadClassic } from "../../src/shell2/commands";

let loaded: Classic | null = null;
afterAll(async () => {
  loaded?.release();
  // The catalog load below never answers: later files load their own.
  (await import("../../src/commands/slash")).resetSlashCatalogCache();
});

test("the frozen dispatcher's first bridge call is shell2's bridge", async () => {
  const made: string[] = [];
  const rail = {
    request: (method: string): Promise<unknown> => {
      made.push(method);
      return new Promise(() => undefined);
    },
  };
  const output = new OutputCollector(() => undefined);
  const sinks = { output, route: () => undefined, toast: () => undefined, submit: () => undefined, setDraft: () => undefined };
  const load = async () => {
    loaded = await loadClassic({ bridge: () => rail, sinks });
    return loaded.backend;
  };
  const port = createCommandPort({ host: { route: () => true, prose: () => true }, output, load });
  void port.dispatch("/skills list");
  for (let wait = 0; wait < 100 && made.length === 0; wait += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  // 2026-12-24: alone, the first call is the catalog's. In one process with
  // the other suites the catalog is cached already (this file cannot reset
  // it without importing the classic store first), and the first call is
  // the command's: either way it is made on shell2's bridge. Before, this
  // failed in `bun test tests/shell2` and passed alone.
  expect(made).toHaveLength(1);
  expect(["list_slash_commands", "dispatch_slash_command"]).toContain(made[0] as string);
  const { getCompanionBridge } = await import("../../src/bridge/jsonl-client");
  expect(getCompanionBridge() as unknown).toBe(rail);
});
