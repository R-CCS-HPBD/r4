/**
 * Skills and MCP servers of the Library (audits L1, L2, L3, L4;
 * 2026-12-24): Enter on a row opens its detail (it was a one-line toast
 * while the footer said `enter open`), and `.` offers what the classic
 * `/skills` and `/mcp` overlays did on Enter: activate or deactivate a
 * skill (`activate_skill`), enable or disable an MCP server of the user's
 * own configuration (`set_mcp_server_enabled`).
 *
 * Pure: replies in, document lines, action rows and toasts out.
 */

import { CONFIRMS } from "./changes";
import { fieldsLines, headingLine, join, proseLines, rowsUnder, text } from "./read";
import type { DocLine, PickerItem } from "./types";

export { mcpToggledText } from "../../lib/ops-text";

/** The source of an MCP row the user may switch (the others are the
 * registry's: governed by `r4 mcp unregister`). */
export const MCP_USER_SOURCE = "user-config";

/** The skill name of a Library row id, or null. */
export function skillOf(id: string): string | null {
  return id.startsWith("skills:") && id.length > "skills:".length ? id.slice("skills:".length) : null;
}

/** The source and the name of an MCP row id (`mcp:<source>/<name>`). */
export function mcpOf(id: string): { source: string; name: string } | null {
  const match = /^mcp:([^/]*)\/(.+)$/su.exec(id);
  return match === null ? null : { source: match[1] ?? "", name: match[2] ?? "" };
}

/** The detail page of one skill (`list_skills`), or null when the reply
 * has no such skill. */
export function skillLines(reply: unknown, name: string, width: number): DocLine[] | null {
  const row = rowsUnder(reply, "skills").find((one) => text(one.name) === name);
  if (row === undefined) return null;
  const tools = Array.isArray(row.tools) ? row.tools.map((tool) => text(String(tool))).filter((tool) => tool !== "") : [];
  return [
    headingLine(name),
    ...fieldsLines(
      [
        ["state", row.active === true ? "active in this session" : "not active"],
        ["source", text(row.source) || "builtin"],
      ],
      width,
    ),
    ...proseLines(text(row.description), width),
    ...(tools.length === 0 ? [] : [[], headingLine(`Tools (${tools.length})`), ...tools.flatMap((tool) => proseLines(tool, width, "code"))]),
    [],
    ...proseLines(`press . to ${row.active === true ? "deactivate" : "activate"} it`, width, "dim"),
  ];
}

function mcpRow(reply: unknown, source: string, name: string): Record<string, unknown> | undefined {
  return rowsUnder(reply, "servers").find((one) => text(one.name) === name && text(one.source) === source);
}

function toolLines(tools: unknown, server: string, width: number): DocLine[] {
  const rows = rowsUnder(tools, "tools").filter((tool) => text(tool.server) === "" || text(tool.server) === server);
  if (rows.length === 0) return [];
  const lines = rows.flatMap((tool) => proseLines(join([text(tool.name), text(tool.description)]), width));
  return [[], headingLine(`Tools (${rows.length})`), ...lines];
}

/** The detail page of one MCP server (`list_mcp_servers`, and its tools
 * from `list_mcp_tools` when that read answered); null: no such server. */
export function mcpLines(reply: unknown, tools: unknown, ref: { source: string; name: string }, width: number): DocLine[] | null {
  const row = mcpRow(reply, ref.source, ref.name);
  if (row === undefined) return null;
  const switchable = ref.source === MCP_USER_SOURCE;
  const hint = switchable ? `press . to ${row.enabled === false ? "enable" : "disable"} it` : "a registry server: r4 mcp unregister removes it";
  return [
    headingLine(ref.name),
    ...fieldsLines(
      [
        ["status", text(row.status)],
        ["source", ref.source],
        ["enabled", typeof row.enabled === "boolean" ? (row.enabled ? "yes" : "no") : ""],
        ["agent sees", typeof row.agent_visible === "boolean" ? (row.agent_visible ? "yes" : "no") : ""],
        ["type", text(row.type)],
        ["url", text(row.url)],
        ["hint", text(row.hint)],
      ],
      width,
    ),
    ...proseLines(text(row.description), width),
    ...toolLines(tools, ref.name, width),
    [],
    ...proseLines(hint, width, "dim"),
  ];
}

export type ToggleAction = { kind: "skill"; name: string; on: boolean } | { kind: "mcp"; name: string; on: boolean };

/** The Actions row of a skill or an MCP row: `do:on|off:<row id>`. The
 * row's state glyph says what it is now (`library.ts`: a skill is `done`
 * when active; an MCP server is `stopped` when disabled). */
export function toggleActionItems(row: PickerItem): PickerItem[] {
  if (!(row.actions ?? []).includes("toggle")) return [];
  const skill = skillOf(row.id);
  if (skill !== null) return [skillToggle(row, skill)];
  const mcp = mcpOf(row.id);
  return mcp === null ? [] : [mcpToggle(row, mcp.name)];
}

function toggleRow(row: PickerItem, on: boolean, title: string, words: { detail: string; right: string }): PickerItem {
  return { id: `do:${on ? "on" : "off"}:${row.id}`, group: "actions", title, ...words };
}

function skillToggle(row: PickerItem, name: string): PickerItem {
  const on = row.state !== "done";
  return toggleRow(row, on, `${on ? "activate" : "deactivate"} ${name}`, { detail: "", right: "this session" });
}

function mcpToggle(row: PickerItem, name: string): PickerItem {
  const on = row.state === "stopped";
  // Disabling takes a tool away from the agent: its row is asked first.
  return toggleRow(row, on, `${on ? "enable" : "disable"} ${name}`, on ? { detail: "the agent can use it", right: "" } : { detail: "the agent loses it", right: CONFIRMS });
}

/** What a toggle action row does, or null. */
export function toggleActionOf(actionId: string): ToggleAction | null {
  const match = /^do:(on|off):(.+)$/su.exec(actionId);
  if (match === null) return null;
  const on = match[1] === "on";
  const skill = skillOf(match[2] ?? "");
  if (skill !== null) return { kind: "skill", name: skill, on };
  const mcp = mcpOf(match[2] ?? "");
  return mcp === null ? null : { kind: "mcp", name: mcp.name, on };
}
