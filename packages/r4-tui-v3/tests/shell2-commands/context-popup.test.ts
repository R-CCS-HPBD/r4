/** shell2 owns overlay Esc before the component: /context must close alone. */
import { afterEach, describe, expect, it } from "bun:test";
import { closeContextPopup, contextPopupOpen } from "../../src/lib/context-popup";
import type { Classic, CommandHost } from "../../src/shell2/commands";
import { CLASSIC_OVERLAYS } from "../../src/shell2/commands/classic-overlays";
import { createCommandLayer } from "../../src/shell2/commands/controller";
import { keyOf } from "../../src/shell2/composer/keys";
import { migrateOverrides } from "../../src/shell2/keymap";
import { resetWorkspace, setWorkspace, workspace } from "../../src/stores";

afterEach(() => {
  closeContextPopup();
  resetWorkspace();
});

describe("/context in shell2", () => {
  it("Esc closes only the popup, not the turn or an unrelated agent question", async () => {
    resetWorkspace();
    let sweepCalls = 0;
    const backend = {
      loadCatalog: async () => [],
      filter: () => [],
      exact: () => undefined,
      needsArgs: () => false,
      manifestKnows: () => false,
      dispatch: async () => ({ kind: "handled" as const }),
    };
    const classic = {
      backend,
      closeOverlays: () => (sweepCalls += 1),
      openPalette: () => undefined,
      release: () => undefined,
    } as Classic;
    const host: CommandHost = {
      bridge: () => null,
      toast: () => undefined,
      quit: () => undefined,
      openTasks: () => undefined,
      openSessions: () => undefined,
      submit: () => false,
      setDraft: () => undefined,
      viewKey: () => undefined,
      focus: () => "composer",
      project: () => "demo",
      onChange: () => undefined,
      loadClassic: async () => classic,
      loadOverlays: async () => CLASSIC_OVERLAYS.filter((entry) => entry.name === "context popup"),
      overrides: migrateOverrides({}),
    };
    const layer = createCommandLayer(host);
    layer.port.suggest("/");
    await layer.port.prime?.();
    setWorkspace("chatStreaming", true);
    setWorkspace("askUser", { id: "q1", question: "keep this pending", options: ["a"] });
    setWorkspace("contextPopup", {
      ownerTabId: workspace.activeChatTabId,
      loading: false,
      error: "",
      data: null,
    });
    expect(contextPopupOpen()).toBe(true);

    expect(layer.keyboard(keyOf("escape"))).toBe("used");

    expect(workspace.contextPopup).toBeNull();
    expect(workspace.chatStreaming).toBe(true);
    expect(workspace.askUser?.id).toBe("q1");
    expect(sweepCalls).toBe(0);
  });
});
