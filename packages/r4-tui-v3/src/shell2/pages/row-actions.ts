/**
 * The actions of a picker row (`.` with an empty filter; shell2 parity O1,
 * O2, 2026-12-04): a UMRS job row offers stop, retry and logs; an endpoint
 * row offers stop. The classic Work pane had them (`x`, `R`, `l`) and the
 * classic `/endpoint down` picker; shell2's Compute page had none.
 *
 * Pure: a row in, the rows of the "Actions" page out; an action row's id
 * back to what it does. Stopping an endpoint shuts its model down for
 * everyone who uses it, so its row says so; stopping it, or a job, asks once
 * more (the classic picker's confirm step; 2026-12-25).
 *
 * 2026-12-24 (next-shell parity wave): one table (`ACTIONS`) for every
 * verb, and the verbs the pages lacked:
 * - a model: `default` (save it as the profile's default, IC-05), `start`
 *   (an endpoint for a registry model nobody serves, IC-03);
 * - the sandbox page: `on`, `off`, `default-on`, `default-off` (IC-16);
 * - a project: `status`, `register`, `delete` (IC-28). Deleting asks once
 *   more: its row opens two rows, `keep` first, so one Enter never deletes;
 * - the `/status` page: where its blocks are changed (`/source`,
 *   `/connect`, `/governance`, `/web`, Compute, Models, Settings; IC-11,
 *   IC-12) and the authorization check (slash A19).
 * A document page has no selected row, so its verbs belong to the page: the
 * controller hands `pageActionRow(group, id, verbs)` to `rowActionItems`.
 */

import { SEP } from "../../../../r4-console-core/src/render/index";
import { KEEP_LABEL, questionOf } from "../menu/confirm";
import type { PageId, PickerGroup, PickerItem } from "./types";

/** The Identity row's label. A constant, never the literal beside a `:` or a
 * `,`: `tests/source-health-keyless.test.ts` reads that shape anywhere in
 * `src/` as a request header (2026-12-25). */
export const AUTHZ_LABEL = "authorization";

export const ACTION_GROUPS: readonly PickerGroup[] = [{ key: "actions", title: "Actions" }];
export const ACTIONS_EMPTY = "this row has no action";

/** The slash commands an action dispatches (the classic ones). */
export const ACTION_SLASH = {
  "jobs:stop": "/job cancel",
  "jobs:retry": "/job retry",
  "endpoints:stop": "/endpoint down",
  "models:start": "/endpoint up",
} as const;

export type DefinitionVerb = "run" | "code" | "next" | "previous" | "export";

export type RowAction =
  /** A companion command through `dispatch_slash_command`; its first
   * output line is the toast. */
  | { kind: "slash"; command: string; done: string }
  | { kind: "view"; verb: "logs"; taskId: string }
  /** A bridge call; `reload` names what the answer changes. */
  | { kind: "rpc"; method: string; params: Record<string, unknown>; done: string; failed: string }
  /** A typed line through the command layer (it opens another surface). */
  | { kind: "line"; line: string }
  | { kind: "page"; page: PageId }
  /** A project's status page. */
  | { kind: "project-status"; project: string }
  /** The authorization check of `/health authz`, shown on `/status`. */
  | { kind: "authz" }
  /** A verb of the workflow definition page (2026-12-25, WJ-12, WJ-16). */
  | { kind: "definition"; verb: DefinitionVerb }
  /** The end of a session job's output, in the log viewer (2026-12-30). */
  | { kind: "job-log"; jobId: string }
  /** Stop a job the agent started in this session (`stop_job`). */
  | { kind: "stop-job"; jobId: string }
  /** Ask once more: the two rows to choose from. */
  | { kind: "confirm"; items: PickerItem[] }
  /** The first row of a confirmation: nothing happens. */
  | { kind: "keep" };

interface ActionSpec {
  /** The verb. */
  title: string;
  /** What it acts on and what it costs. */
  detail: (id: string) => string;
  /** The right column: how it is confirmed, or where it goes; "" by default. */
  right?: string;
  act: (id: string) => RowAction;
}

const slash = (key: keyof typeof ACTION_SLASH) => (id: string): RowAction => {
  const command = `${ACTION_SLASH[key]} ${id}`;
  return { kind: "slash", command, done: `${command}: sent` };
};

const line = (text: string) => (): RowAction => ({ kind: "line", line: text });
const page = (id: PageId) => (): RowAction => ({ kind: "page", page: id });

const definition = (verb: DefinitionVerb) => (): RowAction => ({ kind: "definition", verb });

function sandboxSet(mode: "on" | "off", asDefault: boolean): () => RowAction {
  const params = asDefault ? { mode, default: true } : { mode };
  const done = asDefault ? `sandbox ${mode}${SEP}default for new sessions` : `sandbox ${mode}`;
  return () => ({ kind: "rpc", method: "session.sandbox_set", params, done, failed: "sandbox not changed" });
}

function confirmRows(group: string, id: string): PickerItem[] {
  return [
    { id: `actions:${group}:keep:${id}`, group: "actions", title: KEEP_LABEL, detail: id, right: "" },
    { id: `actions:${group}:erase:${id}`, group: "actions", title: "delete", detail: `${id}: it cannot be undone`, right: "enter confirms", wrap: true },
  ];
}

// 2026-12-30 (UX review rubric-06, decision D5): the row that confirms has
// `wrap`, so what it will do is read whole in a page beside the chat too.
/** 2026-12-24: the title is the verb alone and the words are the detail.
 * The title column is a third of the page at most, so `stop endpoint
 * <id>` was cut to `stop…` on a page beside the chat. */
const ACTIONS_NOTE = "asks first";
/** 2026-12-25: a stop asks once more, as in Tasks and the viewers, with the
 * question of the one table (`menu/confirm.ts`). */
function askRows(group: string, id: string, call: string): PickerItem[] {
  return [
    { id: `actions:${group}:keep:${id}`, group: "actions", title: KEEP_LABEL, detail: id, right: "" },
    { id: `actions:${group}:stop-now:${id}`, group: "actions", title: "stop", detail: questionOf(call) ?? id, right: "enter confirms", wrap: true },
  ];
}
/** Stopping a session job asks once and says what it ends (decision D5). */
function stopJobRows(id: string): PickerItem[] {
  return [
    { id: `actions:bg:keep:${id}`, group: "actions", title: KEEP_LABEL, detail: id, right: "" },
    { id: `actions:bg:stop-now:${id}`, group: "actions", title: "stop", detail: `job ${id}: its process is ended`, right: "enter confirms", wrap: true },
  ];
}

const ACTIONS: Readonly<Record<string, ActionSpec>> = {
  "jobs:stop": { title: "stop", detail: (id) => `job ${id}`, right: ACTIONS_NOTE, act: (id) => ({ kind: "confirm", items: askRows("jobs", id, ACTION_SLASH["jobs:stop"]) }) },
  "jobs:stop-now": { title: "stop", detail: (id) => `job ${id}`, act: slash("jobs:stop") },
  "jobs:keep": { title: KEEP_LABEL, detail: (id) => id, act: () => ({ kind: "keep" }) },
  "jobs:retry": { title: "retry", detail: (id) => `job ${id}`, act: slash("jobs:retry") },
  "jobs:logs": { title: "logs", detail: (id) => `job ${id}: attempts, traces`, act: (id) => ({ kind: "view", verb: "logs", taskId: `job:${id}` }) },
  // 2026-12-30 (persona-12): a job the agent started in this session.
  "bg:open": { title: "open", detail: (id) => `job ${id}: its state; log and stop are there too`, act: (id) => ({ kind: "view", verb: "logs", taskId: `job:${id}` }) },
  "bg:log": { title: "log", detail: (id) => `job ${id}: the end of its output`, act: (id) => ({ kind: "job-log", jobId: id }) },
  "bg:stop": { title: "stop", detail: (id) => `job ${id}`, right: ACTIONS_NOTE, act: (id) => ({ kind: "confirm", items: stopJobRows(id) }) },
  "bg:stop-now": { title: "stop", detail: (id) => `job ${id}`, act: (id) => ({ kind: "stop-job", jobId: id }) },
  "bg:keep": { title: KEEP_LABEL, detail: (id) => id, act: () => ({ kind: "keep" }) },
  "endpoints:stop": { title: "stop", detail: (id) => `endpoint ${id}: its model goes down`, right: ACTIONS_NOTE, act: (id) => ({ kind: "confirm", items: askRows("endpoints", id, ACTION_SLASH["endpoints:stop"]) }) },
  "endpoints:stop-now": { title: "stop", detail: (id) => `endpoint ${id}`, act: slash("endpoints:stop") },
  "endpoints:keep": { title: KEEP_LABEL, detail: (id) => id, act: () => ({ kind: "keep" }) },
  "models:default": {
    title: "set as default",
    detail: (id) => `${id}: the profile's model for new sessions`,
    right: "saved",
    act: (id) => ({ kind: "rpc", method: "set_model", params: { model: id, persist_default: true }, done: `profile default: ${id}`, failed: "profile default not saved" }),
  },
  "models:start": { title: "start endpoint", detail: (id) => `for ${id}: it uses node hours`, right: "enter confirms", act: slash("models:start") },
  "sandbox:on": { title: "turn on", detail: () => "this session only", act: sandboxSet("on", false) },
  "sandbox:off": { title: "turn off", detail: () => "this session only", act: sandboxSet("off", false) },
  "sandbox:default-on": { title: "on by default", detail: () => "and new sessions", right: "saved", act: sandboxSet("on", true) },
  "sandbox:default-off": { title: "off by default", detail: () => "and new sessions", right: "saved", act: sandboxSet("off", true) },
  "projects:status": { title: "status", detail: (id) => `what the server knows of ${id}`, act: (id) => ({ kind: "project-status", project: id }) },
  "projects:register": {
    title: "register",
    detail: (id) => `${id} on the server`,
    right: "enter confirms",
    act: (id) => ({ kind: "rpc", method: "project_register", params: { project_id: id }, done: `registered ${id}`, failed: `${id} not registered` }),
  },
  "projects:delete": { title: "delete", detail: (id) => id, right: "asks once more", act: (id) => ({ kind: "confirm", items: confirmRows("projects", id) }) },
  "projects:erase": {
    title: "delete",
    detail: (id) => id,
    act: (id) => ({ kind: "rpc", method: "project_delete", params: { project_id: id }, done: `deleted project ${id}`, failed: `${id} not deleted` }),
  },
  "projects:keep": { title: KEEP_LABEL, detail: (id) => id, act: () => ({ kind: "keep" }) },
  "definition:run": { title: "run", detail: () => "fill in its parameters", right: "key r", act: definition("run") },
  "definition:code": { title: "code", detail: () => "read a registered file", right: "key c", act: definition("code") },
  "definition:next": { title: "next version", detail: () => "in the page's list", right: "key v", act: definition("next") },
  "definition:previous": { title: "previous version", detail: () => "in the page's list", right: "key V", act: definition("previous") },
  "definition:export": { title: "export", detail: () => "save it here as a verified zip", act: definition("export") },
  "status:sources": { title: "sources", detail: () => "switch, add, check again", right: "/source", act: line("/source") },
  "status:connect": { title: "sign in", detail: () => "or change the connection", right: "/connect", act: line("/connect") },
  "status:governance": { title: "quota", detail: () => "ownership and audit", right: "/governance", act: line("/governance") },
  "status:web": { title: "web access", detail: () => "of this session", right: "/web", act: line("/web") },
  "status:compute": { title: "compute", detail: () => "endpoints, jobs, this machine", right: "page", act: page("compute") },
  "status:models": { title: "models", detail: () => "pick one, start one", right: "page", act: page("models") },
  "status:settings": { title: "settings", detail: () => "of this session and the console", right: "page", act: page("settings") },
  "status:authz": { title: AUTHZ_LABEL, detail: () => "probe five read-only calls for scope", right: "check", act: () => ({ kind: "authz" }) },
};

function split(rowId: string): { group: string; id: string } {
  const colon = rowId.indexOf(":");
  return colon < 0 ? { group: "", id: rowId } : { group: rowId.slice(0, colon), id: rowId.slice(colon + 1) };
}

/** The rows of the Actions page for `row`: `actions:<group>:<verb>:<id>`. */
export function rowActionItems(row: PickerItem): PickerItem[] {
  const { group, id } = split(row.id);
  return (row.actions ?? [])
    .map((verb) => ({ key: `${group}:${verb}`, verb }))
    .filter(({ key }) => Object.hasOwn(ACTIONS, key))
    .map(({ key }) => ({ spec: ACTIONS[key] as ActionSpec, key }))
    .map(({ key, spec }) => ({ id: `actions:${key}:${id}`, group: "actions", title: spec.title, detail: spec.detail(id), right: spec.right ?? "" }));
}

/** The row a page's own verbs hang on (a document page has no rows). */
export function pageActionRow(group: string, id: string, title: string, verbs: readonly string[]): PickerItem {
  return { id: `${group}:${id}`, group, title, detail: "", right: "", actions: verbs };
}

/** What an action row does, or null for an id that is not one. */
export function rowActionOf(actionId: string): RowAction | null {
  const match = /^actions:([a-z]+):([a-z-]+):(.+)$/u.exec(actionId);
  if (match === null) return null;
  const [, group, verb, id] = match as unknown as [string, string, string, string];
  const key = `${group}:${verb}`;
  return Object.hasOwn(ACTIONS, key) ? (ACTIONS[key] as ActionSpec).act(id) : null;
}
