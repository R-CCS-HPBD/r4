/**
 * Tutorial W2 (2026-11-23, event 2026-12-03): console functions the
 * Part 1/2 labs needed `!r4 …` or `/term` for.
 *   F3  `/code run … --timeout N` waits max(60 s, N + 10 s), not a fixed 60 s
 *   F5  `/workflow versions <name>`; `/workflow upload` names name@version (digest)
 *   F7  `/bucket list|create`, `/files upload … --bucket B [-r]`, `/files list --bucket B`
 *   F9  bare `/settings` opens the Settings pane; F7 is bound to it
 *   F4  `/workflow logs <id>` runs `r4 workflow logs`
 * Every test here fails on the code before this wave.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchSlashCommand, resetSlashCatalogCache } from "../src/commands/slash";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { setCliRunnerForTests } from "../src/commands/cli-verbs";
import { actions, workspace, resetWorkspace } from "../src/stores";
import { setDemoMode } from "../src/lib/console-mode";
import { agentActions } from "../src/stores/agent-runtime";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import { codeCommandTimeoutS, longSlashNotice, slashRpcTimeoutMs } from "../src/lib/slash-timeout";
import { defaultBindings } from "../src/keymap";
import { CLI_TEXT_MAX_CHARS, capCliText } from "../src/lib/connect";

type Call = { method: string; params: Record<string, unknown>; timeoutMs?: number };

const SHA = "3f2a9c1d0b7e55aa66bb77cc88dd99ee00ff11aa22bb33cc44dd55ee66ff7788";

let calls: Call[] = [];
let cli: string[][] = [];
let cliReply = { ok: true, output: "" };

function fakeBridge(replies: Record<string, unknown>): void {
  setCompanionBridgeForTests({
    request: async (method: string, params: Record<string, unknown> = {}, timeoutMs?: number) => {
      // The companion catalog: /workflow's other verbs forward to it.
      if (method === "list_slash_commands") return { commands: [{ name: "workflow", help: "UMRS workflows", category: "workflow" }] };
      calls.push({ method, params, timeoutMs });
      return replies[method] ?? {};
    },
  } as never);
}

function notices(): string[] {
  return workspace.chatMessages.filter((m) => m.role === "system").map((m) => m.content);
}

beforeEach(() => {
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  agentActions.resetAgentRuntime();
  resetWorkspace();
  actions.closeAllOverlays();
  resetSlashCatalogCache();
  calls = [];
  cli = [];
  cliReply = { ok: true, output: "" };
  setCliRunnerForTests(async (args) => {
    cli.push(args);
    return cliReply;
  });
});

afterEach(() => {
  setCompanionBridgeForTests(null);
  setCliRunnerForTests(null);
});

describe("F3: /code run timeout", () => {
  test("own timeout + 10 s, never under 60 s; the companion's defaults per verb", () => {
    expect(slashRpcTimeoutMs("/code run demo.py --timeout 300")).toBe(310_000);
    expect(slashRpcTimeoutMs("/code run demo.py")).toBe(70_000);
    expect(slashRpcTimeoutMs("/coding test . --timeout 5")).toBe(60_000);
    expect(slashRpcTimeoutMs("/code test .")).toBe(190_000);
    expect(slashRpcTimeoutMs("/help")).toBe(60_000);
    expect(slashRpcTimeoutMs("/code status")).toBe(60_000);
  });

  test("--timeout is per step: compiled runs and CMake compiles wait every step", () => {
    // coding.py: CMake compile = configure + build; a compiled run not built
    // yet = compile (up to 2 CMake steps) + run. A .py/.R line runs one step.
    expect(slashRpcTimeoutMs("/code compile .")).toBe(250_000);
    expect(slashRpcTimeoutMs("/code run main.cpp --timeout 100")).toBe(310_000);
    expect(slashRpcTimeoutMs("/code run . --language python --timeout 100")).toBe(110_000);
    expect(slashRpcTimeoutMs("/code compile model.R")).toBe(130_000);
  });

  test("the companion's aliases (build, check, tests) and --lang py get the same budget", () => {
    // tui/commands.py CODE_PROCESS_VERBS: build/check = compile, tests = test.
    expect(slashRpcTimeoutMs("/code build .")).toBe(slashRpcTimeoutMs("/code compile ."));
    expect(slashRpcTimeoutMs("/code check .")).toBe(250_000);
    expect(slashRpcTimeoutMs("/code tests")).toBe(slashRpcTimeoutMs("/code test"));
    expect(slashRpcTimeoutMs("/code run . --lang py --timeout 100")).toBe(110_000);
  });

  test("the last --timeout wins, as the companion parser keeps it", () => {
    expect(codeCommandTimeoutS("/code run demo.py --timeout 30 --timeout 200")).toBe(200);
    expect(slashRpcTimeoutMs("/code run demo.py --timeout 30 --timeout 200")).toBe(210_000);
  });

  test("a --timeout after `--` belongs to the script, not to /code", () => {
    expect(codeCommandTimeoutS("/code run demo.py -- --timeout 999")).toBe(60);
    expect(codeCommandTimeoutS("/code run demo.py --timeout nope")).toBe(60);
  });

  test("the bridge call waits the run's timeout and the console says it is running", async () => {
    fakeBridge({ dispatch_slash_command: { handled: true, output: ["exit 0"] } });
    const result = await dispatchSlashCommand("/code run demo.py --timeout 300");
    expect(result.kind).toBe("handled");
    const call = calls.find((c) => c.method === "dispatch_slash_command");
    expect(call?.params).toEqual({ command: "/code run demo.py --timeout 300" });
    expect(call?.timeoutMs).toBe(310_000);
    expect(notices().some((n) => n.includes("running (up to 310 s)"))).toBe(true);
    expect(longSlashNotice("/code status")).toBeNull();
  });
});

describe("F5: workflow versions", () => {
  const describeBody = { workflow_name: "my-seismic", version: "1.1.0", versions: ["1.1.0", "1.0.0"], source_sha256: SHA };

  test("/workflow versions <name> lists them from workflow_describe", async () => {
    fakeBridge({ workflow_describe: describeBody });
    const result = await dispatchSlashCommand("/workflow versions my-seismic");
    expect(result.kind).toBe("handled");
    expect(calls.map((c) => c.method)).toEqual(["workflow_describe"]);
    expect(calls[0]!.params).toEqual({ workflow_name: "my-seismic" });
    const text = notices().at(-1)!;
    expect(text).toContain("my-seismic versions: 1.1.0 (default) · 1.0.0");
    expect(text).toContain("my-seismic@1.1.0 digest 3f2a9c1d0b7e");
  });

  test("bare /workflow versions asks for the name", async () => {
    fakeBridge({});
    expect(await dispatchSlashCommand("/workflow versions")).toEqual({ kind: "insert", text: "/workflow versions " });
    expect(calls).toEqual([]);
  });

  test("/workflow upload names the version it registered and its digest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wf-upload-"));
    try {
      writeFileSync(join(dir, "workflow.json"), JSON.stringify({ name: "my-seismic", version: "1.1.0" }));
      fakeBridge({
        dispatch_slash_command: { handled: true, output: ["workflow uploaded: my-seismic", "  my-seismic  registered"] },
        workflow_describe: describeBody,
      });
      await dispatchSlashCommand(`/workflow upload ${dir}`);
      const describeCall = calls.find((c) => c.method === "workflow_describe");
      expect(describeCall?.params).toEqual({ workflow_name: "my-seismic", version: "1.1.0" });
      expect(notices()).toContain("uploaded my-seismic@1.1.0 (digest 3f2a9c1d0b7e)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a bundle with no version never claims the server's default version", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wf-upload-"));
    try {
      writeFileSync(join(dir, "workflow.json"), JSON.stringify({ name: "my-seismic" }));
      fakeBridge({
        dispatch_slash_command: { handled: true, output: ["workflow uploaded: my-seismic"] },
        workflow_describe: describeBody, // default 1.1.0: not necessarily what was uploaded
      });
      await dispatchSlashCommand(`/workflow upload ${dir}`);
      expect(calls.some((c) => c.method === "workflow_describe")).toBe(false);
      expect(notices().some((n) => n.includes("my-seismic@1.1.0"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a failed upload adds no version line", async () => {
    fakeBridge({ dispatch_slash_command: { handled: true, output: ["could not upload workflow: 409"] } });
    await dispatchSlashCommand("/workflow upload ./nowhere");
    expect(calls.map((c) => c.method)).toEqual(["dispatch_slash_command"]);
    expect(calls.some((c) => c.method === "workflow_describe")).toBe(false);
    expect(notices().some((n) => n.startsWith("uploaded "))).toBe(false);
  });
});

describe("F4: /workflow logs", () => {
  test("runs `r4 workflow logs` with the args intact", async () => {
    fakeBridge({});
    cliReply = { ok: true, output: "step rank: Traceback ... ValueError" };
    const result = await dispatchSlashCommand("/workflow logs wf-123 --step rank");
    expect(result.kind).toBe("handled");
    expect(cli).toEqual([["workflow", "logs", "wf-123", "--step", "rank"]]);
    expect(calls).toEqual([]);
    expect(notices().at(-1)).toContain("ValueError");
  });

  test("a long log keeps its tail (the error) with a visible cut marker", async () => {
    let keep: string | undefined;
    setCliRunnerForTests(async (args, opts) => {
      cli.push(args);
      keep = opts.keep;
      return { ok: true, output: "" };
    });
    fakeBridge({});
    await dispatchSlashCommand("/workflow logs wf-123");
    expect(keep).toBe("tail");
    const log = "x".repeat(5000) + "\nValueError: bad rank";
    const shown = capCliText(log, "tail");
    expect(shown).toContain("ValueError: bad rank");
    expect(shown.startsWith(`… (${log.length - CLI_TEXT_MAX_CHARS} chars cut)\n`)).toBe(true);
    expect(capCliText(log)).toContain("chars cut)");
    expect(capCliText(log)).not.toContain("ValueError");
    expect(capCliText("short", "tail")).toBe("short");
  });
});

describe("F7: buckets", () => {
  test("/bucket list and /bucket create run the r4 bucket verbs", async () => {
    cliReply = { ok: true, output: "alice.default.seismic" };
    await dispatchSlashCommand("/bucket list");
    await dispatchSlashCommand("/bucket create default seismic");
    expect(cli).toEqual([["bucket", "list"], ["bucket", "create", "default", "seismic"]]);
    expect(notices().at(-1)).toContain("alice.default.seismic");
  });

  test("bare /bucket shows usage and runs nothing", async () => {
    await dispatchSlashCommand("/bucket");
    expect(cli).toEqual([]);
    expect(notices().at(-1)).toContain("/bucket create <project> <alias>");
  });

  test("/files upload --bucket -r goes to `r4 files upload`, not the project bridge verb", async () => {
    fakeBridge({});
    await dispatchSlashCommand("/files upload ./data/kii --bucket alice.default.seismic -r");
    expect(cli).toEqual([["files", "upload", "./data/kii", "--bucket", "alice.default.seismic", "--recursive"]]);
    expect(calls.some((c) => c.method === "files.upload")).toBe(false);
  });

  test("demo/offline mode runs no bucket CLI", async () => {
    setDemoMode(true);
    await dispatchSlashCommand("/bucket list");
    expect(cli).toEqual([]);
    expect(notices().at(-1)).toContain("requires a live backend");
  });

  test("--bucket=B goes to the bucket upload; an unknown flag is refused, never taken as the path", async () => {
    fakeBridge({});
    await dispatchSlashCommand("/files upload ./data/kii --bucket=alice.default.seismic --key=in/kii");
    expect(cli).toEqual([["files", "upload", "./data/kii", "--bucket", "alice.default.seismic", "--key", "in/kii"]]);
    expect(calls.some((c) => c.method === "files.upload")).toBe(false);
    cli = [];
    await dispatchSlashCommand("/files upload --purpose general ./data/kii --bucket alice.default.seismic");
    expect(cli).toEqual([]);
    expect(notices().at(-1)).toContain("unknown option --purpose");
    await dispatchSlashCommand("/files list --bucket=alice.default.seismic");
    expect(cli).toEqual([["files", "list", "--bucket", "alice.default.seismic"]]);
  });

  test("/files list --bucket lists the bucket; a CLI failure is named", async () => {
    cliReply = { ok: false, output: "bucket not found" };
    await dispatchSlashCommand("/files list --bucket alice.default.seismic --prefix runs/");
    expect(cli).toEqual([["files", "list", "--bucket", "alice.default.seismic", "--prefix", "runs/"]]);
    expect(notices().at(-1)).toContain("failed: bucket not found");
  });
});

describe("F9: settings", () => {
  test("bare /settings opens the Settings pane", async () => {
    const result = await dispatchSlashCommand("/settings");
    expect(result.kind).toBe("handled");
    expect(workspace.paneView).toBe("settings");
  });

  test("/settings status keeps the state notice", async () => {
    await dispatchSlashCommand("/settings status");
    expect(notices().at(-1)).toContain("completion bell:");
  });

  test("F1..F7 are bound to the space panes, F7 to Settings", () => {
    const bindings = defaultBindings();
    expect(bindings).toContainEqual({ key: "f7", cmd: "space.goto.settings" });
    expect(bindings).toContainEqual({ key: "f1", cmd: "space.goto.dashboard" });
  });
});
