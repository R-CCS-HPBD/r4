/**
 * A workflow run's step graph from the bridge's replies (lane UX-S6b, task
 * ux-s6b-03): `workflow.detail { execution_id }` (the run record, with the
 * live step statuses) and, when it could be read, `workflow.package
 * { workflow_name }` (the definition, with `depends_on`). Pure. The replies
 * come off the wire: every field is checked, nothing is trusted to be there.
 *
 * Shapes (`src/bridge/rpc-types.gen.ts`): `WorkflowDetailResult` is
 * `{ execution: { execution_id, workflow_name, status, steps: [{ name, status }],
 * results: { steps } } }`; `WorkflowPackage` is `{ workflow_name, steps:
 * [{ name, depends_on }] }`.
 */

import type { StateKey } from "../../../../r4-console-core/src/render/index";
import { costLine, costSummary, mapExecutionSteps, stepDetailText } from "../../lib/workflow-exec-detail";
import { runLabelWithDigest, type VersionedRun } from "../../lib/workflow-versions";
import { summary, type ServingView } from "../../lib/workflow-serving";
import {
  asOfRunEnd,
  endpointParts,
  servingLive,
  servingNotice,
  shownServing,
  stepServeParts,
} from "../../lib/workflow-serving-tui";
import type { DagModel, DagStepView } from "./types";

/** The status words of the runner, by the state key they map to. */
const STATE_WORDS: Record<string, StateKey> = {
  succeeded: "done",
  completed: "done",
  success: "done",
  ok: "done",
  done: "done",
  running: "running",
  in_progress: "running",
  started: "running",
  submitted: "running",
  failed: "failed",
  error: "failed",
  blocked: "blocked",
  denied: "blocked",
  skipped: "blocked",
  waiting_approval: "needsYou",
  cancelled: "stopped",
  canceled: "stopped",
  stopped: "stopped",
};

type Row = Record<string, unknown>;

/** A wire value as an object of fields, else `null` (arrays are not rows). */
function asRow(value: unknown): Row | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : null;
}

/** A field's string value, or `""` when it is not a string. */
function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

/** A field's non-empty string value, else `null`. */
function named(row: Row, key: string): string | null {
  const value = text(row, key);
  return value === "" ? null : value;
}

/** A field's array value, else `null`. */
function list(row: Row, key: string): unknown[] | null {
  const value = row[key];
  return Array.isArray(value) ? value : null;
}

/** One record row: a step name and its state. */
interface RecordRow {
  name: string;
  state: StateKey;
}

/** The rows of a `results.steps` map: `{ name: key, ...value }`, in key order. */
function mapRows(steps: Row): RecordRow[] {
  const rows: RecordRow[] = [];
  for (const [name, value] of Object.entries(steps)) {
    const row = asRow(value);
    if (row !== null && name !== "") rows.push({ name, state: stepState(row["status"]) });
  }
  return rows;
}

/** The rows of a step array; an item counts only with a non-empty name. */
function arrayRows(items: unknown[]): RecordRow[] {
  const rows: RecordRow[] = [];
  for (const item of items) {
    const row = asRow(item);
    const name = row === null ? null : named(row, "name");
    if (row !== null && name !== null) rows.push({ name, state: stepState(row["status"]) });
  }
  return rows;
}

/** The record's step rows: `steps` first, else `results.steps`. */
function recordRows(execution: Row): RecordRow[] {
  const steps = list(execution, "steps");
  if (steps !== null) return arrayRows(steps);
  const results = asRow(execution["results"]);
  if (results === null) return [];
  const resultSteps = results["steps"];
  if (Array.isArray(resultSteps)) return arrayRows(resultSteps);
  const map = asRow(resultSteps);
  return map === null ? [] : mapRows(map);
}

/** One definition item: a name and the dependencies it declared. */
interface DefinitionStep {
  name: string;
  dependsOn: string[];
}

/** The counted items of a definition: objects with a non-empty string
 * `name`, a repeated name at its first place. */
function countedItems(items: readonly unknown[]): Map<string, Row> {
  const counted = new Map<string, Row>();
  for (const item of items) {
    const step = asRow(item);
    const name = step === null ? null : named(step, "name");
    if (step !== null && name !== null && !counted.has(name)) counted.set(name, step);
  }
  return counted;
}

/** The definition's steps, in its order, a repeated name at its first place.
 * A dependency may name a step declared later: every counted name is known
 * before the edges are read. */
function definitionSteps(pkg: unknown): DefinitionStep[] {
  const row = asRow(pkg);
  const items = row === null ? null : list(row, "steps");
  if (items === null || items.length === 0) return [];
  const counted = countedItems(items);
  const names = new Set(counted.keys());
  return [...counted].map(([name, step]) => ({ name, dependsOn: dependenciesOf(step, name, names) }));
}

/** A step's declared dependencies: only strings naming another counted step,
 * in their order, without repeats and never the step itself. */
function dependenciesOf(step: Row, name: string, counted: ReadonlySet<string>): string[] {
  const declared = list(step, "depends_on");
  if (declared === null) return [];
  const names: string[] = [];
  for (const item of declared) {
    if (typeof item !== "string" || item === name || !counted.has(item) || names.includes(item)) continue;
    names.push(item);
  }
  return names;
}

/** The steps of a model with a definition: its own steps, then the record
 * rows the definition does not have, with no edge. */
function definedSteps(definition: readonly DefinitionStep[], rows: readonly RecordRow[]): DagStepView[] {
  const states = new Map(rows.map((row) => [row.name, row.state]));
  const known = new Set(definition.map((step) => step.name));
  const steps: DagStepView[] = definition.map((step) => ({
    name: step.name,
    dependsOn: step.dependsOn,
    state: states.get(step.name) ?? "waiting",
  }));
  const appended = new Set<string>();
  for (const row of rows) {
    if (known.has(row.name) || appended.has(row.name)) continue;
    appended.add(row.name);
    steps.push({ name: row.name, dependsOn: [], state: row.state });
  }
  return steps;
}

/** The steps of a model without a definition: the record's rows, each name
 * at its first place with the state of its last row. */
function recordedSteps(rows: readonly RecordRow[]): DagStepView[] {
  const steps: DagStepView[] = [];
  const places = new Map<string, number>();
  for (const row of rows) {
    const place = places.get(row.name);
    if (place === undefined) {
      places.set(row.name, steps.length);
      steps.push({ name: row.name, dependsOn: [], state: row.state });
    } else {
      steps[place] = { name: row.name, dependsOn: [], state: row.state };
    }
  }
  return steps;
}

/** No step declared a dependency: chain the steps in their order. */
function chain(steps: readonly DagStepView[]): DagStepView[] {
  return steps.map((step, index) => ({
    ...step,
    dependsOn: index === 0 ? [] : [steps[index - 1]?.name ?? ""],
  }));
}

/**
 * A step's status word as a key of the core's state glyph table. Case is
 * ignored; a value that is not a string counts as `""`.
 *
 * | Words | Key |
 * |---|---|
 * | `succeeded`, `completed`, `success`, `ok`, `done` | `done` |
 * | `running`, `in_progress`, `started`, `submitted` | `running` |
 * | `failed`, `error` | `failed` |
 * | `blocked`, `denied`, `skipped` | `blocked` |
 * | `waiting_approval` | `needsYou` |
 * | `cancelled`, `canceled`, `stopped` | `stopped` |
 * | anything else (`pending`, `queued`, `paused`, `waiting`, `""`) | `waiting` |
 */
export function stepState(raw: unknown): StateKey {
  const word = typeof raw === "string" ? raw.toLowerCase() : "";
  return Object.hasOwn(STATE_WORDS, word) ? (STATE_WORDS[word] as StateKey) : "waiting";
}

/** The run's name: the record's, else the package's, else `""`. */
function workflowName(execution: Row, pkg: unknown): string {
  const fromRecord = named(execution, "workflow_name");
  if (fromRecord !== null) return fromRecord;
  const pkgRow = asRow(pkg);
  return (pkgRow === null ? null : named(pkgRow, "workflow_name")) ?? "";
}

/** The steps of the model: the definition's, else the record's, chained when
 * no step declared a dependency. */
function buildSteps(rows: readonly RecordRow[], definition: readonly DefinitionStep[]): {
  steps: readonly DagStepView[];
  linear: boolean;
} {
  const built = definition.length > 0 ? definedSteps(definition, rows) : recordedSteps(rows);
  const linear = built.every((step) => step.dependsOn.length === 0);
  return { steps: linear ? chain(built) : built, linear };
}

/**
 * The model of one run, or `{ error }` when the record cannot be read.
 *
 * **The record.** `detail` must be an object whose `execution` is an object
 * with a non-empty string `execution_id`; else
 * `{ error: "the run record is not readable" }`.
 * - `runId` = `execution_id`.
 * - `status` = `execution.status` when a string, else `""`.
 * - `workflow` = `execution.workflow_name` when a non-empty string, else
 *   `pkg.workflow_name` when a non-empty string, else `""`.
 * - Record rows: `execution.steps` when it is an array; else
 *   `execution.results.steps` when that is an array; else, when
 *   `execution.results.steps` is a plain object, its entries in key order
 *   as rows `{ name: key, ...value }` (entries whose value is not an object
 *   are left out). From an array, an item counts only when it is an object
 *   with a non-empty string `name`. A row's state is `stepState(row.status)`.
 *   When two rows share a name, the later one wins.
 *
 * **The definition.** `pkg` counts when it is an object whose `steps` is a
 * non-empty array; an item counts only when it is an object with a
 * non-empty string `name` (a repeated name counts once, at its first place).
 * Its `depends_on` counts when it is an array; only its string items that
 * name another counted step, in their order, without repeats.
 *
 * **Steps.**
 * - With a definition: one step per definition item, in its order; `state`
 *   from the record row of the same name, else `waiting`. Then every record
 *   row whose name the definition does not have, in record order, with
 *   `dependsOn: []`. `topology: "definition"`.
 * - Without one: one step per record row (first place of each name, state
 *   of the last row of that name), `topology: "record"`.
 * - **Detail (2026-12-04, D7).** A step whose name has a row in
 *   `mapExecutionSteps(execution)` (`../../lib/workflow-exec-detail.ts`)
 *   with a non-empty `stepDetailText` carries it as `detail`. The model
 *   carries `label` (`runLabelWithDigest`) when the record names a
 *   `workflow_version` or a `source_sha256`, and `cost` (`costLine`) when
 *   that line is not "".
 * - **Serving (2026-12-05, ADR-123 slice 5e).** When `execution.serving`
 *   is a block with something in it (`shownServing`), each step it names
 *   carries `serve` and the model carries `serving`; with no key, or an
 *   empty block, neither key is added.
 * - `linear` is true when no step got a dependency above. Then every step
 *   but the first depends on the step before it (`dependsOn: [previous.name]`)
 *   and the first has `dependsOn: []`. With no step at all: `steps: []`,
 *   `linear: true`.
 */
export function dagModel(detail: unknown, pkg?: unknown): DagModel | { error: string } {
  const execution = asRow(asRow(detail)?.["execution"]);
  const runId = execution === null ? null : named(execution, "execution_id");
  if (execution === null || runId === null) return { error: "the run record is not readable" };
  const definition = definitionSteps(pkg);
  const built = buildSteps(recordRows(execution), definition);
  const serving = shownServing(execution);
  return {
    runId,
    workflow: workflowName(execution, pkg),
    status: text(execution, "status"),
    ...built,
    steps: withServe(withDetail(built.steps, execution), serving),
    topology: definition.length > 0 ? "definition" : "record",
    ...runExtras(execution),
    ...servingExtras(serving),
  };
}

/** Each step the run's serving block names, with its serve badge (ADR-123
 * slice 5e). */
function withServe(steps: readonly DagStepView[], view: ServingView | null): DagStepView[] {
  if (view === null) return [...steps];
  return steps.map((step) => {
    const serve = stepServeParts(view, step.name);
    return serve === null ? step : { ...step, serve };
  });
}

/** The run's serving section; nothing when the record has no block (an
 * older server) or an empty one. */
function servingExtras(view: ServingView | null): Pick<DagModel, "serving"> {
  if (view === null) return {};
  const live = servingLive(view);
  return {
    serving: {
      summary: summary(view),
      rows: view.endpoints.map(endpointParts),
      note: servingNotice(view),
      // The viewer reads an ended run again while a row is live, so the
      // section is current then: the mark only once the reads stop.
      asOfRunEnd: asOfRunEnd(view) && !live,
      live,
    },
  };
}

/** Each step with its run detail (elapsed, GPU, Slurm job, error; D7),
 * when the record has any for a step of that name. */
function withDetail(steps: readonly DagStepView[], execution: Row): DagStepView[] {
  const details = new Map(mapExecutionSteps(execution).map((row) => [row.name, stepDetailText(row)]));
  return steps.map((step) => {
    const detail = details.get(step.name) ?? "";
    return detail === "" ? step : { ...step, detail };
  });
}

/** The run's pinned version and digest, and its measured cost, when the
 * record says them (ADR-113 D-4; ADR-067). */
function runExtras(execution: Row): Pick<DagModel, "label" | "cost"> {
  const pinned = named(execution, "workflow_version") !== null || named(execution, "source_sha256") !== null;
  const cost = costLine(costSummary(mapExecutionSteps(execution)));
  return {
    ...(pinned ? { label: runLabelWithDigest(execution as VersionedRun) } : {}),
    ...(cost === "" ? {} : { cost }),
  };
}
