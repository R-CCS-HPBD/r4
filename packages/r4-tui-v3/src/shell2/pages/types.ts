/**
 * The seam of lane UX-S6a (console overhaul plan 2026-11-24, section 4):
 * the pages of shell2. One generic picker serves Library, Compute, "run
 * workflow", Settings and the model list; `/status` and `/log` are
 * documents (rows that scroll); "run workflow" ends in a form of the
 * workflow's parameters.
 *
 * Every module of `pages/` but `controller.ts` is pure: no clock, no
 * keyboard, no bridge. The controller asks the bridge and hands the
 * replies, as `unknown`, to the parsers here.
 *
 * Text from the wire is untrusted. The parsers make each field one line;
 * the controller and the renderers clean every field again with the core's
 * `safeText` before it is drawn, so no control character reaches the
 * terminal.
 */

import type { Span, StateKey } from "../../../../r4-console-core/src/render/index";

/** A page of this lane. `run` is the Library's workflows alone ("run
 * workflow"); `models` is the model list Settings and Compute open;
 * `projects` the project list of Settings and of the Sessions inbox (^E). */
export type PageId = "library" | "compute" | "run" | "settings" | "models" | "projects" | "status" | "log";

/** The header crumb of each page (`project › <title>`). */
export const PAGE_TITLES: Readonly<Record<PageId, string>> = {
  library: "Library",
  compute: "Compute",
  run: "Run workflow",
  settings: "Settings",
  models: "Models",
  projects: "Projects",
  status: "Status",
  log: "Log",
};

/** Slash verbs that resolve to a page (plan section 4: slash navigation
 * verbs resolve to a page and never create a user message). Since the
 * wave-4 join (2026-11-27) the shell routes typed lines through the
 * command lane's table (`commands/routes.ts` `VERB_ROUTES`), which has a
 * page route for every verb here; this table stays for
 * `PagesController.command`. `/workflows` is not here: it opens Tasks
 * (the runs), as in the classic shell. */
export const PAGE_COMMANDS: Readonly<Record<string, PageId>> = {
  "/library": "library",
  "/knowledge": "library",
  "/catalog": "library",
  "/compute": "compute",
  "/infra": "compute",
  "/run": "run",
  "/settings": "settings",
  "/models": "models",
  "/project": "projects",
  "/projects": "projects",
  "/status": "status",
  "/overview": "status",
  "/log": "log",
  "/logs": "log",
};

/** One row of the generic picker. */
export interface PickerItem {
  /** Unique within the page: `<group>:<key>` (e.g. `workflows:fit@1.2.0`). */
  id: string;
  /** The key of the group the row is listed under (`PickerGroup.key`). */
  group: string;
  /** The left column; one line. */
  title: string;
  /** Dim words after the title; "" for none. */
  detail: string;
  /** Right-aligned words (a status, a count, an age); "" for none. */
  right: string;
  /** A state glyph before the title; absent: no glyph column. */
  state?: StateKey;
}

/** A group heading: rows of `key` are listed under ` <TITLE> (<count>)`. */
export interface PickerGroup {
  key: string;
  title: string;
}

/** The picker's own state; the items are the page's (the controller's). */
export interface PickerState {
  /** Typed text; a row is shown when it matches (`pickerMatches`). */
  filter: string;
  /** The id of the selected row; "" selects the first row shown. */
  selectedId: string;
}

/** What a key asks of the controller. `choose` is Enter on a row. */
export type PickerEffect = { kind: "close" } | { kind: "choose"; id: string } | { kind: "refresh" };

export interface PickerKeyResult {
  state: PickerState;
  effect?: PickerEffect;
}

/** PgUp and PgDn move this many rows. */
export const PICKER_PAGE = 10;
/** The filter keeps at most this many code points. */
export const PICKER_TEXT_MAX = 120;
/** The chords of the picker beside the arrows, Enter and Esc. */
export const PICKER_KEYS = { refresh: "f5", clear: "ctrl+u" } as const;

/** One row of a document page (`/status`, `/log`): styled spans. */
export type DocLine = Span[];

/** A scroll offset of a document page: the first line shown. */
export interface DocState {
  scroll: number;
}

/** What a key on a document page asks of the controller. */
export type DocEffect = { kind: "close" } | { kind: "refresh" };

/** The parameter kinds a workflow's `parameter_schema` may name. Any other
 * JSON Schema type (or none) is `string`. */
export type FieldType = "string" | "integer" | "number" | "boolean" | "array" | "object";

/** One input of "run workflow". */
export interface RunField {
  name: string;
  type: FieldType;
  required: boolean;
  /** The schema's `description`, one line; "" for none. */
  description: string;
  /** The text in the field. A default is prefilled as text (`String` of a
   * scalar, `JSON.stringify` of an array or an object). */
  value: string;
}

/** The form of "run workflow". */
export interface RunForm {
  workflow: string;
  /** The version the run pins; "" for the workflow's default. */
  version: string;
  description: string;
  fields: RunField[];
  /** The index of the selected field (0 when there are none). */
  selected: number;
  /** The last refusal, shown under the fields; "" for none. */
  error: string;
}

/** The parameters of `workflow.run`, as `bridge_server.workflow_run` reads them. */
export interface RunParams {
  workflow_name: string;
  /** Present only when the form names a version. */
  version?: string;
  parameters: Record<string, unknown>;
}

export type RunParamsResult = { ok: true; params: RunParams } | { ok: false; error: string; field: number };

/** What a key in the form asks of the controller. */
export type FormEffect = { kind: "close" } | { kind: "submit" };

export interface FormKeyResult {
  form: RunForm;
  effect?: FormEffect;
}

/** The text field of a form takes at most this many code points. */
export const FORM_TEXT_MAX = 400;

/** What the Settings page reads of the session (`get_state`). */
export interface SettingsSnapshot {
  /** The session's model; "" when it has none (the profile default is used). */
  model: string;
  profileDefault: string;
  /** `chat`, `plan` or `autopilot`; "" when unknown. */
  mode: string;
  venue: string;
  project: string;
  /** `off`, `allowlist (a.org, b.org)`, `on`, …; "" when unknown. */
  webAccess: string;
  /** `off`, `on (bwrap)`, `unavailable`, …; "" when unknown. */
  sandbox: string;
}

/** What Enter on a Settings row does. The page never changes a security
 * setting itself (mode, web access, sandbox): it names the command that does. */
export type SettingAction = { kind: "page"; page: PageId } | { kind: "toast"; text: string };

/** One event of the session's event log (`get_event_log`). */
export interface LogEvent {
  id: number;
  /** The timestamp as the server wrote it (ISO 8601). */
  at: string;
  type: string;
  message: string;
  /** The tool's name, status and duration on a tool event; "" / null else. */
  tool: string;
  toolStatus: string;
  durationMs: number | null;
}
