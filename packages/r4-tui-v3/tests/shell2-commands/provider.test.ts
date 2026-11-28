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
  void port.dispatch("/teamup list");
  for (let wait = 0; wait < 100 && made.length === 0; wait += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(made).toEqual(["list_slash_commands"]);
  const { getCompanionBridge } = await import("../../src/bridge/jsonl-client");
  expect(getCompanionBridge() as unknown).toBe(rail);
});
