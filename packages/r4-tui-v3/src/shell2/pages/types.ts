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
import type { SessionView } from "../../../../r4-console-core/src/view/index";

/** What the pages read of the runtime (`SessionRuntime` has it); the app
 * wires it (moved here from `controller.ts` 2026-12-04, which re-exports it).
 * The three optional members are lane L5's (shell2 parity, 2026-12-04); a
 * page that needs one and finds it absent says so, or does not offer the row. */
export interface PagesHost {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  view(): SessionView;
  /** The list reads answered whole (`SessionRuntime.listed`): `/status`
   * says "none" of a kind of work only after its list was read. */
  listed?(): ReadonlySet<string>;
  /** The bridge state word (`SessionRuntime.status`). */
  bridge(): string;
  exceptions(): readonly string[];
  /** The header summary over every open session; absent: this session's. */
  attention?(): { running: number; needsYou: number };
  /** The console's own notices, oldest first (`at` epoch ms): `/log` lists
   * them under `Console notices` (P10). Absent: no such section. */
  notices?(): readonly { at: number; text: string; severity?: string }[];
  /** Run a typed line as if the composer sent it (`/theme`, `/statusline`):
   * the Settings rows that open another surface (O5). Absent: those rows are
   * not enterable. */
  runCommand?(line: string): void | Promise<unknown>;
  /** Open the viewer of the run a form just started (2026-12-24, lane
   * runs, audit WJ-18: the classic shell opened the graph; this form left a
   * toast with the id), or of the job `job:<id>` (Enter on a Compute job
   * row: read by id, so a job that is no Task of the session opens too,
   * 2026-12-25). Absent: the toast names how to follow a run, and a job row
   * is not enterable. */
  openRun?(executionId: string): void;
  /** Open the end of a session job's output in the log viewer
   * (`get_job_log`; UX review 2026-12-30, persona-12). Absent: the action
   * says it cannot be opened here. */
  openJobLog?(jobId: string): void;
  /** The console's own preferences and its mouse switch (2026-12-24, the
   * Settings rows of IC-13, IC-14, IC-18). Absent: those rows show no value. */
  console?: ConsolePort;
  // Lane knowledge, 2026-12-24 (audits D1, D2, D5): what the Changes page
  // needs of the machine. Absent: the row says so, or the action is not offered.
  /** Open a path's diff in the viewer: the session's edit, or the working
   * tree against HEAD. */
  openDiff?(path: string, source: "session" | "git"): void;
  /** The session's folder and its working tree's changes (null: not a git
   * work tree). Rejects when the folder is not known: another checkout's
   * changes are never listed as the session's (2026-12-25). */
  gitChanges?(): Promise<{ root: string; changes: readonly { path: string; status: string }[] | null }>;
  /** `git checkout HEAD -- <path>` in `root`, the folder of the listing. */
  gitRevert?(root: string, path: string): Promise<{ ok: boolean; error?: string }>;
  /** Open a file of `root` in `$VISUAL` / `$EDITOR`; the notice to show. */
  editFile?(root: string, path: string): Promise<string>;
  // The Research page (2026-12-25). Absent: the page says what is missing.
  /** The plan `/project plan` saved for the project: its JSON, null when
   * there is none. It rejects when the file is there and cannot be read. */
  researchPlan?(project: string): Promise<unknown>;
  /** Run a typed `/project …` line while the page stays on screen: what it
   * prints is at most a toast. Resolves to the command's outcome. */
  projectCommand?(line: string): Promise<unknown>;
  /** Put words in the composer. A command must be the whole draft, so it is
   * refused (false) while the composer holds one; a question is added. */
  draft?(text: string, kind: "command" | "question"): boolean;
}

/** What the Settings page reads and flips of the console itself. */
export interface ConsolePort {
  prefs(): import("../settings/prefs").ConsolePrefs;
  toggleMouse(): void;
}

/** A page of this lane. `workflows` lists the registered workflows
 * (2026-12-30: they left the Library); `run` is the same list, where Enter
 * opens the run form ("run workflow"); `models` is the model list Settings and Compute open;
 * `projects` the project list of Settings and of the Sessions inbox (^E). */
export type PageId = "library" | "workflows" | "compute" | "run" | "settings" | "models" | "projects" | "status" | "log" | "changes" | "catalog" | "knowledge" | "research";

/** A page the controller pushes over another, never routed to by a command
 * (2026-12-04): a workflow's definition (Library Enter, D6) and the actions
 * of a row (`.`, O1/O2). 2026-12-24: `detail` is the page of one row (an
 * endpoint, a probe problem, the mode matrix, the sandbox, a project's
 * status, a skill, an MCP server, a catalog asset or a knowledge row);
 * `start` lists the models an endpoint can serve. 2026-12-25: `code` lists
 * the registered files of the definition under it. */
export type InnerPageId = PageId | "definition" | "actions" | "detail" | "start" | "code";

/** The header crumb of each page (`project › <title>`). */
export const PAGE_TITLES: Readonly<Record<PageId, string>> = {
  library: "Library",
  workflows: "Workflows",
  compute: "Compute",
  run: "Run workflow",
  settings: "Settings",
  models: "Models",
  projects: "Projects",
  status: "Status",
  log: "Log",
  changes: "Changes",
  catalog: "Catalog",
  knowledge: "Knowledge",
  research: "Research",
};

/** The crumbs of every page, the inner ones included. */
export const INNER_PAGE_TITLES: Readonly<Record<InnerPageId, string>> = { ...PAGE_TITLES, definition: "Workflow", actions: "Actions", detail: "Detail", start: "Start an endpoint", code: "Code" };

/** Slash verbs that resolve to a page (plan section 4: slash navigation
 * verbs resolve to a page and never create a user message). Since the
 * wave-4 join (2026-11-27) the shell routes typed lines through the
 * command lane's table (`commands/routes.ts` `VERB_ROUTES`), which has a
 * page route for every verb here; this table stays for
 * `PagesController.command`. 2026-12-30: `/workflow` and `/workflows` are
 * the Workflows page (they opened Tasks; the runs are `/tasks`, `/work`). */
export const PAGE_COMMANDS: Readonly<Record<string, PageId>> = {
  "/library": "library",
  "/workflow": "workflows",
  "/workflows": "workflows",
  // 2026-12-24 (audits slash A3, A28): each its own page; `/knowledge` and
  // `/catalog` opened the Library, which had neither.
  "/knowledge": "knowledge",
  "/catalog": "catalog",
  "/research": "research",
  "/changes": "changes",
  "/codeview": "changes",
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
  /** false: Enter only names the row (a toast), so the footer does not name
   * `enter` on it (2026-12-04, PG1). Absent: Enter acts. */
  enterable?: boolean;
  /** The verbs `.` offers on the row (an empty filter only); absent: none. */
  actions?: readonly string[];
  /** true: the row is not one of the group's things (the row that starts
   * an endpoint), so the count in the group's heading leaves it out
   * (2026-12-24). */
  extra?: boolean;
  /** true: a line about the page, above its things (the readiness of the
   * project on Knowledge). It is shown first and never selected first; a
   * group of such rows alone has no count (2026-12-25). */
  lead?: boolean;
  /** true: the detail is a sentence and continues under itself, never cut
   * (a hypothesis; 2026-12-25). */
  wrap?: boolean;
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
/** The filter keeps at most this many code points (120 until 2026-12-25: on
 * the Knowledge page the filter is also a question). */
export const PICKER_TEXT_MAX = 400;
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
  /** `inputFiles`: not a parameter; its words are the run's `input_files`
   * (2026-12-24, audit WJ-06). Absent: a parameter. */
  role?: "inputFiles";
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
  /** The session's project when the form opened: the run is started under
   * it, and the form says so (2026-12-24, audit WJ-05). Absent or "": the
   * run names none and the client's configured project applies. */
  project?: string;
  /** `review`: the form shows what Enter will start and asks once (UX
   * review 2026-12-30, rubric-05); absent: the fields are being edited. */
  stage?: "review";
  /** The first row of the review on screen when the page is too short for
   * all of it (2026-12-31); absent: the top. */
  reviewTop?: number;
  /** The names of the fields the user edited (or whose earlier values came
   * back). A field that is not here and has a value still holds its
   * default: the first typed character replaces it (persona-11). */
  touched?: readonly string[];
  /** The values typed before the form was left are back in it: the prompt
   * row says so until the first edit (persona-11). */
  restored?: boolean;
}

/** The parameters of `workflow.run`, as `bridge_server.workflow_run` reads them. */
export interface RunParams {
  workflow_name: string;
  /** Present only when the form names a version. */
  version?: string;
  parameters: Record<string, unknown>;
  /** The session's project (WJ-05); absent when the form has none. */
  project_id?: string;
  /** The storage keys of the input files (WJ-06); absent when none is named. */
  input_files?: string[];
}

export type RunParamsResult = { ok: true; params: RunParams } | { ok: false; error: string; field: number };

/** What a key in the form asks of the controller. */
export type FormEffect = { kind: "close" } | { kind: "review" } | { kind: "submit" };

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
  /** Who trusts autopilot (`server`: a policy); "" or absent: nobody named. */
  trustSource?: string;
  /** Writes are refused outside a plan (`write_requires_plan`). */
  writeNeedsPlan?: boolean;
  /** The search server in words (`up`, `down (…)`); absent: not read, no row. */
  searchServer?: string;
}

/** What Enter on a Settings row does. The page never changes a security
 * setting itself (mode, web access, sandbox): it names the command that does. */
export type SettingAction =
  | { kind: "page"; page: PageId }
  | { kind: "toast"; text: string }
  | { kind: "command"; line: string }
  /** A page of the row's own (2026-12-24): what each mode runs, the sandbox. */
  | { kind: "detail"; detail: "mode" | "sandbox" }
  /** A switch the page flips in place (2026-12-24). */
  | { kind: "toggle"; what: "bell" | "mouse" };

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
  /** The agent and the task the event belongs to, and how far the task is
   * (0 to 100); "" / null or absent when the event names none (2026-12-24). */
  agent?: string;
  task?: string;
  progress?: number | null;
}
