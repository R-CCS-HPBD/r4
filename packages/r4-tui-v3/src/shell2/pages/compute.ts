/**
 * The Compute page's rows (task ux-s6a-04): models, endpoints, jobs and
 * this machine's resources in one picker (plan section 4: the
 * `infrastructure` pane and the endpoints and assets of `work` merge into
 * the Compute picker). Also the rows of the Models page. Pure parsers:
 * each takes one bridge reply as `unknown` and never throws; a reply of the
 * wrong shape gives [].
 *
 * ## Common rules
 *
 * - A text field is read with `text(value)`: a string becomes
 *   `oneLine(value)` (../sessions/entry.ts); anything else is "".
 * - An entry that is not a plain object is skipped; an entry whose title
 *   is "" is skipped; of two entries with the same `id` the first is kept.
 * - Parts of `detail` and `right` are joined with the core's `SEP`
 *   (` · `); a part that is "" is left out.
 * - The rows keep the order of the reply (the server sorts).
 * - `statusState(status)`: the lower-cased status in `READY_STATES` →
 *   "done"; in `RUNNING_STATES` → "running"; in `FAILED_STATES` →
 *   "failed"; in `STOPPED_STATES` → "stopped"; anything else (and "") →
 *   "waiting".
 *
 * ## `modelItems(reply)`: `list_models` → `{ models: [...], current }`
 *
 * `current` is `text(reply.current)`. For each entry, `name` is
 * `text(name)`:
 * - `id` `models:<name>`, `group` "models", `title` name.
 * - `state`: "done" when name equals current; else `statusState(text(status))`.
 * - `detail`: `text(label)` when it is not "" and differs from name, then
 *   `text(source)`.
 * - `right`: "current" when name equals current, then "default" when
 *   `is_profile_default === true`, then `text(status)`.
 *
 * ## `endpointItems(reply)`: `list_stoppable_endpoints` → `{ endpoints: [...] }`
 *
 * - `id` `endpoints:<text(id)>`; `group` "endpoints"; an entry whose
 *   `text(id)` is "" is skipped.
 * - `title`: `text(label)`, else (when "") `text(id)`.
 * - `state`: `statusState(text(status))`.
 * - `detail`: `text(id)` when the title is the label, else "".
 * - `right`: `text(status)`.
 *
 * ## `jobItems(reply)`: `list_jobs` → `{ jobs: [...] }`
 *
 * (2026-12-04: these are the session's background jobs, group `bg`,
 * `Background jobs (this session)`, not enterable; the UMRS jobs of the
 * `Jobs` group are `durableJobItems` of `jobs.durable.list`. Endpoint and
 * machine rows are not enterable either; endpoints and UMRS jobs offer
 * actions on `.`. The models are `mergedModelItems`: `list_models` merged
 * with `list_up_models`, `../../lib/models-merge.ts`.)
 *
 * - `id` `bg:<text(id)>`; `group` "bg"; an entry whose `text(id)` is ""
 *   is skipped.
 * - `title`: `text(task_description)`, else (when "") `text(id)`.
 * - `state`: `statusState(text(status))`.
 * - `detail`: `text(id)` when the title is the description, else "".
 * - `right`: `text(status)`.
 *
 * ## `resourceItems(reply)`: `get_resources` → `{ resources: { gpu, cpu, memory, slurm_jobs, hostname } }`
 *
 * In this order (a part whose value is missing or of the wrong type gives
 * no row); `group` "resources", no `state`, `right` "":
 * 1. `cpu` an object with a finite number `percent`: `id`
 *    `resources:cpu`, `title` "CPU", `detail` `<percent>%` and, when
 *    `count` is a finite number, `<count> cores`.
 * 2. `memory` an object with finite numbers `used` and `total`: `id`
 *    `resources:memory`, `title` "Memory", `detail` `<used> / <total> GB`.
 * 3. each object of the array `gpu` that has a finite number `index`:
 *    `id` `resources:gpu<index>`, `title` `GPU <index>`, `detail`
 *    `<utilization>%` when `utilization` is a finite number, then
 *    `<memory_used> / <memory_total> MiB` when both are finite numbers.
 * 4. each object of the array `slurm_jobs` with a `text(job_id)` that is
 *    not "": `id` `resources:slurm:<job_id>`, `title` `text(name)`, else the
 *    job id when the name is ""; `detail` `job <job_id>`; `right`
 *    `text(status)`.
 * Numbers are written with `String(n)` (no rounding here).
 *
 * ## `computeItems(replies)`
 *
 * `modelItems`, `endpointItems`, `jobItems`, `resourceItems` of the
 * replies given, concatenated in that order; an `undefined` reply gives
 * nothing.
 *
 * ## `modelOf(id)`
 *
 * For an id that starts with `models:` and has more after it: the rest.
 * Every other id: `null`.
 *
 * ## 2026-12-24 (next-shell parity wave; audit rows IC-01 to IC-08, C-3)
 *
 * What changed against the rules above:
 * - **Models.** A row's `right` also says `shared` (a grant). A model that
 *   can be chosen offers `.` "set as profile default"; a registry model no
 *   endpoint serves (`startable`) is not enterable and offers `.` "start an
 *   endpoint" (it was chosen like a running one). On the Models page
 *   (`modelPageItems`) the rows are grouped per source, the title is the
 *   name without its `@source`, and the sources whose probe failed are
 *   rows of the group `problems` (Enter: the whole error).
 * - **Endpoints** are `./endpoint.ts`: the served model as the title, the
 *   id and `host:port (backend)` as the detail, status, tier and expiry at
 *   the right; Enter opens the detail page; a last row starts an endpoint.
 * - **This machine** is `./machine.ts`: percentages, units, temperature,
 *   the scheduler's time, partition and nodes, and a state from the classic
 *   thresholds. `resourceItems` is `machineItems`.
 * - `computeSummary(items)`: `2 endpoints`, `5 jobs`, `7 models` for the
 *   prompt row.
 */

import { SEP, type StateKey, plural } from "../../../../r4-console-core/src/render/index";
import { plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { type ProbeProblem, mergeModels } from "../../lib/models-merge";
import { oneLine } from "../sessions/entry";
import { START_ENDPOINT_ID, endpointItems, startEndpointItem } from "./endpoint";
import { machineItems } from "./machine";
import type { PickerGroup, PickerItem } from "./types";

export { endpointItems } from "./endpoint";

/** The sources whose model probe failed (`list_models.problems`). */
export const PROBLEMS_GROUP: PickerGroup = { key: "problems", title: "Sources that failed their probe" };

export const COMPUTE_GROUPS: readonly PickerGroup[] = [
  PROBLEMS_GROUP,
  { key: "models", title: "Models" },
  { key: "endpoints", title: "Endpoints" },
  { key: "jobs", title: "Jobs" },
  { key: "bg", title: "Background jobs (this session)" },
  { key: "resources", title: "This machine" },
];
/** The Models page lists a group per source, in the order of the rows. */
export const MODEL_GROUPS: readonly PickerGroup[] = [PROBLEMS_GROUP];
/** The group of a model that names no source. */
export const OTHER_SOURCE = "other";
export const COMPUTE_EMPTY = "nothing to show yet";
export const MODELS_EMPTY = "no models offered";

export const READY_STATES: ReadonlySet<string> = new Set(["ready", "up", "healthy", "available", "completed", "done", "succeeded"]);
export const RUNNING_STATES: ReadonlySet<string> = new Set(["running", "provisioning", "starting"]);
export const FAILED_STATES: ReadonlySet<string> = new Set(["failed", "error", "unhealthy", "down"]);
export const STOPPED_STATES: ReadonlySet<string> = new Set(["stopped", "cancelled", "canceled", "killed"]);

export interface ComputeReplies {
  models?: unknown;
  /** `list_up_models`: merged into the models (`mergeModels`, O4). */
  up?: unknown;
  endpoints?: unknown;
  /** `get_state`: its `active_endpoints` fill in an endpoint's tier, owner,
   * url and times (`./endpoint.ts`). */
  state?: unknown;
  /** `jobs.durable.list`: the UMRS jobs (group `jobs`). */
  durable?: unknown;
  /** `list_jobs`: this session's background jobs (group `bg`). */
  jobs?: unknown;
  resources?: unknown;
}

/** The actions a durable job row offers (`.` on the row): stop while it
 * has not ended, retry once it failed or stopped, logs always. */
export function durableJobActions(status: string): JobAction[] {
  const state = statusState(status);
  const ended = state === "done" || state === "failed" || state === "stopped";
  const retry = state === "failed" || state === "stopped";
  return [...(ended ? [] : (["stop"] as const)), ...(retry ? (["retry"] as const) : []), "logs"];
}

export type JobAction = "stop" | "retry" | "logs";

type RecordValue = Record<string, unknown>;

function isObject(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

function listOf(value: unknown, key: string): unknown[] {
  const list = field(value, key);
  return Array.isArray(list) ? list : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

function joinParts(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

function addItem(items: PickerItem[], seen: Set<string>, item: PickerItem | null): void {
  if (item === null || seen.has(item.id)) return;
  seen.add(item.id);
  items.push(item);
}

export function statusState(status: string): StateKey {
  const normalized = status.toLowerCase();
  if (READY_STATES.has(normalized)) return "done";
  if (RUNNING_STATES.has(normalized)) return "running";
  if (FAILED_STATES.has(normalized)) return "failed";
  if (STOPPED_STATES.has(normalized)) return "stopped";
  return "waiting";
}

function modelLabel(entry: RecordValue, name: string): string {
  const label = text(entry.label);
  return label !== "" && label !== name ? label : "";
}

/** The source a model is grouped under: its `source`, else the part after
 * `@` of its name, else `OTHER_SOURCE`. */
function sourceOf(entry: RecordValue, name: string): string {
  return text(entry.source) || name.split("@").slice(1).join("@").trim() || OTHER_SOURCE;
}

/** What `.` offers on a model: a model no endpoint serves can be started;
 * any other can be saved as the profile's default (IC-05). */
function modelActions(entry: RecordValue): Pick<PickerItem, "actions" | "enterable"> {
  return entry.startable === true ? { actions: ["start"], enterable: false } : { actions: ["default"] };
}

function modelRight(entry: RecordValue, isCurrent: boolean): string {
  return joinParts([isCurrent ? "current" : "", entry.is_profile_default === true ? "default" : "", entry.shared === true ? "shared" : "", text(entry.status)]);
}

function modelItem(entry: unknown, current: string, bySource = false): PickerItem | null {
  if (!isObject(entry)) return null;
  const name = text(entry.name);
  if (name === "") return null;
  const isCurrent = name === current;
  return {
    id: `models:${name}`,
    group: bySource ? sourceOf(entry, name) : "models",
    title: bySource ? name.split("@")[0] || name : name,
    state: isCurrent ? "done" : statusState(text(entry.status)),
    detail: joinParts([modelLabel(entry, name), bySource ? "" : text(entry.source)]),
    right: modelRight(entry, isCurrent),
    ...modelActions(entry),
  };
}

export function modelItems(reply: unknown, bySource = false): PickerItem[] {
  const current = text(field(reply, "current"));
  const items: PickerItem[] = [];
  const seen = new Set<string>();
  for (const entry of listOf(reply, "models")) addItem(items, seen, modelItem(entry, current, bySource));
  return items;
}

/** One row per source whose probe failed (IC-04): the source, the error. */
export function problemItems(problems: readonly ProbeProblem[]): PickerItem[] {
  return problems.map((problem, index) => ({
    id: `problems:${index}:${oneLine(problem.source)}`,
    group: PROBLEMS_GROUP.key,
    title: oneLine(problem.source) || "a source",
    state: "failed" as const,
    detail: oneLine(problem.error) || "its probe failed",
    right: "",
  }));
}

/** The source and the error of a problem row (`problems:<n>:<source>`), from
 * the items on screen; null for any other id. */
export function problemOf(id: string, items: readonly PickerItem[]): { source: string; error: string } | null {
  if (!id.startsWith(`${PROBLEMS_GROUP.key}:`)) return null;
  const item = items.find((one) => one.id === id);
  return item === undefined ? null : { source: item.title, error: item.detail };
}

function jobItem(entry: unknown): PickerItem | null {
  if (!isObject(entry)) return null;
  const id = text(entry.id);
  if (id === "") return null;
  const description = text(entry.task_description);
  return {
    id: `bg:${id}`,
    group: "bg",
    title: description === "" ? id : description,
    state: statusState(text(entry.status)),
    detail: description === "" ? "" : id,
    right: plainStatus(text(entry.status)),
    // 2026-12-30 (UX review persona-12): the row answered neither Enter nor
    // `.`; `get_job` reads a session's job by id as it reads a UMRS one.
    actions: sessionJobActions(text(entry.status)),
  };
}

/** `.` on a job the agent started in this session: its page, the end of
 * its output (`get_job_log`) and, while it runs, stop (`stop_job`). */
export function sessionJobActions(status: string): string[] {
  return statusState(status) === "running" ? ["open", "log", "stop"] : ["open", "log"];
}

/** The job id of a session job row (`bg:<id>`), else null. */
export function sessionJobOf(id: string): string | null {
  return id.startsWith("bg:") && id.length > "bg:".length ? id.slice("bg:".length) : null;
}

/** The job a Compute row opens: a UMRS job's or a session job's id. */
export function jobOfRow(id: string): string | null {
  return durableJobOf(id) ?? sessionJobOf(id);
}

export function jobItems(reply: unknown): PickerItem[] {
  const items: PickerItem[] = [];
  const seen = new Set<string>();
  for (const entry of listOf(reply, "jobs")) addItem(items, seen, jobItem(entry));
  return items;
}

function durableItem(entry: unknown): PickerItem | null {
  if (!isObject(entry)) return null;
  const id = text(entry.job_id);
  if (id === "") return null;
  const status = text(entry.status);
  return {
    id: `jobs:${id}`,
    group: "jobs",
    title: id,
    state: statusState(status),
    detail: joinParts([text(entry.job_type), text(entry.venue)]),
    right: plainStatus(status),
    actions: durableJobActions(status),
  };
}

/** The rows of `jobs.durable.list` (`{ jobs: [{ job_id, job_type, venue,
 * status }] }`): Enter opens the job's viewer (attempts and traces), `.`
 * its actions (2026-12-04, O1). */
export function durableJobItems(reply: unknown): PickerItem[] {
  const items: PickerItem[] = [];
  const seen = new Set<string>();
  for (const entry of listOf(reply, "jobs")) addItem(items, seen, durableItem(entry));
  return items;
}

/** The job id of a durable job row (`jobs:<id>`), else null. */
export function durableJobOf(id: string): string | null {
  return id.startsWith("jobs:") && id.length > "jobs:".length ? id.slice("jobs:".length) : null;
}

/** The endpoint id of an endpoint row (`endpoints:<id>`), else null. */
export function endpointOf(id: string): string | null {
  return id.startsWith("endpoints:") && id.length > "endpoints:".length ? id.slice("endpoints:".length) : null;
}

/** The machine rows (`./machine.ts`); the name the first page gave them. */
export const resourceItems = machineItems;

/** Why the model list is empty, for the page's empty row (IC-04): the
 * first probe problem, else "". */
export function modelsEmptyReason(models: unknown, up: unknown): string {
  return oneLine(mergeModels({ models, up }).empty);
}

/** The Models page: the probe problems, then the models grouped per source
 * (IC-04, IC-08, slash A14). */
export function modelPageItems(models: unknown, up: unknown): PickerItem[] {
  const merged = mergeModels({ models, up });
  return [...problemItems(merged.problems), ...modelItems(merged, true)];
}

/** The model rows of `list_models` merged with `list_up_models` (O4). */
export function mergedModelItems(models: unknown, up: unknown): PickerItem[] {
  return modelItems(mergeModels({ models, up }));
}

/** `now` (epoch ms) is what an endpoint's expiry is counted from. */
export function computeItems(replies: ComputeReplies, now = 0): PickerItem[] {
  const merged = mergeModels({ models: replies.models, up: replies.up });
  return [
    ...problemItems(merged.problems),
    ...modelItems(merged),
    ...endpointItems(replies.endpoints, now, replies.state),
    startEndpointItem(),
    ...durableJobItems(replies.durable),
    ...jobItems(replies.jobs),
    ...machineItems(replies.resources),
  ];
}

/** `2 endpoints`, `5 jobs`, `7 models`: the counts of the page whatever
 * its scroll (IC-07), the scarce thing first; a count of 0 is left out,
 * and so is the row that starts an endpoint. */
export function computeSummary(items: readonly PickerItem[]): string[] {
  const count = (group: string): number => items.filter((item) => item.group === group && item.extra !== true).length;
  const parts = [
    [count("endpoints"), "endpoint", "endpoints"],
    [count("jobs") + count("bg"), "job", "jobs"],
    [count("models"), "model", "models"],
  ] as const;
  return parts.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
}

export function modelOf(id: string): string | null {
  if (!id.startsWith("models:")) return null;
  const name = id.slice("models:".length);
  return name === "" ? null : name;
}
