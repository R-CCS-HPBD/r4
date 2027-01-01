/**
 * The registered code of a workflow (audit WJ-12, 2026-12-25): the files of
 * a `workflow.package` reply as a picker (`.` then `code` on the definition
 * page), and one file as a page of its own with line numbers. The classic
 * card opened a file inside the card, at most 400 lines; a page of its own
 * keeps the whole width for the code and shows every line the server sent.
 *
 * The server cuts both a long file (`truncated`) and a long list
 * (`files_truncated`): each cut is said where it is met, with the way to
 * the rest (the export has every file whole).
 *
 * Pure: the reply in, rows and document lines out.
 */

import { SEP, plural, span } from "../../../../r4-console-core/src/render/index";
import type { WorkflowDefFile, WorkflowDefinitionDetail } from "../../lib/workflow-def-types";
import { cleanText } from "../viewers/clean";
import { textLines } from "../viewers/render-text";
import { heading, note } from "./doc-kit";
import { isRec, num, text } from "./read";
import type { DocLine, PickerGroup, PickerItem } from "./types";

export const CODE_GROUPS: readonly PickerGroup[] = [{ key: "code", title: "Files" }];
export const CODE_EMPTY = "the server has no registered files for this workflow";
/** The row at the end of a list the server cut. */
export const CODE_MORE_ID = "code:more";
const WHOLE = "export saves every file whole";

function filesOf(detail: WorkflowDefinitionDetail | null): WorkflowDefFile[] {
  const files: unknown = detail?.files;
  return Array.isArray(files) ? files.filter((one) => isRec(one) && text(one.path) !== "") : [];
}

/** `812 B`, `4.2K`; "" when the server did not say. */
function sizeText(bytes: unknown): string {
  const size = num(bytes);
  if (size === null) return "";
  return size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)}K`;
}

function linesText(file: WorkflowDefFile): string {
  const count = num(file.lines);
  if (count === null) return "";
  return file.truncated === true ? `first ${plural(count, "line", "lines")}` : plural(count, "line", "lines");
}

function joined(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

/** One row per file, in the server's order; a cut list ends in a row that
 * says so. */
export function codeItems(detail: WorkflowDefinitionDetail | null): PickerItem[] {
  const rows = filesOf(detail).map((file, index): PickerItem => ({
    id: `code:${index}`,
    group: "code",
    title: text(file.path),
    detail: "",
    right: joined([linesText(file), sizeText(file.bytes)]),
  }));
  if (detail?.files_truncated !== true) return rows;
  return [...rows, { id: CODE_MORE_ID, group: "code", title: "more files", detail: `not sent by the server: ${WHOLE}`, right: "", enterable: false, extra: true }];
}

/** The file of a row of `codeItems`, or null. */
export function codeFileOf(detail: WorkflowDefinitionDetail | null, id: string): WorkflowDefFile | null {
  const match = /^code:(\d+)$/u.exec(id);
  return match === null ? null : (filesOf(detail)[Number(match[1])] ?? null);
}

function bodyLines(file: WorkflowDefFile, width: number): DocLine[] {
  if (typeof file.content !== "string") return [note("the server sent no text for this file")];
  if (file.content === "") return [note("the file is empty")];
  return textLines(cleanText(file.content), width, { numbers: true }).map((line) => [...line.spans]);
}

/** One file `width` columns wide: its path, how much of it there is, then
 * its text with line numbers, a long line continued on the next row. */
export function codeFileLines(file: WorkflowDefFile, width: number): DocLine[] {
  const cut = file.truncated === true;
  return [
    heading(text(file.path)),
    note(joined([linesText(file), cut ? `of a file of ${sizeText(file.bytes)}` : sizeText(file.bytes)])),
    ...(cut ? [note(`the server sent only its start: ${WHOLE}`)] : []),
    [],
    ...bodyLines(file, width),
    ...(cut ? [[span(`   … cut here by the server: ${WHOLE}`, "dim")]] : []),
  ];
}
