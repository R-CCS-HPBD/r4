/**
 * The pages of lane UX-S6a as the shell holds them: which page is on
 * screen (a stack: Settings › Models), the bridge replies each page reads,
 * the keys while a page is open, and what a choice does. Framework-free:
 * the app hands in the runtime's reads, a toast and `onChange`; the pure
 * parts are the other modules of this directory.
 *
 * Decisions of this lane (UX-S6a, 2026-11-27):
 * - A page is drawn in place of the Thread, the live line and the dock,
 *   across the whole width, like the Sessions inbox (no Tasks column).
 * - Every reply is asked for when its page opens and on F5; nothing polls.
 * - The page changes only the model, the project and runs a workflow (each
 *   one explicit Enter). Mode, web access and the sandbox are security
 *   settings with their own commands; their rows name the command.
 * - Every item from the wire is cleaned (`safeText`) when it is stored, and
 *   the renderers clean again: no control character reaches the terminal.
 *
 * Lane ux (2026-12-04):
 * - Every page is drawn through the one pane frame (`../pane.ts`): crumbs
 *   and state in the header, the body, the page's own prompt row in the
 *   composer's place, the keys of `../keys-vocab.ts` and the help key in
 *   the footer.
 * - A page keeps the failure of its last read (`errors`) and says so with
 *   the core's state row: `✗ failed: <why> · f5 retry` in place of rows it
 *   never got, `◦ stale` above rows of an older read, `⊘ degraded` when
 *   only some of its sources answered. Until then a failed read left
 *   Settings on `loading…` for ever and the Library on `nothing in the
 *   library yet`.
 *
 * Next-shell parity wave (2026-12-24, lane pages):
 * - "Nothing polls" no longer holds: `tick()` is one beat of the page poll
 *   (the app calls it every `PAGE_POLL_MS`, never faster than 5 s, and not
 *   at all while no bridge is up). The page on top is asked again quietly
 *   when it is Compute, `/status` or a row's page; else the endpoints are
 *   read while one is on its way (and once in `IDLE_BEATS` beats), so
 *   "endpoint ready / failed / removed" is said without being asked (a
 *   toast, hence the notice history and `/log`).
 * - A row may have a page of its own (`details.ts`, `endpoint.ts`): Enter
 *   on an endpoint, a probe problem, Settings › Mode and Sandbox, and a
 *   project's status. A document page has verbs too (`.`).
 * - A document is wrapped to the page (`doc-kit.ts` `wrapDoc`), not cut.
 * - `/log` has a filter on its prompt row and loads older events.
 *
 * 2026-12-25 (audits WJ-12, WJ-16, WJ-17): the definition page has verbs
 * (`.`): its own keys, the registered code (a picker of files, each file a
 * row's page) and the export.
 */

import {
  type PaneState,
  type PaneStateKind,
  type Row,
  type Span,
  SEP,
  plural,
  safeText,
  stateRowSpans,
} from "../../../../r4-console-core/src/render/index";
import { QUIT_HINT, QUIT_WINDOW_MS } from "../composer/model";
import { FOOTER_KEYS_MAX, KEY, escKey, helpKey } from "../keys-vocab";
import { type Pane, READ_ONLY, hintPrompt, paneChrome, paneRoom, paneScreen, positionText } from "../pane";
import { probeAuthz } from "../../lib/authz-audit";
import { failureText } from "../sessions/feed";
import type { Screen } from "../state/screen";
import { firstOutputLine } from "../tasks/run-verb";
import { jobStoppedText } from "../viewers/run-verbs";
import { WORKFLOW_EXPORT_TIMEOUT_MS, type WorkflowExportResult, exportNotice } from "../../lib/workflow-export";
import { type CatalogOwnershipRow, isSharedInCatalog } from "../../lib/workflow-sharing";
import { cycleVersion } from "../../lib/workflow-versions";
import type { WorkflowDefinitionDetail } from "../../lib/workflow-def-types";
import {
  COMPUTE_EMPTY,
  COMPUTE_GROUPS,
  MODELS_EMPTY,
  MODEL_GROUPS,
  type ComputeReplies,
  computeItems,
  computeSummary,
  jobOfRow,
  sessionJobOf,
  endpointOf,
  modelPageItems,
  modelOf,
  modelsEmptyReason,
  problemOf,
} from "./compute";
import { type RowDetail, modeLines, problemLines, projectStatusLines, sandboxLines, sandboxVerbs } from "./details";
import { wrapDoc } from "./doc-kit";
import { type EndpointFacts, START_ENDPOINT_ID, endpointDetailLines, endpointFacts, endpointGoneLines, endpointNotices, isPending } from "./endpoint";
import { machineHost } from "./machine";
import { START_EMPTY, START_GROUPS, startItems, startModelOf } from "./start";
import { CODE_EMPTY, CODE_GROUPS, codeFileLines, codeFileOf, codeItems } from "./code";
import { DEFINITION_KEYS, DEFINITION_RUN_KEY, definitionActionRow, definitionLines, definitionOf, definitionVersions } from "./definition";
import { DOC_END, DOC_HINT_MS, DOC_KEYS_HINT, applyDocKey, docFooterKeys, docRows, docTop, initialDoc, typesOnDoc } from "./doc";
import { EXTRA_PICKERS, type ExtraPicker, ExtraPages } from "./extra";
import { LIBRARY_EMPTY, LIBRARY_GROUPS, libraryItems, workflowOf } from "./library";
import { OTHERS_ID, WORKFLOWS_EMPTY, WORKFLOW_GROUPS, workflowPageItems } from "./workflows";
import { LOG_FILTER_HINT, LOG_LIMIT, LOG_OFFLINE, logFilterKey, logLines, noticeLines, olderLimit, olderRow, parseEventLog } from "./log";
import { applyPickerKey, initialPicker, keepPlace, pickerRows, selectedItem } from "./picker";
import { ACTIONS_EMPTY, ACTION_GROUPS, AUTHZ_LABEL, type DefinitionVerb, type RowAction, pageActionRow, rowActionItems, rowActionOf } from "./row-actions";
import { pickerLines, pickerPrompt } from "./picker-render";
import { FormMemory } from "./form-memory";
import { applyFormKey, formFooterKeys, formLines, formPromptText } from "./run-form-view";
import { rowsUnder } from "./read";
import { formFromDescribe, formParams, withDefinition, withProject } from "./run-form";
import { Reads } from "./reads";
import { PROJECTS_EMPTY, PROJECT_GROUPS, SETTINGS_GROUPS, parseSettings, projectItems, projectOf, settingAction, settingsItems } from "./settings-page";
import { STATUS_VERBS, statusLines } from "./status";
import { type StatusMore, searchWords } from "./status-more";
import { activeGlyphOptions } from "../settings/active";
import {
  type DocLine,
  type DocState,
  type LogEvent,
  type InnerPageId,
  type PageId,
  type PagesHost,
  type PickerGroup,
  type PickerItem,
  type PickerState,
  type FormEffect,
  type RunForm,
  type SettingAction,
  type SettingsSnapshot,
  INNER_PAGE_TITLES,
  PAGE_COMMANDS,
} from "./types";

/** What the controller reads of the runtime: `./types.ts` (moved there
 * 2026-12-04 with the members `notices`, `runCommand`, `openRun`). */
export type { PagesHost } from "./types";

export interface PagesOptions {
  host: PagesHost;
  now: () => number;
  onChange: () => void;
  toast: (text: string) => void;
  /** Take `text` off the screen if it is the toast shown (a hint about a
   * page that has closed). Absent: it stays for its time. */
  clearToast?: (text: string) => void;
  /** Ctrl+C twice on a page (the composer, unfocused, cannot see it). */
  quit?: () => void;
  /** The terminal is wide enough for the page on top to stand beside the
   * chat (`tasks/aside.ts` `pageAside`): Ctrl+W then gives it the whole
   * width and back, and the footer names the key (2026-12-30, rubric-06).
   * Absent: never. */
  canAside?: () => boolean;
  /** A line for the Thread of session `sid` (a run that started: a toast
   * is gone in seconds, 2026-12-30, rubric-17). Absent: the toast alone.
   * `open` is the slash line Enter on that line runs (2026-12-31: the
   * footer said `enter open` and Enter did nothing). */
  record?: (sid: string, text: string, open?: string) => void;
  /** Minutes east of UTC for the clocks of `/log` (`localOffsetMin`).
   * Absent: UTC. */
  tzOffsetMin?: () => number;
}

export type PickerPage = "library" | "workflows" | "compute" | "run" | "settings" | "models" | "projects" | "actions" | "start" | "code" | ExtraPicker;
export type DocPage = "status" | "log" | "definition" | "detail";

interface PickerOpen {
  kind: "picker";
  page: PickerPage;
  picker: PickerState;
}
interface DocOpen {
  kind: "doc";
  page: DocPage;
  doc: DocState;
  /** When `DOC_KEYS_HINT` was last said on this page. */
  saidAt?: number;
}
interface FormOpen {
  kind: "form";
  page: "run";
  /** null until `workflow_describe` answers. */
  form: RunForm | null;
  name: string;
  /** The workflow's package, when it answered before the form's own read
   * (`readDefinitionInto`, 2026-12-24). */
  detail?: WorkflowDefinitionDetail;
}
export type OpenPage = PickerOpen | DocOpen | FormOpen;

export const PAGE_TIMEOUT_MS = 30_000;
export const RUN_TIMEOUT_MS = 60_000;
/** What the state row of a read on its way says (the core's `loading`). */
export const LOADING = "loading…";
export const SETTINGS_EMPTY = "no settings to show";
/** The page poll's beat (`tick`): never faster than 5 s. */
export const PAGE_POLL_MS = 5_000;
/** With no page to refresh and no endpoint on its way, the endpoints are
 * read once in this many beats (30 s): an endpoint started by a typed
 * `/endpoint up` is noticed, and so is one that went away. */
export const IDLE_BEATS = 6;
/** The page poll's timer (the app's; `on` is false in a test, where no
 * timer runs): it beats `tick()` every `PAGE_POLL_MS`. Returns its stop. */
export function startPagePoll(pages: { tick(): void }, on: boolean): () => void {
  if (!on) return () => undefined;
  const timer = setInterval(() => pages.tick(), PAGE_POLL_MS);
  return () => clearInterval(timer);
}

/** The pages asked again on every beat while they are on top. */
const LIVE_PAGES: ReadonlySet<InnerPageId> = new Set<InnerPageId>(["compute", "status", "detail"]);
/** The reads of `/status` beside `get_status`, by their key in `StatusMore`.
 * `slow` ones are asked when the page opens and on F5, not on every beat. */
const STATUS_READS: ReadonlyArray<{ key: "sources" | "models" | "quota" | "search" | "circles" | "resources"; method: string; slow: boolean }> = [
  { key: "resources", method: "get_resources", slow: false },
  { key: "search", method: "search_server.status", slow: true },
  { key: "sources", method: "source.list_remote", slow: true },
  { key: "models", method: "list_models", slow: true },
  { key: "quota", method: "quota.units", slow: true },
  { key: "circles", method: "circles.list", slow: true },
];

interface PickerSpec {
  groups: readonly PickerGroup[];
  empty: string;
  /** What Enter does to a row, in the footer's words: `open` where a row
   * leads somewhere (a form, a page), `choose` where it sets something. */
  enter: string;
}

const PICKERS: Readonly<Record<PickerPage, PickerSpec>> = {
  library: { groups: LIBRARY_GROUPS, empty: LIBRARY_EMPTY, enter: KEY.open },
  // 2026-12-30: the workflows by the session's project (`workflows.ts`);
  // `run` lists the same rows, and Enter opens the run form.
  workflows: { groups: WORKFLOW_GROUPS, empty: WORKFLOWS_EMPTY, enter: KEY.open },
  run: { groups: WORKFLOW_GROUPS, empty: WORKFLOWS_EMPTY, enter: KEY.open },
  compute: { groups: COMPUTE_GROUPS, empty: COMPUTE_EMPTY, enter: KEY.choose },
  models: { groups: MODEL_GROUPS, empty: MODELS_EMPTY, enter: KEY.choose },
  settings: { groups: SETTINGS_GROUPS, empty: SETTINGS_EMPTY, enter: KEY.open },
  projects: { groups: PROJECT_GROUPS, empty: PROJECTS_EMPTY, enter: KEY.choose },
  actions: { groups: ACTION_GROUPS, empty: ACTIONS_EMPTY, enter: KEY.confirm },
  start: { groups: START_GROUPS, empty: START_EMPTY, enter: KEY.run },
  code: { groups: CODE_GROUPS, empty: CODE_EMPTY, enter: KEY.open },
  // Lane knowledge, 2026-12-24: Changes, the science catalog, Knowledge (`extra.ts`).
  ...EXTRA_PICKERS,
};

/** What the footer knows of the picker on screen. `enter`: the selected
 * row acts on Enter (absent: any row does); `actions`: it offers `.`. */
export interface PickerFooterContext {
  rows: number;
  failed: boolean;
  filter: string;
  depth: number;
  enter?: boolean;
  actions?: boolean;
  /** The selected row's id: the word of Enter where rows of one page do
   * different things. */
  row?: string;
}

/** What Enter does to the row `id`. 2026-12-25: a Compute or Models row that
 * is no model (a job, an endpoint, a failed probe) opens a page or a viewer;
 * a model is chosen. */
function enterWord(page: PickerPage, id: string): string {
  if (page !== "compute" && page !== "models") return PICKERS[page].enter;
  return modelOf(id) === null ? KEY.open : KEY.choose;
}

/** The footer keys of a picker page (`keys-vocab.ts`): Enter only while a
 * row is selected that acts on it (2026-12-04, PG1: a Compute machine row
 * named `enter choose` and only toasted), `. actions` while the row has
 * actions, filtered or not (then F5 gives way: at most three keys), `f5 retry` after a read
 * that failed, and what Esc does here (`clear` a filter, `back` one page,
 * `close`). */
export function pickerFooterKeys(page: PickerPage, context: PickerFooterContext): string[] {
  const enter = context.rows > 0 && context.enter !== false ? enterWord(page, context.row ?? "") : "";
  const esc = escKey({ filter: context.filter, depth: context.depth });
  const f5 = context.failed ? KEY.retry : KEY.reload;
  if (context.actions !== true) return [enter, f5, esc];
  return enter === "" ? [KEY.actions, f5, esc] : [enter, KEY.actions, esc];
}

/** A request of a page: a method, or a method and its parameters. */
type Ask = string | readonly [string, Record<string, unknown>];

/** Replies of several requests and, when only some came, why the rest did not. */
interface Asked {
  replies: unknown[];
  /** "" when every request answered. */
  partial: string;
}

const DOC_PAGES: ReadonlySet<InnerPageId> = new Set<InnerPageId>(["status", "log", "definition", "detail"]);

/** The definition page's version keys: the next (1), the previous (-1),
 * neither (0). (Split out of `definitionKey` 2026-12-24: it stood at
 * complexity 10.) */
function versionStep(chord: string): 1 | -1 | 0 {
  if (chord === DEFINITION_KEYS.nextVersion) return 1;
  return chord === DEFINITION_KEYS.previousVersion ? -1 : 0;
}

/** `name@version` in its parts; a ref without a version has `""`. */
function workflowRef(target: string): { name: string; version: string } {
  const at = target.lastIndexOf("@");
  return at > 0 ? { name: target.slice(0, at), version: target.slice(at + 1) } : { name: target, version: "" };
}

/** The workflow the definition page shows (D6). */
interface DefinitionOpen {
  name: string;
  version: string;
  detail: WorkflowDefinitionDetail | null;
}

/** UMRS jobs listed on Compute (the Tasks poll's page size). */
export const COMPUTE_JOBS_LIMIT = 50;

type Rec = Record<string, unknown>;

/** The fields of an item, one display-safe line each. */
export function cleanItem(item: PickerItem): PickerItem {
  const clean = (text: string): string => safeText(text).replace(/\s+/gu, " ").trim();
  return { ...item, id: safeText(item.id), title: clean(item.title), detail: clean(item.detail), right: clean(item.right) };
}

function textOf(value: unknown): string {
  return typeof value === "string" ? safeText(value).trim() : "";
}

function fieldOf(reply: unknown, key: string): string {
  return typeof reply === "object" && reply !== null ? textOf((reply as Rec)[key]) : "";
}

/** The toast of a started run: its id and status, and how to watch it
 * (2026-12-04, D5: the classic shell opened the graph). */
export function startedText(name: string, reply: unknown, hint = true): string {
  const id = fieldOf(reply, "execution_id");
  const head = [`started ${name}`, id, fieldOf(reply, "status")].filter((part) => part !== "").join(SEP);
  // `hint` false: the run's viewer opens with the toast, nothing to type.
  return id === "" || !hint ? head : `${head}${SEP}/workflow graph ${id} follows it`;
}

/** The slash line that shows a started run (the one its line names);
 * undefined when the reply names no run. */
function followLine(reply: unknown): string | undefined {
  const id = fieldOf(reply, "execution_id");
  return id === "" ? undefined : `/workflow graph ${id}`;
}

/** A job row on a host that cannot open a job: no Enter, and a session
 * job loses `open` alone (its `log` and `stop` do not need the job page). */
function withoutView(item: PickerItem): PickerItem {
  if (sessionJobOf(item.id) === null) return { ...item, enterable: false };
  return { ...item, enterable: false, actions: (item.actions ?? []).filter((action) => action !== "open") };
}

/** The chord that gives a page beside the chat the whole width, and back. */
export const WIDE_CHORD = "ctrl+w";

/** Esc on a form with typed values (2026-12-30, persona-11). */
export const FORM_VALUES_KEPT = "left the form: your values are kept for the next time it opens";

/** `name@version`, what `/run` takes to open the form of that version;
 * the name alone when the form has no version. */
export function formRef(name: string, version: string): string {
  const clean = safeText(version);
  return clean === "" ? name : `${name}@${clean}`;
}

/** A run that did not start: what failed, and where the typed values are.
 * `ref` is the form's own `name@version` (2026-12-31: the line named
 * `/run <name>`, which opens the default version; the values of a form of
 * another version were not there). */
export function runFailedText(name: string, why: string, kept: boolean, ref = name): string {
  const head = `run of ${name} did not start: ${why}`;
  return kept ? `${head}${SEP}/run ${ref} opens the form with your values` : `${head}${SEP}/run ${ref} opens the form again`;
}

const ENDPOINTS = "list_stoppable_endpoints";

export class PagesController {
  private stack: OpenPage[] = [];
  private readonly items = new Map<PickerPage, PickerItem[]>();
  /** Pages a read is out for, by the turn of that read (`load`). */
  private readonly loading = new Map<InnerPageId, number>();
  /** The newest read of each page: an older one that ends later is dropped. */
  private readonly turns = new Map<InnerPageId, number>();
  private readonly reads = new Reads();
  /** Why the last read of a page failed; no entry: it did not. */
  private readonly errors = new Map<InnerPageId, string>();
  /** Why a part of the last read of a page failed; no entry: none did. */
  private readonly partial = new Map<InnerPageId, string>();
  private statusReply: unknown = undefined;
  private statusError = "";
  private statusEndpoints: unknown = undefined;
  private events: LogEvent[] = [];
  private definition: DefinitionOpen = { name: "", version: "", detail: null };
  /** `workflow.list` as last read (the package has no shared flag, WJ-17);
   * undefined: not read. */
  private catalog: CatalogOwnershipRow[] | undefined = undefined;
  /** The last `workflow.list` reply, for the two workflow lists. */
  private workflowList: unknown = undefined;
  /** The workflows of other projects are listed, not folded (Enter on
   * their row; back to folded with a new session). */
  private otherProjects = false;
  /** What the last export said, and of which workflow (WJ-16). */
  private exported = { name: "", text: "" };
  /** The row the Actions page acts on. */
  private actionRow: PickerItem | null = null;
  /** The page of one row (`details.ts`); null: none is open. */
  private detail: RowDetail | null = null;
  /** The endpoints as last read (the watch diffs against them); undefined:
   * not read yet. */
  private endpoints: EndpointFacts[] | undefined = undefined;
  /** The last `get_state`: its `active_endpoints` fill in an endpoint. */
  private stateReply: unknown = undefined;
  /** `get_resources.hostname`, for the heading of "This machine". */
  private host = "";
  /** Why the model list is empty (the first probe problem), or "". */
  private modelsEmpty = "";
  /** The settings as last read: the mode page reads them. */
  private settingsSnap: SettingsSnapshot | null = null;
  /** `/status`'s own reads (`status-more.ts`). */
  private more: Omit<StatusMore, "now"> = {};
  /** `project_list.current`: the project this session is in. */
  private projectNow = "";
  /** `/log`: the typed filter and how many events were asked for. */
  private logFilter = "";
  private logLimit = LOG_LIMIT;
  /** Beats of the page poll so far (`tick`). */
  private beats = 0;
  private ctrlCAt: number | null = null;
  /** The session the rows were read for (`sync`). */
  private sid = "";
  private readonly opts: PagesOptions;
  /** Lane knowledge's pages (2026-12-24): Changes, the catalog, Knowledge
   * and the detail page; this controller keeps the stack and the keys. */
  private readonly extra = new ExtraPages({
    ask: (method, params, timeoutMs) => this.ask(method, params, timeoutMs),
    toast: (text) => this.opts.toast(text),
    host: () => this.opts.host,
    setItems: (page, items) => this.setItems(page, items),
    setPartial: (page, partial) => this.setPartial(page, partial),
    openDetail: (detail) => this.openDetail(detail),
    row: (page, id) => this.itemsOf(page).find((one) => one.id === id) ?? null,
    closeDetail: () => {
      if (this.top()?.page === "detail") this.pop();
    },
    reload: (page) => {
      this.forget(page);
      // The page of the row the action was on shows the new state too.
      if (this.top()?.page === "detail") void this.load("detail", true);
    },
    closeAll: () => this.park(),
    showActions: (row, items) => void this.showActions(row, items),
    push: (page) => void this.push(page),
    changed: () => this.opts.onChange(),
  });

  constructor(opts: PagesOptions) {
    this.opts = opts;
  }

  isOpen(): boolean {
    this.sync();
    return this.stack.length > 0;
  }

  /** The page on screen, or undefined. */
  top(): OpenPage | undefined {
    this.sync();
    return this.stack.at(-1);
  }

  /** The pages belong to the session on screen (review UX-S6a-rv): when it
   * changes (a Sessions switch), the rows read for the old one are dropped
   * and every open picker or document page asks again. A form stays: its
   * values are the user's, and Enter runs it in the session on screen. */
  private sync(): void {
    const sid = this.opts.host.view().session.id;
    if (sid === this.sid) return;
    this.sid = sid;
    this.left = [];
    this.items.clear();
    this.errors.clear();
    this.partial.clear();
    this.events = [];
    this.statusReply = undefined;
    this.statusError = "";
    this.statusEndpoints = undefined;
    this.endpoints = undefined;
    this.stateReply = undefined;
    this.computeReplies = null;
    this.settingsSnap = null;
    this.catalog = undefined;
    this.workflowList = undefined;
    this.otherProjects = false;
    this.searchWord = "";
    this.more = {};
    this.logFilter = "";
    this.logLimit = LOG_LIMIT;
    this.extra.reset();
    for (const one of this.stack) if (one.kind !== "form") void this.load(one.page);
  }

  /** The items of a picker page as last loaded (cleaned). */
  itemsOf(page: PickerPage): readonly PickerItem[] {
    return this.items.get(page) ?? [];
  }

  /** Open a page over everything (from a command or a key); any page
   * already open is closed first. */
  open(page: PageId): Promise<void> {
    this.stack = [];
    return this.push(page);
  }

  /** A slash line that names a page (`PAGE_COMMANDS`): the page opens and
   * true is returned; `/run <name>[@<version>]` opens that workflow's form.
   * Any other line: false. */
  command(line: string): boolean {
    const [word = "", ...rest] = line.trim().split(/\s+/u);
    // An own key only: "constructor …" is a message, not Object's member.
    const page = Object.hasOwn(PAGE_COMMANDS, word) ? PAGE_COMMANDS[word] : undefined;
    if (page === undefined) return false;
    return this.openRoute(page, rest.join(" "));
  }

  /** A route of the command layer (lane UX-S6c, `commands/routes.ts`):
   * the page opens; `run` with a target (`name[@version]`) opens that
   * workflow's form. Always true: every page of this lane is mounted. */
  openRoute(page: PageId, target = ""): boolean {
    this.extra.setTarget(page, target);
    // 2026-12-24 (lane runs): `library` with a target (`/workflow show
    // name[@version]`, the run viewer's `definition` verb) is that
    // workflow's definition page, the version named.
    if ((page === "workflows" || page === "library") && target !== "") return this.openDefinition(target);
    if (page !== "run" || target === "") {
      void this.open(page);
      return true;
    }
    this.stack = [];
    this.sync();
    const { name, version } = workflowRef(target);
    void this.openForm(name, version);
    return true;
  }

  /** The definition page of `name[@version]` alone on the stack: Esc closes
   * it, as it closes the form `/run name` opens. */
  private openDefinition(target: string): boolean {
    this.stack = [];
    this.definition = { ...workflowRef(target), detail: null };
    void this.push("definition");
    return true;
  }

  /** The pages a viewer took the place of, as they were left: their
   * filter, their cursor and the pages under them (2026-12-25). */
  private left: OpenPage[] = [];

  /** The pages close because a viewer opens from the one on top. */
  private park(): void {
    this.left = this.stack;
    this.stack = [];
  }

  /** Some page waits under the viewer that was opened from it. */
  parked(): boolean {
    return this.left.length > 0;
  }

  /** Esc in that viewer: the pages again, asked again quietly. */
  restore(): void {
    this.stack = this.left;
    this.left = [];
    this.reloadOpen();
    this.opts.onChange();
  }

  /** The page closes without an effect (the shell quits, Ctrl+K). */
  close(): void {
    if (this.stack.at(-1)?.kind === "doc") this.opts.clearToast?.(DOC_KEYS_HINT);
    this.stack = [];
    this.opts.onChange();
  }

  /** One key while a page is open; false when none is. */
  key(chord: string): boolean {
    const top = this.top();
    if (top === undefined) return false;
    if (chord === "ctrl+c") return this.ctrlC(top);
    this.ctrlCAt = null;
    if (chord === WIDE_CHORD && this.toggleWide()) return true;
    if (top.kind === "picker") this.pickerKey(top, chord);
    else if (top.kind === "doc") this.docKey(top, chord);
    else this.formKey(top, chord);
    this.opts.onChange();
    return true;
  }

  /** The frame with the page as a pane (`../pane.ts`): `project › <page>`
   * and the state of its read in the header, the page in place of the
   * Thread, the live line and the dock, its own prompt row in the
   * composer's place, its keys and the help key in the footer. */
  page(screen: Screen, width: number, toast: string, keysOnly = false): Screen {
    const top = this.top();
    if (top === undefined) return screen;
    const host = this.opts.host;
    const glyphs = activeGlyphOptions();
    const chrome = paneChrome(host.view(), { attention: host.attention?.(), exceptions: host.exceptions(), toast, glyphs });
    const room = paneRoom(screen);
    // 2026-12-24: a draw that is only read for its footer (the page beside
    // the chat, drawn a second time at the terminal's width) is not the
    // page's size: paging and the wrap of a document follow the real one.
    if (!keysOnly) this.size = { width, height: room };
    return paneScreen(screen, this.pane(top, width, room), chrome, width);
  }

  /** The page at the bottom of the stack that was given the whole width
   * (Ctrl+W). Kept by the page, so pages opened anew start beside the
   * chat, and a page that comes back after a viewer is as it was left. */
  private wideFor: OpenPage | null = null;

  /** The open pages have the whole width though they could stand beside
   * the chat. */
  isWide(): boolean {
    return this.wideFor !== null && this.stack[0] === this.wideFor;
  }

  /** Ctrl+W: the whole width, or back beside the chat. False (nothing
   * changed) where a page cannot stand beside the chat. */
  private toggleWide(): boolean {
    if (this.opts.canAside?.() !== true) return false;
    this.wideFor = this.isWide() ? null : (this.stack[0] ?? null);
    this.opts.onChange();
    return true;
  }

  /** Tab on a page that was given the whole width (2026-12-31, review of
   * rubric-06): it stands beside the chat again, where Tab moves the keys
   * between the two, instead of closing as a page that never had a side
   * does. A form keeps Tab (its next field). False: nothing changed. */
  sideAgain(): boolean {
    if (!this.isWide() || this.top()?.kind === "form") return false;
    this.wideFor = null;
    this.opts.onChange();
    return true;
  }

  /** The footer's word for Ctrl+W; "" where it does nothing. */
  private wideKey(): string {
    if (this.opts.canAside?.() !== true) return "";
    return this.isWide() ? KEY.pageSide : KEY.pageWide;
  }

  /** The width and the room of the page as last drawn for its body. */
  private size = { width: 80, height: 1 };
  private get lastWidth(): number {
    return this.size.width;
  }
  private get lastHeight(): number {
    return this.size.height;
  }

  /** One beat of the page poll (the app's timer, `PAGE_POLL_MS`). Nothing
   * is asked while no bridge is up. The page on top is asked again,
   * quietly, when it is a live one and its last read is over; else the
   * endpoints are read while one is on its way, and once in `IDLE_BEATS`. */
  tick(): void {
    this.beats += 1;
    if (this.opts.host.bridge() !== "up") return;
    this.extra.beat(this.top()?.page ?? "");
    const live = this.livePage();
    if (live !== undefined) return this.refresh(live);
    const pending = (this.endpoints ?? []).some((one) => isPending(one.status));
    if (pending || this.beats % IDLE_BEATS === 0) this.readEndpoints();
  }

  /** The page on top when the poll keeps it fresh, else undefined. */
  private livePage(): InnerPageId | undefined {
    const top = this.top();
    if (top === undefined || top.kind === "form") return undefined;
    // A page of text (a skill, a passage) does not change by itself.
    if (top.page === "detail" && this.detail?.still === true) return undefined;
    return LIVE_PAGES.has(top.page) ? top.page : undefined;
  }

  /** Ask `page` again quietly, unless a read of it is still on its way. */
  private refresh(page: InnerPageId): void {
    if (!this.loading.has(page) && !this.quiet.has(page)) void this.load(page, true);
  }

  /** Why the last read of `page` failed, or ""; for the shell and tests. */
  errorOf(page: InnerPageId): string {
    this.sync();
    return this.errors.get(page) ?? "";
  }

  // ── opening and loading ────────────────────────────────────────────────

  private push(page: InnerPageId): Promise<void> {
    this.sync();
    this.stack.push(this.fresh(page));
    this.opts.onChange();
    return this.load(page);
  }

  private fresh(page: InnerPageId): OpenPage {
    // The event log comes oldest first: `/log` opens at its newest event.
    if (page === "log") return { kind: "doc", page, doc: { scroll: DOC_END } };
    if (DOC_PAGES.has(page)) return { kind: "doc", page: page as DocPage, doc: initialDoc() };
    return { kind: "picker", page: page as PickerPage, picker: initialPicker() };
  }

  /** Ask for what `page` shows. A failure is a toast, the old rows stay,
   * and the page keeps why (`errors`): it says `failed` or `stale` until a
   * read works. A reply that comes after a session switch is dropped, and so
   * is one (or a failure) of a read that a newer one of the page followed
   * (2026-12-25: another workflow's definition, another row's error). */
  load(page: InnerPageId, quiet = false): Promise<void> {
    const busy = quiet ? this.quiet : this.loading;
    const turn = this.supersede(page);
    busy.set(page, turn);
    const sid = this.sid;
    const latest = (): boolean => this.turns.get(page) === turn;
    return this.loaders[page](quiet)
      .then((apply) => {
        if (sid !== this.sid || !latest()) return;
        this.partial.delete(page);
        apply();
        this.errors.delete(page);
      })
      .catch((err: unknown) => {
        if (latest()) this.failed(page, sid, failureText(err), quiet);
      })
      .finally(() => {
        if (busy.get(page) === turn) busy.delete(page);
        this.opts.onChange();
      });
  }

  /** What is out for `page` is no longer its read; the next one's turn. */
  private supersede(page: InnerPageId): number {
    const turn = (this.turns.get(page) ?? 0) + 1;
    this.turns.set(page, turn);
    return turn;
  }

  /** Pages a beat of the poll is asking again: no `loading` word for those
   * (the header would blink every five seconds), and a failure is the
   * page's `stale` row, not a toast on every beat. */
  private readonly quiet = new Map<InnerPageId, number>();

  private failed(page: InnerPageId, sid: string, why: string, quiet = false): void {
    if (sid === this.sid) {
      this.errors.set(page, why);
      this.partial.delete(page);
    }
    if (!quiet) this.opts.toast(`${INNER_PAGE_TITLES[page].toLowerCase()}: ${why}`);
  }

  private ask(method: string, params: Record<string, unknown> = {}, timeoutMs = PAGE_TIMEOUT_MS): Promise<unknown> {
    return this.opts.host.request(method, params, timeoutMs);
  }

  /** A project job event of the bridge, null when the bridge ended
   * (2026-12-25): the Research page and a question that waits for one. */
  projectJob(raw: unknown): void {
    this.sync();
    this.extra.projectJob(raw);
    this.opts.onChange();
  }

  /** The result of this job is on a page: nobody else prints it. */
  showsJob(jobId: string): boolean {
    return this.top()?.page === "research" || this.extra.awaits(jobId);
  }

  /** Nothing the person is reading would close if a viewer opened: no page,
   * or the Research page the loop was started from. */
  yieldsToLoop(): boolean {
    const top = this.top();
    return top === undefined || top.page === "research";
  }

  /** O3/CN6: `/status`'s endpoints ready row reads `list_stoppable_endpoints`
   * beside the page's own read: the page never waits for it, and a failed
   * read leaves the row's hint, never the page's error. `again`: an action
   * changed them, so a read already out does not count. */
  private readEndpoints(again = false): void {
    const sid = this.sid;
    const got = (reply: unknown): void => {
      if (sid !== this.sid) return;
      this.statusEndpoints = reply;
      this.noteEndpoints(reply);
      this.opts.onChange();
    };
    this.reads.run(this.readKey(ENDPOINTS), () => this.ask(ENDPOINTS), got, undefined, again);
  }

  /** The endpoints read by a page's own loader: used only while no later
   * read of them answered. */
  private tookEndpoints(at: number, reply: unknown): boolean {
    if (reply === undefined || !this.reads.take(this.readKey(ENDPOINTS), at)) return false;
    this.noteEndpoints(reply);
    return true;
  }

  private readKey(method: string): string {
    return `${this.sid} ${method}`;
  }

  /** `get_state` beside a page's own read, one at a time. */
  private readState(): void {
    const sid = this.sid;
    this.reads.run(this.readKey("get_state"), () => this.ask("get_state"), (snapshot) => this.gotState(sid, snapshot));
  }

  /** A fresh list of endpoints: what changed since the last one is said
   * (IC-02: ready, failed, created, removed), and the list is kept. */
  private noteEndpoints(reply: unknown): void {
    const facts = endpointFacts(reply, this.stateReply);
    for (const notice of endpointNotices(this.endpoints, facts)) this.opts.toast(notice);
    this.endpoints = facts;
  }

  /** Settings' rows from the snapshot, the console and the search server. */
  private drawSettings(): void {
    if (this.settingsSnap === null) return;
    const host = this.opts.host;
    const snap = this.searchWord === "" ? this.settingsSnap : { ...this.settingsSnap, searchServer: this.searchWord };
    this.setItems("settings", settingsItems(snap, host.runCommand !== undefined, host.console?.prefs()));
  }

  /** `search_server.status` answered: Settings has its Search server row. */
  private gotSearch(sid: string, reply: unknown): void {
    if (sid !== this.sid) return;
    this.searchWord = searchWords(reply)[0];
    this.drawSettings();
    this.opts.onChange();
  }

  /** The search server in words; "" until it is read. */
  private searchWord = "";

  /** The six replies of Compute as last read; null before the first. */
  private computeReplies: ComputeReplies | null = null;

  /** Compute's rows from its replies and the snapshot as they stand. */
  private drawCompute(): void {
    if (this.computeReplies === null) return;
    this.setItems("compute", this.withViews(computeItems({ ...this.computeReplies, state: this.stateReply }, this.opts.now())));
  }

  /** The snapshot answered: an endpoint's row and page have its facts now. */
  private gotState(sid: string, snapshot: unknown): void {
    if (sid !== this.sid) return;
    this.stateReply = snapshot;
    if (this.endpoints !== undefined && this.statusEndpoints !== undefined) this.endpoints = endpointFacts(this.statusEndpoints, snapshot);
    this.drawCompute();
    this.opts.onChange();
  }

  /** `/status`'s other reads, each on its own: one that fails says so on
   * its row. A beat of the poll asks only the quick ones again. */
  private readMore(quiet: boolean): void {
    const sid = this.sid;
    for (const read of STATUS_READS) {
      if (quiet && read.slow) continue;
      this.reads.run(
        this.readKey(read.method),
        () => this.ask(read.method),
        (reply) => this.gotMore(sid, read.key, reply, ""),
        (err: unknown) => this.gotMore(sid, read.key, undefined, failureText(err)),
      );
    }
  }

  private gotMore(sid: string, key: string, reply: unknown, error: string): void {
    if (sid !== this.sid) return;
    const errors = { ...this.more.errors };
    if (error === "") delete errors[key];
    else errors[key] = error;
    // A read that failed keeps the answer it had: the row stays, dated by its `stale` neighbours.
    this.more = { ...this.more, ...(error === "" ? { [key]: reply } : {}), errors };
    this.opts.onChange();
  }

  /** Several requests; the replies that came (undefined for a failure).
   * None came: the read failed (it throws the first failure, `load` keeps
   * it). Some came: a toast for the first failure, and `partial` says how
   * many did not answer, for the page's `degraded` row. */
  private async askAll(page: InnerPageId, methods: readonly Ask[], quiet = false): Promise<Asked> {
    const settled = await Promise.allSettled(methods.map((one) => (typeof one === "string" ? this.ask(one) : this.ask(one[0], { ...one[1] }))));
    const failed = settled.filter((one): one is PromiseRejectedResult => one.status === "rejected");
    const replies = settled.map((one) => (one.status === "fulfilled" ? one.value : undefined));
    const first = failed[0];
    if (first === undefined) return { replies, partial: "" };
    if (failed.length === methods.length) throw first.reason;
    const why = failureText(first.reason);
    if (!quiet) this.opts.toast(`${INNER_PAGE_TITLES[page].toLowerCase()}: ${why}`);
    return { replies, partial: `${failed.length} of ${plural(methods.length, "source", "sources")} did not answer (${why})` };
  }

  private setPartial(page: InnerPageId, partial: string): void {
    if (partial === "") this.partial.delete(page);
    else this.partial.set(page, partial);
  }

  private setItems(page: PickerPage, items: readonly PickerItem[]): void {
    const before = this.itemsOf(page);
    const after = items.map(cleanItem);
    this.items.set(page, after);
    for (const one of this.stack) if (one.kind === "picker" && one.page === page) one.picker = keepPlace(one.picker, before, after);
  }

  /** Each loader asks, then returns what stores the reply (`load` drops
   * it when the session changed meanwhile). */
  private readonly loaders: Readonly<Record<InnerPageId, (quiet: boolean) => Promise<() => void>>> = {
    library: async () => {
      const asked = await this.askAll("library", ["list_skills", "list_mcp_servers", "get_knowledge"]);
      const [skills, mcp, knowledge] = asked.replies;
      return () => {
        this.setItems("library", libraryItems({ skills, mcp, knowledge }));
        this.setPartial("library", asked.partial);
      };
    },
    workflows: () => this.readWorkflows(),
    run: () => this.readWorkflows(),
    compute: async (quiet) => {
      // `get_state` is not a source of the page: it only fills in an
      // endpoint's tier and times, so the page neither waits for it nor
      // fails with it; the rows are drawn again when it answers.
      this.readState();
      const at = this.reads.stamp();
      const asked = await this.askAll(
        "compute",
        ["list_models", "list_up_models", "list_stoppable_endpoints", ["jobs.durable.list", { limit: COMPUTE_JOBS_LIMIT }], "list_jobs", "get_resources"],
        quiet,
      );
      const [models, up, endpoints, durable, jobs, resources] = asked.replies;
      return () => {
        this.tookEndpoints(at, endpoints);
        this.host = machineHost(resources);
        this.computeReplies = { models, up, endpoints, durable, jobs, resources };
        this.drawCompute();
        this.setPartial("compute", asked.partial);
      };
    },
    models: async () => {
      const asked = await this.askAll("models", ["list_models", "list_up_models"]);
      const [models, up] = asked.replies;
      return () => {
        this.modelsEmpty = modelsEmptyReason(models, up);
        this.setItems("models", modelPageItems(models, up));
        this.setPartial("models", asked.partial);
      };
    },
    start: async () => {
      const reply = await this.ask("list_up_models");
      return () => this.setItems("start", startItems(reply));
    },
    detail: async () => {
      await this.detail?.load?.();
      return () => undefined;
    },
    settings: async () => {
      // The search server is a row of its own read: the page does not wait for it.
      const sid = this.sid;
      this.reads.run(this.readKey("search_server.status"), () => this.ask("search_server.status"), (search) => this.gotSearch(sid, search));
      const reply = await this.ask("get_state");
      return () => {
        this.settingsSnap = parseSettings(reply);
        this.drawSettings();
      };
    },
    definition: async () => {
      const { name, version } = this.definition;
      const reply = await this.ask("workflow.package", version === "" ? { workflow_name: name } : { workflow_name: name, version });
      return () => {
        // Another version was asked for meanwhile (`v` twice): not its files.
        if (this.definition.name !== name || this.definition.version !== version) return;
        this.definition = { ...this.definition, detail: definitionOf(reply, name) };
        this.readCatalog();
      };
    },
    // The files of the definition under it: F5 reads the package again.
    code: async () => {
      const apply = await this.loaders.definition(false);
      return () => {
        apply();
        this.setItems("code", codeItems(this.definition.detail));
      };
    },
    actions: async () => () => undefined,
    projects: async () => {
      const reply = await this.ask("project_list");
      return () => {
        this.projectNow = fieldOf(reply, "current");
        this.setItems("projects", projectItems(reply));
      };
    },
    status: async (quiet) => {
      const status = this.ask("get_status");
      this.readEndpoints();
      this.readMore(quiet);
      const [reply, error] = await status.then(
        (value): [unknown, string] => [value, ""],
        (err: unknown): [unknown, string] => [undefined, failureText(err)],
      );
      return () => {
        this.statusReply = reply;
        this.statusError = error;
      };
    },
    log: async () => {
      // Offline there is no session log to ask for: the page shows the
      // console's own notices, and its read is not one more failure among
      // them (review of 2026-12-31: `/log: 1 notice` led to a page headed
      // `✗ failed` that added `log: not available offline` to its list).
      if (this.opts.host.bridge() === "offline") return () => undefined;
      const reply = await this.ask("get_event_log", { limit: this.logLimit });
      return () => {
        const had = this.events.length;
        this.events = parseEventLog(reply);
        this.keepLogPlace(had);
      };
    },
    ...this.extra.loaders,
  };

  // ── keys ───────────────────────────────────────────────────────────────

  private pickerKey(top: PickerOpen, chord: string): void {
    if (chord === "." && this.dotKey(top)) return;
    // The catalog's server search (audit C2): Enter on words no row matches, Esc out of a search.
    if (this.extra.key(top.page, chord, top.picker.filter, this.shown(top))) return void (top.picker = initialPicker());
    const result = applyPickerKey(top.picker, chord, this.itemsOf(top.page));
    top.picker = result.state;
    const effect = result.effect;
    if (effect?.kind === "close") this.pop();
    else if (effect?.kind === "refresh") void this.load(top.page);
    else if (effect?.kind === "choose") this.choose(top.page, effect.id);
  }

  /** A key the page on top answers itself, before the document's own. */
  private docOwnKey(top: DocOpen, chord: string): boolean {
    if (top.page === "definition" && this.definitionKey(chord)) return true;
    if (top.page === "log" && this.logKey(top, chord)) return true;
    return chord === "." && this.docActions(top);
  }

  private docKey(top: DocOpen, chord: string): void {
    if (this.docOwnKey(top, chord)) return;
    const room = Math.max(1, this.lastHeight);
    const result = applyDocKey(top.doc, chord, this.docLines(top.page).length, room);
    top.doc = result.state;
    if (result.effect?.kind === "close") this.closeDoc();
    else if (result.effect?.kind === "refresh") void this.load(top.page);
    else if (typesOnDoc(chord)) this.sayDocKeys(top);
  }

  /** Esc on a document: it goes, and so does what it said about its keys
   * (the hint stood on the home screen after the page had closed). */
  private closeDoc(): void {
    this.pop();
    this.opts.clearToast?.(DOC_KEYS_HINT);
  }

  /** A letter typed on a document that takes none (UX review 2026-12-30,
   * persona-23: `j`, `k`, `G` and `q` on `/status` did nothing and nothing
   * said so): one line names the keys that work. It is said again once the
   * line has left the screen (`DOC_HINT_MS`; it was said once for each
   * opening, so the keys were silent again two seconds later), and not on
   * every key: each saying is a row of `/log`. */
  private sayDocKeys(top: DocOpen): void {
    const now = this.opts.now();
    if (top.saidAt !== undefined && now - top.saidAt < DOC_HINT_MS) return;
    top.saidAt = now;
    this.opts.toast(DOC_KEYS_HINT);
  }

  private formKey(top: FormOpen, chord: string): void {
    if (top.form === null) {
      if (chord === "escape") this.pop();
      return;
    }
    const before = top.form;
    const result = applyFormKey(before, chord, this.size);
    top.form = result.form;
    // What was typed is kept for the next time this form opens (persona-11).
    if (result.form.fields !== before.fields) this.formMemory.keep(result.form);
    if (result.effect !== undefined) this.formEffects[result.effect.kind](top, result.form);
  }

  private readonly formMemory = new FormMemory();

  private readonly formEffects: Readonly<Record<FormEffect["kind"], (top: FormOpen, form: RunForm) => void>> = {
    close: (_top, form) => {
      this.pop();
      if (this.formMemory.has(form)) this.opts.toast(FORM_VALUES_KEPT);
    },
    review: (top, form) => this.review(top, form),
    submit: (top, form) => this.submit(top, form),
  };

  /** Enter on a field (2026-12-30, rubric-05): a value that cannot be sent
   * is refused on the fields; else the form shows what would start. */
  private review(top: FormOpen, form: RunForm): void {
    const result = formParams(form);
    top.form = result.ok ? { ...form, error: "", stage: "review" } : { ...form, error: result.error, selected: result.field };
  }

  /** `/log`'s own keys: the filter on the prompt row (typing, Backspace,
   * Ctrl+U, Esc over a filter), and `home` at the top, which asks for older
   * events while there may be some. */
  private logKey(top: DocOpen, chord: string): boolean {
    const filter = logFilterKey(this.logFilter, chord);
    if (filter !== null) {
      this.logFilter = filter;
      top.doc = { scroll: DOC_END };
      return true;
    }
    const more = olderLimit(this.events.length, this.logLimit);
    if (chord !== "home" || more === null || docTop(top.doc, this.docLines("log").length, Math.max(1, this.lastHeight)) > 0) return false;
    this.logLimit = more;
    void this.load("log");
    return true;
  }

  /** After older events came: the event that was first stays first. */
  private keepLogPlace(had: number): void {
    const added = this.events.length - had;
    const open = this.stack.find((one): one is DocOpen => one.kind === "doc" && one.page === "log");
    if (open !== undefined && had > 0 && added > 0 && open.doc.scroll !== DOC_END) open.doc = { scroll: open.doc.scroll + added };
  }

  /** `.` on a document page with verbs: `/status` (where its blocks are
   * changed), a workflow's definition and a row's page (the row's verbs). */
  private docActions(top: DocOpen): boolean {
    const row = this.docActionRow(top.page);
    return row !== null && this.showActions(row);
  }

  /** The row `.` acts on, with its verbs; null: this document has none. */
  private docActionRow(page: DocPage): PickerItem | null {
    if (page === "status") return pageActionRow("status", "page", INNER_PAGE_TITLES.status, STATUS_VERBS);
    if (page === "definition") return definitionActionRow(this.definition.name, this.definition.version, this.definition.detail);
    return page === "detail" ? (this.detail?.verbs?.() ?? null) : null;
  }

  /** Ctrl+C as the composer has it: a picker's filter, or the text of the
   * form's field, is cleared first; else a hint, and a second press within
   * QUIT_WINDOW_MS quits. */
  private ctrlC(top: OpenPage): boolean {
    const at = this.ctrlCAt;
    this.ctrlCAt = null;
    if (this.clearInput(top)) this.opts.onChange();
    else if (at !== null && this.opts.now() - at <= QUIT_WINDOW_MS) this.opts.quit?.();
    else {
      this.ctrlCAt = this.opts.now();
      this.opts.toast(QUIT_HINT);
    }
    return true;
  }

  /** The page's typed text cleared; false when it had none. */
  private clearInput(top: OpenPage): boolean {
    if (top.kind === "picker" && top.picker.filter !== "") {
      top.picker = { ...top.picker, filter: "", selectedId: "" };
      return true;
    }
    if (top.kind === "doc" && top.page === "log" && this.logFilter !== "") {
      this.logFilter = "";
      return true;
    }
    if (top.kind !== "form" || top.form === null) return false;
    const cleared = applyFormKey(top.form, "ctrl+u").form;
    if (cleared === top.form) return false;
    top.form = cleared;
    return true;
  }

  private pop(): void {
    this.stack.pop();
  }

  /** How many rows the picker shows under its filter. */
  private shown(top: PickerOpen): number {
    return pickerRows(this.itemsOf(top.page), top.picker.filter).length;
  }

  /** The selected row of a picker, as drawn. */
  private selected(top: PickerOpen): PickerItem | undefined {
    return selectedItem(top.picker, pickerRows(this.itemsOf(top.page), top.picker.filter));
  }

  /** `.` on a list: the Actions page of the selected row, whatever the
   * filter (2026-12-25: a filter turned the `.` into text). A row with no
   * action says so; false when a filter needs the dot itself (`fit.py`). */
  private dotKey(top: PickerOpen): boolean {
    const row = this.selected(top);
    if (row !== undefined && this.showActions(row)) return true;
    if (top.picker.filter !== "") return false;
    this.opts.toast(ACTIONS_EMPTY);
    return true;
  }

  /** The Actions page of `row`; false when the row has no action. */
  private showActions(row: PickerItem, items: readonly PickerItem[] = [...rowActionItems(row), ...this.extra.actionItems(row)]): boolean {
    if (items.length === 0) return false;
    this.actionRow = row;
    this.setItems("actions", items);
    this.stack.push(this.fresh("actions"));
    return true;
  }

  /** The page of one row, over the page it came from. */
  private openDetail(detail: RowDetail): void {
    this.detail = detail;
    // Another row's page may have failed its read: that is not this one's.
    this.errors.delete("detail");
    this.supersede("detail");
    this.loading.delete("detail");
    // A page that reads nothing is there at once: no `loading` for a beat.
    if (detail.load !== undefined) return void this.push("detail");
    this.stack.push(this.fresh("detail"));
    this.opts.onChange();
  }

  /** `workflow.list`, for the Workflows page and "run workflow": both list
   * the same rows, by the session's project (`workflows.ts`). */
  private async readWorkflows(): Promise<() => void> {
    const reply = await this.ask("workflow.list");
    return () => {
      this.workflowList = reply;
      this.catalog = rowsUnder(reply, "workflows");
      this.showWorkflows();
    };
  }

  /** The two workflow lists from the last reply, the workflows of other
   * projects folded or not. */
  private showWorkflows(): void {
    const items = workflowPageItems(this.workflowList, this.opts.host.view().session.project, this.otherProjects);
    this.setItems("workflows", items);
    this.setItems("run", items);
  }

  /** Enter on the row that stands for the workflows of other projects:
   * they are listed, or folded away again. True when `id` is that row. */
  private foldWorkflows(id: string): boolean {
    if (id !== OTHERS_ID) return false;
    this.otherProjects = !this.otherProjects;
    this.showWorkflows();
    this.opts.onChange();
    return true;
  }

  /** `c` on the definition page: its registered files (2026-12-30). */
  private definitionCode(): boolean {
    if ((this.definition.detail?.files?.length ?? 0) === 0) return false;
    this.definitionVerbs.code();
    this.opts.onChange();
    return true;
  }

  /** The definition page's own keys: `r` or Enter opens the run form of
   * the version shown, `v` / `V` the next / previous version, `c` the
   * files. */
  private definitionKey(chord: string): boolean {
    if (chord === DEFINITION_KEYS.run || chord === "enter") {
      this.definitionVerbs.run();
      return true;
    }
    if (chord === DEFINITION_KEYS.code) return this.definitionCode();
    const step = versionStep(chord);
    return step !== 0 && this.stepVersion(step);
  }

  /** The page shows the next or the previous version; false while no
   * version is on screen. */
  private stepVersion(step: 1 | -1): boolean {
    const { name, version, detail } = this.definition;
    if (detail === null) return false;
    const next = cycleVersion(definitionVersions(detail), version === "" ? undefined : version, step);
    if (next === undefined || next === version) return true;
    this.definition = { name, version: next, detail: null };
    void this.load("definition");
    return true;
  }

  /** The verbs of the definition page (`row-actions.ts` `definition:…`). */
  private readonly definitionVerbs: Readonly<Record<DefinitionVerb, () => void>> = {
    run: () => void this.openForm(this.definition.name, this.definition.version),
    next: () => void this.stepVersion(1),
    previous: () => void this.stepVersion(-1),
    code: () => this.openCode(),
    export: () => void this.exportDefinition(),
  };

  /** The files of the definition on screen: they came with it, so the page
   * is there at once. */
  private openCode(): void {
    this.errors.delete("code");
    this.setItems("code", codeItems(this.definition.detail));
    this.stack.push(this.fresh("code"));
  }

  /** One registered file as a page of its own (WJ-12). */
  private openCodeFile(id: string): void {
    const file = codeFileOf(this.definition.detail, id);
    if (file === null) return this.info("code", id);
    // The page is drawn from its lines several times a frame: wrapped once per width.
    let drawn: { width: number; lines: DocLine[] } | null = null;
    const lines = (width: number): DocLine[] => (drawn?.width === width ? drawn : (drawn = { width, lines: codeFileLines(file, width) })).lines;
    this.openDetail({ crumb: file.path, still: true, lines });
  }

  /** `workflow.export` of the version on screen (WJ-16): the bridge saves
   * and verifies the zip and never overwrites. The toast and the page say
   * where it is. */
  private async exportDefinition(): Promise<void> {
    const { name, version } = this.definition;
    this.opts.toast(`exporting workflow ${safeText(name)}…`);
    try {
      const reply = await this.opts.host.request("workflow.export", version === "" ? { workflow_name: name } : { workflow_name: name, version }, WORKFLOW_EXPORT_TIMEOUT_MS);
      if (fieldOf(reply, "path") === "") throw new Error("the reply names no file");
      this.exported = { name, text: safeText(exportNotice(reply as WorkflowExportResult)) };
      this.opts.toast(this.exported.text);
    } catch (err) {
      this.opts.toast(`export of ${safeText(name)} failed: ${failureText(err)}`);
    }
    this.opts.onChange();
  }

  /** The catalog, for the shared mark of a definition no list was read for
   * (`/workflow show`). A failed read leaves the server's scope word. */
  private readCatalog(): void {
    if (this.catalog !== undefined) return;
    const sid = this.sid;
    this.ask("workflow.list").then(
      (reply) => {
        if (sid !== this.sid) return;
        this.catalog = rowsUnder(reply, "workflows");
        this.opts.onChange();
      },
      () => undefined,
    );
  }

  // ── what a choice does ─────────────────────────────────────────────────

  private readonly choosers: Readonly<Record<PickerPage, (id: string) => void>> = {
    library: (id) => this.chooseDefinition(id),
    workflows: (id) => void (this.foldWorkflows(id) || this.chooseDefinition(id)),
    run: (id) => void (this.foldWorkflows(id) || this.chooseWorkflow(id)),
    compute: (id) => this.chooseCompute(id),
    models: (id) => {
      const model = modelOf(id);
      if (model !== null) void this.setModel(model, true);
      else this.openProblem("models", id);
    },
    start: (id) => {
      const model = startModelOf(id);
      if (model === null) return;
      this.pop();
      this.act(rowActionOf(`actions:models:start:${model}`));
    },
    code: (id) => this.openCodeFile(id),
    settings: (id) => this.settingChosen[settingAction(id).kind](settingAction(id)),
    projects: (id) => {
      const project = projectOf(id);
      if (project !== null) void this.switchProject(project);
    },
    actions: (id) => this.runAction(id),
    changes: (id) => void this.extra.choose("changes", id),
    catalog: (id) => void this.extra.choose("catalog", id),
    knowledge: (id) => void this.extra.choose("knowledge", id),
    research: (id) => void this.extra.choose("research", id),
  };

  /** Compute rows that open a job's viewer need the host's `openRun`. */
  private withViews(items: readonly PickerItem[]): PickerItem[] {
    if (this.opts.host.openRun !== undefined) return [...items];
    return items.map((item) => (jobOfRow(item.id) === null ? item : withoutView(item)));
  }

  /** What Enter on a Settings row does, by the kind of its action. */
  private readonly settingChosen: Readonly<Record<SettingAction["kind"], (action: SettingAction) => void>> = {
    page: (action) => void this.push((action as Extract<SettingAction, { kind: "page" }>).page),
    command: (action) => this.runLine((action as Extract<SettingAction, { kind: "command" }>).line),
    toast: (action) => this.opts.toast((action as Extract<SettingAction, { kind: "toast" }>).text),
    detail: (action) => this.openDetail((action as Extract<SettingAction, { kind: "detail" }>).detail === "mode" ? this.modeDetail() : this.sandboxDetail()),
    toggle: (action) => this.toggle((action as Extract<SettingAction, { kind: "toggle" }>).what),
  };

  /** A switch of the Settings page: flipped in place, then the rows are
   * read again. The bell is the classic `/settings bell` (the workspace
   * owns it); the mouse is the renderer's (as Ctrl+Alt+M). */
  private toggle(what: "bell" | "mouse"): void {
    const host = this.opts.host;
    const port = host.console;
    if (port === undefined) return;
    if (what === "mouse") {
      port.toggleMouse();
      return void this.load("settings", true);
    }
    const done = host.runCommand?.(`/settings bell ${port.prefs().bell ? "off" : "on"}`);
    void Promise.resolve(done).finally(() => void this.load("settings", true));
  }

  private modeDetail(): RowDetail {
    return { crumb: "Mode", lines: () => modeLines(this.settingsSnap) };
  }

  /** The sandbox page: `session.sandbox_get`, and `.` switches it. */
  private sandboxDetail(): RowDetail {
    let reply: unknown = undefined;
    return {
      crumb: "Local sandbox",
      lines: () => (reply === undefined ? [] : sandboxLines(reply)),
      load: async () => {
        reply = await this.ask("session.sandbox_get");
      },
      verbs: () => pageActionRow("sandbox", "state", "Local sandbox", sandboxVerbs(reply)),
    };
  }

  /** An endpoint's page: its facts as last read, read again on F5 and on
   * every beat of the poll while it is open. */
  private endpointDetail(id: string): RowDetail {
    const found = (): EndpointFacts | undefined => (this.endpoints ?? []).find((one) => one.id === id);
    return {
      crumb: `Endpoint ${safeText(id)}`,
      lines: () => {
        const facts = found();
        return facts === undefined ? endpointGoneLines(id) : endpointDetailLines(facts, this.opts.now(), this.opts.tzOffsetMin?.() ?? 0);
      },
      load: async () => {
        const sid = this.sid;
        this.readState();
        const at = this.reads.stamp();
        const reply = await this.ask(ENDPOINTS);
        // An answer for the session before a switch is not this one's.
        if (sid === this.sid && this.tookEndpoints(at, reply)) this.statusEndpoints = reply;
      },
      verbs: () => (found() === undefined ? null : pageActionRow("endpoints", id, id, ["stop"])),
    };
  }

  private projectDetail(project: string): RowDetail {
    let reply: unknown = undefined;
    return {
      crumb: `Project ${safeText(project)}`,
      lines: () => (reply === undefined ? [] : projectStatusLines(project, reply, this.projectNow)),
      load: async () => {
        reply = await this.ask("project_status", { project_id: project });
      },
      // The row's own verbs, without the one that opens this page.
      verbs: () => pageActionRow("projects", project, project, (this.itemsOf("projects").find((one) => one.id === `projects:${project}`)?.actions ?? []).filter((verb) => verb !== "status")),
    };
  }

  /** Enter on a source that failed its probe: the whole error. */
  private openProblem(page: PickerPage, id: string): boolean {
    const problem = problemOf(id, this.itemsOf(page));
    if (problem === null) return false;
    this.openDetail({ crumb: `Probe of ${problem.source}`, lines: () => problemLines(problem.source, problem.error) });
    return true;
  }

  /** Enter on a Compute row that has a page of its own: the row that
   * starts an endpoint, an endpoint, a probe problem. */
  private openComputeRow(id: string): boolean {
    if (id === START_ENDPOINT_ID) return (void this.push("start"), true);
    const endpoint = endpointOf(id);
    if (endpoint === null) return this.openProblem("compute", id);
    this.openDetail(this.endpointDetail(endpoint));
    return true;
  }

  private chooseCompute(id: string): void {
    const model = modelOf(id);
    if (model !== null) return void this.setModel(model, false);
    if (this.openComputeRow(id)) return;
    const job = jobOfRow(id);
    const open = this.opts.host.openRun;
    if (job === null || open === undefined) return this.info("compute", id);
    this.park();
    open(`job:${job}`);
  }

  /** A Settings row that opens another surface: the pages close and the
   * line runs as typed. */
  private runLine(line: string): void {
    const run = this.opts.host.runCommand;
    if (run === undefined) return this.opts.toast(`type ${line} to open it`);
    this.stack = [];
    run(line);
  }

  /** An action row: the Actions page closes, then the action runs. */
  private runAction(id: string): void {
    if (this.extra.owns(id)) return this.runExtraAction(id);
    const action = rowActionOf(id);
    if (action === null) return;
    this.pop();
    const row = this.actionRow;
    this.actionRow = null;
    // Asking once more shows the two rows over the same row.
    if (action.kind === "confirm" && row !== null) return void this.showActions(row, action.items);
    this.act(action);
  }

  private act(action: RowAction | null): void {
    if (action !== null) this.actors[action.kind](action);
  }

  /** What each kind of action does (`row-actions.ts`). */
  private readonly actors: Readonly<Record<RowAction["kind"], (action: RowAction) => void>> = {
    view: (action) => this.chooseCompute(`jobs:${(action as Extract<RowAction, { kind: "view" }>).taskId.slice("job:".length)}`),
    slash: (action) => this.runSlash(action as Extract<RowAction, { kind: "slash" }>),
    rpc: (action) => this.runRpc(action as Extract<RowAction, { kind: "rpc" }>),
    line: (action) => this.runLine((action as Extract<RowAction, { kind: "line" }>).line),
    page: (action) => void this.push((action as Extract<RowAction, { kind: "page" }>).page),
    "project-status": (action) => this.openDetail(this.projectDetail((action as Extract<RowAction, { kind: "project-status" }>).project)),
    authz: () => this.checkAuthz(),
    definition: (action) => this.definitionVerbs[(action as Extract<RowAction, { kind: "definition" }>).verb](),
    "job-log": (action) => this.openJobLog((action as Extract<RowAction, { kind: "job-log" }>).jobId),
    "stop-job": (action) => this.stopJob((action as Extract<RowAction, { kind: "stop-job" }>).jobId),
    confirm: () => undefined,
    keep: () => undefined,
  };

  /** The log of a job the agent started in this session (2026-12-30). */
  private openJobLog(jobId: string): void {
    const open = this.opts.host.openJobLog;
    if (open === undefined) return this.opts.toast(`the log of job ${safeText(jobId)} cannot be opened here`);
    this.park();
    open(jobId);
  }

  /** `stop_job` answers whether it stopped anything: the toast says which. */
  private stopJob(jobId: string): void {
    const name = safeText(jobId);
    this.opts.host.request("stop_job", { job_id: jobId }, PAGE_TIMEOUT_MS).then(
      (reply) => {
        this.opts.toast(jobStoppedText(jobId, reply));
        this.reloadOpen();
      },
      (err: unknown) => this.opts.toast(`job ${name} not stopped: ${failureText(err)}`),
    );
  }

  /** The classic slash command through the bridge: its first output line
   * is the toast. The pages under it are asked again, and so are the
   * endpoints (a start or a stop changes them). */
  private runSlash(action: Extract<RowAction, { kind: "slash" }>): void {
    this.opts.toast(`${action.command}…`);
    this.opts.host.request("dispatch_slash_command", { command: action.command }, PAGE_TIMEOUT_MS).then(
      (reply) => {
        this.opts.toast(firstOutputLine(reply) || action.done);
        this.readEndpoints(true);
        this.reloadOpen();
      },
      (err: unknown) => this.opts.toast(`${action.command} failed: ${failureText(err)}`),
    );
  }

  private runRpc(action: Extract<RowAction, { kind: "rpc" }>): void {
    this.opts.host.request(action.method, { ...action.params }, PAGE_TIMEOUT_MS).then(
      (reply) => {
        this.opts.toast(fieldOf(reply, "message") || action.done);
        this.reloadOpen();
      },
      (err: unknown) => this.opts.toast(`${action.failed}: ${failureText(err)}`),
    );
  }

  /** The authorization check of `/health authz` (`lib/authz-audit.ts`): its
   * flags are rows of `/status` (slash A19). */
  private checkAuthz(): void {
    const sid = this.sid;
    this.more = { ...this.more, authz: null };
    void probeAuthz((method, params, timeoutMs) => this.opts.host.request(method, params, timeoutMs)).then((result) => {
      if (sid !== this.sid) return;
      this.more = { ...this.more, authz: { flags: result.flags, probed: result.probed } };
      this.opts.toast(result.flags.length === 0 ? `${AUTHZ_LABEL}: no flags` : `${AUTHZ_LABEL} check failed: ${plural(result.flags.length, "flag", "flags")}`);
      this.opts.onChange();
    });
  }

  /** Every page of the stack asked again, quietly (an action changed them). */
  private reloadOpen(): void {
    for (const one of this.stack) if (one.kind !== "form" && one.page !== "actions") void this.load(one.page, true);
  }

  /** An action row of lane knowledge's pages: the Actions page closes,
   * then the action runs (it says what happened and reloads its page). */
  private runExtraAction(id: string): void {
    this.pop();
    this.actionRow = null;
    this.extra.runAction(id);
  }

  /** Enter on a Library workflow: its definition page (D6); on a skill, an
   * MCP server or a memory row: its detail page (audits L1, L4, K8). */
  private chooseDefinition(id: string): void {
    const workflow = workflowOf(id);
    if (workflow === null) return void (this.extra.choose("library", id) || this.info("library", id));
    this.definition = { name: workflow.name, version: workflow.version, detail: null };
    void this.push("definition");
  }

  /** Enter on a row. A row that is not enterable has no main action: with
   * verbs it opens them (a model nobody serves offers "start an endpoint"),
   * without it says its words. */
  private choose(page: PickerPage, id: string): void {
    const item = this.itemsOf(page).find((one) => one.id === id);
    if (item?.enterable !== false) return this.choosers[page](id);
    if (!this.showActions(item)) this.info(page, id);
  }

  private chooseWorkflow(id: string): void {
    const workflow = workflowOf(id);
    if (workflow === null) return this.info("library", id);
    void this.openForm(workflow.name, workflow.version);
  }

  /** A row with no action: its words as a toast. */
  private info(page: PickerPage, id: string): void {
    const item = this.itemsOf(page).find((one) => one.id === id);
    if (item) this.opts.toast([item.title, item.detail, item.right].filter((part) => part !== "").join(SEP));
  }

  private async setModel(model: string, back: boolean): Promise<void> {
    if (back) this.pop();
    this.opts.onChange();
    try {
      await this.opts.host.request("set_model", { model }, PAGE_TIMEOUT_MS);
      this.opts.toast(`model: ${safeText(model)} (this session)`);
      this.forget("models", "compute", "settings");
    } catch (err) {
      this.opts.toast(`model not changed: ${failureText(err)}`);
    }
  }

  private async switchProject(project: string): Promise<void> {
    this.pop();
    this.opts.onChange();
    try {
      const reply = await this.opts.host.request("project_switch", { project_id: project }, PAGE_TIMEOUT_MS);
      const note = fieldOf(reply, "note");
      this.opts.toast([`project: ${safeText(project)}`, note].filter((part) => part !== "").join(SEP));
      this.remountProjectSession(project);
      this.forget("projects", "settings");
    } catch (err) {
      this.opts.toast(`project not switched: ${failureText(err)}`);
    }
  }

  /** The switch reply is not a canonical snapshot. Reload this same session
   * through the existing projection. A refresh failure keeps its truthful old
   * snapshot and leaves runtime inventory polling paused until a later reload. */
  private remountProjectSession(project: string): void {
    const sessionId = this.opts.host.view().session.id;
    const reread = (): void => this.forget("research", "knowledge", "catalog");
    void this.opts.host.request("load_session", { session_id: sessionId }, PAGE_TIMEOUT_MS).then(reread, (err: unknown) => {
      this.opts.toast(
        `project bridge accepted ${safeText(project)}, but session reload failed: ${failureText(err)}; ` +
        "inventory polling is paused on the prior canonical snapshot",
      );
    });
  }

  /** Pages whose rows changed: reloaded when they are open. */
  private forget(...pages: PickerPage[]): void {
    for (const page of pages) if (this.stack.some((one) => one.page === page)) void this.load(page);
  }

  private async openForm(name: string, version: string): Promise<void> {
    const entry: FormOpen = { kind: "form", page: "run", form: null, name };
    this.stack.push(entry);
    this.opts.onChange();
    const params: Record<string, unknown> = version === "" ? { workflow_name: name } : { workflow_name: name, version };
    // 2026-12-24 (audit WJ-07): what the package reads beyond its schema.
    // The definition page has it when the form opens from there; else it is
    // read beside the form, which does not wait for it.
    const known = this.definition.name === name && this.definition.version === version ? this.definition.detail : null;
    if (known === null) void this.readDefinitionInto(entry, name, params);
    try {
      const described = formFromDescribe(await this.ask("workflow_describe", params), name, version);
      // WJ-05: the run is started under the session's project.
      entry.form = this.formMemory.restore(withDefinition(withProject(described, this.opts.host.view().session.project), known ?? entry.detail ?? null));
    } catch (err) {
      if (this.top() === entry) this.pop();
      this.opts.toast(`workflow ${safeText(name)}: ${failureText(err)}`);
    }
    this.opts.onChange();
  }

  /** The package of the form's workflow, read beside `workflow_describe`:
   * its inferred parameters join the form when it answers (before or after
   * the form's own read). A package that cannot be read adds nothing: the
   * form keeps the schema's fields. */
  private async readDefinitionInto(entry: FormOpen, name: string, params: Record<string, unknown>): Promise<void> {
    const detail = await this.ask("workflow.package", params).then(
      (reply) => definitionOf(reply, name),
      () => null,
    );
    if (detail === null || !this.stack.includes(entry)) return;
    entry.detail = detail;
    if (entry.form !== null) entry.form = this.formMemory.restore(withDefinition(entry.form, detail));
    this.opts.onChange();
  }

  private submit(top: FormOpen, form: RunForm): void {
    const result = formParams(form);
    if (!result.ok) {
      const { stage: _stage, reviewTop: _top, ...fields } = form;
      top.form = { ...fields, error: result.error, selected: result.field };
      return;
    }
    this.pop();
    const name = safeText(result.params.workflow_name);
    const place = this.place();
    const sid = this.opts.host.view().session.id;
    // The values are kept under the form's version: the line names it.
    const ref = formRef(name, form.version);
    this.opts.toast(`starting ${name}…`);
    this.opts.host.request("workflow.run", { ...result.params }, RUN_TIMEOUT_MS).then(
      (reply) => {
        this.formMemory.forget(form);
        // The Thread keeps what a toast loses (2026-12-30, rubric-17).
        this.opts.record?.(sid, startedText(name, reply), followLine(reply));
        this.started(name, reply, place);
      },
      (err: unknown) => this.notStarted(sid, ref, runFailedText(name, failureText(err), this.formMemory.has(form), ref)),
    );
  }

  /** A run that did not start (2026-12-31, review of rubric-05): the form
   * is closed by then and a toast is gone in seconds, so the Thread keeps
   * the line too; Enter on it opens the form again, with the values. */
  private notStarted(sid: string, ref: string, text: string): void {
    this.opts.record?.(sid, text, `/run ${ref}`);
    this.opts.toast(text);
  }

  /** A run started (2026-12-24, audit WJ-18): the toast says so, and the
   * run's viewer opens in place of the pages, as the classic shell opened
   * the graph. With no id in the reply, or a host without viewers, the
   * toast alone (it names the command that follows the run). So it is when
   * the user went on meanwhile (2026-12-25): the answer may take a minute,
   * and a page opened since, or another session, is not taken away. */
  private started(name: string, reply: unknown, place: () => boolean): void {
    const id = fieldOf(reply, "execution_id");
    const open = this.opts.host.openRun;
    if (id === "" || open === undefined || !place()) return this.opts.toast(startedText(name, reply));
    this.opts.toast(startedText(name, reply, false));
    this.park();
    this.opts.onChange();
    open(id);
  }

  /** Where the user is now: the answer says whether they are still there. */
  private place(): () => boolean {
    const sid = this.opts.host.view().session.id;
    const pages = [...this.stack];
    return () => sid === this.opts.host.view().session.id && pages.length === this.stack.length && pages.every((page, at) => page === this.stack[at]);
  }

  // ── drawing ────────────────────────────────────────────────────────────

  /** The rows and the columns the last frame gave the page: PgUp/PgDn of a
   * document page, and the width of its state row. */

  /** What the read of `page` is doing, when it is not simply done. With
   * rows of an older read on screen a failure is `stale`, not `failed`. */
  private status(page: InnerPageId, hasRows: boolean): PaneState | undefined {
    if (this.loading.has(page) && !hasRows) return { kind: "loading" };
    const error = this.errors.get(page);
    if (error !== undefined) return { kind: hasRows ? "stale" : "error", text: error, ...this.retryKey() };
    const partial = this.partial.get(page);
    return partial === undefined ? undefined : { kind: "degraded", text: partial, ...this.retryKey() };
  }

  /** `f5 retry` on a read that failed, unless the console is offline: no
   * backend will answer a second time (UX review 2026-12-30, rubric-12:
   * `✗ failed: no bridge (offline) · f5 retry`, and F5 gave the same). */
  private retryKey(): { retry?: string } {
    return this.opts.host.bridge() === "offline" ? {} : { retry: KEY.retry };
  }

  /** The footer keys of a page; offline, without the keys that ask the
   * backend again. */
  private reachable(keys: readonly string[]): string[] {
    if (this.opts.host.bridge() !== "offline") return [...keys];
    return keys.filter((key) => key !== KEY.retry && key !== KEY.reload);
  }

  /** The header's word for the page on top: `loading` while a read is on
   * its way (whatever is on screen), else the state of the last read. */
  private chip(top: OpenPage): PaneStateKind | undefined {
    if (top.kind === "form") return top.form === null ? "loading" : undefined;
    if (this.loading.has(top.page)) return "loading";
    if (top.page === "status" && this.statusError !== "") return "error";
    return this.status(top.page, this.hasRows(top))?.kind;
  }

  private hasRows(top: PickerOpen | DocOpen): boolean {
    if (top.kind === "picker") return this.itemsOf(top.page).length > 0;
    if (top.page === "detail") return (this.detail?.lines(this.lastWidth).length ?? 0) > 0;
    if (top.page === "definition") return this.definition.detail !== null;
    return top.page === "log" ? this.events.length > 0 : this.statusReply !== undefined;
  }

  private stateLine(state: PaneState): Span[] {
    return stateRowSpans(state, { ...activeGlyphOptions(), width: this.lastWidth });
  }

  private logLines(): DocLine[] {
    const tz = this.opts.tzOffsetMin?.() ?? 0;
    const notices = noticeLines(this.opts.host.notices?.() ?? [], tz, this.logFilter);
    if (this.opts.host.bridge() === "offline") return [this.stateLine({ kind: "empty", text: LOG_OFFLINE }), ...notices];
    const status = this.status("log", this.events.length > 0);
    if (status !== undefined && this.events.length === 0) return [this.stateLine(status), ...notices];
    const older = this.logFilter === "" ? olderRow(this.events.length, this.logLimit) : [];
    const lines = [...older, ...logLines(this.events, this.logFilter, tz), ...notices];
    return status === undefined ? lines : [this.stateLine(status), ...lines];
  }

  /** The page of one row; while its read is on its way, the state row. */
  private detailLines(): DocLine[] {
    const lines = this.detail?.lines(this.lastWidth) ?? [];
    const status = this.status("detail", lines.length > 0);
    if (lines.length === 0) return [this.stateLine(status ?? { kind: "loading" })];
    return status === undefined ? lines : [this.stateLine(status), ...lines];
  }

  private definitionLines(): DocLine[] {
    const detail = this.definition.detail;
    if (detail !== null) {
      const shared = isSharedInCatalog(this.catalog ?? [], detail.workflow_name, detail.user_id);
      return definitionLines({ ...detail, shared }, this.lastWidth, this.exported.name === this.definition.name ? this.exported.text : "");
    }
    const status = this.status("definition", false) ?? { kind: "loading" as const, text: `loading ${safeText(this.definition.name)}` };
    return [this.stateLine(status)];
  }

  /** The lines of a document page, wrapped to the page: a row wider than
   * the page continues on the next one. 2026-12-25: the definition page
   * too (its graph is drawn to fit; its other rows were cut). */
  private docLines(page: DocPage, width = this.lastWidth): DocLine[] {
    if (page === "definition") return wrapDoc(this.definitionLines(), width);
    return wrapDoc(page === "log" ? this.logLines() : page === "detail" ? this.detailLines() : this.statusDoc(), width);
  }

  private statusDoc(): DocLine[] {
    const host = this.opts.host;
    return statusLines({
      reply: this.statusReply,
      error: this.statusError,
      bridge: host.bridge(),
      exceptions: host.exceptions(),
      view: host.view(),
      listed: host.listed?.(),
      endpoints: this.statusEndpoints,
      more: { ...this.more, now: this.opts.now() },
    });
  }

  private failedRead(page: InnerPageId): boolean {
    return this.errors.has(page) || this.partial.has(page) || (page === "status" && this.statusError !== "");
  }

  private pane(top: OpenPage, width: number, room: number): Pane {
    const shared = { crumbs: this.crumbs(), state: this.chip(top), help: helpKey("typing") };
    const pane = this.paneOf(top, width, room);
    return { ...shared, ...pane, keys: this.reachable(pane.keys), also: this.wideKey() };
  }

  private paneOf(top: OpenPage, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    if (top.kind === "doc") return this.docPane(top, width, room);
    return top.kind === "form" ? this.formPane(top, width, room) : this.pickerPane(top, width, room);
  }

  private docPane(top: DocOpen, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    const lines = this.docLines(top.page, width);
    const where = positionText(docTop(top.doc, lines.length, room), room, lines.length);
    return {
      body: docRows(lines, top.doc, width, room),
      prompt: this.docPrompt(top, where, width),
      keys: this.docKeys(top),
    };
  }

  /** The prompt row of a document: what it is and where it stands; on
   * `/log` the filter (typed there, IC-29). */
  private docPrompt(top: DocOpen, where: string, width: number): readonly Span[] {
    if (top.page !== "log") return hintPrompt(READ_ONLY, where);
    return this.logFilter === "" ? hintPrompt(LOG_FILTER_HINT, where) : pickerPrompt(this.logFilter, width).spans;
  }

  private formPane(top: FormOpen, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    const depth = this.stack.length;
    if (top.form === null) {
      const loading = this.stateLine({ kind: "loading", text: `loading ${safeText(top.name)}` });
      return { body: docRows([loading], initialDoc(), width, room), prompt: hintPrompt(READ_ONLY), keys: [escKey({ depth })] };
    }
    return { body: formLines(top.form, width, room), prompt: hintPrompt(formPromptText(top.form)), keys: formFooterKeys(depth, top.form.stage) };
  }

  /** The picker's rows and its filter row: `pickerLines` draws both, the
   * filter row last, and the pane has it in the composer's place. */
  private pickerPane(top: PickerOpen, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    const spec = PICKERS[top.page];
    const { filter } = top.picker;
    const rows = pickerRows(this.itemsOf(top.page), filter);
    const row = selectedItem(top.picker, rows);
    const status = this.status(top.page, this.itemsOf(top.page).length > 0);
    const glyphs = activeGlyphOptions();
    const lines = pickerLines({ rows, groups: this.groupsOf(top.page), selectedId: row?.id ?? "", filter, empty: this.emptyOf(top.page), status, width, height: room + 1, glyphs, summary: this.summaryOf(top.page) });
    return {
      body: lines.slice(0, -1),
      prompt: lines.at(-1)?.spans ?? [],
      keys: this.extra.footerKeys(top.page, filter, rows.length) ?? pickerFooterKeys(top.page, {
        rows: rows.length,
        failed: this.failedRead(top.page),
        filter,
        depth: this.stack.length,
        enter: row?.enterable !== false,
        row: row?.id,
        actions: (row?.actions?.length ?? 0) > 0,
      }),
    };
  }

  /** The groups of a page; Compute names the machine (IC-06). */
  private groupsOf(page: PickerPage): readonly PickerGroup[] {
    const groups = PICKERS[page].groups;
    if (page !== "compute" || this.host === "") return groups;
    return groups.map((group) => (group.key === "resources" ? { ...group, title: `${group.title} (${this.host})` } : group));
  }

  /** The words of an empty page; the model list says why it is empty (IC-04). */
  private emptyOf(page: PickerPage): string {
    return page === "models" && this.modelsEmpty !== "" ? `${MODELS_EMPTY}: ${this.modelsEmpty}` : PICKERS[page].empty;
  }

  /** The counts at the right of Compute's prompt row (IC-07). */
  private summaryOf(page: PickerPage): readonly string[] {
    return page === "compute" ? computeSummary(this.itemsOf("compute")) : [];
  }

  /** `Settings`, `Models`: every page of the stack, for the header. */
  private crumbs(): string[] {
    return this.stack.map((one) => this.crumb(one));
  }

  private crumb(one: OpenPage): string {
    if (one.kind === "form") return `${INNER_PAGE_TITLES.run} ${safeText(one.name)}`;
    if (one.page === "definition") return `${INNER_PAGE_TITLES.definition} ${safeText(this.definition.name)}`;
    if (one.page === "actions" && this.actionRow !== null) return `${INNER_PAGE_TITLES.actions} ${this.actionRow.title}`;
    if (one.page === "detail" && this.detail !== null) return safeText(this.detail.crumb);
    return safeText(this.extra.crumb(one.page) ?? "") || INNER_PAGE_TITLES[one.page];
  }

  /** The footer of a document page; the definition page names `r run`. */
  private docKeys(top: DocOpen): string[] {
    const filter = top.page === "log" ? this.logFilter : "";
    const keys = docFooterKeys({ depth: this.stack.length, failed: this.failedRead(top.page), filter, actions: this.docHasActions(top) });
    // `r run` takes the place of scrolling, never of Esc (2026-12-25).
    return top.page === "definition" ? [DEFINITION_RUN_KEY, ...keys.slice(1)].slice(0, FOOTER_KEYS_MAX) : keys;
  }

  /** A typed key the document on top takes itself, so the shell does not
   * hand it to the composer (below the width of a page beside the chat a
   * typed key closes a read-only document): `.` where it opens verbs, and
   * any text on `/log`, whose prompt row is a filter. */
  typesHere(chord: string): boolean {
    const top = this.top();
    if (top === undefined || top.kind !== "doc") return false;
    return top.page === "log" || (chord === "." && this.docHasActions(top));
  }

  /** `.` opens something on this document (the footer names it then). */
  private docHasActions(top: DocOpen): boolean {
    return (this.docActionRow(top.page)?.actions?.length ?? 0) > 0;
  }
}
