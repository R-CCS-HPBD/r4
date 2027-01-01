/**
 * "This machine" on the Compute page (next-shell parity wave, 2026-12-24;
 * audit row IC-06, chat row G31): the host's CPU, memory, GPUs and its
 * scheduler jobs from `get_resources`. Pure; never throws.
 *
 * The classic resource monitor (`../../lib/resource-monitor.ts`) drew
 * `GPU0 42% · mem 12GB/80GB · 61C`, `RAM 64% (41GB/64GB)` and
 * `job 123 fit · running · 01:02:03 · gpu`, coloured at 80 % and 95 %. The
 * first Compute page drew the raw numbers only (`0.31%` had no unit of
 * memory, no temperature, no host name, no partition) and no severity.
 * The formatters and the thresholds here are the classic ones.
 *
 * ## `machineItems(reply)`: `get_resources` → `{ resources: { cpu, memory, gpu, slurm_jobs, hostname } }`
 *
 * `group` "resources"; no row is enterable (a machine row only informs).
 * A part whose value is missing or of the wrong type gives no row.
 * 1. `cpu.percent` finite: `CPU`, detail `31%` and `64 cores`.
 * 2. `memory`: `Memory`, detail `64%` (when `percent` is finite, else from
 *    used / total) and `41GB / 64GB`.
 * 3. each `gpu[]` with a finite `index`: `GPU <index>`, detail `42%`,
 *    `mem 12GB / 80GB` (nvidia-smi reports MiB) and `61C`.
 * 4. each `slurm_jobs[]` with a job id: title the name (else the id),
 *    detail `job <id>`, the time, the partition and the nodes; `right` the
 *    status; `state` of the status.
 * The state of rows 1 to 3 is the load: below 80 % `waiting` (a dim mark:
 * a healthy machine is quiet), from 80 % `blocked` with `right` "high",
 * from 95 % `failed` with `right` "critical". A GPU is as loaded as the
 * higher of its utilization and its memory.
 *
 * `machineHost(reply)`: `resources.hostname`, one line, or "".
 * `machineSummary(reply)`: `CPU 31% · RAM 64%` for the `/status` row.
 */

import { type StateKey, SEP, plural } from "../../../../r4-console-core/src/render/index";
import { colorFor, fmtGpuMem, fmtRamGB } from "../../lib/resource-monitor";
import { oneLine } from "../sessions/entry";
import type { PickerItem } from "./types";

type Rec = Record<string, unknown>;

/** What the right column says of a loaded part. */
export const LOAD_WORD = { yellow: "high", red: "critical", green: "" } as const;
const LOAD_STATE: Readonly<Record<keyof typeof LOAD_WORD, StateKey>> = { green: "waiting", yellow: "blocked", red: "failed" };

const RUNNING_JOB: ReadonlySet<string> = new Set(["running", "r", "completing", "cg"]);
const FAILED_JOB: ReadonlySet<string> = new Set(["failed", "f", "timeout", "to", "node_fail", "nf", "out_of_memory", "oom"]);

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

function join(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

function resourcesOf(reply: unknown): Rec {
  return isRec(reply) && isRec(reply.resources) ? reply.resources : {};
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A percentage as the user reads it: `31%`, never `31.04%`. */
function pct(value: number): string {
  return `${Math.round(value)}%`;
}

/** One machine row with the state and the word of its load. */
function loadRow(id: string, title: string, detail: string, load: number | null): PickerItem {
  const level = colorFor(load);
  return { id: `resources:${id}`, group: "resources", title, detail, right: LOAD_WORD[level], state: LOAD_STATE[level], enterable: false };
}

function cpuItem(value: unknown): PickerItem | null {
  if (!isRec(value) || !finite(value.percent)) return null;
  const cores = finite(value.count) ? `${value.count} cores` : "";
  return loadRow("cpu", "CPU", join([pct(value.percent), cores]), value.percent);
}

/** The memory in use as a percentage: the reported one, else used / total. */
function memoryPercent(value: Rec): number | null {
  if (finite(value.percent)) return value.percent;
  return finite(value.used) && finite(value.total) && value.total > 0 ? (value.used / value.total) * 100 : null;
}

function memoryItem(value: unknown): PickerItem | null {
  if (!isRec(value)) return null;
  const percent = memoryPercent(value);
  const amounts = finite(value.used) && finite(value.total) ? `${fmtRamGB(value.used)} / ${fmtRamGB(value.total)}` : "";
  if (percent === null && amounts === "") return null;
  return loadRow("memory", "Memory", join([percent === null ? "" : pct(percent), amounts]), percent);
}

function gpuMemory(value: Rec): { words: string; percent: number | null } {
  const used = value.memory_used;
  const total = value.memory_total;
  if (!finite(used)) return { words: "", percent: null };
  if (!finite(total) || total <= 0) return { words: `mem ${fmtGpuMem(used)}`, percent: null };
  return { words: `mem ${fmtGpuMem(used)} / ${fmtGpuMem(total)}`, percent: (used / total) * 100 };
}

/** The higher of a GPU's use and its memory percent; null when it gave neither. */
function gpuLoad(use: number | null, memory: number | null): number | null {
  if (use === null && memory === null) return null;
  return Math.max(use ?? 0, memory ?? 0);
}

function gpuItem(value: unknown): PickerItem | null {
  if (!isRec(value) || !finite(value.index)) return null;
  const use = finite(value.utilization) ? value.utilization : null;
  const memory = gpuMemory(value);
  const heat = finite(value.temperature) ? `${Math.round(value.temperature)}C` : "";
  return loadRow(`gpu${value.index}`, `GPU ${value.index}`, join([use === null ? "" : pct(use), memory.words, heat]), gpuLoad(use, memory.percent));
}

function jobState(status: string): StateKey {
  const word = status.toLowerCase();
  if (RUNNING_JOB.has(word)) return "running";
  return FAILED_JOB.has(word) ? "failed" : "waiting";
}

/** `2 nodes` for a count; a node list is shown as it is. */
function nodesText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return plural(value, "node", "nodes");
  const words = text(value);
  return /^\d+$/u.test(words) ? plural(Number(words), "node", "nodes") : words;
}

function schedulerItem(value: unknown): PickerItem | null {
  if (!isRec(value)) return null;
  const id = text(value.job_id);
  if (id === "") return null;
  const name = text(value.name);
  const status = text(value.status);
  return {
    id: `resources:slurm:${id}`,
    group: "resources",
    title: name === "" ? id : name,
    detail: join([`job ${id}`, text(value.time), text(value.partition), nodesText(value.nodes)]),
    right: status,
    state: jobState(status),
    enterable: false,
  };
}

export function machineItems(reply: unknown): PickerItem[] {
  const resources = resourcesOf(reply);
  const parts = [cpuItem(resources.cpu), memoryItem(resources.memory), ...listOf(resources.gpu).map(gpuItem), ...listOf(resources.slurm_jobs).map(schedulerItem)];
  const seen = new Set<string>();
  return parts.filter((item): item is PickerItem => {
    if (item === null || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/** The host's name, or "". */
export function machineHost(reply: unknown): string {
  return text(resourcesOf(reply).hostname);
}

/** `CPU 31% · RAM 64%`, and how loaded the worse of the two is. */
export function machineSummary(reply: unknown): { words: string; level: keyof typeof LOAD_WORD } {
  const resources = resourcesOf(reply);
  const cpu = isRec(resources.cpu) && finite(resources.cpu.percent) ? resources.cpu.percent : null;
  const ram = isRec(resources.memory) ? memoryPercent(resources.memory) : null;
  const words = join([cpu === null ? "" : `CPU ${pct(cpu)}`, ram === null ? "" : `RAM ${pct(ram)}`]);
  return { words, level: colorFor(Math.max(cpu ?? 0, ram ?? 0)) };
}
