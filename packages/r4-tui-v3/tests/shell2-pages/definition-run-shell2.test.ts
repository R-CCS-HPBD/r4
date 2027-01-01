/**
 * UX review 2026-12-30 (rubric-16, persona-08): one name for starting a
 * workflow. The definition page showed the classic card's `/workflow
 * trigger name@v` and its flags, while the command that opens the run form
 * here is `/run name@v`.
 */
import { describe, expect, test } from "bun:test";

import { RUN_HINT, definitionLines, howToRunRows } from "../../src/shell2/pages/definition";
import { PANE_ROUTES, resolveRoute, routeWords } from "../../src/shell2/commands/routes";
import { NO_EXECUTIONS_MESSAGE } from "../../src/shell2/viewers/run-pick";
import type { WorkflowDefinitionDetail } from "../../src/lib/workflow-def-types";

const DETAIL = {
  workflow_name: "fit-residuals",
  version: "1.2.0",
  description: "fit a line to the picks",
  steps: [{ name: "fit" }],
  params: { tolerance: { type: "number", required: true } },
} as unknown as WorkflowDefinitionDetail;

const text = (detail: WorkflowDefinitionDetail): string[] => definitionLines(detail, 100).map((line) => line.map((one) => one.text).join(""));

describe("the definition page: how to run", () => {
  test("the line shown is `/run name`, which opens the run form", () => {
    const lines = text(DETAIL);
    const at = lines.indexOf("how to run");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]).toBe("  /run fit-residuals");
    expect(lines[at + 2]).toBe(RUN_HINT);
    // The line shown is a route of this shell: that workflow's run form.
    expect(resolveRoute((lines[at + 1] ?? "").trim())).toEqual({ kind: "page", page: "run", target: "fit-residuals" });
  });

  test("a version the card names is kept: `/run name@version`", () => {
    const rows = [
      { text: "how to run", tone: "accent" as const },
      { text: "  /workflow trigger fit-residuals@1.2.0 --param tolerance=", tone: "bright" as const },
      { text: "  r  puts this line in the composer", tone: "dim" as const },
      { text: "parameters (1)", tone: "accent" as const },
    ];
    expect(howToRunRows(rows).map((row) => row.text)).toEqual(["how to run", "  /run fit-residuals@1.2.0", RUN_HINT, "parameters (1)"]);
  });

  test("no `/workflow trigger`, none of its flags, and the next section follows", () => {
    const lines = text(DETAIL);
    const all = lines.join("\n");
    expect(all).not.toContain("/workflow trigger");
    expect(all).not.toContain("--param");
    expect(all).not.toContain("--wait");
    expect(lines[lines.indexOf("how to run") + 3]?.startsWith("parameters")).toBe(true);
  });

  test("rows without the classic block are left as they are", () => {
    const rows = [
      { text: "workflow · x", tone: "accent" as const },
      { text: "  anything", tone: "dim" as const },
    ];
    expect(howToRunRows(rows)).toEqual(rows);
  });
});

describe("one name for the list of workflows", () => {
  test("the page is named by `/workflows`; the hint with no run names it and `/run <name>`", () => {
    expect(routeWords(resolveRoute("/workflows") ?? PANE_ROUTES.tasks!)).toBe("the workflows (/workflows)");
    expect(resolveRoute("/workflow")).toEqual(resolveRoute("/workflows"));
    expect(resolveRoute("/workflow list")).toEqual(resolveRoute("/workflows"));
    expect(NO_EXECUTIONS_MESSAGE).toBe("no workflow run in this session yet: /workflows lists them, /run <name> starts one");
  });
});
