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

import { SEP, type StateKey } from "../../../../r4-console-core/src/render/index";
import { type ExecCost, costSummary, mapExecutionSteps, stepDetailText } from "../../lib/workflow-exec-detail";
import { runRefLabel, shortDigest, type VersionedRun } from "../../lib/workflow-versions";
import { summary, type ServingView } from "../../lib/workflow-serving";
import {
  asOfRunEnd,
  endpointParts,
  servingLive,
  servingNotice,
  shownServing,
  stepServeParts,
} from "../../lib/workflow-serving-tui";
import type { DagModel, DagStepView, RunAttention, RunFacts } from "./types";
import type { WorkflowChunk } from "../../bridge/rpc-types.gen";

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

function chunkCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function chunkDigest(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

/** One chunk is shown only when all of its required wire facts are valid. */
function chunkRow(value: unknown): WorkflowChunk | null {
  const row = asRow(value);
  if (row === null) return null;
  const executionId = named(row, "execution_id");
  const durableJobId = named(row, "durable_job_id");
  const status = named(row, "status");
  const index = row["index"];
  const items = row["items"];
  if (executionId === null) return null;
  if (durableJobId === null) return null;
  if (status === null) return null;
  if (!chunkCount(index)) return null;
  if (!chunkCount(items)) return null;
  const digest = row["input_manifest_digest"];
  if (!chunkDigest(digest)) return null;
  return {
    index,
    execution_id: executionId,
    durable_job_id: durableJobId,
    status,
    items,
    ...(digest === undefined ? {} : { input_manifest_digest: digest }),
  };
}

/** Valid chunk children only; an absent or wholly malformed family is absent. */
function chunkRows(execution: Row): Pick<DagModel, "chunks"> {
  const values = list(execution, "chunks");
  if (values === null) return {};
  const chunks = values.map(chunkRow).filter((chunk): chunk is WorkflowChunk => chunk !== null);
  return chunks.length === 0 ? {} : { chunks };
}

/** One record row: a step name, its state and the word it came from. */
interface RecordRow {
  name: string;
  state: StateKey;
  status: string;
  /** The step's own clock (`StepProgress.started_at`, `finished_at`). */
  startedAt?: number;
  finishedAt?: number;
}

function recordRow(name: string, row: Row): RecordRow {
  const startedAt = wireMs(row["started_at"]);
  const finishedAt = wireMs(row["finished_at"]);
  return { name, state: stepState(row["status"]), status: text(row, "status"), ...defined({ startedAt, finishedAt }) };
}

/** The rows of a `results.steps` map: `{ name: key, ...value }`, in key order. */
function mapRows(steps: Row): RecordRow[] {
  const rows: RecordRow[] = [];
  for (const [name, value] of Object.entries(steps)) {
    const row = asRow(value);
    if (row !== null && name !== "") rows.push(recordRow(name, row));
  }
  return rows;
}

/** The rows of a step array; an item counts only with a non-empty name. */
function arrayRows(items: unknown[]): RecordRow[] {
  const rows: RecordRow[] = [];
  for (const item of items) {
    const row = asRow(item);
    const name = row === null ? null : named(row, "name");
    if (row !== null && name !== null) rows.push(recordRow(name, row));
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
  const byName = new Map(rows.map((row) => [row.name, row]));
  const known = new Set(definition.map((step) => step.name));
  const steps: DagStepView[] = definition.map((step) => stepView(step.name, step.dependsOn, byName.get(step.name)));
  const appended = new Set<string>();
  for (const row of rows) {
    if (known.has(row.name) || appended.has(row.name)) continue;
    appended.add(row.name);
    steps.push(stepView(row.name, [], row));
  }
  return steps;
}

/** A step of the model: `waiting` and no status word when the record has no
 * row for it (2026-12-24: the word is kept, the step list says it). */
function stepView(name: string, dependsOn: readonly string[], row: RecordRow | undefined): DagStepView {
  if (row === undefined) return { name, dependsOn, state: "waiting" };
  return { name, dependsOn, state: row.state, ...(row.status === "" ? {} : { status: row.status }), ...stepClock(row) };
}

/** A step's time by the record's clock: `seconds` once it ended, else
 * `startedAt` (the renderer counts from it). 2026-12-24: the list said how
 * long a step took only when the scheduler had stamped it. */
function stepClock(row: RecordRow): Pick<DagStepView, "startedAt" | "seconds"> {
  if (row.startedAt === undefined) return {};
  if (row.finishedAt === undefined) return { startedAt: row.startedAt };
  return row.finishedAt >= row.startedAt ? { seconds: Math.round((row.finishedAt - row.startedAt) / 1000) } : {};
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
      steps.push(stepView(row.name, [], row));
    } else {
      steps[place] = stepView(row.name, [], row);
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
 *   carries `label` (`runRefLabel`: `name@version`) when the record names a
 *   `workflow_version` or a `source_sha256`, and `cost` (`costText`) when
 *   that line is not "".
 * - **Identity (2026-12-24, WJ-09, WJ-04, WJ-21).** `facts` (start, end,
 *   user, project, the server's percent, `steps_done` / `steps_total`, the
 *   short digest, the durable job) with only what the record carries;
 *   `attention` (`runAttention`); `outputs` (the record's artifact count);
 *   `note` when no definition was read (`recordNote`; `pkgError` is why the
 *   `workflow.package` read failed). A step carries `status` (the record's
 *   word) and `error`; `detail` no longer ends with the error.
 * - **Serving (2026-12-05, ADR-123 slice 5e).** When `execution.serving`
 *   is a block with something in it (`shownServing`), each step it names
 *   carries `serve` and the model carries `serving`; with no key, or an
 *   empty block, neither key is added.
 * - `linear` is true when no step got a dependency above. Then every step
 *   but the first depends on the step before it (`dependsOn: [previous.name]`)
 *   and the first has `dependsOn: []`. With no step at all: `steps: []`,
 *   `linear: true`.
 */
export function dagModel(detail: unknown, pkg?: unknown, pkgError = ""): DagModel | { error: string } {
  const execution = asRow(asRow(detail)?.["execution"]);
  const runId = execution === null ? null : named(execution, "execution_id");
  if (execution === null || runId === null) return { error: "the run record is not readable" };
  const definition = definitionSteps(pkg);
  const built = buildSteps(recordRows(execution), definition);
  const serving = shownServing(execution);
  const steps = withServe(withDetail(built.steps, execution), serving);
  return {
    runId,
    workflow: workflowName(execution, pkg),
    status: text(execution, "status"),
    ...built,
    steps,
    topology: definition.length > 0 ? "definition" : "record",
    ...runExtras(execution),
    ...servingExtras(serving),
    ...runIdentity(execution, steps),
    ...recordNote(execution, definition.length > 0, pkgError),
    ...chunkRows(execution),
  };
}

/** The text before the reason when the definition could not be read (WJ-21). */
export const NO_DEFINITION = "drawn from the run's record, in its order: the definition could not be read";
/** The record names no workflow, so no definition was asked for. */
export const NO_WORKFLOW_NAME = "drawn from the run's record, in its order: it names no workflow";

/** WJ-21 (2026-12-24): a graph without a definition is the record's steps
 * chained in order, which looked the same as a workflow that declares no
 * dependency. The note says which, and why the definition is missing. */
function recordNote(execution: Row, defined: boolean, pkgError: string): Pick<DagModel, "note"> {
  if (defined) return {};
  if (named(execution, "workflow_name") === null) return { note: NO_WORKFLOW_NAME };
  return { note: pkgError === "" ? NO_DEFINITION : `${NO_DEFINITION} (${pkgError})` };
}

/** Epoch milliseconds of a wire time: epoch seconds, epoch milliseconds or
 * an ISO string (the core's `tasks/project.ts` rule). */
function wireMs(value: unknown): number | undefined {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value < 1e11 ? Math.round(value * 1000) : value;
}

function count(row: Row, key: string): number | undefined {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

/** The server's 0..1 progress as a whole percent. */
function percentOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

/** The project a run is under. The record has no project of its own
 * (`WorkflowExecutionRecord`): its durable job has, else the parameters. */
function projectOf(execution: Row): string | undefined {
  const job = asRow(execution["durable_job"]);
  const params = asRow(execution["params"]);
  return (job === null ? null : named(job, "project_id")) ?? (params === null ? null : named(params, "project_id")) ?? undefined;
}

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined && one !== "")) as Partial<T>;
}

function runFacts(execution: Row): RunFacts {
  return defined<RunFacts>({
    startedAt: wireMs(execution["started_at"]) ?? wireMs(execution["submitted_at"]),
    finishedAt: wireMs(execution["finished_at"]),
    user: text(execution, "user_id"),
    project: projectOf(execution),
    percent: percentOf(execution["progress"]),
    done: count(execution, "steps_done"),
    total: count(execution, "steps_total"),
    digest: shortDigest(text(execution, "source_sha256")),
    jobId: text(execution, "durable_job_id"),
  });
}

/** The first line of a text, trimmed. */
function firstLine(value: string): string {
  return (value.split("\n").find((line) => line.trim() !== "") ?? "").trim();
}

/** What the state row under the head says (WJ-04, WJ-09): a gate that
 * waits wins over a stop on its way, and a failure names its step. */
function runAttention(execution: Row, steps: readonly DagStepView[]): RunAttention | undefined {
  const runState = stepState(execution["status"]);
  const gate = steps.find((step) => step.state === "needsYou");
  if (gate !== undefined && runState !== "failed" && runState !== "stopped") return { kind: "gate", step: gate.name };
  if (runState === "failed") return failedAttention(execution, steps);
  return LIVE_STATES.has(runState) && execution["cancel_requested"] === true ? { kind: "stopping" } : undefined;
}

const LIVE_STATES: ReadonlySet<StateKey> = new Set<StateKey>(["running", "waiting", "needsYou"]);

/** A failed run: its failed step, and the first line of the run's error
 * (else of the step's). */
function failedAttention(execution: Row, steps: readonly DagStepView[]): RunAttention {
  const failed = steps.find((step) => step.state === "failed");
  const error = text(execution, "error") || (failed?.error ?? "");
  return { kind: "failed", step: failed?.name ?? "", error: firstLine(error) };
}

/** The run's facts, what it needs, and how many artifacts its record lists. */
function runIdentity(execution: Row, steps: readonly DagStepView[]): Pick<DagModel, "facts" | "attention" | "outputs"> {
  const facts = runFacts(execution);
  const attention = runAttention(execution, steps);
  const artifacts = list(execution, "artifacts")?.length ?? 0;
  return {
    ...(Object.keys(facts).length > 0 ? { facts } : {}),
    ...(attention === undefined ? {} : { attention }),
    ...(artifacts > 0 ? { outputs: artifacts } : {}),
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
  const rows = new Map(mapExecutionSteps(execution).map((row) => [row.name, row]));
  return steps.map((step) => {
    const row = rows.get(step.name);
    if (row === undefined) return step;
    // 2026-12-24: the error is its own field (rows of its own under the step).
    const detail = stepDetailText({ ...row, error: undefined });
    const error = (row.error ?? "").trim();
    // The scheduler's measured time (in `detail`) wins over the record's clock.
    const { seconds: _seconds, ...measured } = step;
    const base = row.elapsedSeconds === undefined ? step : measured;
    return { ...base, ...(detail === "" ? {} : { detail }), ...(error === "" ? {} : { error }) };
  });
}

/** `gpu time 12.0s · not measured for 1 step`; "" when there is nothing to
 * say. 2026-12-25: the classic overlay's `costLine` names the scheduler's
 * accounting tool and a field of the record; a page says what is missing. */
export function costText(cost: ExecCost): string {
  const steps = `${cost.unmeasured} ${cost.unmeasured === 1 ? "step" : "steps"}`;
  if (cost.measuredGpuSeconds <= 0) return cost.unmeasured > 0 ? `cost not measured for ${steps}` : "";
  const rest = cost.unmeasured > 0 ? `${SEP}not measured for ${steps}` : "";
  return `gpu time ${cost.measuredGpuSeconds.toFixed(1)}s${rest}`;
}

/** The run's pinned version and digest, and its measured cost, when the
 * record says them (ADR-113 D-4; ADR-067). */
function runExtras(execution: Row): Pick<DagModel, "label" | "cost"> {
  const pinned = named(execution, "workflow_version") !== null || named(execution, "source_sha256") !== null;
  const cost = costText(costSummary(mapExecutionSteps(execution)));
  // 2026-12-24: the digest is a fact of its own (`facts.digest`), the label
  // is `name@version` (a bare name when only the digest is pinned).
  return {
    ...(pinned ? { label: runRefLabel(execution as VersionedRun) } : {}),
    ...(cost === "" ? {} : { cost }),
  };
}
