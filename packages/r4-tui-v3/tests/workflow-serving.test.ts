/**
 * The serving wording against the shared golden file (slice 5b):
 * contracts/workflow-serving/v1/cases.json is also read by
 * r4/tests/test_workflow_serving_fixture.py (one wording, two formatters).
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_GLYPHS, STATE_GLYPHS_ASCII } from "../../r4-console-core/src/render/glyphs";
import {
  clean,
  endpointBadge,
  endpointLine,
  endpointState,
  errorLine,
  extendHint,
  fit,
  formatDuration,
  glyph,
  isEmpty,
  notice,
  parseEndpoint,
  type ServingState,
  type ServingView,
  servingView,
  stepBadge,
  stepState,
  summary,
  timeText,
} from "../src/lib/workflow-serving";

type Json = Record<string, unknown>;

interface Case {
  readonly name: string;
  readonly input?: Json;
  readonly view?: string;
  readonly step?: string;
  readonly width?: number | null;
  readonly ascii?: boolean;
  readonly expect: Json;
}

interface Fixture {
  readonly views: Record<string, Json>;
  readonly endpoint_cases: Case[];
  readonly step_cases: Case[];
  readonly view_cases: Case[];
  readonly clean_cases: { input: string; expect: string }[];
  readonly duration_cases: { input: number; expect: string }[];
  readonly fit_cases: { input: string; width: number | null; expect: string }[];
}

const REPO = join(import.meta.dir, "..", "..", "..");
const SOURCE = join(import.meta.dir, "..", "src", "lib", "workflow-serving.ts");
const FIXTURE = JSON.parse(
  readFileSync(join(REPO, "contracts", "workflow-serving", "v1", "cases.json"), "utf8"),
) as Fixture;

function viewOf(name: string | undefined): ServingView | null {
  return servingView(FIXTURE.views[name ?? ""]);
}

function endpointActual(c: Case): Json {
  const row = parseEndpoint(c.input ?? {});
  const opts = { ascii: c.ascii === true, width: c.width };
  const [state, word] = endpointState(row);
  return {
    state,
    glyph: glyph(state),
    glyph_ascii: glyph(state, true),
    word,
    time: timeText(row),
    badge: endpointBadge(row, opts),
    line: endpointLine(row, opts),
    extend_hint: extendHint(row),
    error_line: errorLine(row, { width: c.width }),
    job_id: row.jobId ?? "",
  };
}

function pick(actual: Json, keys: readonly string[]): Json {
  return Object.fromEntries(keys.map((key) => [key, actual[key]]));
}

function stepActual(c: Case): Json {
  const view = viewOf(c.view) as ServingView;
  const sw = stepState(view, c.step ?? "");
  const state: ServingState | null = sw ? sw[0] : null;
  return {
    state,
    glyph: state ? glyph(state) : null,
    glyph_ascii: state ? glyph(state, true) : null,
    word: sw ? sw[1] : null,
    badge: stepBadge(view, c.step ?? "", { ascii: c.ascii === true, width: c.width }),
  };
}

function viewActual(view: ServingView | null): Json {
  const out: Json = { present: view !== null, summary: summary(view), notice: notice(view) };
  if (view) {
    Object.assign(out, {
      empty: isEmpty(view),
      run_terminal: view.runTerminal,
      endpoints: view.endpoints.length,
      steps: Object.keys(view.steps).length,
    });
  }
  return out;
}

describe("workflow serving wording", () => {
  it("fixture cases match", () => {
    for (const c of FIXTURE.endpoint_cases) {
      expect({ name: c.name, ...pick(endpointActual(c), Object.keys(c.expect)) }).toEqual({ name: c.name, ...c.expect });
    }
  });

  it("fixture step cases match", () => {
    for (const c of FIXTURE.step_cases) {
      expect({ name: c.name, ...stepActual(c) }).toEqual({ name: c.name, ...c.expect });
    }
  });

  it("fixture view cases match", () => {
    for (const c of FIXTURE.view_cases) {
      expect({ name: c.name, ...viewActual(viewOf(c.view)) }).toEqual({ name: c.name, ...c.expect });
    }
  });

  it("clean, duration and fit cases match", () => {
    for (const c of FIXTURE.clean_cases) expect(clean(c.input)).toBe(c.expect);
    for (const c of FIXTURE.duration_cases) expect(formatDuration(c.input)).toBe(c.expect);
    for (const c of FIXTURE.fit_cases) expect(fit(c.input, c.width)).toBe(c.expect);
  });

  it("uses console-core glyph tables", () => {
    const states: ServingState[] = ["runningStatic", "done", "failed", "blocked", "stopped", "waiting"];
    for (const state of states) {
      expect(glyph(state)).toBe(STATE_GLYPHS[state]);
      expect(glyph(state, true)).toBe(STATE_GLYPHS_ASCII[state]);
    }
    expect(readFileSync(SOURCE, "utf8")).toContain("r4-console-core/src/render/glyphs");
  });

  it("no Date.now in module", () => {
    const source = readFileSync(SOURCE, "utf8");
    expect(source).not.toContain("Date.now");
    expect(source).not.toContain("new Date");
    expect(source).not.toContain("performance.now");
  });
});
