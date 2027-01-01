/**
 * `/effort` in the console (ADR-129, plan wave E4): the picker of the model's
 * levels, the bridge verb, the status bar's value, and the tab that asked.
 * What the bridge answers is r4/tests/test_session_effort.py.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { mapBridgeStateToWorkspace } from "../src/bridge/map-state";
import { effortItems } from "../src/commands/effort-command";
import { dispatchSlashCommand, resetSlashCatalogCache } from "../src/commands/slash";
import { setDemoMode } from "../src/lib/console-mode";
import { modelWithEffort } from "../src/lib/text";
import { actions, resetWorkspace, setScopedField, workspace } from "../src/stores";
import { EFFORT_BASE, effortReply } from "./helpers/effort-wire";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];

function answerWith(answer: () => unknown): void {
  setCompanionBridgeForTests({
    ensureStarted: async () => {},
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      return method === "set_reasoning_effort" ? answer() : {};
    },
  } as never);
}

const notices = (): string => workspace.chatMessages.map((message) => message.content).join("\n");
const labels = () => (workspace.slashPicker?.items ?? []).map((item) => item.label);

const savedBackend = process.env["R4_TUI_BACKEND"];

beforeEach(() => {
  delete process.env["R4_TUI_BACKEND"];
  resetWorkspace();
  actions.closeAllOverlays();
  setDemoMode(false);
  resetSlashCatalogCache();
  calls.length = 0;
});

afterEach(() => {
  setCompanionBridgeForTests(null);
  resetSlashCatalogCache();
  if (savedBackend !== undefined) process.env["R4_TUI_BACKEND"] = savedBackend;
});

describe("/effort", () => {
  it("bare: a picker of the model's levels, opened on the current one", async () => {
    answerWith(() => effortReply({ effort: "high", asked: "high", levels: ["low", "high"], levels_listed: true }));
    expect(await dispatchSlashCommand("/effort")).toEqual({ kind: "handled" });
    expect(calls).toEqual([{ method: "set_reasoning_effort", params: {} }]);
    expect(labels()).toEqual(["low", "high ← current", "default: send none", "unset: follow the model's own default"]);
    expect(workspace.slashPickerSelection).toBe(1);
    expect(workspace.slashPicker).toMatchObject({ title: "Reasoning effort of kimi", commandPrefix: "/effort " });
  });

  it("with a word: the verb gets it, the reply is shown and the footer's value follows", async () => {
    answerWith(() => effortReply({ effort: "high", asked: "high", message: "effort: high to kimi (this session)" }));
    await dispatchSlashCommand("/effort high");
    expect(calls).toEqual([{ method: "set_reasoning_effort", params: { effort: "high" } }]);
    expect(notices()).toContain("effort: high to kimi (this session)");
    expect(workspace.reasoningEffort).toBe("high");
    expect(workspace.slashPickerOpen).toBe(false);
  });

  it("a refusal is the bridge's words", async () => {
    answerWith(() => {
      throw new Error("kimi accepts reasoning effort low, high; not 'max'.");
    });
    await dispatchSlashCommand("/effort max");
    expect(notices()).toContain("kimi accepts reasoning effort low, high; not 'max'.");
  });

  it("a model that takes none opens no picker; an unlisted one says so in the title", async () => {
    answerWith(() => effortReply({ levels: [], levels_listed: true }));
    await dispatchSlashCommand("/effort");
    expect(workspace.slashPickerOpen).toBe(false);
    expect(notices()).toContain("takes no reasoning effort setting");
    answerWith(() => effortReply({ levels: ["low"], levels_listed: false }));
    await dispatchSlashCommand("/effort");
    expect(workspace.slashPicker?.title).toContain("its catalog lists no levels");
  });

  it("asks nothing mid-answer or for two words", async () => {
    answerWith(() => effortReply({}));
    expect(await dispatchSlashCommand("/effort high low")).toMatchObject({ kind: "error" });
    setScopedField("chatStreaming", true);
    expect(await dispatchSlashCommand("/effort high")).toMatchObject({ kind: "error" });
    expect(calls).toEqual([]);
  });
});

describe("what is shown", () => {
  it("marks the model's own default, or none, when the session set nothing", () => {
    const rows = (effort: string) => effortItems({ ...EFFORT_BASE, effort, levels: ["low", "high"] }).map((item) => item.label);
    expect(rows("high")).toEqual(["low", "high ← the model's default", "default: send none"]);
    expect(rows("")).toEqual(["low", "high", "default: send none ← current"]);
  });

  it("a snapshot without the field (an older bridge) keeps the value", () => {
    const effortOf = (session: object) => mapBridgeStateToWorkspace({ session } as never, undefined).reasoningEffort;
    expect(effortOf({ reasoning_effort: "" })).toBe("");
    expect(effortOf({})).toBeUndefined();
  });

  it("the model's name yields to the effort, which is whole or gone", () => {
    expect(modelWithEffort("kimi", "", 10)).toBe("kimi");
    expect(modelWithEffort("a-long-model-name", "high", 17)).toBe("a-long-mo… · high");
    expect(modelWithEffort("a-long-model-name", "high", 16)).toBe("a-long-model-na…");
    expect(modelWithEffort("kimi", "high", 11)).toBe("kimi · high"); // a short name needs no more
    expect(modelWithEffort("a-long-model-name", "minimal", 12)).toBe("a-long-mode…");
  });
});
