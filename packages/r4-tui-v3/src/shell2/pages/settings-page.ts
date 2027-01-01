/**
 * The Settings page and the project list (task ux-s6a-07). Pure; never
 * throws.
 *
 * The page lists what this session runs with. It changes the model and the
 * project (through their pickers), the bell and the mouse; mode, web access
 * and the sandbox are security settings with their own commands and notices
 * (ADR-104, ADR-101), so Enter on them opens that surface and the page
 * itself never changes one. (2026-12-24: Enter named the command in a toast.)
 *
 * `text(value)` below is `oneLine(value)` (../sessions/entry.ts) for a
 * string, else "". "A plain object" is an object that is not null and not
 * an array; a value that is not one is read as `{}`.
 *
 * ## `parseSettings(reply)`: `get_state` → SettingsSnapshot
 *
 * `s` is `reply.session`, `c` is `reply.config`.
 * - `model` `text(s.model)`; `profileDefault` `text(s.profile_default)`;
 *   `mode` `text(s.interaction_mode)`; `venue` `text(s.venue)`;
 *   `project` `text(c.project_id)`.
 * - `webAccess`: `m` = `text(s.web_access.mode)`. `m` "" → "". Else, when
 *   the array `s.web_access.domains` has strings whose `text` is not "":
 *   `<m> (<d1>, <d2>)` (those, in order, joined with ", "); else `m`.
 * - `sandbox`: `m` = `text(s.sandbox.mode)`, `b` = `text(s.sandbox.backend)`.
 *   When `s.sandbox.available === false`: `<m> (unavailable)`, or
 *   `unavailable` when `m` is "". Else when `m` is not "" and not "off"
 *   and `b` is not "": `<m> (<b>)`. Else `m`.
 *
 * ## `settingsItems(snap)`
 *
 * Ten rows: six with `group` "session", then four read-only options with
 * `group` "accessibility" from `ACCESSIBILITY_OPTIONS`; no `state`. `detail`
 * is the value or complete invocation, `right` the hint:
 *
 * | id | title | detail | right |
 * |---|---|---|---|
 * | `settings:model` | `Model` | `snap.model`; when "": `auto (<profileDefault>)`, or `auto` when that is "" too | `enter picks` |
 * | `settings:mode` | `Mode` | `snap.mode`, or `unknown` | `shift+tab cycles` |
 * | `settings:web` | `Web access` | `snap.webAccess`, or `unknown` | `/web changes` |
 * | `settings:sandbox` | `Local sandbox` | `snap.sandbox`, or `unknown` | `/sandbox changes` |
 * | `settings:venue` | `Runs on` | `snap.venue`, or `unknown` | "" |
 * | `settings:project` | `Project` | `snap.project`, or `none` | `enter picks` |
 * | `settings:accessibility:plain` | `Plain` | `r4 console --plain` | `enter shows` |
 * | `settings:accessibility:no-color` | `No colour` | `NO_COLOR=1 r4 console --shell next` | `enter shows` |
 * | `settings:accessibility:reduced-motion` | `Reduced motion` | `r4 console --shell next --reduced-motion` | `enter shows` |
 * | `settings:accessibility:high-contrast` | `High contrast` | `/theme high-contrast` | `enter shows` |
 *
 * 2026-12-04 (O5, PG1): between the two groups, three `console` rows
 * (`CONSOLE_COMMANDS`: Theme, Rules, Status line) that run their command
 * through the host; absent when the host cannot run a line. The rows
 * whose Enter is only a hint (mode, web, sandbox, venue) are
 * `enterable: false`; an accessibility row's Enter shows its invocation.
 *
 * ## `settingAction(id)`
 *
 * `settings:model` → `{ kind: "page", page: "models" }`;
 * `settings:project` → `{ kind: "page", page: "projects" }`;
 * `settings:mode` → toast `MODE_HINT`; `settings:web` → toast `WEB_HINT`;
 * `settings:sandbox` → toast `SANDBOX_HINT`; `settings:venue` → toast
 * `VENUE_HINT`; each `settings:accessibility:<id>` → toast of only that
 * option's complete invocation; any other id → toast `UNKNOWN_SETTING`.
 *
 * ## `projectItems(reply)`: `project_list` → `{ projects: [...], current }`
 *
 * `current` is `text(reply.current)`. For each plain-object entry with a
 * `text(project_id)` that is not "" (of two with the same id the first is
 * kept), in the order given:
 * - `id` `projects:<project_id>`, `group` "projects".
 * - `title`: `text(name)`, else (when "") the project id.
 * - `state`: "done" when the project id equals `current` or
 *   `active === true`; else "waiting".
 * - `detail`: the project id when the title is the name (else ""), then
 *   `text(model)`; parts joined with the core's `SEP`, "" parts left out.
 * - `right`: "current" when the project id equals `current`, else "".
 *
 * `projectOf(id)`: the rest of an id that starts with `projects:` and has
 * more after it; else `null`.
 *
 * ## 2026-12-24 (next-shell parity wave; audit rows IC-13, IC-14, IC-15,
 * IC-18, IC-28, slash A16, A22, keys C32)
 *
 * The tables above describe the first page. What a row is now:
 * **`detail` is the current value, `right` is the scope** (`this session`,
 * `saved`, `project`, `this run`, `at launch`), and Enter acts wherever a
 * row can act; a row that cannot is not enterable, so the footer never
 * names a dead key (the hint toasts of mode, web, sandbox, venue and the
 * accessibility rows are gone).
 *
 * | Row | Value | Enter |
 * |---|---|---|
 * | Model | the model, or `auto (<default>)` | the model list |
 * | Mode | the mode with its trust source, `writes need a plan` | what each mode runs (a page) |
 * | Web access | the mode and its domains | `/web` |
 * | Search server | `up`, `down (…)`, `none (…)`; only once `search_server.status` answered | `/search-server` |
 * | Local sandbox | the mode and its backend | the sandbox page (`.` turns it on or off) |
 * | Runs on | where the session runs (its venue) | `/status` (the remote runtime, its lease, its sources) |
 * | Project | the project | the project list |
 * | Theme | the theme's name | `/theme` |
 * | Completion bell | `on` / `off` | toggles (`/settings bell on|off`) |
 * | Rules | the project whose rules they are | `/settings rules` |
 * | Status line | the command, or `off` | `/statusline` |
 * | Mouse | `on` / `off` | toggles (as Ctrl+Alt+M) |
 * | Tasks column | `auto`, `docked` or `off`, in words | none (only the program that starts the console sets it) |
 * | Plain, No colour, ASCII glyphs, Reduced motion, Start without the mouse | `on` / `off` and the whole invocation that starts a console with it; no scope word (the invocation is it) | none: read once at start |
 * | High contrast | `on` / `off` | `/theme high-contrast` |
 *
 * The Console rows need the console's preferences (`ConsolePrefs`,
 * `../settings/prefs.ts`); without them the value column falls back to the
 * command. A project row's detail also names its gateway, and `.` offers
 * status, register and delete (`./row-actions.ts`).
 */

import type { PickerGroup, PickerItem, SettingAction, SettingsSnapshot } from "./types";
import { modeBadge } from "../../lib/mode-badge";
import { oneLine } from "../sessions/entry";
import { ACCESSIBILITY_OPTIONS, type AccessibilityOption, optionOn } from "../settings/discovery";
import type { ConsolePrefs } from "../settings/prefs";
import { DOCK_FROM } from "../tasks/types";
import { SEP } from "../../../../r4-console-core/src/render/index";

type Obj = Record<string, unknown>;

/** A plain object (not null, not an array); anything else reads as `{}`. */
function obj(value: unknown): Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : {};
}

/** A string from the wire as one line; anything else is "". */
function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

/** `<mode> (<d1>, <d2>)` when the allowlist has names, else the mode. */
function webAccessOf(session: Obj): string {
  const access = obj(session.web_access);
  const mode = text(access.mode);
  if (mode === "") return "";
  const domains = Array.isArray(access.domains) ? access.domains : [];
  const names = domains.map(text).filter((one) => one !== "");
  return names.length > 0 ? `${mode} (${names.join(", ")})` : mode;
}

/** `<mode> (<backend>)`, `off`, or the unavailable wording. */
function sandboxOf(session: Obj): string {
  const sandbox = obj(session.sandbox);
  const mode = text(sandbox.mode);
  const backend = text(sandbox.backend);
  if (sandbox.available === false) return mode === "" ? "unavailable" : `${mode} (unavailable)`;
  return mode !== "" && mode !== "off" && backend !== "" ? `${mode} (${backend})` : mode;
}

/** The scopes a row's right column names. */
export const SCOPE = { session: "this session", saved: "saved", project: "project", run: "this run", launch: "at launch" } as const;
// `launch` marks the Tasks column when the program that starts the console set it.

interface RowSpec {
  id: string;
  title: string;
  detail: string;
  right: string;
  group?: string;
  /** false: the row only informs. */
  enterable?: boolean;
}

/** One Settings row: the value as detail, the scope on the right. */
function settingRow(spec: RowSpec): PickerItem {
  const item: PickerItem = { id: `settings:${spec.id}`, group: spec.group ?? "session", title: spec.title, detail: spec.detail, right: spec.right };
  return spec.enterable === false ? { ...item, enterable: false } : item;
}

/** The rows that open another surface of the console through its command
 * (2026-12-04, O5: the classic Settings dialog had theme, rules and the
 * status line). Enter runs the command (`PagesHost.runCommand`). */
export const CONSOLE_COMMANDS: readonly { id: string; title: string; line: string }[] = [
  { id: "theme", title: "Theme", line: "/theme" },
  { id: "rules", title: "Rules", line: "/settings rules" },
  { id: "statusline", title: "Status line", line: "/statusline" },
];

/** `on` / `off`. */
export function onOff(value: boolean): string {
  return value ? "on" : "off";
}

/** Where Tasks sits for each setting, in words short enough for 80 columns. */
const TASKS_WORDS: Readonly<Record<string, string>> = {
  auto: `auto${SEP}by width (docked from ${DOCK_FROM} columns)`,
  docked: `docked${SEP}beside the chat when it fits`,
  off: `off${SEP}^T opens it`,
};

/** The value and the scope of each command row, from the preferences. */
function commandValue(id: string, prefs: ConsolePrefs, project: string): { detail: string; right: string } {
  if (id === "theme") return { detail: prefs.theme || "unknown", right: SCOPE.saved };
  if (id === "statusline") return { detail: prefs.statusline || "off", right: SCOPE.saved };
  return { detail: project === "" ? "no project" : `of ${project}`, right: SCOPE.project };
}

/** The Console rows with their values; without the preferences, the first
 * page's rows (the command as the detail). */
function consoleRows(runnable: boolean, prefs: ConsolePrefs | undefined, project: string): PickerItem[] {
  if (!runnable) return [];
  if (prefs === undefined) return CONSOLE_COMMANDS.map((one) => settingRow({ id: `console:${one.id}`, group: "console", title: one.title, detail: one.line, right: "enter opens" }));
  const commands = CONSOLE_COMMANDS.map((one) => settingRow({ id: `console:${one.id}`, group: "console", title: one.title, ...commandValue(one.id, prefs, project) }));
  const [theme, ...rest] = commands as [PickerItem, ...PickerItem[]];
  return [
    theme,
    settingRow({ id: "console:bell", group: "console", title: "Completion bell", detail: onOff(prefs.bell), right: SCOPE.session }),
    ...rest,
    settingRow({ id: "console:mouse", group: "console", title: "Mouse", detail: onOff(prefs.mouse), right: SCOPE.run }),
    // Nothing sets it but the program that starts the console: the row says what holds.
    settingRow({ id: "console:tasks", group: "console", title: "Tasks column", detail: TASKS_WORDS[prefs.tasks] ?? prefs.tasks, right: prefs.tasks === "auto" ? "" : SCOPE.launch, enterable: false }),
  ];
}

/** An accessibility row: whether it is on, and how a console is started
 * with it. A launch setting is read once at start, so its row only informs;
 * the high-contrast theme can be applied from here. */
function accessibilityRow(option: AccessibilityOption, prefs: ConsolePrefs | undefined): PickerItem {
  const id = `accessibility:${option.id}`;
  if (prefs === undefined) return settingRow({ id, group: "accessibility", title: option.title, detail: option.invocation, right: "", enterable: option.setting === undefined });
  const on = optionOn(option, prefs.a11y);
  if (on === undefined) return settingRow({ id, group: "accessibility", title: option.title, detail: `${onOff(prefs.theme === "high-contrast")}${SEP}${option.invocation}`, right: SCOPE.saved });
  // The whole invocation stays visible (the a11y review's rule), so the row
  // has no room for a scope word at 80 columns: the invocation is the scope.
  return settingRow({ id, group: "accessibility", title: option.title, detail: `${onOff(on)}${SEP}${option.invocation}`, right: "", enterable: false });
}

/** The model row's detail: the model, or `auto` with the profile default. */
function modelDetail(snap: SettingsSnapshot): string {
  if (snap.model !== "") return snap.model;
  return snap.profileDefault === "" ? "auto" : `auto (${snap.profileDefault})`;
}

/** The mode with its trust source (`autopilot(policy)`) and the write rule. */
export function modeDetail(snap: SettingsSnapshot): string {
  if (snap.mode === "") return "unknown";
  const mode = modeBadge(snap.mode, snap.trustSource ?? "").replace(/^mode:/u, "");
  return snap.writeNeedsPlan === true ? `${mode}${SEP}writes need a plan` : mode;
}

/** The value of a row, or its empty wording. */
function orWord(value: string, empty: string): string {
  return value === "" ? empty : value;
}

/** The search server under Web access (IC-10), once its state is read:
 * what `web_search` would use; Enter opens `/search-server`. */
function searchRows(snap: SettingsSnapshot, runnable: boolean): PickerItem[] {
  if (snap.searchServer === undefined) return [];
  return [settingRow({ id: "search", title: "Search server", detail: snap.searchServer, right: "this machine", enterable: runnable })];
}

/** One project row; the caller has already checked the id is new. The
 * detail names the gateway the project is on (IC-28); `.` offers its verbs. */
function projectItem(entry: Obj, id: string, current: string): PickerItem {
  const name = text(entry.name);
  const parts = [name === "" ? "" : id, text(entry.model), gatewayWords(text(entry.gateway_url))];
  return {
    id: `projects:${id}`,
    group: "projects",
    title: name === "" ? id : name,
    state: id === current || entry.active === true ? "done" : "waiting",
    detail: parts.filter((part) => part !== "").join(SEP),
    right: id === current ? "current" : "",
    actions: PROJECT_VERBS,
  };
}

/** What `.` offers on a project. */
export const PROJECT_VERBS: readonly string[] = ["status", "register", "delete"];

/** `on gw.example.org`: the gateway's host, never a path or a query (an
 * address may carry a token); "" when the project names no gateway. */
export function gatewayWords(url: string): string {
  if (url === "") return "";
  const host = /^[a-z][a-z0-9+.-]*:\/\/([^/?#@]*@)?([^/?#]+)/iu.exec(url)?.[2] ?? "";
  return host === "" ? "" : `on ${host}`;
}

export const SETTINGS_GROUPS: readonly PickerGroup[] = [
  { key: "session", title: "This session" },
  { key: "console", title: "Console" },
  { key: "accessibility", title: "Accessibility" },
];
export const PROJECT_GROUPS: readonly PickerGroup[] = [{ key: "projects", title: "Projects" }];
export const PROJECTS_EMPTY = "no projects yet (r4 project create)";

export const UNKNOWN_SETTING = "this row has no action";

/** What Enter does on each row that acts (a row not here does nothing). */
const SETTING_ACTIONS: Readonly<Record<string, SettingAction>> = {
  "settings:model": { kind: "page", page: "models" },
  "settings:project": { kind: "page", page: "projects" },
  "settings:venue": { kind: "page", page: "status" },
  "settings:mode": { kind: "detail", detail: "mode" },
  "settings:sandbox": { kind: "detail", detail: "sandbox" },
  "settings:web": { kind: "command", line: "/web" },
  "settings:search": { kind: "command", line: "/search-server" },
  "settings:console:bell": { kind: "toggle", what: "bell" },
  "settings:console:mouse": { kind: "toggle", what: "mouse" },
  "settings:accessibility:high-contrast": { kind: "command", line: "/theme high-contrast" },
  ...Object.fromEntries(CONSOLE_COMMANDS.map((one): [string, SettingAction] => [`settings:console:${one.id}`, { kind: "command", line: one.line }])),
};

export function parseSettings(reply: unknown): SettingsSnapshot {
  const root = obj(reply);
  const session = obj(root.session);
  return {
    model: text(session.model),
    profileDefault: text(session.profile_default),
    mode: text(session.interaction_mode),
    venue: text(session.venue),
    project: text(obj(root.config).project_id),
    webAccess: webAccessOf(session),
    sandbox: sandboxOf(session),
    trustSource: text(session.trust_source),
    writeNeedsPlan: session.write_requires_plan === true,
  };
}

/** `runnable`: the host can run a typed line (the rows that open another
 * surface are enterable). `prefs`: the console's preferences; absent: the
 * Console and Accessibility rows cannot show a value. */
export function settingsItems(snap: SettingsSnapshot, runnable = false, prefs?: ConsolePrefs): PickerItem[] {
  return [
    settingRow({ id: "model", title: "Model", detail: modelDetail(snap), right: SCOPE.session }),
    settingRow({ id: "mode", title: "Mode", detail: modeDetail(snap), right: SCOPE.session }),
    settingRow({ id: "web", title: "Web access", detail: orWord(snap.webAccess, "unknown"), right: SCOPE.session, enterable: runnable }),
    ...searchRows(snap, runnable),
    settingRow({ id: "sandbox", title: "Local sandbox", detail: orWord(snap.sandbox, "unknown"), right: SCOPE.session }),
    settingRow({ id: "venue", title: "Runs on", detail: orWord(snap.venue, "unknown"), right: "set when a session starts" }),
    settingRow({ id: "project", title: "Project", detail: orWord(snap.project, "none"), right: SCOPE.session }),
    ...consoleRows(runnable, prefs, snap.project),
    ...ACCESSIBILITY_OPTIONS.map((option) => accessibilityRow(option, prefs)),
  ];
}

export function settingAction(id: string): SettingAction {
  return Object.hasOwn(SETTING_ACTIONS, id) ? (SETTING_ACTIONS[id] as SettingAction) : { kind: "toast", text: UNKNOWN_SETTING };
}

export function projectItems(reply: unknown): PickerItem[] {
  const root = obj(reply);
  const current = text(root.current);
  const entries = Array.isArray(root.projects) ? root.projects : [];
  const seen = new Set<string>();
  const items: PickerItem[] = [];
  for (const entry of entries) {
    const id = text(obj(entry).project_id);
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    items.push(projectItem(obj(entry), id, current));
  }
  return items;
}

export function projectOf(id: string): string | null {
  const prefix = "projects:";
  return id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : null;
}
