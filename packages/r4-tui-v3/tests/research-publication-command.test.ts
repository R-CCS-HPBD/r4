/** D-45: /research publication reads the stored draft through the bridge. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// The focused check runs from the repository root, where Bun does not find
// this package's bunfig.toml. Load its transforms and hermetic config home
// before importing the console's TSX module graph. Keep the package specifier
// dynamic so TypeScript does not typecheck the dependency's build scripts.
const solidPreload = "@opentui/solid/preload";
await import(solidPreload);
await import("./preload-config-home");

const { dispatchSlashCommand, localSlashCommands } = await import("../src/commands/slash");
const { setCompanionBridgeForTests } = await import("../src/bridge/jsonl-client");
const { actions, resetWorkspace, workspace } = await import("../src/stores");
const { setDemoMode } = await import("../src/lib/console-mode");
const { agentActions } = await import("../src/stores/agent-runtime");
const { stopBackendPoller } = await import("../src/hooks/useBackend");
const { stopKnowledgePoller } = await import("../src/hooks/useKnowledge");

type Call = { method: string; params: Record<string, unknown> };

function fakeBridge(reply: Record<string, unknown>) {
  const calls: Call[] = [];
  return {
    calls,
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      return reply;
    },
  };
}

function notices(): string {
  return workspace.chatMessages.filter((message) => message.role === "system").map((message) => message.content).join("\n");
}

beforeEach(() => {
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  agentActions.resetAgentRuntime();
  resetWorkspace();
  actions.closeAllOverlays();
});

afterEach(() => setCompanionBridgeForTests(null));

describe("/research publication", () => {
  test("reads the typed loop and iteration and renders title, Markdown and provenance", async () => {
    const bridge = fakeBridge({
      type: "research_loop_publication",
      project_id: "demo",
      loop_id: "loop-9",
      iteration: 2,
      title: "A stored result",
      publication: {},
      body_md: "## Findings\nThe stored **Markdown** body.",
      content_uri: "s3://research/demo/loop-9/2.md",
    });
    setCompanionBridgeForTests(bridge as never);

    const result = await dispatchSlashCommand("/research publication loop-9 2");

    expect(result).toEqual({ kind: "handled" });
    expect(bridge.calls).toEqual([
      { method: "research_loop.publication", params: { loop_id: "loop-9", iteration: 2 } },
    ]);
    expect(notices()).toContain("A stored result");
    expect(notices()).toContain("## Findings\nThe stored **Markdown** body.");
    expect(notices()).toContain("s3://research/demo/loop-9/2.md");
    expect(workspace.chatMessages.some((message) => message.role === "user")).toBe(false);
  });

  test("rejects an invalid iteration locally without a request or agent turn", async () => {
    const bridge = fakeBridge({});
    setCompanionBridgeForTests(bridge as never);

    const result = await actions.dispatchSlashFromChat("/research publication loop-9 nope");

    expect(result.kind).toBe("error");
    expect(notices()).toContain("iteration must be a non-negative integer");
    expect(bridge.calls).toEqual([]);
    expect(workspace.chatMessages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(workspace.chatMessages.filter((message) => message.role === "user")[0]?.content).toBe("/research publication loop-9 nope");
  });

  test("shows an unpublished research_loop_error locally without a mutation or agent turn", async () => {
    const bridge = fakeBridge({
      type: "research_loop_error",
      code: "publication_not_found",
      message: "No publication is stored for loop-9 iteration 2",
      details: {},
    });
    setCompanionBridgeForTests(bridge as never);

    const result = await actions.dispatchSlashFromChat("/research publication loop-9 2");

    expect(result).toEqual({ kind: "error", message: "No publication is stored for loop-9 iteration 2" });
    expect(notices()).toContain("No publication is stored for loop-9 iteration 2");
    expect(bridge.calls).toEqual([
      { method: "research_loop.publication", params: { loop_id: "loop-9", iteration: 2 } },
    ]);
    expect(workspace.chatMessages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(workspace.chatMessages.filter((message) => message.role === "user")[0]?.content).toBe("/research publication loop-9 2");
  });

  test("turns a bridge failure into the console's local error result", async () => {
    const calls: Call[] = [];
    setCompanionBridgeForTests({
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        throw new Error("companion unavailable");
      },
    } as never);

    const result = await actions.dispatchSlashFromChat("/research publication loop-9 2");

    expect(result).toEqual({ kind: "error", message: "companion unavailable" });
    expect(notices()).toContain("companion unavailable");
    expect(calls).toEqual([
      { method: "research_loop.publication", params: { loop_id: "loop-9", iteration: 2 } },
    ]);
    expect(workspace.chatMessages.filter((message) => message.role === "user")).toHaveLength(1);
  });

  test("does not acquire the bridge for an offline publication read", async () => {
    const bridge = fakeBridge({});
    setCompanionBridgeForTests(bridge as never);
    setDemoMode(true);

    const result = await actions.dispatchSlashFromChat("/research publication loop-9 2");

    expect(result).toEqual({ kind: "error", message: "research publication requires a live backend" });
    expect(bridge.calls).toEqual([]);
    expect(workspace.chatMessages.filter((message) => message.role === "user")).toHaveLength(1);
  });

  test("lists publication in the research help metadata", () => {
    const research = localSlashCommands().find((entry) => entry.name === "research");

    expect(research?.help).toContain("publication <loop_id> <iteration>");
    expect(research?.subcommands).toEqual(["list", "status", "start", "stop", "session", "publication"]);
    expect(research?.takesArgs).toBe(true);
  });
});
