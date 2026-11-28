/**
 * UX-Q1 (ui-overhaul-plan-2026-11-24 §2.5 "Labels never end in a doubled
 * ellipsis", §7 wave 1a): the status bar appends its own "…" to the running
 * label, and most labels already end in one ("Running find …", "running…",
 * "executing the plan…"), so the bar showed "……".
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { setWorkspace } from "../src/stores";
import { phaseStatusText, workStatusLine } from "../src/components/agent-activity";

function running(label: string, elapsedMs = 0): string {
  setWorkspace("chatTurnStatus", label);
  setWorkspace("thinking", {
    text: "",
    open: elapsedMs > 0,
    expanded: false,
    startedAtMs: elapsedMs > 0 ? 1 : null,
    elapsedMs,
  });
  return phaseStatusText("running");
}

beforeEach(() => {
  setWorkspace("toolApproval", null);
  setWorkspace("chatTurnStatus", null);
});

describe("running label ellipsis", () => {
  it.each([
    ["Running find …", "Running find…"],
    ["running…", "running…"],
    ["executing the plan…", "executing the plan…"],
    ["Running ls ...", "Running ls…"],
    ["Running ls … ", "Running ls…"],
    ["selecting tools", "selecting tools…"],
  ])("%p reads %p", (label, expected) => {
    expect(running(label)).toBe(expected);
  });

  it("never shows two ellipses in a row, with the timer", () => {
    const text = running("Running find …", 12_000);
    expect(text).toBe("Running find… ⏱ 12s");
    expect(text).not.toMatch(/…\s*…/);
  });

  // Review fix 2026-11-24: only the label's own trailing ellipsis goes; a
  // command argument made of dots ("..", ".", "tests/...") is the command.
  it.each([
    ["Running ls ..…", "Running ls ..…"],
    ["Running rm -rf .…", "Running rm -rf .…"],
    ["Running cd ../..…", "Running cd ../..…"],
    ["Running pytest tests/...…", "Running pytest tests/...…"],
    ["Listing ..…", "Listing ..…"],
    ["Listing .. …", "Listing ..…"],
  ])("%p keeps its dot argument: %p", (label, expected) => {
    expect(running(label)).toBe(expected);
  });

  it("keeps an ellipsis inside the label", () => {
    expect(running("remote running… shell_exec")).toBe("remote running… shell_exec…");
  });

  it("the composed work line carries one ellipsis", () => {
    setWorkspace("chatTurnStatus", "Running shell_exec …");
    const line = workStatusLine("running", { tools: 3, agentsActive: 1, agentsTotal: 2 });
    expect(line).toBe("Running shell_exec… · tools 3 · agents 1/2");
  });
});
