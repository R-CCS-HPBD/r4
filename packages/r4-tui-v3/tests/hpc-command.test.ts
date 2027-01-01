/**
 * `/hpc` in the console (ADR-141 D-5, slice 3c): the r4 CLI answers
 * `capabilities` and `sites` from an argv array; a check-up, an unknown verb
 * and a flag that is not listed start nothing. Invented names only.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import {
  HPC_CHECKUP_NOTICE,
  HPC_TIMEOUT_MS,
  HPC_USAGE,
  _setHpcRunnerForTests,
  handleHpcCommand,
  hpcCliArgs,
} from "../src/commands/hpc-command";
import { manifestRow } from "../src/commands/catalog-manifest";
import { dispatchSlashCommand, localSlashCommands, resetSlashCatalogCache } from "../src/commands/slash";
import type { CliResult } from "../src/lib/connect";
import { setDemoMode } from "../src/lib/console-mode";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { getRuntime, resetTabsRegistryForTests } from "../src/tabs/registry";

const RECORD = "examplehpc  measured 2026-12-01\n  gpu-a  2 nodes  4 GPUs\n  cpu    8 nodes";

const runs: Array<{ args: string[]; timeoutMs: number; cwd: string }> = [];
let answer: CliResult = { ok: true, output: RECORD };
const bridgeCalls: string[] = [];

const notices = (): string[] =>
  workspace.chatMessages.filter((message) => message.role === "system").map((message) => message.content);
const argvs = (): string[][] => runs.map((run) => run.args);

const savedBackend = process.env["R4_TUI_BACKEND"];

beforeEach(() => {
  delete process.env["R4_TUI_BACKEND"];
  resetWorkspace();
  setDemoMode(false);
  resetSlashCatalogCache();
  runs.length = 0;
  bridgeCalls.length = 0;
  answer = { ok: true, output: RECORD };
  _setHpcRunnerForTests(async (args, opts) => {
    runs.push({ args, ...opts });
    return answer;
  });
  setCompanionBridgeForTests({
    ensureStarted: async () => {},
    request: async (method: string) => {
      bridgeCalls.push(method);
      return method === "list_slash_commands" ? { commands: [] } : {};
    },
  } as never);
});

afterEach(() => {
  _setHpcRunnerForTests(null);
  setCompanionBridgeForTests(null);
  resetSlashCatalogCache();
  if (savedBackend === undefined) delete process.env["R4_TUI_BACKEND"];
  else process.env["R4_TUI_BACKEND"] = savedBackend;
});

describe("/hpc runs the r4 CLI with an argv array", () => {
  const cases: Array<[string, string[]]> = [
    ["", ["hpc", "capabilities"]],
    ["capabilities", ["hpc", "capabilities"]],
    ["capabilities examplehpc", ["hpc", "capabilities", "examplehpc"]],
    ["capabilities --refresh", ["hpc", "capabilities", "--refresh"]],
    [
      "capabilities examplehpc --partition gpu-a --modules cuda --refresh",
      ["hpc", "capabilities", "examplehpc", "--partition", "gpu-a", "--modules", "cuda", "--refresh"],
    ],
    // Any order typed, one order sent; `--flag=value` is the same flag.
    [
      "CAPABILITIES --refresh --modules=cuda --partition=cpu examplehpc",
      ["hpc", "capabilities", "examplehpc", "--partition", "cpu", "--modules", "cuda", "--refresh"],
    ],
    ["sites", ["hpc", "sites"]],
  ];
  for (const [args, argv] of cases) {
    it(`/hpc ${args}`.trim(), async () => {
      expect(await handleHpcCommand(args)).toEqual({ kind: "handled" });
      expect(argvs()).toEqual([argv]);
      expect(notices()).toEqual([RECORD]);
    });
  }

  it("a word with shell characters stays one argv element", async () => {
    await handleHpcCommand("capabilities --modules $(id);ls");
    expect(argvs()).toEqual([["hpc", "capabilities", "--modules", "$(id);ls"]]);
  });

  it("quotes group a value and are not sent", async () => {
    await handleHpcCommand('capabilities --modules "cuda 12" --partition "gpu-a"');
    expect(argvs()).toEqual([["hpc", "capabilities", "--partition", "gpu-a", "--modules", "cuda 12"]]);
  });

  it("an open quote is a usage mistake and runs nothing", async () => {
    const result = await handleHpcCommand('capabilities --modules "cuda');
    expect(result?.kind).toBe("error");
    expect(argvs()).toEqual([]);
  });

  it("the CLI gets a timeout and a working directory", async () => {
    await handleHpcCommand("sites");
    expect(runs[0]?.timeoutMs).toBe(HPC_TIMEOUT_MS);
    expect(runs[0]?.cwd).toBeTruthy();
  });

  it("a failed read is shown as a failure, in the CLI's words", async () => {
    answer = { ok: false, output: "site examplehpc is not one of your sites" };
    expect(await handleHpcCommand("capabilities examplehpc")).toEqual({ kind: "handled" });
    expect(notices()).toEqual(["hpc capabilities failed: site examplehpc is not one of your sites"]);
  });

  it("no output is said, not shown as an empty notice", async () => {
    answer = { ok: true, output: "" };
    await handleHpcCommand("sites");
    expect(notices()).toEqual(["(no output)"]);
  });
});

describe("/hpc answers on the tab that asked", () => {
  const texts = (tabId: string): string[] => getRuntime(tabId).tabStore!.state.chatMessages.map((m) => m.content);

  beforeEach(() => resetTabsRegistryForTests());
  afterEach(() => resetTabsRegistryForTests());

  /** Ask on tab A, switch to tab B while the CLI runs, then let it answer. */
  async function askThenSwitch(reply: CliResult): Promise<{ tabA: string; tabB: string }> {
    const tabA = workspace.activeChatTabId;
    const tabB = actions.tabCreate({ sessionId: "sess-B", title: "B" })!;
    actions.tabActivate(tabA);
    let release: () => void = () => {};
    _setHpcRunnerForTests(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return reply;
    });
    const pending = handleHpcCommand("capabilities examplehpc --refresh");
    await Bun.sleep(10);
    actions.tabActivate(tabB);
    release();
    expect(await pending).toEqual({ kind: "handled" });
    return { tabA, tabB };
  }

  it("a record read on A, answered after a switch to B, lands on A", async () => {
    const { tabA, tabB } = await askThenSwitch({ ok: true, output: RECORD });
    expect(texts(tabA)).toContain(RECORD);
    expect(texts(tabB)).not.toContain(RECORD);
  });

  it("a failed read lands on A too", async () => {
    const { tabA, tabB } = await askThenSwitch({ ok: false, output: "site examplehpc is not one of your sites" });
    const failure = "hpc capabilities failed: site examplehpc is not one of your sites";
    expect(texts(tabA)).toContain(failure);
    expect(texts(tabB)).not.toContain(failure);
  });
});

describe("/hpc starts nothing for a check-up, an unknown verb or an unlisted flag", () => {
  for (const args of ["checkup", "checkup examplehpc", "CHECKUP examplehpc --ssh me@examplehpc"]) {
    it(`/hpc ${args} names the terminal command`, async () => {
      expect(await handleHpcCommand(args)).toEqual({ kind: "handled" });
      expect(runs).toEqual([]);
      expect(notices()).toEqual(["A check-up is started by a site admin in a terminal: r4 hpc checkup <site>"]);
      expect(HPC_CHECKUP_NOTICE).toBe(notices()[0]!);
    });
  }

  const refused = [
    "usage",
    "grant --site examplehpc",
    "examplehpc",
    "sites --json",
    "capabilities --raw",
    "capabilities --json",
    "capabilities -j",
    "capabilities examplehpc --raw --json",
    "capabilities --partition",
    "capabilities --partition --raw",
    "capabilities --modules=",
    "capabilities examplehpc otherhpc",
    "capabilities --ssh me@examplehpc",
    "--refresh",
  ];
  for (const args of refused) {
    it(`/hpc ${args} answers the usage line`, async () => {
      expect(await handleHpcCommand(args)).toEqual({ kind: "error", message: HPC_USAGE });
      expect(runs).toEqual([]);
      expect(notices()).toEqual([]);
    });
  }

  it("the usage is one line", () => {
    expect(HPC_USAGE).not.toContain("\n");
    expect(hpcCliArgs(["capabilities", "--raw"])).toBeNull();
  });
});

describe("/hpc offline", () => {
  for (const args of ["", "capabilities examplehpc", "sites"]) {
    it(`/hpc ${args} needs a live backend and runs nothing`.replace("  ", " "), async () => {
      process.env["R4_TUI_BACKEND"] = "offline";
      expect(await handleHpcCommand(args)).toEqual({ kind: "handled" });
      expect(runs).toEqual([]);
      expect(notices()).toEqual(["hpc: requires a live backend"]);
    });
  }

  it("demo mode is offline too", async () => {
    setDemoMode(true);
    await handleHpcCommand("sites");
    expect(runs).toEqual([]);
    expect(notices()).toEqual(["hpc: requires a live backend"]);
  });
});

describe("/hpc is a wave row of the manifest, reached through the dispatcher", () => {
  it("the manifest row has the /effort row's keys and no catalog row", () => {
    const row = manifestRow("hpc");
    expect(row).toEqual({ name: "hpc", owner: "local", aliases: [], intercept: "wave", slashRow: false });
    expect(Object.keys(row!)).toEqual(Object.keys(manifestRow("effort")!));
    expect(localSlashCommands().map((entry) => entry.name)).not.toContain("hpc");
  });

  it("bare /hpc reaches the handler and nothing goes to the companion", async () => {
    expect(await dispatchSlashCommand("/hpc")).toEqual({ kind: "handled" });
    expect(argvs()).toEqual([["hpc", "capabilities"]]);
    expect(bridgeCalls).not.toContain("dispatch_slash_command");
  });

  it("/hpc with words reaches the handler with them", async () => {
    expect(await dispatchSlashCommand("/hpc capabilities examplehpc --partition gpu-a")).toEqual({ kind: "handled" });
    expect(await dispatchSlashCommand("/hpc sites")).toEqual({ kind: "handled" });
    expect(argvs()).toEqual([
      ["hpc", "capabilities", "examplehpc", "--partition", "gpu-a"],
      ["hpc", "sites"],
    ]);
  });

  it("/hpc checkup through the dispatcher runs nothing", async () => {
    expect(await dispatchSlashCommand("/hpc checkup examplehpc")).toEqual({ kind: "handled" });
    expect(runs).toEqual([]);
    expect(notices()).toContain(HPC_CHECKUP_NOTICE);
  });

  it("an unlisted flag through the dispatcher is the usage error", async () => {
    const result = await dispatchSlashCommand("/hpc capabilities --raw");
    expect(result).toMatchObject({ kind: "error", message: HPC_USAGE });
    expect(runs).toEqual([]);
  });
});
