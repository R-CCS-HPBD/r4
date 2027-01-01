/**
 * A session's export as a file (audit compute IC-27, 2026-12-24): the
 * server's markdown under a front-matter block, as the classic shell
 * writes it (`bridge/session-bridge.ts` `sessionExportFrontMatter`; the
 * same keys in the same order). Pure.
 */

import type { SessionEntry } from "./types";

export interface ExportMeta {
  sessionId: string;
  project: string;
  model: string;
  /** null: the server gave no cost. */
  costUsd: number | null;
  /** ISO 8601. */
  exportedAt: string;
}

/** One YAML scalar on one line: a value from the wire never ends the block. */
function scalar(value: string): string {
  const line = value.replace(/[\r\n]+/gu, " ").trim();
  return /^[\w@./:+-]*$/u.test(line) ? line : JSON.stringify(line);
}

export function exportFrontMatter(meta: ExportMeta): string {
  return [
    "---",
    `session_id: ${scalar(meta.sessionId)}`,
    `project: ${scalar(meta.project)}`,
    `model: ${meta.model === "" ? "?" : scalar(meta.model)}`,
    `cost_usd: ${meta.costUsd === null ? "?" : meta.costUsd.toFixed(4)}`,
    `exported_at: ${scalar(meta.exportedAt)}`,
    "---",
    "",
  ].join("\n");
}

function field(reply: unknown, key: string): unknown {
  return typeof reply === "object" && reply !== null ? (reply as Record<string, unknown>)[key] : undefined;
}

function word(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The metadata of the exported session: the reply's own word where it
 * has one, else the listed entry's; never the session on screen's values
 * stamped onto another session. */
export function exportMeta(id: string, entry: SessionEntry | undefined, reply: unknown, at: Date): ExportMeta {
  const cost = field(reply, "cost_usd");
  return {
    sessionId: id,
    project: word(field(reply, "project")) || entry?.project || "",
    model: word(field(reply, "model")) || entry?.model || "",
    costUsd: typeof cost === "number" && Number.isFinite(cost) ? cost : null,
    exportedAt: at.toISOString(),
  };
}

/** The file's text: front-matter, then the server's markdown. */
export function exportDocument(id: string, entry: SessionEntry | undefined, reply: unknown, at: Date): string {
  return exportFrontMatter(exportMeta(id, entry, reply, at)) + word(field(reply, "markdown"));
}
