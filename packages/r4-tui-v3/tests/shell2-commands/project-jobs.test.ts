/**
 * Audit slash.md A17 (2026-12-24): what a project job ended with is command
 * output, not a row of a classic store nothing draws.
 */

import { describe, expect, test } from "bun:test";
import { JOB_EVENT, type ReadinessReport, bindJobResults, jobResultLines, readinessLines } from "../../src/shell2/commands/project-jobs";

const REPORT: ReadinessReport = {
  ready: false,
  readinessLevel: 2,
  readinessChecks: [
    { check: "catalog", passed: true, details: "3 workflows" },
    { check: "dataset", passed: false, details: "" },
  ],
  blockers: ["no dataset registered"],
};
const parse = (): ReadinessReport => REPORT;

describe("readinessLines", () => {
  test("the verdict, each check with pass or fail, then what blocks", () => {
    expect(readinessLines(REPORT, "fx-project")).toEqual([
      "project fx-project: not ready · level 2",
      "  pass  catalog  3 workflows",
      "  fail  dataset",
      "  blocked by: no dataset registered",
    ]);
  });

  test("a ready project with no project id and no level is one line", () => {
    expect(readinessLines({ ready: true, readinessChecks: [], blockers: [] })).toEqual(["project: ready"]);
    expect(readinessLines({ ready: true, readinessLevel: "none", readinessChecks: [], blockers: [] })).toEqual(["project: ready"]);
  });
});

describe("jobResultLines", () => {
  const done = { jobId: "fx-job-1", operation: "readiness", phase: "done", result: { project_id: "fx-project" } };

  test("a finished readiness job that carried its report prints it", () => {
    expect(jobResultLines(done, parse)[0]).toBe("project fx-project: not ready · level 2");
  });

  test.each([
    ["a phase before the end", { ...done, phase: "progress" }],
    ["another operation", { ...done, operation: "import" }],
    ["a job with no report", { ...done, result: undefined }],
    ["not an event", "done"],
  ])("%s prints nothing", (_name, event) => {
    expect(jobResultLines(event, parse)).toEqual([]);
  });
});

describe("bindJobResults", () => {
  test("one listener per bridge, however often it is bound; lines after the event's own task", async () => {
    const handlers: Array<(raw: unknown) => void> = [];
    const bridge = { on: (event: string, handler: (raw: unknown) => void) => void (event === JOB_EVENT && handlers.push(handler)) };
    const printed: string[] = [];
    bindJobResults(bridge, parse, (text) => printed.push(text));
    bindJobResults(bridge, parse, (text) => printed.push(text));
    expect(handlers).toHaveLength(1);
    handlers[0]?.({ jobId: "fx-job-1", operation: "readiness", phase: "done", result: {} });
    expect(printed).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(printed).toHaveLength(4);
  });

  // 2026-12-25 (knowledge K2): `/project verify` said `done`, never its answer.
  test("a verify job prints its answer and evidence; a job a page shows prints nothing", async () => {
    const event = { jobId: "fx-v", operation: "verify", phase: "done", result: { question: "why?", answer: "fx because", confidence: 0.5, evidence: [{ source_name: "a.pdf", text: "fx text" }] } };
    const lines = jobResultLines(event, parse).join("\n");
    for (const part of ["why?", "fx because", "50%", "1. a.pdf", "fx text"]) expect(lines).toContain(part);
    let handler: (raw: unknown) => void = () => undefined;
    const printed: string[] = [];
    bindJobResults({ on: (_event: string, one: (raw: unknown) => void) => void (handler = one) }, parse, (text) => printed.push(text), () => true);
    handler(event);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(printed).toEqual([]);
  });

  test("a bridge without events (offline, a stand-in) is left alone", () => {
    expect(() => bindJobResults(null, parse, () => undefined)).not.toThrow();
    expect(() => bindJobResults({ request: async () => ({}) }, parse, () => undefined)).not.toThrow();
  });
});
