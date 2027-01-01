/** /usage renders the optional server-owned USD estimate on human rows. */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";

// The focused check runs from the repository root, where Bun does not find
// this package's bunfig.toml. Load its transforms and hermetic config home
// before importing the console's TSX module graph. Keep the package specifier
// dynamic so TypeScript does not typecheck the dependency's build scripts.
const solidPreload = "@opentui/solid/preload";
await import(solidPreload);
await import("./preload-config-home");

const { setCompanionBridgeForTests } = await import("../src/bridge/jsonl-client");
const { dispatchSlashCommand } = await import("../src/commands/slash");
const { setDemoMode } = await import("../src/lib/console-mode");
const { resetWorkspace, workspace } = await import("../src/stores");

const originalBackend = process.env.R4_TUI_BACKEND;

function noticeText(): string {
  return workspace.chatMessages.map((message) => message.content).join("\n");
}

beforeEach(() => {
  process.env.R4_TUI_BACKEND = "live";
  setDemoMode(false);
  resetWorkspace();
  setCompanionBridgeForTests({
    request: async (method: string, params: Record<string, unknown>) => {
      expect(method).toBe("usage.me");
      expect(params).toEqual({});
      return {
        user_id: "user-a",
        group_by: "model",
        rows: [
          {
            model: "priced-model",
            total_prompt_tokens: 120,
            total_completion_tokens: 30,
            total_tokens: 150,
            estimated_cost_usd: 0.0123456,
            cost_breakdown: { total_cost: 0.0123456 },
          },
          {
            model: "unpriced-model",
            total_prompt_tokens: 10,
            total_completion_tokens: 20,
            total_tokens: 30,
          },
          {
            model: "old-server-model",
            total_prompt_tokens: 1,
            total_completion_tokens: 2,
            total_tokens: 3,
            estimated_cost_usd: "not-numeric",
          },
        ],
      };
    },
  } as never);
});

afterEach(() => {
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

afterAll(() => {
  if (originalBackend === undefined) delete process.env.R4_TUI_BACKEND;
  else process.env.R4_TUI_BACKEND = originalBackend;
});

describe("/usage server cost estimates", () => {
  it("appends priced estimates and preserves unpriced token rows", async () => {
    expect(await dispatchSlashCommand("/usage")).toEqual({ kind: "handled" });

    const text = noticeText();
    expect(text).toContain("priced-model · p=120 · c=30 · Σ=150 · est. cost $0.012346");
    expect(text).toContain("unpriced-model · p=10 · c=20 · Σ=30\n");
    expect(text).toContain("old-server-model · p=1 · c=2 · Σ=3");
    expect(text).not.toContain("unpriced-model · p=10 · c=20 · Σ=30 · est. cost");
    expect(text).not.toContain("old-server-model · p=1 · c=2 · Σ=3 · est. cost");
  });
});
