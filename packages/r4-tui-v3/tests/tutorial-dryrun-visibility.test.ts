/**
 * Tutorial dry run 2026-11-23 (report §2a, majors): the console hid which
 * skills were active (a bare count, a detail line printing "true"), why a
 * skill turned on, why the retrieval router skipped a turn, and sized the
 * cost chip's tool suffix from the permitted subset instead of the schemas
 * actually sent on the wire.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setWorkspace, workspace } from "../src/stores";
import {
  contextPackLine,
  discoveredValueText,
  flushToolSelectionRollup,
  onBridgeEvent,
  onControlEvent,
  onToolSelection,
  readWireToolFields,
  skillActivationLine,
  toolSelectionRollupLine,
} from "../src/bridge/companion-runtime-bridge";
import { chipToolSchemaTokens } from "../src/lib/cost-chip";
import type { ToolSelectionRecord } from "../src/types";

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    session_id: "s",
    turn_id: "t1",
    step_index: 0,
    available_tools: 125,
    discovered: { session_registered: 125, skills_active: ["code", "residual-report"] },
    filtered_out: {},
    candidate_tools: 30,
    selected_tools: ["a"],
    selected_skills: ["code", "residual-report"],
    strategy: "policy_filter",
    ranking: null,
    selection_latency_ms: 1,
    schema_tokens_estimate: { before: 18600, after: 4100 },
    ...over,
  };
}

const SUMMARY_KEY = "tool-selection-summary";

function noticeTexts(): string[] {
  return workspace.chatMessages.map((m) => String((m as { content?: string }).content ?? ""));
}

beforeEach(() => {
  setWorkspace("chatMessages", []);
  setWorkspace("noticeDetails", {});
  setWorkspace("events", []);
  setWorkspace("toolSelection", null);
});

afterEach(() => {
  setWorkspace("toolSelection", null);
  setWorkspace("events", []);
  setWorkspace("chatMessages", []);
  setWorkspace("noticeDetails", {});
});

describe("skills roll-up shows the names", () => {
  test("the roll-up lists the active skill names, not a count", () => {
    const line = toolSelectionRollupLine(payload() as unknown as ToolSelectionRecord);
    expect(line).toBe("⚙ 30 of 125 tools available this turn (limited by policy) · skills: code, residual-report");
    expect(line).not.toMatch(/\d skills?$/);
  });

  test("the detail line lists the discovered skill names instead of 'true'", () => {
    onToolSelection(payload());
    flushToolSelectionRollup();
    const details = (workspace.noticeDetails ?? {})[SUMMARY_KEY] ?? [];
    expect(details).toContain("discovered skills_active: code, residual-report");
    expect(details.some((d: string) => d.endsWith(": true"))).toBe(false);
  });

  test("discovered values keep counts and scalars honest", () => {
    expect(discoveredValueText(7)).toBe("7");
    expect(discoveredValueText([])).toBe("none");
    expect(discoveredValueText("hatch")).toBe("hatch");
    expect(discoveredValueText(true)).toBe("true");
  });
});

describe("skill-on notice with its trigger", () => {
  test("each activation the record carries becomes a chat notice", () => {
    onToolSelection(
      payload({ skills_activated: [{ name: "residual-report", trigger: 'keyword "residual"' }, "analysis"] }),
    );
    const texts = noticeTexts();
    expect(texts).toContain('✦ skill on: residual-report (keyword "residual")');
    expect(texts).toContain("✦ skill on: analysis");
  });

  test("no field, no notice (never invented)", () => {
    onToolSelection(payload());
    expect(noticeTexts().some((t) => t.startsWith("✦ skill on"))).toBe(false);
    expect(skillActivationLine({})).toBeNull();
    expect(skillActivationLine({ name: "x", reason: "pinned" })).toBe("✦ skill on: x (pinned)");
  });
});

describe("retrieval router skip reason", () => {
  test("a skip with a reason is shown; a result keeps its line", () => {
    expect(contextPackLine({ kind: "context_pack", action: "skip", reason: "auto: small model" }, "")).toBe(
      "⌕ retrieval skipped: auto: small model",
    );
    expect(contextPackLine({ kind: "context_pack", action: "inject" }, "Retrieved 3 passages (sufficient)")).toBe(
      "⌕ Retrieved 3 passages (sufficient)",
    );
    expect(contextPackLine({ kind: "model_scale" }, "x")).toBeNull();
  });

  test("the bridge event reaches chat", () => {
    onBridgeEvent({
      type: "thinking",
      message: "",
      data: { kind: "context_pack", action: "skip", reason: "too short" },
    });
    expect(noticeTexts()).toContain("⌕ retrieval skipped: too short");
  });
});

describe("cost chip uses the wire tool-schema estimate", () => {
  test("wire fields are read and preferred by the chip", () => {
    onToolSelection(payload({ wire_tool_tokens: 18900, wire_tool_count: 125 }));
    expect(workspace.toolSelection?.wire_tool_tokens).toBe(18900);
    expect(chipToolSchemaTokens(workspace.toolSelection)).toBe(18900);
    flushToolSelectionRollup();
    const details = (workspace.noticeDetails ?? {})[SUMMARY_KEY] ?? [];
    expect(details).toContain("wire ~18900 tok · 125 schemas in the request");
  });

  test("schema_tokens_estimate.wire is read too", () => {
    expect(readWireToolFields(payload({ schema_tokens_estimate: { after: 4100, wire: 18600 } }))).toEqual({
      wire_tool_tokens: 18600,
    });
  });

  test("the companion's final top-level shape (tool_selection.py _add_wire_fields) is read", () => {
    // wire_tools / callable_tools / wire_schema_tokens at the top level; the
    // estimate keeps only before/after (the canonical envelope drops extras).
    const p = payload({ wire_tools: 125, callable_tools: 30, wire_schema_tokens: 18906, schema_tokens_estimate: { after: 4100 } });
    expect(readWireToolFields(p)).toEqual({ wire_tool_tokens: 18906, wire_tool_count: 125, callable_tools: 30 });
  });

  test("the companion's wire_tools / wire_count / callable_tools shape is read", () => {
    const p = payload({
      wire_tools: 125,
      callable_tools: 30,
      schema_tokens_estimate: { after: 4100, wire: 18906, wire_count: 125 },
    });
    expect(readWireToolFields(p)).toEqual({ wire_tool_tokens: 18906, wire_tool_count: 125, callable_tools: 30 });
    onToolSelection(p);
    flushToolSelectionRollup();
    const details = (workspace.noticeDetails ?? {})[SUMMARY_KEY] ?? [];
    expect(details).toContain("wire ~18906 tok · 125 schemas in the request · 30 callable");
    expect(chipToolSchemaTokens(workspace.toolSelection)).toBe(18906);
  });

  test("without a wire measure the chip falls back to the after-estimate", () => {
    onToolSelection(payload());
    expect(chipToolSchemaTokens(workspace.toolSelection)).toBe(4100);
    expect(readWireToolFields(payload({ wire_tool_tokens: "lots" }))).toEqual({});
    expect(chipToolSchemaTokens(null)).toBeUndefined();
  });
});

describe("canonical envelope from the companion (re-verification 2026-11-23)", () => {
  // The shape control_schema.ToolSelection now serializes on a 32k window:
  // strategy `family`, top-level wire counts, and the turn's activations.
  const envelope = {
    type: "tool_selection",
    payload: payload({
      strategy: "family",
      candidate_tools: 27,
      available_tools: 125,
      wire_tools: 34,
      callable_tools: 27,
      wire_schema_tokens: 5303,
      skills_activated: [{ name: "residual-report", trigger: 'keyword "residual"' }],
    }),
  };

  test("the control envelope feeds the roll-up, the wire counts and the skill notice", () => {
    onControlEvent(envelope);
    expect(workspace.toolSelection?.strategy).toBe("family");
    expect(workspace.toolSelection?.wire_tool_count).toBe(34);
    expect(workspace.toolSelection?.wire_tool_tokens).toBe(5303);
    expect(workspace.toolSelection?.callable_tools).toBe(27);
    expect(noticeTexts()).toContain('✦ skill on: residual-report (keyword "residual")');
    const record = workspace.toolSelection as ToolSelectionRecord;
    expect(toolSelectionRollupLine(record)).toContain("27 of 125 tools available this turn");
  });

  test("absent wire counts arrive as null and stay absent", () => {
    const p = payload({ wire_tools: null, callable_tools: null, wire_schema_tokens: null });
    expect(readWireToolFields(p)).toEqual({});
  });
});

