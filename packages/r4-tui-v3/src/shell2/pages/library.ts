/**
 * The Library page's rows (task ux-s6a-03): skills, MCP servers and
 * knowledge in one picker (plan section 4: the `knowledge` and `catalog`
 * panes merge into one Library picker; `trigger:` rows become "run
 * workflow"). Pure parsers: each takes one bridge reply as `unknown` and
 * never throws; a reply of the wrong shape gives [].
 *
 * 2026-12-30: the workflows left the Library for a page of their own
 * (`workflows.ts`: `/workflow`, grouped by the session's project). `/skills`
 * and `/mcp` showed every workflow above the skills, and `/workflow` showed
 * none. `workflowItems` and `workflowOf` stay here: that page reads its
 * rows through them.
 *
 * ## Common rules
 *
 * - A text field is read with `text(value)`: a string becomes
 *   `oneLine(value)` (../sessions/entry.ts: control characters made
 *   visible, white space runs one blank, trimmed); anything else is "".
 * - An entry that is not a plain object (null, an array, a string) is
 *   skipped. An entry whose title is "" is skipped.
 * - Two entries that give the same `id`: the first is kept.
 * - Parts of `detail` and `right` are joined with the core's `SEP`
 *   (` · `); a part that is "" is left out.
 * - "Sorted by title" means by `title` compared as plain strings
 *   (`a < b`, code units), never by locale.
 *
 * ## `workflowItems(reply)`: `workflow.list` → `{ workflows: [...] }`
 *
 * For each entry: `name` is `text(workflow_name)`, else `text(name)`;
 * `version` is `text(version)`.
 * - `id`: `workflows:<name>` and, when `version` is not "", `@<version>`.
 * - `group`: "workflows". `title`: name. No `state`.
 * - `detail`: `v<version>` with ` (+N)` for N other registered versions
 *   (`versionCountLabel`), then `text(description)`. 2026-12-25 (audit
 *   WJ-17): the version came last, where a long description cut it.
 * - `right`: `shared · <owner>` when `shared === true` (`sharedLabel`, the
 *   words of `/workflow list`), else `text(scope)`: the caller's own.
 * Sorted by title.
 *
 * ## `skillItems(reply)`: `list_skills` → `{ skills: [...] }`
 *
 * - `id`: `skills:<name>`; `group` "skills"; `title`: `text(name)`.
 * - `state`: "done" when `active === true`, else "waiting".
 * - `detail`: `text(description)`.
 * - `right`: `text(source)`, then the tool count when `tools` is a
 *   non-empty array (`plural(n, "tool", "tools")`, the core's).
 * Sorted by title.
 *
 * ## `mcpItems(reply)`: `list_mcp_servers` → `{ servers: [...] }`
 *
 * - `id`: `mcp:<source>/<name>` (`source` is `text(source)`; a local and a
 *   registry row may share a name); `group` "mcp"; `title`: `text(name)`.
 * - `state`: "stopped" when `enabled === false`; else, by the lower-cased
 *   `text(status)`: one of `MCP_OK` → "done", one of `MCP_FAILED` →
 *   "failed", anything else → "waiting".
 * - `detail`: `text(description)`, else (when that is "") `text(hint)`.
 * - `right`: `text(status)`.
 * Sorted by title; equal titles keep their order.
 *
 * ## `knowledgeItems(reply)`: `get_knowledge` → `{ patterns: [...], lessons: [...] }`
 *
 * The patterns first, then the lessons, each in the order given (the
 * server sends the newest first). An entry's `id` key is `text(id)`.
 * - A pattern: `id` `knowledge:pattern:<id>`, `group` "knowledge",
 *   `title` `text(title)`, `detail` `text(pattern_type)`, `right`
 *   `confidence <c>` when `confidence` is a finite number (`c` with two
 *   decimals, `toFixed(2)`), else "".
 * - A lesson: `id` `knowledge:lesson:<id>`, `group` "knowledge", `title`
 *   `text(lesson)`, `detail` `text(category)`, `right` "".
 * No `state`.
 *
 * ## `libraryItems(replies)`
 *
 * `skillItems`, `mcpItems`, `knowledgeItems` of the replies given,
 * concatenated in that order; a reply that is `undefined` gives nothing.
 *
 * ## `workflowOf(id)`
 *
 * For an id that starts with `workflows:`: the rest split at its LAST `@`
 * into `{ name, version }`; no `@`: `{ name: rest, version: "" }`. A rest
 * that is "" (or a name that is "") and every other id: `null`.
 */

import { type StateKey, SEP, plural } from "../../../../r4-console-core/src/render/index";
import { sharedLabel } from "../../lib/workflow-sharing";
import { versionCountLabel } from "../../lib/workflow-versions";
import { oneLine } from "../sessions/entry";
import type { PickerGroup, PickerItem } from "./types";

export const LIBRARY_GROUPS: readonly PickerGroup[] = [
  { key: "skills", title: "Skills" },
  { key: "mcp", title: "MCP servers" },
  { key: "knowledge", title: "Knowledge" },
];
export const LIBRARY_EMPTY = "nothing in the library yet";

/** MCP statuses drawn as healthy and as failed (lower case). */
export const MCP_OK: ReadonlySet<string> = new Set(["ok", "healthy", "connected", "running", "ready"]);
export const MCP_FAILED: ReadonlySet<string> = new Set(["error", "failed", "unhealthy", "down"]);

export interface LibraryReplies {
  skills?: unknown;
  mcp?: unknown;
  knowledge?: unknown;
}

type Row = Record<string, unknown>;

/** A text field of a reply: a string as one line, anything else "". */
function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

/** A reply entry is read only when it is a plain object. */
function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The list of a reply under `key`; a list that is not an array gives []. */
function listOf(reply: unknown, key: string): unknown[] {
  if (!isRow(reply)) return [];
  const list = reply[key];
  return Array.isArray(list) ? list : [];
}

/** The non-empty parts joined with the core's SEP. */
function join(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

function byTitle(a: PickerItem, b: PickerItem): number {
  return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
}

/** Rows of `entries` through `rowOf`, skipping non-objects, empty titles
 * and ids already kept (the first of two equal ids wins). */
function rowsOf(entries: readonly unknown[], rowOf: (entry: Row) => PickerItem | null): PickerItem[] {
  const seen = new Set<string>();
  const items: PickerItem[] = [];
  for (const entry of entries) {
    if (!isRow(entry)) continue;
    const item = rowOf(entry);
    if (item === null || item.title === "" || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

/** The registered versions of a row, each one line ([] on an older server). */
function versionsOf(entry: Row): string[] {
  return Array.isArray(entry.versions) ? entry.versions.map(text).filter((one) => one !== "") : [];
}

function workflowRow(entry: Row): PickerItem {
  const name = text(entry.workflow_name) || text(entry.name);
  const version = text(entry.version);
  const id = version === "" ? `workflows:${name}` : `workflows:${name}@${version}`;
  return {
    id,
    group: "workflows",
    title: name,
    detail: join([versionCountLabel({ version, versions: versionsOf(entry) }), text(entry.description)]),
    right: entry.shared === true ? sharedLabel(text(entry.owner)) : text(entry.scope),
  };
}

export function workflowItems(reply: unknown): PickerItem[] {
  return rowsOf(listOf(reply, "workflows"), workflowRow).sort(byTitle);
}

function skillRow(entry: Row): PickerItem {
  const tools = Array.isArray(entry.tools) ? entry.tools.length : 0;
  return {
    id: `skills:${text(entry.name)}`,
    group: "skills",
    title: text(entry.name),
    state: entry.active === true ? "done" : "waiting",
    detail: text(entry.description),
    right: join([text(entry.source), tools > 0 ? plural(tools, "tool", "tools") : ""]),
    // 2026-12-24 (audit L1): `.` activates or deactivates (`skill.ts`).
    actions: ["toggle"],
  };
}

export function skillItems(reply: unknown): PickerItem[] {
  return rowsOf(listOf(reply, "skills"), skillRow).sort(byTitle);
}

function mcpState(entry: Row): StateKey {
  if (entry.enabled === false) return "stopped";
  const status = text(entry.status).toLowerCase();
  if (MCP_OK.has(status)) return "done";
  return MCP_FAILED.has(status) ? "failed" : "waiting";
}

function mcpRow(entry: Row): PickerItem {
  const description = text(entry.description);
  return {
    id: `mcp:${text(entry.source)}/${text(entry.name)}`,
    group: "mcp",
    title: text(entry.name),
    state: mcpState(entry),
    detail: description === "" ? text(entry.hint) : description,
    right: text(entry.status),
    // 2026-12-24 (audit L3): only a server of the user's own configuration
    // can be switched; a registry row offers no action.
    ...(text(entry.source) === "user-config" ? { actions: ["toggle"] } : {}),
  };
}

export function mcpItems(reply: unknown): PickerItem[] {
  return rowsOf(listOf(reply, "servers"), mcpRow).sort(byTitle);
}

function patternRow(entry: Row): PickerItem {
  const confidence = entry.confidence;
  const right = typeof confidence === "number" && Number.isFinite(confidence) ? `confidence ${confidence.toFixed(2)}` : "";
  return {
    id: `knowledge:pattern:${text(entry.id)}`,
    group: "knowledge",
    title: text(entry.title),
    detail: text(entry.pattern_type),
    right,
  };
}

function lessonRow(entry: Row): PickerItem {
  return {
    id: `knowledge:lesson:${text(entry.id)}`,
    group: "knowledge",
    title: text(entry.lesson),
    detail: text(entry.category),
    right: "",
  };
}

export function knowledgeItems(reply: unknown): PickerItem[] {
  return [...rowsOf(listOf(reply, "patterns"), patternRow), ...rowsOf(listOf(reply, "lessons"), lessonRow)];
}

export function libraryItems(replies: LibraryReplies): PickerItem[] {
  return [
    ...skillItems(replies.skills),
    ...mcpItems(replies.mcp),
    ...knowledgeItems(replies.knowledge),
  ];
}

export function workflowOf(id: string): { name: string; version: string } | null {
  if (!id.startsWith("workflows:")) return null;
  const rest = id.slice("workflows:".length);
  const at = rest.lastIndexOf("@");
  const name = at < 0 ? rest : rest.slice(0, at);
  if (name === "") return null;
  return { name, version: at < 0 ? "" : rest.slice(at + 1) };
}
