/**
 * One model list out of the three sources the classic model picker reads
 * (shell2 parity O4, 2026-12-04): `list_models` (the profile's and the
 * gateway's models, `{ models, current, problems }`), `list_up_models` (the
 * models served right now, `{ models: [{ name, label, running }],
 * session_model }`) and `list_stoppable_endpoints` (`{ endpoints: [{ id,
 * label, status }] }`). Until 2026-12-04 the shell2 Models page read
 * `list_models` alone, so a model served on an endpoint of this session was
 * not offered.
 *
 * Pure: the replies in, one `list_models`-shaped reply out
 * (`{ models: [{ name, label, source, status }], current, empty }`), so the
 * page's parser (`pages/compute.ts` `modelItems`) reads it unchanged.
 *
 * Rules:
 * - The current model (`list_models.current`, else `session_model`) is
 *   listed first.
 * - A name is listed once; the first source wins (list_models, then up
 *   models, then endpoints).
 * - A bare name (`m`) is skipped when a qualified twin (`<provider>/m`) is
 *   listed: the gateway lists both for one model.
 * - `empty` is why there is no model, when there is none: the first of
 *   `list_models.problems`; "" else.
 */

type Rec = Record<string, unknown>;

export interface MergedModel {
  name: string;
  label: string;
  source: string;
  status: string;
}

export interface MergedModels {
  models: MergedModel[];
  current: string;
  empty: string;
}

export interface ModelSources {
  models?: unknown;
  up?: unknown;
  endpoints?: unknown;
}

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

function fromModels(row: Rec): MergedModel {
  return { name: str(row.name), label: str(row.label), source: str(row.source), status: str(row.status) };
}

function fromUp(row: Rec): MergedModel {
  return { name: str(row.name), label: str(row.label), source: "served", status: row.running === false ? "stopped" : "running" };
}

function fromEndpoint(row: Rec): MergedModel {
  return { name: str(row.id), label: str(row.label), source: "endpoint", status: str(row.status) };
}

/** A bare name whose qualified twin (`x/name`) is in `names`. */
function hasTwin(name: string, names: readonly string[]): boolean {
  return !name.includes("/") && names.some((other) => other.endsWith(`/${name}`));
}

function firstProblem(reply: unknown): string {
  const problems = rec(reply)?.problems;
  return Array.isArray(problems) ? str(problems.find((one) => str(one) !== "")) : "";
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
  const first = models.filter((one) => one.name === current);
  return { models: [...first, ...models.filter((one) => one.name !== current)], current, empty: models.length === 0 ? firstProblem(sources.models) : "" };
}
