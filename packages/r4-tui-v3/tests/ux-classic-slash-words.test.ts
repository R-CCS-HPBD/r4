/**
 * What the classic console says when a slash command cannot run as typed
 * (UX review 2026-12-30; tui-classic-rubric-04, -18, -20; decisions D2, D3,
 * D6).
 *
 * Seen on the base:
 *  - "/project" + Enter and "/job" + Enter put the word back in the composer
 *    and printed nothing, twice in a row; "/project  list" then went out
 *    with two blanks;
 *  - "/endpoint stop fx-ep-1" answered "Command not handled: …" and an
 *    unknown name "Unknown slash command: /x": two wordings, no next step,
 *    and the typed line was gone;
 *  - a backend without a method printed "unknown method: project_list",
 *    "▸ unknown method: get_job", "archive failed — unknown method:
 *    session.archive".
 */

import { describe, it, test, expect, beforeEach, afterEach } from "bun:test";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { dispatchSlashCommand, resetSlashCatalogCache, PROJECT_SUBCOMMANDS } from "../src/commands/slash";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { setDemoMode } from "../src/lib/console-mode";
import { argPromptDraft, argPromptKey, argPromptNotice } from "../src/lib/slash-arg-prompt";
import { editDistance, nearestCommands, notUnderstoodMessage, unknownCommandMessage, withHelpPointer } from "../src/lib/slash-suggest";
import { plainError, plainErrorCard, plainErrorLine, plainErrorRows, plainErrorText } from "../src/lib/error-words";
import { archiveSession } from "../src/bridge/session-bridge";

const ENTRIES = [
  { name: "project", help: "Projects", subcommands: ["list", "current", "create", "switch"], argsHint: "<list|current|create|switch>" },
  { name: "job", help: "Job attempt timeline", argsHint: "<job-id>|list|describe|cancel|retry <id>" },
  { name: "login", help: "Authenticate with JWT / onboarding token: /login <token>", aliases: ["auth"] },
  { name: "help", help: "Help" },
  { name: "health", help: "Health" },
  { name: "workflow", help: "Workflows" },
  { name: "workflows", help: "Work pane" },
  { name: "secret", help: "hidden", hidden: true },
];

function systemTexts(): string[] {
  return workspace.chatMessages.filter((m) => m.role === "system").map((m) => m.content);
}

function fakeBridge(request: (method: string, params?: unknown) => Promise<unknown>): void {
  setCompanionBridgeForTests({ ensureStarted: async () => {}, on: () => {}, off: () => {}, request } as never);
}

let previousBackend: string | undefined;

beforeEach(() => {
  previousBackend = process.env.R4_TUI_BACKEND;
  delete process.env.R4_TUI_BACKEND;
  setDemoMode(false);
  resetSlashCatalogCache();
  resetWorkspace();
  actions.closeAllOverlays();
});

afterEach(() => {
  setCompanionBridgeForTests(null);
  resetSlashCatalogCache();
  if (previousBackend === undefined) delete process.env.R4_TUI_BACKEND;
  else process.env.R4_TUI_BACKEND = previousBackend;
});

describe("a command that needs more input says what is missing (rubric-20)", () => {
  test("a parent command lists its sub-commands", () => {
    expect(argPromptNotice("/project ", ENTRIES)).toBe(
      "/project needs a sub-command: list · current · create · switch. It is in the composer: add the rest, then Enter.",
    );
  });

  test("a command with a usage line shows it; an alias names the real command", () => {
    expect(argPromptNotice("/job ", ENTRIES)).toContain("/job needs more: /job <job-id>|list|describe|cancel|retry <id>.");
    expect(argPromptNotice("/auth ", ENTRIES)).toContain("/login needs more input. Authenticate with JWT / onboarding token: /login <token>.");
  });

  test("a sub-command shows its own usage", () => {
    const notice = argPromptNotice("/project create ", ENTRIES, { project: PROJECT_SUBCOMMANDS });
    expect(notice).toContain("/project create needs more input. Create and select a project: /project create <id>");
    expect(argPromptNotice("/workflow show ", ENTRIES)).toContain("/workflow show needs more input.");
  });

  test("placeholders a handler seeded are not read as words", () => {
    expect(argPromptKey("/session fork <id> [new name]")).toBe("slash-args:session fork");
    expect(argPromptDraft("/project   ")).toBe("/project ");
  });

  it("'/project' + Enter prints the choices once, however often it is pressed", async () => {
    fakeBridge(async () => ({}));
    for (let i = 0; i < 2; i++) await actions.dispatchSlashFromChat("/project");
    const notices = systemTexts().filter((text) => text.includes("/project needs a sub-command"));
    expect(notices.length).toBe(1);
    expect(notices[0]).toContain("list · current · create");
    expect(workspace.pendingChatDraft).toBe("/project ");
    // The echo of a command that did not run is not left in the transcript.
    expect(workspace.chatMessages.some((m) => m.role === "user")).toBe(false);
  });

  it("typed on the title screen, the same answer: next step, line handed back", async () => {
    process.env.R4_TUI_BACKEND = "offline";
    await actions.submitChatText("/nosuchcommand");
    expect(workspace.pendingChatDraft).toBe("/nosuchcommand ");
    const notice = systemTexts().find((text) => text.includes("Unknown slash command: /nosuchcommand"));
    expect(notice).toContain("/help lists the commands.");
    expect(notice).toContain("back in the composer");
    expect(workspace.chatMessages.some((m) => m.role === "user")).toBe(false);
  });

  it("the palette's '/job' row prints the usage too", async () => {
    await actions.promptSlashArgs("/job ");
    expect(systemTexts().join("\n")).toContain("/job needs more: /job <job-id>|list|describe|cancel|retry <id>.");
    expect(workspace.pendingChatDraft).toBe("/job ");
  });

  it("'/project  list' goes out with one blank", async () => {
    const lines: string[] = [];
    fakeBridge(async (method) => {
      lines.push(method);
      return { projects: [] };
    });
    await actions.dispatchSlashFromChat("/project  list");
    expect(workspace.chatMessages.find((m) => m.role === "user")?.content).toBe("/project list");
    expect(lines).toContain("project_list");
  });

  it("a command typed again after its seeded draft goes out once", async () => {
    // "/job " was seeded; the user typed "/job logs" after it.
    const sent: string[] = [];
    fakeBridge(async (method) => {
      sent.push(method);
      return { projects: [] };
    });
    await actions.dispatchSlashFromChat("/project /project list");
    expect(workspace.chatMessages.find((m) => m.role === "user")?.content).toBe("/project list");
    expect(sent).toContain("project_list");
    // Only the same command repeated is folded; other words are the user's.
    resetWorkspace();
    process.env.R4_TUI_BACKEND = "offline";
    await actions.dispatchSlashFromChat("/nosuchcommand /nosuchcommandx", { typed: true });
    expect(workspace.pendingChatDraft).toBe("/nosuchcommand /nosuchcommandx");
  });
});

describe("a name that is no command (rubric-04, rubric-18)", () => {
  test("near names: a swap, a missing letter, a longer name", () => {
    expect(editDistance("hlep", "help")).toBe(1);
    expect(nearestCommands("hlep", ENTRIES)).toEqual(["help"]);
    expect(nearestCommands("/workflwo", ENTRIES)).toEqual(["workflow", "workflows"]);
    expect(nearestCommands("auht", ENTRIES)).toEqual(["login"]);
    expect(nearestCommands("secre", ENTRIES)).toEqual([]);
    expect(nearestCommands("qqzz", ENTRIES)).toEqual([]);
  });

  test("a short alias does not make every word that begins with it a near miss", () => {
    const rows = [{ name: "help", aliases: ["h", "?"] }, { name: "knowledge", aliases: ["kb"] }, { name: "mode" }];
    expect(nearestCommands("hasownproperty", rows)).toEqual([]);
    expect(nearestCommands("kbase", rows)).toEqual([]);
    expect(nearestCommands("constructor", rows)).toEqual([]);
    // A name of three letters or more that begins the typed text still is.
    expect(nearestCommands("modes", rows)).toEqual(["mode"]);
    expect(nearestCommands("helpme", rows)).toEqual(["help"]);
  });

  test("a sub-command word or a common word offers the commands that do it", () => {
    const rows = [
      { name: "fork" },
      { name: "sessions", subcommands: ["new", "resume"] },
      { name: "tab", subcommands: ["list", "new"] },
      { name: "login" },
      { name: "connect" },
      { name: "term", subcommands: ["new"], hidden: true },
    ];
    expect(nearestCommands("/new", rows)).toEqual(["sessions new", "tab new"]);
    expect(nearestCommands("auth", rows)).toEqual(["login", "connect"]);
    expect(nearestCommands("auth", [{ name: "fork" }])).toEqual([]);
    expect(unknownCommandMessage("/new", nearestCommands("new", rows))).toBe(
      "Unknown slash command: /new. Did you mean /sessions new, /tab new?",
    );
  });

  test("one wording, with the near names or the place to look", () => {
    expect(unknownCommandMessage("/workflwo", ["workflow", "workflows"])).toBe(
      "Unknown slash command: /workflwo. Did you mean /workflow, /workflows?",
    );
    expect(withHelpPointer(unknownCommandMessage("qqzz", []))).toBe("Unknown slash command: /qqzz. /help lists the commands.");
  });

  it("the dispatcher offers the near names and marks the line to keep", async () => {
    process.env.R4_TUI_BACKEND = "offline";
    const result = await dispatchSlashCommand("/hlep me");
    expect(result).toMatchObject({ kind: "error", keepLine: true });
    expect(result.kind === "error" && result.message).toContain("Unknown slash command: /hlep. Did you mean /help");
  });

  it("typed by the user, the line comes back and the notice has a next step", async () => {
    process.env.R4_TUI_BACKEND = "offline";
    await actions.dispatchSlashFromChat("/nosuchcommand arg", { typed: true });
    expect(workspace.pendingChatDraft).toBe("/nosuchcommand arg");
    const notice = systemTexts().find((text) => text.includes("Unknown slash command: /nosuchcommand"));
    expect(notice).toContain("/help lists the commands.");
    expect(notice).toContain("back in the composer");
    expect(workspace.chatMessages.some((m) => m.role === "user")).toBe(false);
  });

  test("a command that did nothing with its words says which, and what it takes", () => {
    expect(notUnderstoodMessage("/endpoint stop fx-ep-1", ["list", "up", "down", "status"])).toBe(
      '/endpoint does not know "stop fx-ep-1". /endpoint takes: list · up · down · status.',
    );
    expect(notUnderstoodMessage("/frob x")).toBe('/frob does not know "x". /help lists what /frob takes.');
  });

  it("'/endpoint stop fx-ep-1' no longer answers 'Command not handled'", async () => {
    fakeBridge(async (method) => {
      if (method === "list_slash_commands") {
        return { commands: [{ name: "endpoint", help: "Endpoints", category: "endpoint", takesArgs: true, subcommands: ["list", "up", "down"] }] };
      }
      return { handled: false, output: [] };
    });
    const result = await dispatchSlashCommand("/endpoint stop fx-ep-1");
    expect(result.kind).toBe("error");
    const message = result.kind === "error" ? result.message : "";
    expect(message).not.toContain("Command not handled");
    expect(message).toContain('/endpoint does not know "stop fx-ep-1"');
    expect(message).toContain("/endpoint takes:");
  });
});

describe("a failed backend call in plain words (rubric-18)", () => {
  const missing = new Error("unknown method: get_job");

  test("what failed, the next step, the raw text second", () => {
    expect(plainError(missing, "This job's timeline")).toEqual({
      sentence: "This job's timeline is not available on this R4 backend.",
      next: "It may be older than this console: update R4 and start the console again.",
      detail: "unknown method: get_job",
    });
    expect(plainErrorRows(missing, "This job's timeline")).toEqual([
      "This job's timeline is not available on this R4 backend.",
      "It may be older than this console: update R4 and start the console again.",
      "details: unknown method: get_job",
    ]);
    expect(plainErrorLine(missing, "This list")).toBe(
      "This list is not available on this R4 backend. It may be older than this console: update R4 and start the console again. (unknown method: get_job)",
    );
    expect(plainErrorText(new Error("401 Unauthorized"), "/models")).toBe(
      "/models was refused: your sign-in was not accepted. Sign in again with /connect.\n  details: 401 Unauthorized",
    );
    expect(plainErrorText(new Error("request timed out after 60s"), "/code")).toContain("took too long");
    expect(plainErrorText(new Error("boom"), "/code")).toBe("/code failed.\n  details: boom");
  });

  test("a recovery line the server sent is kept as the next step", () => {
    expect(plainErrorText(new Error("401 Unauthorized"), "/code", "run /login <JWT>")).toBe(
      "/code was refused: your sign-in was not accepted.\n  → run /login <JWT>\n  details: 401 Unauthorized",
    );
  });

  it("'/project list' on a backend without it does not print the bare method error", async () => {
    fakeBridge(async (method) => {
      if (method === "project_list") throw new Error("unknown method: project_list");
      return {};
    });
    const result = await dispatchSlashCommand("/project list");
    expect(result.kind).toBe("error");
    const message = result.kind === "error" ? result.message : "";
    expect(message.startsWith("/project list is not available on this R4 backend.")).toBe(true);
    expect(message).toContain("update R4 and start the console again.");
    expect(message).toContain("details: unknown method: project_list");
  });

  it("a failed archive is a card with the sentence, the next step and the detail", async () => {
    fakeBridge(async () => {
      throw new Error("unknown method: session.archive");
    });
    expect(await archiveSession("0123456789abcdef")).toBe(false);
    const card = workspace.chatMessages.at(-1)?.errorCard;
    expect(card?.what).toBe("Archiving the session is not available on this R4 backend.");
    expect(card?.alt).toBe("It may be older than this console: update R4 and start the console again.");
    expect(card?.detail).toBe("unknown method: session.archive");
    expect(plainErrorCard(new Error("disk full"), "Archiving the session")).toEqual({
      what: "Archiving the session failed.",
      action: "dropped",
      detail: "disk full",
    });
  });
});
