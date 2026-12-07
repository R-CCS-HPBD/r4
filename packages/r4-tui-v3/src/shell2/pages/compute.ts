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
 */

import { SEP, type StateKey } from "../../../../r4-console-core/src/render/index";
import { mergeModels } from "../../lib/models-merge";
import { oneLine } from "../sessions/entry";
import type { PickerGroup, PickerItem } from "./types";

export const COMPUTE_GROUPS: readonly PickerGroup[] = [
  { key: "models", title: "Models" },
  { key: "endpoints", title: "Endpoints" },
  { key: "jobs", title: "Jobs" },
  { key: "bg", title: "Background jobs (this session)" },
  { key: "resources", title: "This machine" },
];
export const MODEL_GROUPS: readonly PickerGroup[] = [{ key: "models", title: "Models" }];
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

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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

function modelItem(entry: unknown, current: string): PickerItem | null {
  if (!isObject(entry)) return null;
  const name = text(entry.name);
  if (name === "") return null;
  const status = text(entry.status);
  const isCurrent = name === current;
  return {
    id: `models:${name}`,
    group: "models",
    title: name,
    state: isCurrent ? "done" : statusState(status),
    detail: joinParts([modelLabel(entry, name), text(entry.source)]),
    right: joinParts([isCurrent ? "current" : "", entry.is_profile_default === true ? "default" : "", status]),
  };
}

export function modelItems(reply: unknown): PickerItem[] {
  const current = text(field(reply, "current"));
  const items: PickerItem[] = [];
  const seen = new Set<string>();
  for (const entry of listOf(reply, "models")) addItem(items, seen, modelItem(entry, current));
  return items;
}

function endpointItem(entry: unknown): PickerItem | null {
  if (!isObject(entry)) return null;
  const id = text(entry.id);
  if (id === "") return null;
  const label = text(entry.label);
  return {
    id: `endpoints:${id}`,
    group: "endpoints",
    title: label === "" ? id : label,
    state: statusState(text(entry.status)),
    detail: label === "" ? "" : id,
    right: text(entry.status),
    enterable: false,
    actions: ["stop"],
  };
}

export function endpointItems(reply: unknown): PickerItem[] {
  const items: PickerItem[] = [];
  const seen = new Set<string>();
  for (const entry of listOf(reply, "endpoints")) addItem(items, seen, endpointItem(entry));
  return items;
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
    right: text(entry.status),
    enterable: false,
  };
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
    right: status,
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

function cpuItem(value: unknown): PickerItem | null {
  if (!isObject(value)) return null;
  const percent = value.percent;
  if (!finite(percent)) return null;
  const parts = [`${percent}%`];
  const count = value.count;
  if (finite(count)) parts.push(`${count} cores`);
  return { id: "resources:cpu", group: "resources", title: "CPU", detail: joinParts(parts), right: "" };
}

function memoryItem(value: unknown): PickerItem | null {
  if (!isObject(value)) return null;
  const used = value.used;
  const total = value.total;
  if (!finite(used) || !finite(total)) return null;
  return { id: "resources:memory", group: "resources", title: "Memory", detail: `${used} / ${total} GB`, right: "" };
}

function gpuItem(value: unknown): PickerItem | null {
  if (!isObject(value)) return null;
  const index = value.index;
  if (!finite(index)) return null;
  const parts: string[] = [];
  const utilization = value.utilization;
  if (finite(utilization)) parts.push(`${utilization}%`);
  const used = value.memory_used;
  const total = value.memory_total;
  if (finite(used) && finite(total)) parts.push(`${used} / ${total} MiB`);
  return { id: `resources:gpu${index}`, group: "resources", title: `GPU ${index}`, detail: joinParts(parts), right: "" };
}

function schedulerItem(value: unknown): PickerItem | null {
  if (!isObject(value)) return null;
  const id = text(value.job_id);
  if (id === "") return null;
  const name = text(value.name);
  return {
    id: `resources:slurm:${id}`,
    group: "resources",
    title: name === "" ? id : name,
    detail: `job ${id}`,
    right: text(value.status),
  };
}

export function resourceItems(reply: unknown): PickerItem[] {
  const resources = field(reply, "resources");
  const items: PickerItem[] = [];
  const seen = new Set<string>();
  addItem(items, seen, cpuItem(field(resources, "cpu")));
  addItem(items, seen, memoryItem(field(resources, "memory")));
  for (const gpu of listOf(resources, "gpu")) addItem(items, seen, gpuItem(gpu));
  for (const job of listOf(resources, "slurm_jobs")) addItem(items, seen, schedulerItem(job));
  // A machine row only informs: Enter is not named for it (2026-12-04, PG1).
  return items.map((item) => ({ ...item, enterable: false }));
}

/** The model rows of `list_models` merged with `list_up_models` (O4). */
export function mergedModelItems(models: unknown, up: unknown): PickerItem[] {
  return modelItems(mergeModels({ models, up }));
}

export function computeItems(replies: ComputeReplies): PickerItem[] {
  return [
    ...mergedModelItems(replies.models, replies.up),
    ...endpointItems(replies.endpoints),
    ...durableJobItems(replies.durable),
    ...jobItems(replies.jobs),
    ...resourceItems(replies.resources),
  ];
}

export function modelOf(id: string): string | null {
  if (!id.startsWith("models:")) return null;
  const name = id.slice("models:".length);
  return name === "" ? null : name;
}
