/**
 * One model list out of the three sources the classic model picker reads
 * (shell2 parity O4, 2026-12-04): `list_models` (the profile's and the
 * gateway's models, `{ models, current, problems }`), `list_up_models` (the
 * registry models an endpoint can serve, `{ models: [{ name, source, label,
 * running }], session_model }`) and `list_stoppable_endpoints`
 * (`{ endpoints: [{ id, label, status }] }`). Until 2026-12-04 the shell2
 * Models page read `list_models` alone, so a model served on an endpoint of
 * this session was not offered.
 *
 * Pure: the replies in, one `list_models`-shaped reply out
 * (`{ models: [{ name, label, source, status, … }], current, empty,
 * problems }`), so the page's parser (`pages/compute.ts` `modelItems`) reads
 * it unchanged.
 *
 * Rules:
 * - The current model (`list_models.current`, else `session_model`) is
 *   listed first.
 * - A name is listed once; the first source wins (list_models, then up
 *   models, then endpoints).
 * - A bare name (`m`) is skipped when a qualified twin is listed: `m@source`
 *   (a source's routable row, as the classic picker's `qualifiedBares`) or
 *   `<provider>/m`. Picking the bare twin sends a name no source routes.
 * - `problems` are the sources whose probe failed (`list_models.problems`,
 *   `{ source, error }` each); `empty` is why there is no model when there
 *   is none: the first problem as `source: error`; "" else.
 *
 * Corrected 2026-12-24 (next-shell parity wave, audit rows IC-04, IC-05,
 * C-3, slash A14):
 * - `problems` are objects on the wire. They were read as strings, so
 *   `empty` was always "" and no page could say why a source had no model.
 * - `is_profile_default` was dropped, so no row ever said `default`.
 * - A registry row that is not running was listed as `source: "served"` and
 *   chosen like a running model (`set_model` to a model nobody serves). It is
 *   `startable` now: the page offers "start an endpoint", not Enter.
 * - The twin rule knew only `<provider>/m`; the sources' rows are `m@source`.
 */

type Rec = Record<string, unknown>;

export interface MergedModel {
  name: string;
  label: string;
  source: string;
  status: string;
  /** The profile's saved default (`ModelRow.is_profile_default`); absent: not. */
  is_profile_default?: boolean;
  /** Offered through a grant (`visibility_source: "grant"`); absent: not. */
  shared?: boolean;
  /** A registry model no endpoint serves now: it can be started, not chosen. */
  startable?: boolean;
}

/** One source whose model probe failed. */
export interface ProbeProblem {
  source: string;
  error: string;
}

export interface MergedModels {
  models: MergedModel[];
  current: string;
  empty: string;
  problems: ProbeProblem[];
}

export interface ModelSources {
  models?: unknown;
  up?: unknown;
  endpoints?: unknown;
}

/** The source of a registry row that names none. */
export const REGISTRY_SOURCE = "registry";

function rec(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function rows(reply: unknown, key: string): Rec[] {
  const list = rec(reply)?.[key];
  return Array.isArray(list) ? list.map(rec).filter((row): row is Rec => row !== undefined) : [];
}

/** The flags of a `list_models` row, each present only when it is set. */
function flags(row: Rec): Pick<MergedModel, "is_profile_default" | "shared"> {
  return {
    ...(row.is_profile_default === true ? { is_profile_default: true } : {}),
    ...(str(row.visibility_source) === "grant" ? { shared: true } : {}),
  };
}

function fromModels(row: Rec): MergedModel {
  return { name: str(row.name), label: str(row.label), source: str(row.source), status: str(row.status), ...flags(row) };
}

function fromUp(row: Rec): MergedModel {
  const base = { name: str(row.name), label: str(row.label), source: str(row.source) || REGISTRY_SOURCE };
  return row.running === false ? { ...base, status: "stopped", startable: true } : { ...base, status: "running" };
}

function fromEndpoint(row: Rec): MergedModel {
  return { name: str(row.id), label: str(row.label), source: "endpoint", status: str(row.status) };
}

/** A bare name whose qualified twin (`name@source`, `provider/name`) is in `names`. */
function hasTwin(name: string, names: readonly string[]): boolean {
  if (name.includes("/") || name.includes("@")) return false;
  return names.some((other) => other.endsWith(`/${name}`) || other.startsWith(`${name}@`));
}

/** One entry of `problems`: an object of the wire, or a bare string. */
function problemOf(entry: unknown): ProbeProblem | null {
  if (typeof entry === "string") return entry.trim() === "" ? null : { source: "", error: entry.trim() };
  const row = rec(entry);
  if (row === undefined) return null;
  const problem = { source: str(row.source), error: str(row.error) };
  return problem.source === "" && problem.error === "" ? null : problem;
}

/** The sources of `list_models` whose probe failed, in the order given. */
export function probeProblems(reply: unknown): ProbeProblem[] {
  const list = rec(reply)?.problems;
  if (!Array.isArray(list)) return [];
  return list.map(problemOf).filter((one): one is ProbeProblem => one !== null);
}

/** `source: error`, or the part there is. */
export function problemText(problem: ProbeProblem): string {
  return [problem.source, problem.error].filter((part) => part !== "").join(": ");
}

/** The three replies as one model list (see the module header). */
export function mergeModels(sources: ModelSources): MergedModels {
  const all = [...rows(sources.models, "models").map(fromModels), ...rows(sources.up, "models").map(fromUp), ...rows(sources.endpoints, "endpoints").map(fromEndpoint)];
  const names = all.map((one) => one.name);
  const seen = new Set<string>();
  const models = all.filter((one) => {
    if (one.name === "" || seen.has(one.name) || hasTwin(one.name, names)) return false;
    seen.add(one.name);
    return true;
  });
  const current = str(rec(sources.models)?.current) || str(rec(sources.up)?.session_model);
  const problems = probeProblems(sources.models);
  const first = models.filter((one) => one.name === current);
  const empty = models.length === 0 && problems[0] !== undefined ? problemText(problems[0]) : "";
  return { models: [...first, ...models.filter((one) => one.name !== current)], current, empty, problems };
}
