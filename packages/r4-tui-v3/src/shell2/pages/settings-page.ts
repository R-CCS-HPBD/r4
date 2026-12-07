/**
 * The Settings page and the project list (task ux-s6a-07). Pure; never
 * throws.
 *
 * The page lists what this session runs with. It changes the model and the
 * project (through their pickers) and nothing else: mode, web access and
 * the sandbox are security settings with their own commands and notices
 * (ADR-104, ADR-101), so Enter on them names that command in a toast.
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
 * | `settings:venue` | `Venue` | `snap.venue`, or `unknown` | "" |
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
 */

import type { PickerGroup, PickerItem, SettingAction, SettingsSnapshot } from "./types";
import { oneLine } from "../sessions/entry";
import { ACCESSIBILITY_OPTIONS } from "../settings/discovery";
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

/** One Settings row: the value as detail, the hint on the right. */
function settingRow(id: string, title: string, detail: string, right: string, group = "session"): PickerItem {
  const item: PickerItem = { id: `settings:${id}`, group, title, detail, right };
  // A row whose Enter only names a command is not enterable (2026-12-04, PG1).
  return HINT_ROWS.has(id) ? { ...item, enterable: false } : item;
}

/** The session rows whose Enter only names a command (a hint toast). */
const HINT_ROWS: ReadonlySet<string> = new Set(["mode", "web", "sandbox", "venue"]);

/** The rows that open another surface of the console through its command
 * (2026-12-04, O5: the classic Settings dialog had theme, rules and the
 * status line). Enter runs the command (`PagesHost.runCommand`). */
export const CONSOLE_COMMANDS: readonly { id: string; title: string; line: string }[] = [
  { id: "theme", title: "Theme", line: "/theme" },
  { id: "rules", title: "Rules", line: "/settings rules" },
  { id: "statusline", title: "Status line", line: "/statusline" },
];

/** No rows when the host cannot run a line: a row that does nothing is not offered. */
function consoleRows(runnable: boolean): PickerItem[] {
  if (!runnable) return [];
  return CONSOLE_COMMANDS.map((one) => ({ id: `settings:console:${one.id}`, group: "console", title: one.title, detail: one.line, right: "enter opens" }));
}

/** The model row's detail: the model, or `auto` with the profile default. */
function modelDetail(snap: SettingsSnapshot): string {
  if (snap.model !== "") return snap.model;
  return snap.profileDefault === "" ? "auto" : `auto (${snap.profileDefault})`;
}

/** The value of a row, or its empty wording. */
function orWord(value: string, empty: string): string {
  return value === "" ? empty : value;
}

/** One project row; the caller has already checked the id is new. */
function projectItem(entry: Obj, id: string, current: string): PickerItem {
  const name = text(entry.name);
  const parts = name === "" ? [text(entry.model)] : [id, text(entry.model)];
  return {
    id: `projects:${id}`,
    group: "projects",
    title: name === "" ? id : name,
    state: id === current || entry.active === true ? "done" : "waiting",
    detail: parts.filter((part) => part !== "").join(SEP),
    right: id === current ? "current" : "",
  };
}

export const SETTINGS_GROUPS: readonly PickerGroup[] = [
  { key: "session", title: "This session" },
  { key: "console", title: "Console" },
  { key: "accessibility", title: "Accessibility" },
];
export const PROJECT_GROUPS: readonly PickerGroup[] = [{ key: "projects", title: "Projects" }];
export const PROJECTS_EMPTY = "no projects yet (r4 project create)";

export const MODE_HINT = "Shift+Tab cycles the mode (chat, plan, autopilot); /mode names one";
export const WEB_HINT = "/web shows and changes web access for this session";
export const SANDBOX_HINT = "/sandbox shows and changes the local tool sandbox";
export const VENUE_HINT = "the venue is chosen when a session starts (^K, new session)";
export const UNKNOWN_SETTING = "this row has no action";

const SETTING_TOASTS: Readonly<Record<string, string>> = {
  "settings:mode": MODE_HINT,
  "settings:web": WEB_HINT,
  "settings:sandbox": SANDBOX_HINT,
  "settings:venue": VENUE_HINT,
  ...Object.fromEntries(ACCESSIBILITY_OPTIONS.map((option) => [`settings:accessibility:${option.id}`, option.invocation])),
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
  };
}

/** `runnable`: the host can run a typed line (the Console rows are enterable). */
export function settingsItems(snap: SettingsSnapshot, runnable = false): PickerItem[] {
  return [
    settingRow("model", "Model", modelDetail(snap), "enter picks"),
    settingRow("mode", "Mode", orWord(snap.mode, "unknown"), "shift+tab cycles"),
    settingRow("web", "Web access", orWord(snap.webAccess, "unknown"), "/web changes"),
    settingRow("sandbox", "Local sandbox", orWord(snap.sandbox, "unknown"), "/sandbox changes"),
    settingRow("venue", "Venue", orWord(snap.venue, "unknown"), ""),
    settingRow("project", "Project", orWord(snap.project, "none"), "enter picks"),
    ...consoleRows(runnable),
    ...ACCESSIBILITY_OPTIONS.map((option) =>
      settingRow(`accessibility:${option.id}`, option.title, option.invocation, "enter shows", "accessibility"),
    ),
  ];
}

export function settingAction(id: string): SettingAction {
  if (id === "settings:model") return { kind: "page", page: "models" };
  if (id === "settings:project") return { kind: "page", page: "projects" };
  const command = CONSOLE_COMMANDS.find((one) => id === `settings:console:${one.id}`);
  if (command !== undefined) return { kind: "command", line: command.line };
  const hint = Object.hasOwn(SETTING_TOASTS, id) ? (SETTING_TOASTS[id] as string) : UNKNOWN_SETTING;
  return { kind: "toast", text: hint };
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
