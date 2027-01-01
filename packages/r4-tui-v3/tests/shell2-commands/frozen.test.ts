/**
 * Lane UX-S6c on the real frozen code: `commands/slash.ts` and the classic
 * store, called unchanged, with shell2's sinks and bridge provider. A
 * stand-in rail plays the bridge; no process is started.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { getCompanionBridge } from "../../src/bridge/jsonl-client";
import { resetSlashCatalogCache } from "../../src/commands/slash";
import { actions, workspace } from "../../src/stores";
import {
  type Classic,
  type ClassicRail,
  OFFLINE_REFUSAL,
  OutputCollector,
  type Route,
  type Shown,
  createCommandPort,
  loadClassic,
} from "../../src/shell2/commands";

interface Made {
  method: string;
  params: Record<string, unknown> | undefined;
}

class Rail implements ClassicRail {
  made: Made[] = [];
  async request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    this.made.push({ method, params });
    if (method === "list_slash_commands") return { commands: [{ name: "echo-test", help: "say two lines", category: "companion", takesArgs: false }] };
    if (method === "dispatch_slash_command") return { handled: true, output: ["line one", { text: "line two" }] };
    return {};
  }
}

const previous = process.env["R4_TUI_BACKEND"];
beforeAll(() => {
  delete process.env["R4_TUI_BACKEND"];
  resetSlashCatalogCache();
});
afterAll(() => {
  if (previous !== undefined) process.env["R4_TUI_BACKEND"] = previous;
  resetSlashCatalogCache();
});

let loaded: Classic | null = null;
afterEach(() => {
  loaded?.release();
  loaded = null;
});

function setup(bridge: ClassicRail | null) {
  const shown: Shown[] = [];
  const routes: Route[] = [];
  const log: string[] = [];
  const output = new OutputCollector((one) => shown.push(one));
  const host = {
    bridge: () => bridge,
    sinks: {
      output,
      route: (route: Route) => routes.push(route),
      toast: (text: string) => log.push(`toast:${text}`),
      submit: (text: string) => log.push(`submit:${text}`),
      setDraft: (text: string) => log.push(`draft:${text}`),
    },
  };
  const load = async () => {
    loaded = await loadClassic(host);
    return loaded.backend;
  };
  const port = createCommandPort({ host: { route: () => true, prose: () => true }, output, load });
  return { port, shown, routes, log };
}

describe("the frozen dispatcher behind shell2's port", () => {
  test("a companion command runs on shell2's bridge and its output is the output page, not a row", async () => {
    const rail = new Rail();
    const s = setup(rail);
    const before = workspace.chatMessages.filter((message) => message.role === "system").length;
    await s.port.dispatch("/echo-test");
    expect(rail.made.map((one) => one.method)).toEqual(["list_slash_commands", "dispatch_slash_command"]);
    expect(rail.made[1]?.params).toEqual({ command: "/echo-test" });
    expect(s.shown).toEqual([{ kind: "page", title: "/echo-test", lines: ["line one", "line two"] }]);
    // The notice went to shell2, not into the classic transcript.
    expect(workspace.chatMessages.filter((message) => message.role === "system").length).toBe(before);
  });

  test("every bridge call of the frozen code is shell2's bridge: no second bridge", async () => {
    const rail = new Rail();
    const s = setup(rail);
    s.port.suggest("/");
    await s.port.prime?.();
    expect(getCompanionBridge() as unknown).toBe(rail);
  });

  test("an unknown command, the first of a console: the catalog loads, then one toast and the line back (2026-12-31)", async () => {
    // Until 2026-12-31 it was forwarded before the catalog had loaded: the
    // toast was `Unknown slash command: …` and the line was gone.
    const s = setup(new Rail());
    expect(await s.port.dispatch("/zz-no-such-command")).toEqual({ kind: "insert", text: "/zz-no-such-command" });
    // The toast is the host's route (port.test.ts reads its words).
    expect(s.shown).toEqual([]);
  });

  test("a pane the frozen code opens is a route of shell2", async () => {
    const s = setup(new Rail());
    await s.port.dispatch("/echo-test");
    actions.openPane("work");
    actions.openPane("infrastructure");
    expect(s.routes).toEqual([{ kind: "tasks" }, { kind: "page", page: "compute" }]);
    expect(workspace.paneView).toBeNull();
  });

  test("offline: the provider refuses by name, it never starts a bridge", async () => {
    const s = setup(null);
    await s.port.dispatch("/echo-test");
    await expect(getCompanionBridge().request("list_slash_commands", {})).rejects.toThrow(OFFLINE_REFUSAL);
  });
});
