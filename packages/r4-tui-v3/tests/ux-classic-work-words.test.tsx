/**
 * Classic console, the Work pane's workflows and the words of the screens
 * (UX review 2026-12-30, decisions D4 and D9; findings
 * tui-classic-persona-10, the Work-pane part of tui-classic-rubric-22 and
 * tui-classic-rubric-25).
 *
 * What the review saw:
 *  - "/workflow" + Enter ran "/workflows — Open detail pane → work" and
 *    opened a pane headed "work — agentic control (project: —)" with no
 *    "workflows" heading at all while none was registered; the palette
 *    called the same pane "Workflows (UMRS)";
 *  - a registered workflow's row began with the cursor's own mark:
 *    "▸ trigger: fit-residuals", and "▸ ▸ trigger: …" when selected;
 *  - "[c] Cluster (cluster:<name>) (runtime loop-jobs-only (WP-05 r2); …",
 *    "(unavailable — session journal did not answer)", "· ttft 155ms",
 *    "⚙ 31 of 125 tools offered (family)", "streaming…" beside "thinking…",
 *    "Local compositional demo — not RC1".
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { WORK_KEY_HINTS, WorkRoute } from "../src/routes/work";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { actions, activeTab, resetWorkspace, setWorkspace, workspace } from "../src/stores";
import { agentActions } from "../src/stores/agent-runtime";
import { setUmrsWorkflowStore } from "../src/stores/umrs-workflow";
import { setTeamsState } from "../src/stores/teams";
import { setLoopsState } from "../src/stores/loops";
import {
  WORK_CURSOR,
  WORKFLOW_ROW_GLYPH,
  workEntries,
  workHeaderText,
  workflowsEmptyText,
} from "../src/lib/work-sections";
import { getCommands } from "../src/commands";
import { cachedSlashCatalog } from "../src/commands/slash";
import { SESSION_VENUE_ORDER, venueFilterWord, venuePickerOptions, venueWord } from "../src/lib/session-filters";
import {
  VENUE_CONSEQUENCE_INDENT,
  venuePickerCols,
  venuePickerFooter,
  venuePickerLayout,
  venueRefusalLine,
} from "../src/lib/venue-picker-lines";
import { VenuePickerOverlay } from "../src/components/venue-picker-overlay";
import { formatTtftSuffix } from "../src/lib/cost-chip";
import { toolSelectionRollupLine } from "../src/bridge/companion-runtime-bridge";
import { streamingReplyHasText, turnWord } from "../src/lib/turn-word";
import { LOOP_DEMO_NOTE, LOOP_EMPTY, LOOP_POLL_EMPTY, WORKFLOW_EMPTY } from "../src/lib/empty-hints";
import { sessionFooterHints, sessionSummaryParts } from "../src/routes/sessions";

beforeEach(() => {
  resetWorkspace();
  agentActions.resetAgentRuntime();
  setUmrsWorkflowStore({ catalog: [], activeExecutions: {}, loading: false, catalogError: null });
  setTeamsState({ sessions: [], status: {}, live: {}, loading: false, error: null });
  setLoopsState({ rows: [], error: null });
  setWorkspace("jobs", []);
  setWorkspace("endpoints", []);
  actions.openPane("work");
  setWorkspace("paneFocus", true);
  listAnswer = async () => ({ workflows: [] });
  // The pane reads the registered workflows when it mounts.
  setCompanionBridgeForTests({
    ensureStarted: async () => {},
    shutdown: async () => {},
    request: async (method: string) => (method === "workflow.list" ? listAnswer() : {}),
  } as never);
});

/** What the fixture bridge answers to workflow.list. */
let listAnswer: () => Promise<unknown> = async () => ({ workflows: [] });

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 120));
  setUmrsWorkflowStore({ catalog: [], loading: false, catalogError: null });
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

async function workFrame(width = 100): Promise<{ text: string; destroy: () => void }> {
  const setup = await testRender(() => <WorkRoute />, { width, height: 30 });
  await setup.renderOnce();
  await new Promise((r) => setTimeout(r, 60));
  await setup.renderOnce();
  return { text: setup.captureCharFrame(), destroy: () => setup.renderer.destroy() };
}

describe("Work pane: the workflows section is always there (persona-10)", () => {
  it("says 'none yet' under 'workflows (0)' when nothing is registered", async () => {
    setWorkspace("jobs", [{ id: "fx-job-1", type: "fx-train-job", status: "running" }]);
    const shot = await workFrame();
    expect(shot.text).toContain("jobs (1)");
    expect(shot.text).toContain("workflows (0)");
    expect(shot.text).toContain("none yet · /workflow list shows what is registered");
    expect(shot.text).not.toContain("agentic control");
    expect(shot.text).toContain("Jobs, endpoints and workflows");
    shot.destroy();
  });

  it("keeps the section when the pane has no work at all", async () => {
    const shot = await workFrame();
    expect(shot.text).toContain("No active work.");
    expect(shot.text).toContain("workflows (0)");
    expect(shot.text).toContain("none yet");
    shot.destroy();
  });

  it("sample data: the list was never read, and no line advises '/workflow' (D4, D6)", async () => {
    const line = workflowsEmptyText({ offline: true, loading: false, error: null });
    expect(line).toBe("not shown with sample data: no server is connected to read them from");
    expect(line).not.toContain("none yet");
    expect(line).not.toContain("/workflow");
    const before = process.env["R4_TUI_BACKEND"];
    process.env["R4_TUI_BACKEND"] = "offline";
    try {
      const shot = await workFrame();
      const text = shot.text.replace(/\s+/g, " ");
      expect(text).toContain("workflows (0)");
      expect(text).toContain("not shown with sample data");
      expect(text).not.toContain("none yet");
      expect(text).not.toContain("/workflow list");
      shot.destroy();
    } finally {
      if (before === undefined) delete process.env["R4_TUI_BACKEND"];
      else process.env["R4_TUI_BACKEND"] = before;
    }
  });

  it("loading, failed and empty are three different lines (D4)", async () => {
    expect(workflowsEmptyText({ loading: true, error: null })).toBe("loading the registered workflows…");
    expect(workflowsEmptyText({ loading: false, error: "bridge timeout" })).toBe(
      "could not read the registered workflows: bridge timeout. /workflow list tries again",
    );
    expect(workflowsEmptyText({ loading: false, error: null })).toContain("none yet");
    listAnswer = async () => {
      throw new Error("bridge timeout");
    };
    const shot = await workFrame();
    expect(shot.text.replace(/\s+/g, " ")).toContain("could not read the registered workflows: bridge timeout");
    expect(shot.text).not.toContain("none yet");
    shot.destroy();
  });

  it("a note wraps whole to a narrow pane and is never a selectable row", () => {
    const { list, count } = workEntries(
      [
        { title: "jobs", rows: ["a", "b"] },
        { title: "teams", rows: [] },
        { title: "workflows", rows: [], emptyText: workflowsEmptyText({ loading: false, error: null }) },
      ],
      30,
    );
    expect(count).toBe(2);
    expect(list.filter((e) => e.kind === "header").map((e) => e.text)).toEqual(["jobs (2)", "workflows (0)"]);
    const notes = list.filter((e) => e.kind === "note").map((e) => e.text);
    expect(notes.join(" ")).toBe(workflowsEmptyText({ loading: false, error: null }));
    for (const note of notes) expect(note.length).toBeLessThanOrEqual(28);
  });

  it("the header says whose work it lists, in words", () => {
    expect(workHeaderText(false, "proj-a")).toBe("Jobs, endpoints and workflows of project proj-a");
    expect(workHeaderText(true, "proj-a")).toBe("Jobs, endpoints and workflows of all projects");
    expect(workHeaderText(false, null)).toBe("Jobs, endpoints and workflows (no project chosen: all are shown)");
  });
});

describe("Work pane: the cursor's mark is the cursor's alone (rubric-22)", () => {
  it("a registered workflow's row does not start with the cursor mark", async () => {
    expect(WORKFLOW_ROW_GLYPH).not.toBe(WORK_CURSOR);
    setWorkspace("endpoints", [
      {
        id: "fx-ep-1",
        model: "fx-endpoint-model",
        servedModelName: "fx-endpoint-model",
        sourceName: "src-a",
        status: "ready",
        url: "http://x",
        tier: "project",
        backend: "vllm",
        host: "h",
        port: 1,
        createdAt: "2026-12-30T00:00:00Z",
      } as never,
    ]);
    listAnswer = async () => ({
      workflows: [{ workflow_name: "fit-residuals", default_version: "1.2.0" }, { workflow_name: "video-track" }],
    });
    const shot = await workFrame();
    const rows = shot.text.split("\n").map((l) => l.trim());
    const cursorRows = rows.filter((l) => l.startsWith(WORK_CURSOR));
    // One cursor on the screen: the selected (first) row.
    expect(cursorRows.length).toBe(1);
    expect(cursorRows[0]).toContain("fx-endpoint-model");
    expect(shot.text).toContain("workflows (2)");
    expect(rows.some((l) => l.startsWith(`${WORKFLOW_ROW_GLYPH} fit-residuals`))).toBe(true);
    expect(rows.some((l) => l.startsWith(`${WORKFLOW_ROW_GLYPH} video-track`))).toBe(true);
    expect(shot.text).not.toContain("trigger:");
    expect(WORK_KEY_HINTS).toContain("workflows: t run");
    shot.destroy();
  });
});

describe("one name for the place workflows live (persona-10)", () => {
  it("the palette and the command list call the pane Work", () => {
    const titles = getCommands().map((c) => c.title);
    expect(titles).toContain("Open pane: Work (jobs, endpoints, workflows)");
    expect(titles).toContain("Open pane: Workflow builder (local demo)");
    expect(titles.join("\n")).not.toContain("(UMRS)");
    const help = new Map(cachedSlashCatalog().map((e) => [e.name, e.help]));
    expect(help.get("workflows")).toBe("Open the Work pane (jobs, endpoints, workflows)");
    expect(help.get("work")).toBe("Open the Work pane (jobs, endpoints, workflows)");
    expect([...help.values()].join("\n")).not.toContain("Open detail pane →");
  });
});

describe("a researcher's words (rubric-25)", () => {
  const CODES = /WP-\d|RC1|loop-jobs-only|ttft|\(family\)|agentic control|session journal|compositional/;

  it("the new-session chooser has no plan codes", () => {
    const options = venuePickerOptions(false, "");
    const text = options.map((o) => `${o.label} ${o.consequence} ${o.disabledReason}`).join("\n");
    expect(text).not.toMatch(CODES);
    const cluster = options.find((o) => o.key === "c")!;
    expect(cluster.label).toBe("Cluster");
    expect(cluster.disabledReason).toBe("not available yet for chat sessions");
    expect(options.find((o) => o.key === "f")!.disabledReason).toBe(
      "unavailable — the session service did not answer",
    );
  });

  it("the chooser's reasons and consequences wrap whole; no line is cut (120, 100 and 80 columns)", () => {
    const options = venuePickerOptions(false, "");
    expect(options.map((o) => o.label)).toEqual(["Local", "Server", "Cluster"]);
    for (const [cols, rows] of [[120, 40], [100, 30], [80, 24]] as const) {
      const inside = venuePickerCols(cols);
      const layout = venuePickerLayout(options, cols, rows);
      const all = [
        ...layout.options.flatMap((o) => o.head.map((line) => `  ${line}`)),
        ...layout.options.flatMap((o) => o.consequence.map((line) => " ".repeat(VENUE_CONSEQUENCE_INDENT) + line)),
        ...layout.footer,
      ];
      for (const line of all) expect(line.length).toBeLessThanOrEqual(inside);
      const server = layout.options[1]!;
      expect(server.head.join(" ").replace(/\s+/g, " ")).toBe(
        "[f] Server (unavailable — the session service did not answer)",
      );
      expect(layout.options[2]!.consequence.join(" ")).toBe(options[2]!.consequence);
      expect(layout.footer.join(" ")).toBe(venuePickerFooter(options));
      expect(layout.rows).toBeLessThanOrEqual(rows);
    }
    // A short terminal drops the consequence lines, never an option.
    expect(venuePickerLayout(options, 120, 40).full).toBe(true);
    expect(venuePickerLayout(options, 80, 12).full).toBe(false);
  });

  it("the chooser's footer says a letter chooses only while its option can be chosen", () => {
    // Server unavailable: the footer read "Enter or l/f choose", and f chose nothing.
    expect(venuePickerFooter(venuePickerOptions(false, ""))).toBe(
      "↑↓ select · Enter/l: choose · f/c: why not · Esc cancel",
    );
    expect(venuePickerFooter(venuePickerOptions(true, ""))).toBe(
      "↑↓ select · Enter/l/f: choose · c: why not · Esc cancel",
    );
    const options = venuePickerOptions(false, "");
    const refusal = venueRefusalLine(options[1]!);
    expect(refusal).toBe("Server cannot be chosen: unavailable — the session service did not answer");
    for (const [cols, rows] of [[120, 40], [80, 24]] as const) {
      const layout = venuePickerLayout(options, cols, rows, refusal);
      expect(layout.footer.join(" ")).toBe(`${refusal} ${venuePickerFooter(options)}`);
      for (const line of layout.footer) expect(line.length).toBeLessThanOrEqual(venuePickerCols(cols));
      expect(layout.rows).toBeLessThanOrEqual(rows);
    }
  });

  for (const [width, height] of [[120, 40], [80, 24]] as const) {
    it(`the chooser on screen at ${width}x${height} shows every word, and answers f and c in the box`, async () => {
      actions.openVenuePicker();
      const setup = await testRender(() => <VenuePickerOverlay />, { width, height });
      const shown = async () => {
        await setup.renderOnce();
        await new Promise((r) => setTimeout(r, 200));
        await setup.renderOnce();
        return setup.captureCharFrame().replace(/[│┃\s]+/g, " ");
      };
      const text = await shown();
      expect(text).not.toContain("…");
      expect(text).not.toContain("(frontend)");
      expect(text).toContain("Enter/l: choose · f/c: why not · Esc cancel");
      expect(text).not.toContain("l/f");
      expect(text).toMatch(/\[f\] Server \(unavailable — .+\)/);
      if (height >= 40) expect(text).toContain("today only research loops run there");
      const notices = activeTab().chatMessages.length;
      setup.mockInput.pressKey("f");
      const told = await shown();
      expect(told).toMatch(/Server cannot be chosen: unavailable — .+ ↑↓ select/);
      setup.mockInput.pressKey("c");
      expect(await shown()).toContain("Cluster cannot be chosen: not available yet for chat sessions");
      // Still open, nothing chosen, nothing posted under the box.
      expect(workspace.venuePickerOpen).toBe(true);
      expect(workspace.webAccessPrompt ?? null).toBeNull();
      expect(activeTab().chatMessages.length).toBe(notices);
      setup.renderer.destroy();
      actions.closeVenuePicker();
    });
  }

  it("a session's venue has one word: 'server' in the chooser, the legend, the row and the chip", () => {
    expect(venueWord("frontend")).toBe("server");
    const record = { id: "fxsess01", model: "fixture-model", venue: "frontend", state: "", sync: "" };
    expect(sessionSummaryParts(record as never)).toContain("venue: server");
    expect(sessionSummaryParts(record as never).join(" ")).not.toContain("frontend");
    expect(SESSION_VENUE_ORDER.map(venueFilterWord)).toEqual(["all", "local", "server"]);
    // The stored filter value is the wire's.
    expect(SESSION_VENUE_ORDER).toContain("frontend");
  });

  it("the turn's chips are words", () => {
    expect(formatTtftSuffix(155)).toBe(" · first words after 0.2 s");
    expect(formatTtftSuffix(2600)).toBe(" · first words after 2.6 s");
    expect(formatTtftSuffix(null)).toBe("");
    const line = toolSelectionRollupLine({
      strategy: "family",
      candidate_tools: 31,
      available_tools: 125,
      selected_skills: ["code", "residual-report"],
    } as never);
    expect(line).toBe("⚙ 31 of 125 tools available this turn · skills: code, residual-report");
    expect(line).not.toMatch(CODES);
  });

  it("a running turn has one word on every surface", () => {
    expect(turnWord(false)).toBe("thinking…");
    expect(turnWord(true)).toBe("writing…");
    expect(streamingReplyHasText([{ role: "assistant", streaming: true, content: "" }])).toBe(false);
    expect(streamingReplyHasText([{ role: "assistant", streaming: true, content: "Hel" }])).toBe(true);
    expect(streamingReplyHasText([{ role: "assistant", content: "done" }])).toBe(false);
    expect(streamingReplyHasText([])).toBe(false);
  });

  it("the builder and the empty panels carry no plan codes", () => {
    for (const text of [LOOP_DEMO_NOTE, LOOP_EMPTY, LOOP_POLL_EMPTY, WORKFLOW_EMPTY]) expect(text).not.toMatch(CODES);
    expect(LOOP_EMPTY).toContain("/workflow list");
  });

  it("the Sessions footer says what the L and F of a row stand for", () => {
    const hints = sessionFooterHints({
      id: "fxsess01",
      name: "s",
      model: "m",
      created_at: "",
      updated_at: "",
      pinned: false,
      archived_at: "",
      venue: "local",
      state: "",
      sync: "",
    } as never);
    expect(hints).toContain("L = this machine");
    expect(hints).toContain("F = server");
  });
});
