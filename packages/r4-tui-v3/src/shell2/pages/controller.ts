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
import { failureText } from "../sessions/feed";
import type { Screen } from "../state/screen";
import { firstOutputLine } from "../tasks/run-verb";
import { cycleVersion } from "../../lib/workflow-versions";
import type { WorkflowDefinitionDetail } from "../../lib/workflow-def-types";
import {
  COMPUTE_EMPTY,
  COMPUTE_GROUPS,
  MODELS_EMPTY,
  MODEL_GROUPS,
  computeItems,
  durableJobOf,
  mergedModelItems,
  modelOf,
} from "./compute";
import { DEFINITION_KEYS, DEFINITION_RUN_KEY, definitionLines, definitionOf, definitionVersions } from "./definition";
import { DOC_END, applyDocKey, docFooterKeys, docRows, docTop, initialDoc } from "./doc";
import { LIBRARY_EMPTY, LIBRARY_GROUPS, RUN_EMPTY, RUN_GROUPS, libraryItems, workflowOf } from "./library";
import { LOG_LIMIT, logLines, noticeLines, parseEventLog } from "./log";
import { applyPickerKey, initialPicker, pickerRows, selectedItem } from "./picker";
import { ACTIONS_EMPTY, ACTION_GROUPS, rowActionItems, rowActionOf } from "./row-actions";
import { pickerLines } from "./picker-render";
import { applyFormKey, formFooterKeys, formLines, formPromptText } from "./run-form-view";
import { formFromDescribe, formParams } from "./run-form";
import { PROJECTS_EMPTY, PROJECT_GROUPS, SETTINGS_GROUPS, parseSettings, projectItems, projectOf, settingAction, settingsItems } from "./settings-page";
import { statusLines } from "./status";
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
  type RunForm,
  INNER_PAGE_TITLES,
  PAGE_COMMANDS,
} from "./types";

/** What the controller reads of the runtime: `./types.ts` (moved there
 * 2026-12-04 with the members `notices`, `runCommand`, `openTaskView`). */
export type { PagesHost } from "./types";

export interface PagesOptions {
  host: PagesHost;
  now: () => number;
  onChange: () => void;
  toast: (text: string) => void;
  /** Ctrl+C twice on a page (the composer, unfocused, cannot see it). */
  quit?: () => void;
  /** Minutes east of UTC for the clocks of `/log` (`localOffsetMin`).
   * Absent: UTC. */
  tzOffsetMin?: () => number;
}

export type PickerPage = "library" | "compute" | "run" | "settings" | "models" | "projects" | "actions";
export type DocPage = "status" | "log" | "definition";

interface PickerOpen {
  kind: "picker";
  page: PickerPage;
  picker: PickerState;
}
interface DocOpen {
  kind: "doc";
  page: DocPage;
  doc: DocState;
}
interface FormOpen {
  kind: "form";
  page: "run";
  /** null until `workflow_describe` answers. */
  form: RunForm | null;
  name: string;
}
export type OpenPage = PickerOpen | DocOpen | FormOpen;

export const PAGE_TIMEOUT_MS = 30_000;
export const RUN_TIMEOUT_MS = 60_000;
/** What the state row of a read on its way says (the core's `loading`). */
export const LOADING = "loading…";
export const SETTINGS_EMPTY = "no settings to show";

interface PickerSpec {
  groups: readonly PickerGroup[];
  empty: string;
  /** What Enter does to a row, in the footer's words: `open` where a row
   * leads somewhere (a form, a page), `choose` where it sets something. */
  enter: string;
}

const PICKERS: Readonly<Record<PickerPage, PickerSpec>> = {
  library: { groups: LIBRARY_GROUPS, empty: LIBRARY_EMPTY, enter: KEY.open },
  run: { groups: RUN_GROUPS, empty: RUN_EMPTY, enter: KEY.open },
  compute: { groups: COMPUTE_GROUPS, empty: COMPUTE_EMPTY, enter: KEY.choose },
  models: { groups: MODEL_GROUPS, empty: MODELS_EMPTY, enter: KEY.choose },
  settings: { groups: SETTINGS_GROUPS, empty: SETTINGS_EMPTY, enter: KEY.open },
  projects: { groups: PROJECT_GROUPS, empty: PROJECTS_EMPTY, enter: KEY.choose },
  actions: { groups: ACTION_GROUPS, empty: ACTIONS_EMPTY, enter: KEY.confirm },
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
}

/** The footer keys of a picker page (`keys-vocab.ts`): Enter only while a
 * row is selected that acts on it (2026-12-04, PG1: a Compute machine row
 * named `enter choose` and only toasted), `. actions` while the row has
 * actions (then F5 gives way: at most three keys), `f5 retry` after a read
 * that failed, and what Esc does here (`clear` a filter, `back` one page,
 * `close`). */
export function pickerFooterKeys(page: PickerPage, context: PickerFooterContext): string[] {
  const enter = context.rows > 0 && context.enter !== false ? PICKERS[page].enter : "";
  const esc = escKey({ filter: context.filter, depth: context.depth });
  const f5 = context.failed ? KEY.retry : KEY.reload;
  if (context.actions !== true || context.filter !== "") return [enter, f5, esc];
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

const DOC_PAGES: ReadonlySet<InnerPageId> = new Set<InnerPageId>(["status", "log", "definition"]);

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
export function startedText(name: string, reply: unknown): string {
  const id = fieldOf(reply, "execution_id");
  const head = [`started ${name}`, id, fieldOf(reply, "status")].filter((part) => part !== "").join(SEP);
  return id === "" ? head : `${head}${SEP}/workflow graph ${id} follows it`;
}

export class PagesController {
  private stack: OpenPage[] = [];
  private readonly items = new Map<PickerPage, PickerItem[]>();
  private readonly loading = new Set<InnerPageId>();
  /** Why the last read of a page failed; no entry: it did not. */
  private readonly errors = new Map<InnerPageId, string>();
  /** Why a part of the last read of a page failed; no entry: none did. */
  private readonly partial = new Map<InnerPageId, string>();
  private statusReply: unknown = undefined;
  private statusError = "";
  private statusEndpoints: unknown = undefined;
  private events: LogEvent[] = [];
  private definition: DefinitionOpen = { name: "", version: "", detail: null };
  /** The row the Actions page acts on. */
  private actionRow: PickerItem | null = null;
  private ctrlCAt: number | null = null;
  /** The session the rows were read for (`sync`). */
  private sid = "";
  private readonly opts: PagesOptions;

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
    this.items.clear();
    this.errors.clear();
    this.partial.clear();
    this.events = [];
    this.statusReply = undefined;
    this.statusError = "";
    this.statusEndpoints = undefined;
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
    if (page !== "run" || target === "") {
      void this.open(page);
      return true;
    }
    this.stack = [];
    this.sync();
    const at = target.lastIndexOf("@");
    void (at > 0 ? this.openForm(target.slice(0, at), target.slice(at + 1)) : this.openForm(target, ""));
    return true;
  }

  /** The page closes without an effect (the shell quits, Ctrl+K). */
  close(): void {
    this.stack = [];
    this.opts.onChange();
  }

  /** One key while a page is open; false when none is. */
  key(chord: string): boolean {
    const top = this.top();
    if (top === undefined) return false;
    if (chord === "ctrl+c") return this.ctrlC(top);
    this.ctrlCAt = null;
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
  page(screen: Screen, width: number, toast: string): Screen {
    const top = this.top();
    if (top === undefined) return screen;
    const host = this.opts.host;
    const glyphs = activeGlyphOptions();
    const chrome = paneChrome(host.view(), { attention: host.attention?.(), exceptions: host.exceptions(), toast, glyphs });
    return paneScreen(screen, this.pane(top, width, paneRoom(screen)), chrome, width);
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
   * read works. A reply that comes after a session switch is dropped. */
  load(page: InnerPageId): Promise<void> {
    this.loading.add(page);
    const sid = this.sid;
    return this.loaders[page]()
      .then((apply) => {
        if (sid !== this.sid) return;
        this.partial.delete(page);
        apply();
        this.errors.delete(page);
      })
      .catch((err: unknown) => this.failed(page, sid, failureText(err)))
      .finally(() => {
        this.loading.delete(page);
        this.opts.onChange();
      });
  }

  private failed(page: InnerPageId, sid: string, why: string): void {
    if (sid === this.sid) {
      this.errors.set(page, why);
      this.partial.delete(page);
    }
    this.opts.toast(`${INNER_PAGE_TITLES[page].toLowerCase()}: ${why}`);
  }

  private ask(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return this.opts.host.request(method, params, PAGE_TIMEOUT_MS);
  }

  /** O3/CN6: `/status`'s endpoints ready row reads `list_stoppable_endpoints`
   * beside the page's own read: the page never waits for it, and a failed
   * read leaves the row's hint, never the page's error. */
  private readEndpoints(): void {
    this.ask("list_stoppable_endpoints").then(
      (reply) => {
        this.statusEndpoints = reply;
        this.opts.onChange();
      },
      () => undefined,
    );
  }

  /** Several requests; the replies that came (undefined for a failure).
   * None came: the read failed (it throws the first failure, `load` keeps
   * it). Some came: a toast for the first failure, and `partial` says how
   * many did not answer, for the page's `degraded` row. */
  private async askAll(page: InnerPageId, methods: readonly Ask[]): Promise<Asked> {
    const settled = await Promise.allSettled(methods.map((one) => (typeof one === "string" ? this.ask(one) : this.ask(one[0], { ...one[1] }))));
    const failed = settled.filter((one): one is PromiseRejectedResult => one.status === "rejected");
    const replies = settled.map((one) => (one.status === "fulfilled" ? one.value : undefined));
    const first = failed[0];
    if (first === undefined) return { replies, partial: "" };
    if (failed.length === methods.length) throw first.reason;
    const why = failureText(first.reason);
    this.opts.toast(`${INNER_PAGE_TITLES[page].toLowerCase()}: ${why}`);
    return { replies, partial: `${failed.length} of ${plural(methods.length, "source", "sources")} did not answer (${why})` };
  }

  private setPartial(page: InnerPageId, partial: string): void {
    if (partial === "") this.partial.delete(page);
    else this.partial.set(page, partial);
  }

  private setItems(page: PickerPage, items: readonly PickerItem[]): void {
    this.items.set(page, items.map(cleanItem));
  }

  /** Each loader asks, then returns what stores the reply (`load` drops
   * it when the session changed meanwhile). */
  private readonly loaders: Readonly<Record<InnerPageId, () => Promise<() => void>>> = {
    library: async () => {
      const asked = await this.askAll("library", ["workflow.list", "list_skills", "list_mcp_servers", "get_knowledge"]);
      const [workflows, skills, mcp, knowledge] = asked.replies;
      return () => {
        this.setItems("library", libraryItems({ workflows, skills, mcp, knowledge }));
        this.setPartial("library", asked.partial);
      };
    },
    run: async () => {
      const workflows = await this.ask("workflow.list");
      return () => this.setItems("run", libraryItems({ workflows }));
    },
    compute: async () => {
      const asked = await this.askAll("compute", [
        "list_models",
        "list_up_models",
        "list_stoppable_endpoints",
        ["jobs.durable.list", { limit: COMPUTE_JOBS_LIMIT }],
        "list_jobs",
        "get_resources",
      ]);
      const [models, up, endpoints, durable, jobs, resources] = asked.replies;
      return () => {
        this.setItems("compute", this.withViews(computeItems({ models, up, endpoints, durable, jobs, resources })));
        this.setPartial("compute", asked.partial);
      };
    },
    models: async () => {
      const asked = await this.askAll("models", ["list_models", "list_up_models"]);
      const [models, up] = asked.replies;
      return () => {
        this.setItems("models", mergedModelItems(models, up));
        this.setPartial("models", asked.partial);
      };
    },
    settings: async () => {
      const reply = await this.ask("get_state");
      return () => this.setItems("settings", settingsItems(parseSettings(reply), this.opts.host.runCommand !== undefined));
    },
    definition: async () => {
      const { name, version } = this.definition;
      const reply = await this.ask("workflow.package", version === "" ? { workflow_name: name } : { workflow_name: name, version });
      return () => {
        this.definition = { ...this.definition, detail: definitionOf(reply, name) };
      };
    },
    actions: async () => () => undefined,
    projects: async () => {
      const reply = await this.ask("project_list");
      return () => this.setItems("projects", projectItems(reply));
    },
    status: async () => {
      const status = this.ask("get_status");
      this.readEndpoints();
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
      const reply = await this.ask("get_event_log", { limit: LOG_LIMIT });
      return () => {
        this.events = parseEventLog(reply);
      };
    },
  };

  // ── keys ───────────────────────────────────────────────────────────────

  private pickerKey(top: PickerOpen, chord: string): void {
    if (chord === "." && top.picker.filter === "" && this.openActions(top)) return;
    const result = applyPickerKey(top.picker, chord, this.itemsOf(top.page));
    top.picker = result.state;
    const effect = result.effect;
    if (effect?.kind === "close") this.pop();
    else if (effect?.kind === "refresh") void this.load(top.page);
    else if (effect?.kind === "choose") this.choose(top.page, effect.id);
  }

  private docKey(top: DocOpen, chord: string): void {
    if (top.page === "definition" && this.definitionKey(chord)) return;
    const room = Math.max(1, this.lastHeight);
    const result = applyDocKey(top.doc, chord, this.docLines(top.page).length, room);
    top.doc = result.state;
    if (result.effect?.kind === "close") this.pop();
    else if (result.effect?.kind === "refresh") void this.load(top.page);
  }

  private formKey(top: FormOpen, chord: string): void {
    if (top.form === null) {
      if (chord === "escape") this.pop();
      return;
    }
    const result = applyFormKey(top.form, chord);
    top.form = result.form;
    if (result.effect?.kind === "close") this.pop();
    else if (result.effect?.kind === "submit") this.submit(top, top.form);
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
    if (top.kind !== "form" || top.form === null) return false;
    const cleared = applyFormKey(top.form, "ctrl+u").form;
    if (cleared === top.form) return false;
    top.form = cleared;
    return true;
  }

  private pop(): void {
    this.stack.pop();
  }

  /** The selected row of a picker, as drawn. */
  private selected(top: PickerOpen): PickerItem | undefined {
    return selectedItem(top.picker, pickerRows(this.itemsOf(top.page), top.picker.filter));
  }

  /** `.` on a row with actions: the Actions page of that row; false when
   * the row has none (the `.` is then typed into the filter). */
  private openActions(top: PickerOpen): boolean {
    const row = this.selected(top);
    const items = row === undefined ? [] : rowActionItems(row);
    if (row === undefined || items.length === 0) return false;
    this.actionRow = row;
    this.setItems("actions", items);
    this.stack.push(this.fresh("actions"));
    return true;
  }

  /** The definition page's own keys: `r` or Enter opens the run form of
   * the version shown, `v` / `V` the next / previous version. */
  private definitionKey(chord: string): boolean {
    const { name, version, detail } = this.definition;
    if (chord === DEFINITION_KEYS.run || chord === "enter") {
      void this.openForm(name, version);
      return true;
    }
    const step = chord === DEFINITION_KEYS.nextVersion ? 1 : chord === DEFINITION_KEYS.previousVersion ? -1 : 0;
    if (step === 0 || detail === null) return false;
    const next = cycleVersion(definitionVersions(detail), version === "" ? undefined : version, step);
    if (next === undefined || next === version) return true;
    this.definition = { name, version: next, detail: null };
    void this.load("definition");
    return true;
  }

  // ── what a choice does ─────────────────────────────────────────────────

  private readonly choosers: Readonly<Record<PickerPage, (id: string) => void>> = {
    library: (id) => this.chooseDefinition(id),
    run: (id) => this.chooseWorkflow(id),
    compute: (id) => this.chooseCompute(id),
    models: (id) => {
      const model = modelOf(id);
      if (model !== null) void this.setModel(model, true);
    },
    settings: (id) => {
      const action = settingAction(id);
      if (action.kind === "page") void this.push(action.page);
      else if (action.kind === "command") this.runLine(action.line);
      else this.opts.toast(action.text);
    },
    projects: (id) => {
      const project = projectOf(id);
      if (project !== null) void this.switchProject(project);
    },
    actions: (id) => this.runAction(id),
  };

  /** Compute rows that open a view need the host's `openTaskView`. */
  private withViews(items: readonly PickerItem[]): PickerItem[] {
    if (this.opts.host.openTaskView !== undefined) return [...items];
    return items.map((item) => (durableJobOf(item.id) === null ? item : { ...item, enterable: false }));
  }

  private chooseCompute(id: string): void {
    const model = modelOf(id);
    if (model !== null) return void this.setModel(model, false);
    const job = durableJobOf(id);
    const open = this.opts.host.openTaskView;
    if (job === null || open === undefined) return this.info("compute", id);
    this.stack = [];
    open("logs", `job:${job}`);
  }

  /** A Settings row that opens another surface: the pages close and the
   * line runs as typed. */
  private runLine(line: string): void {
    const run = this.opts.host.runCommand;
    if (run === undefined) return this.opts.toast(`type ${line} to open it`);
    this.stack = [];
    run(line);
  }

  /** An action row: the classic slash command through the bridge (its first
   * output line is the toast), or the job's viewer. */
  private runAction(id: string): void {
    const action = rowActionOf(id);
    if (action === null) return;
    this.pop();
    this.actionRow = null;
    if (action.kind === "view") return this.chooseCompute(`jobs:${action.taskId.slice("job:".length)}`);
    this.opts.toast(`${action.command}…`);
    this.opts.host.request("dispatch_slash_command", { command: action.command }, PAGE_TIMEOUT_MS).then(
      (reply) => {
        this.opts.toast(firstOutputLine(reply) || action.done);
        this.forget("compute");
      },
      (err: unknown) => this.opts.toast(`${action.command} failed: ${failureText(err)}`),
    );
  }

  /** Enter on a Library workflow: its definition page (D6). */
  private chooseDefinition(id: string): void {
    const workflow = workflowOf(id);
    if (workflow === null) return this.info("library", id);
    this.definition = { name: workflow.name, version: workflow.version, detail: null };
    void this.push("definition");
  }

  private choose(page: PickerPage, id: string): void {
    this.choosers[page](id);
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
    void this.opts.host.request("load_session", { session_id: sessionId }, PAGE_TIMEOUT_MS).catch((err: unknown) => {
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
    try {
      entry.form = formFromDescribe(await this.ask("workflow_describe", params), name, version);
    } catch (err) {
      if (this.top() === entry) this.pop();
      this.opts.toast(`workflow ${safeText(name)}: ${failureText(err)}`);
    }
    this.opts.onChange();
  }

  private submit(top: FormOpen, form: RunForm): void {
    const result = formParams(form);
    if (!result.ok) {
      top.form = { ...form, error: result.error, selected: result.field };
      return;
    }
    this.pop();
    const name = safeText(result.params.workflow_name);
    this.opts.toast(`starting ${name}…`);
    this.opts.host.request("workflow.run", { ...result.params }, RUN_TIMEOUT_MS).then(
      (reply) => this.opts.toast(startedText(name, reply)),
      (err: unknown) => this.opts.toast(`run of ${name} failed: ${failureText(err)}`),
    );
  }

  // ── drawing ────────────────────────────────────────────────────────────

  /** The rows and the columns the last frame gave the page: PgUp/PgDn of a
   * document page, and the width of its state row. */
  private lastHeight = 1;
  private lastWidth = 80;

  /** What the read of `page` is doing, when it is not simply done. With
   * rows of an older read on screen a failure is `stale`, not `failed`. */
  private status(page: InnerPageId, hasRows: boolean): PaneState | undefined {
    if (this.loading.has(page) && !hasRows) return { kind: "loading" };
    const error = this.errors.get(page);
    if (error !== undefined) return { kind: hasRows ? "stale" : "error", text: error, retry: KEY.retry };
    const partial = this.partial.get(page);
    return partial === undefined ? undefined : { kind: "degraded", text: partial, retry: KEY.retry };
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
    if (top.page === "definition") return this.definition.detail !== null;
    return top.page === "log" ? this.events.length > 0 : this.statusReply !== undefined;
  }

  private stateLine(state: PaneState): Span[] {
    return stateRowSpans(state, { ...activeGlyphOptions(), width: this.lastWidth });
  }

  private logLines(): DocLine[] {
    const tz = this.opts.tzOffsetMin?.() ?? 0;
    const notices = noticeLines(this.opts.host.notices?.() ?? [], tz);
    const status = this.status("log", this.events.length > 0);
    if (status !== undefined && this.events.length === 0) return [this.stateLine(status), ...notices];
    const lines = [...logLines(this.events, "", tz), ...notices];
    return status === undefined ? lines : [this.stateLine(status), ...lines];
  }

  private definitionLines(): DocLine[] {
    const detail = this.definition.detail;
    if (detail !== null) return definitionLines(detail, this.lastWidth);
    const status = this.status("definition", false) ?? { kind: "loading" as const, text: `loading ${safeText(this.definition.name)}` };
    return [this.stateLine(status)];
  }

  private docLines(page: DocPage): DocLine[] {
    if (page === "log") return this.logLines();
    if (page === "definition") return this.definitionLines();
    const host = this.opts.host;
    return statusLines({
      reply: this.statusReply,
      error: this.statusError,
      bridge: host.bridge(),
      exceptions: host.exceptions(),
      view: host.view(),
      endpoints: this.statusEndpoints,
    });
  }

  private failedRead(page: InnerPageId): boolean {
    return this.errors.has(page) || this.partial.has(page) || (page === "status" && this.statusError !== "");
  }

  private pane(top: OpenPage, width: number, room: number): Pane {
    this.lastHeight = room;
    this.lastWidth = width;
    const shared = { crumbs: this.crumbs(), state: this.chip(top), help: helpKey("typing") };
    if (top.kind === "doc") return { ...shared, ...this.docPane(top, width, room) };
    if (top.kind === "form") return { ...shared, ...this.formPane(top, width, room) };
    return { ...shared, ...this.pickerPane(top, width, room) };
  }

  private docPane(top: DocOpen, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    const lines = this.docLines(top.page);
    const where = positionText(docTop(top.doc, lines.length, room), room, lines.length);
    return {
      body: docRows(lines, top.doc, width, room),
      prompt: hintPrompt(READ_ONLY, where),
      keys: this.docKeys(top),
    };
  }

  private formPane(top: FormOpen, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    const depth = this.stack.length;
    if (top.form === null) {
      const loading = this.stateLine({ kind: "loading", text: `loading ${safeText(top.name)}` });
      return { body: docRows([loading], initialDoc(), width, room), prompt: hintPrompt(READ_ONLY), keys: [escKey({ depth })] };
    }
    return { body: formLines(top.form, width, room), prompt: hintPrompt(formPromptText(top.form)), keys: formFooterKeys(depth) };
  }

  /** The picker's rows and its filter row: `pickerLines` draws both, the
   * filter row last, and the pane has it in the composer's place. */
  private pickerPane(top: PickerOpen, width: number, room: number): Pick<Pane, "body" | "prompt" | "keys"> {
    const spec = PICKERS[top.page];
    const { filter, selectedId } = top.picker;
    const rows = pickerRows(this.itemsOf(top.page), filter);
    const row = selectedItem(top.picker, rows);
    const status = this.status(top.page, this.itemsOf(top.page).length > 0);
    const glyphs = activeGlyphOptions();
    const lines = pickerLines({ rows, groups: spec.groups, selectedId, filter, empty: spec.empty, status, width, height: room + 1, glyphs });
    return {
      body: lines.slice(0, -1),
      prompt: lines.at(-1)?.spans ?? [],
      keys: pickerFooterKeys(top.page, {
        rows: rows.length,
        failed: this.failedRead(top.page),
        filter,
        depth: this.stack.length,
        enter: row?.enterable !== false,
        actions: (row?.actions?.length ?? 0) > 0,
      }),
    };
  }

  /** `Settings`, `Models`: every page of the stack, for the header. */
  private crumbs(): string[] {
    return this.stack.map((one) => this.crumb(one));
  }

  private crumb(one: OpenPage): string {
    if (one.kind === "form") return `${INNER_PAGE_TITLES.run} ${safeText(one.name)}`;
    if (one.page === "definition") return `${INNER_PAGE_TITLES.definition} ${safeText(this.definition.name)}`;
    if (one.page === "actions" && this.actionRow !== null) return `${INNER_PAGE_TITLES.actions} ${this.actionRow.title}`;
    return INNER_PAGE_TITLES[one.page];
  }

  /** The footer of a document page; the definition page names `r run`. */
  private docKeys(top: DocOpen): string[] {
    const keys = docFooterKeys({ depth: this.stack.length, failed: this.failedRead(top.page) });
    return top.page === "definition" ? [DEFINITION_RUN_KEY, ...keys].slice(0, FOOTER_KEYS_MAX) : keys;
  }
}
