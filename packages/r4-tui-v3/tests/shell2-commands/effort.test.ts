/**
 * `/effort` in shell2 (ADR-129, plan wave E4) with no change there: the
 * composer lists the companion's row, the frozen dispatcher takes the wave
 * table's row, the picker is the classic one shell2 mounts, and a pick comes
 * back through shell2's own bridge to its output.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import catalog from "../fixtures/python-slash-registry.json";
import { resetSlashCatalogCache } from "../../src/commands/slash";
import { type Classic, OutputCollector, type Shown, createCommandPort, loadClassic } from "../../src/shell2/commands";
import { CLASSIC_OVERLAYS } from "../../src/shell2/commands/classic-overlays";
import { actions, workspace } from "../../src/stores";
import { effortReply } from "../helpers/effort-wire";

let loaded: Classic | null = null;
const previous = process.env["R4_TUI_BACKEND"];

beforeEach(() => {
  delete process.env["R4_TUI_BACKEND"];
  resetSlashCatalogCache();
});
afterEach(() => {
  loaded?.release();
  loaded = null;
  actions.closeAllOverlays();
  resetSlashCatalogCache();
  if (previous !== undefined) process.env["R4_TUI_BACKEND"] = previous;
});

const efforts: unknown[] = [];
const rail = {
  request: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (method === "list_slash_commands") return { commands: catalog.catalog };
    if (method !== "set_reasoning_effort") return {};
    efforts.push(params);
    return params && "effort" in params
      ? effortReply({ effort: "high", asked: "high", message: "effort: high to kimi (this session)" })
      : effortReply({ levels: ["low", "high"], levels_listed: true });
  },
};

test("/effort opens the picker over shell2 and a pick is shell2's output", async () => {
  const shown: Shown[] = [];
  const output = new OutputCollector((one) => shown.push(one));
  const sinks = { output, route: () => undefined, toast: () => undefined, submit: () => undefined, setDraft: () => undefined };
  const load = async () => {
    loaded = await loadClassic({ bridge: () => rail, sinks });
    return loaded.backend;
  };
  const port = createCommandPort({ host: { route: () => true, prose: () => true }, output, load });
  port.suggest("/"); // the first look loads the frozen code
  await port.prime?.();
  expect(port.suggest("/eff").map((row) => row.name)).toContain("effort");

  await port.dispatch("/effort");
  const picker = CLASSIC_OVERLAYS.find((entry) => entry.name === "slash picker");
  expect(picker?.open()).toBe(true);
  expect(workspace.slashPicker?.items.map((item) => item.key)).toEqual(["low", "high", "default"]);

  await port.dispatch(`${workspace.slashPicker?.commandPrefix}high`);
  expect(efforts).toEqual([{}, { effort: "high" }]);
  expect(shown.at(-1)).toEqual({ kind: "toast", text: "effort: high to kimi (this session)" });
});
