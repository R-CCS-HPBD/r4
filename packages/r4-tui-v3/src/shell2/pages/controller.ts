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
 */

import { type Row, MARK, SEP, safeText, span, truncateSpans } from "../../../../r4-console-core/src/render/index";
import type { SessionView } from "../../../../r4-console-core/src/view/index";
import { QUIT_HINT, QUIT_WINDOW_MS } from "../composer/model";
import { failureText } from "../sessions/feed";
import { justify } from "../sessions/render-kit";
import type { Screen } from "../state/screen";
import { COMPUTE_EMPTY, COMPUTE_GROUPS, MODELS_EMPTY, MODEL_GROUPS, computeItems, modelItems, modelOf } from "./compute";
import { DOC_END, DOC_FOOTER_KEYS, applyDocKey, docRows, initialDoc } from "./doc";
import { LIBRARY_EMPTY, LIBRARY_GROUPS, RUN_EMPTY, RUN_GROUPS, libraryItems, workflowOf } from "./library";
import { LOG_LIMIT, logLines, parseEventLog } from "./log";
import { applyPickerKey, initialPicker, pickerRows } from "./picker";
import { pickerLines } from "./picker-render";
import { FORM_FOOTER_KEYS, applyFormKey, formLines } from "./run-form-view";
import { formFromDescribe, formParams } from "./run-form";
import { PROJECTS_EMPTY, PROJECT_GROUPS, SETTINGS_GROUPS, parseSettings, projectItems, projectOf, settingAction, settingsItems } from "./settings-page";
import { statusLines } from "./status";
import { activeGlyphOptions } from "../settings/active";
import {
  type DocLine,
  type DocState,
  type LogEvent,
  type PageId,
  type PickerGroup,
  type PickerItem,
  type PickerState,
  type RunForm,
  PAGE_COMMANDS,
  PAGE_TITLES,
} from "./types";

/** What the controller reads of the runtime (`SessionRuntime` has it). */
export interface PagesHost {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  view(): SessionView;
  /** The bridge state word (`SessionRuntime.status`). */
  bridge(): string;
  exceptions(): readonly string[];
}

export interface PagesOptions {
  host: PagesHost;
  now: () => number;
  onChange: () => void;
  toast: (text: string) => void;
  /** Ctrl+C twice on a page (the composer, unfocused, cannot see it). */
  quit?: () => void;
}

export type PickerPage = "library" | "compute" | "run" | "settings" | "models" | "projects";
export type DocPage = "status" | "log";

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
export const LOADING = "loading…";
export const PICKER_FOOTER_KEYS: readonly string[] = ["enter choose", "f5 refresh", "esc back"];

const PICKERS: Readonly<Record<PickerPage, { groups: readonly PickerGroup[]; empty: string }>> = {
  library: { groups: LIBRARY_GROUPS, empty: LIBRARY_EMPTY },
  run: { groups: RUN_GROUPS, empty: RUN_EMPTY },
  compute: { groups: COMPUTE_GROUPS, empty: COMPUTE_EMPTY },
  models: { groups: MODEL_GROUPS, empty: MODELS_EMPTY },
  settings: { groups: SETTINGS_GROUPS, empty: LOADING },
  projects: { groups: PROJECT_GROUPS, empty: PROJECTS_EMPTY },
};

const DOC_PAGES: ReadonlySet<PageId> = new Set<PageId>(["status", "log"]);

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

export class PagesController {
  private stack: OpenPage[] = [];
  private readonly items = new Map<PickerPage, PickerItem[]>();
  private readonly loading = new Set<PageId>();
  private statusReply: unknown = undefined;
  private statusError = "";
  private events: LogEvent[] = [];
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
    this.events = [];
    this.statusReply = undefined;
    this.statusError = "";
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

  /** The frame with the page in place of the Thread, the live line and
   * the dock; `project › <page>` in the header; the page's keys (or the
   * toast) as the footer. */
  page(screen: Screen, width: number, toast: string): Screen {
    const top = this.top();
    if (top === undefined) return screen;
    const height = screen.thread.length + screen.live.length + screen.dock.length;
    const thread = this.body(top, width, height);
    const text = toast !== "" ? toast : this.footerKeys(top).join(SEP);
    const footer: Row = { region: "footer", spans: truncateSpans([span(` ${text}`, toast !== "" ? undefined : "dim")], width) };
    return { ...screen, header: [this.header(width)], thread, live: [], dock: [], footer: [footer] };
  }

  // ── opening and loading ────────────────────────────────────────────────

  private push(page: PageId): Promise<void> {
    this.sync();
    this.stack.push(this.fresh(page));
    this.opts.onChange();
    return this.load(page);
  }

  private fresh(page: PageId): OpenPage {
    // The event log comes oldest first: `/log` opens at its newest event.
    if (page === "log") return { kind: "doc", page, doc: { scroll: DOC_END } };
    if (DOC_PAGES.has(page)) return { kind: "doc", page: page as DocPage, doc: initialDoc() };
    return { kind: "picker", page: page as PickerPage, picker: initialPicker() };
  }

  /** Ask for what `page` shows; a failure is a toast and the old rows stay.
   * A reply that comes after a session switch is dropped. */
  load(page: PageId): Promise<void> {
    this.loading.add(page);
    const sid = this.sid;
    return this.loaders[page]()
      .then((apply) => {
        if (sid === this.sid) apply();
      })
      .catch((err: unknown) => this.opts.toast(`${PAGE_TITLES[page].toLowerCase()}: ${failureText(err)}`))
      .finally(() => {
        this.loading.delete(page);
        this.opts.onChange();
      });
  }

  private ask(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return this.opts.host.request(method, params, PAGE_TIMEOUT_MS);
  }

  /** Several requests; the replies that came (undefined for a failure),
   * and a toast for the first failure. */
  private async askAll(page: PageId, methods: readonly string[]): Promise<unknown[]> {
    const settled = await Promise.allSettled(methods.map((method) => this.ask(method)));
    const failed = settled.find((one): one is PromiseRejectedResult => one.status === "rejected");
    if (failed) this.opts.toast(`${PAGE_TITLES[page].toLowerCase()}: ${failureText(failed.reason)}`);
    return settled.map((one) => (one.status === "fulfilled" ? one.value : undefined));
  }

  private setItems(page: PickerPage, items: readonly PickerItem[]): void {
    this.items.set(page, items.map(cleanItem));
  }

  /** Each loader asks, then returns what stores the reply (`load` drops
   * it when the session changed meanwhile). */
  private readonly loaders: Readonly<Record<PageId, () => Promise<() => void>>> = {
    library: async () => {
      const [workflows, skills, mcp, knowledge] = await this.askAll("library", ["workflow.list", "list_skills", "list_mcp_servers", "get_knowledge"]);
      return () => this.setItems("library", libraryItems({ workflows, skills, mcp, knowledge }));
    },
    run: async () => {
      const workflows = await this.ask("workflow.list");
      return () => this.setItems("run", libraryItems({ workflows }));
    },
    compute: async () => {
      const [models, endpoints, jobs, resources] = await this.askAll("compute", ["list_models", "list_stoppable_endpoints", "list_jobs", "get_resources"]);
      return () => this.setItems("compute", computeItems({ models, endpoints, jobs, resources }));
    },
    models: async () => {
      const reply = await this.ask("list_models");
      return () => this.setItems("models", modelItems(reply));
    },
    settings: async () => {
      const reply = await this.ask("get_state");
      return () => this.setItems("settings", settingsItems(parseSettings(reply)));
    },
    projects: async () => {
      const reply = await this.ask("project_list");
      return () => this.setItems("projects", projectItems(reply));
    },
    status: async () => {
      const [reply, error] = await this.ask("get_status").then(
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
    const result = applyPickerKey(top.picker, chord, this.itemsOf(top.page));
    top.picker = result.state;
    const effect = result.effect;
    if (effect?.kind === "close") this.pop();
    else if (effect?.kind === "refresh") void this.load(top.page);
    else if (effect?.kind === "choose") this.choose(top.page, effect.id);
  }

  private docKey(top: DocOpen, chord: string): void {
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

  // ── what a choice does ─────────────────────────────────────────────────

  private readonly choosers: Readonly<Record<PickerPage, (id: string) => void>> = {
    library: (id) => this.chooseWorkflow(id),
    run: (id) => this.chooseWorkflow(id),
    compute: (id) => {
      const model = modelOf(id);
      if (model === null) this.info("compute", id);
      else void this.setModel(model, false);
    },
    models: (id) => {
      const model = modelOf(id);
      if (model !== null) void this.setModel(model, true);
    },
    settings: (id) => {
      const action = settingAction(id);
      if (action.kind === "page") void this.push(action.page);
      else this.opts.toast(action.text);
    },
    projects: (id) => {
      const project = projectOf(id);
      if (project !== null) void this.switchProject(project);
    },
  };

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
      (reply) => this.opts.toast([`started ${name}`, fieldOf(reply, "execution_id"), fieldOf(reply, "status")].filter((part) => part !== "").join(SEP)),
      (err: unknown) => this.opts.toast(`run of ${name} failed: ${failureText(err)}`),
    );
  }

  // ── drawing ────────────────────────────────────────────────────────────

  /** The rows the last frame gave the page: PgUp/PgDn of a document page. */
  private lastHeight = 1;

  private docLines(page: DocPage): DocLine[] {
    if (page === "log") return logLines(this.events, "");
    const host = this.opts.host;
    return statusLines({ reply: this.statusReply, error: this.statusError, bridge: host.bridge(), exceptions: host.exceptions(), view: host.view() });
  }

  private body(top: OpenPage, width: number, height: number): Row[] {
    this.lastHeight = height;
    if (top.kind === "doc") return docRows(this.docLines(top.page), top.doc, width, height);
    if (top.kind === "form") return top.form === null ? docRows([[span(` ${LOADING}`, "dim")]], initialDoc(), width, height) : formLines(top.form, width, height);
    const spec = PICKERS[top.page];
    const empty = this.loading.has(top.page) ? LOADING : spec.empty;
    const rows = pickerRows(this.itemsOf(top.page), top.picker.filter);
    const glyphs = activeGlyphOptions();
    return pickerLines({ rows, groups: spec.groups, selectedId: top.picker.selectedId, filter: top.picker.filter, empty, width, height, glyphs });
  }

  private footerKeys(top: OpenPage): readonly string[] {
    if (top.kind === "doc") return DOC_FOOTER_KEYS;
    return top.kind === "form" ? FORM_FOOTER_KEYS : PICKER_FOOTER_KEYS;
  }

  /** `project › Settings › Models`: every page of the stack. */
  private header(width: number): Row {
    const crumbs = this.stack.map((one) => (one.kind === "form" ? `${PAGE_TITLES.run} ${safeText(one.name)}` : PAGE_TITLES[one.page]));
    const project = safeText(this.opts.host.view().session.project);
    const left = [project, ...crumbs.map((crumb) => `${MARK.crumb} ${crumb}`)].filter((part) => part !== "").join(" ");
    const top = this.top();
    const busy = top !== undefined && this.loading.has(top.page) ? [span(LOADING, "dim")] : [];
    return { region: "header", spans: justify([span(` ${left}`, "bold")], busy, width) };
  }
}
