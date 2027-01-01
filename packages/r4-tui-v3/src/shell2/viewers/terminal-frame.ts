/**
 * The terminal viewer as rows (audit T1, 2026-12-24). Pure.
 *
 * ```
 *  ▤ terminal                      shell   head: what it is, `scrolled N`
 *  ~/proj $ make test█                     the shell's rows (`terminal-rows.ts`)
 *  …
 *  typing in the shell · ^] leaves         its prompt row: who has the keys
 * ```
 *
 * The prompt row is the terminal's own: the one viewer that takes typed
 * keys says so where a pane has its prompt, and names the way out. Beside
 * the chat it is the viewer's last row; on a whole page the pane's prompt
 * row (in the composer's place) carries the same words and the shell gets
 * that row back. A question (`replace this shell?`) and what the shell did
 * (`exited`) stand in the same row, so the shell's rows never jump.
 */

import { type Line, MARK, type Row, SEP, type Span, justify, pad, span, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { KEY, helpKey } from "../keys-vocab";
import { menuRows, verbFooterKeys } from "../menu/render";
import { type Pane, type PaneChrome, hintPrompt, paneScreen } from "../pane";
import type { Screen } from "../state/screen";
import type { ViewerVerb } from "./verbs";
import type { ViewerState, ViewerTarget } from "./types";

/** The viewer's title and the header crumb. */
export const SHELL_TITLE = "terminal";

/** What the one shell is doing (`TerminalSession.status`). */
export type ShellStatus = "idle" | "running" | "exited" | "unsupported";

/** A destructive verb waiting for its Enter. */
export type ShellConfirm = "" | "new" | "kill";

/** The terminal as the frame draws it: the shell's rows are made by the
 * controller at the size it gave the PTY. */
export interface ShellFace {
  lines: readonly Line[];
  status: ShellStatus;
  exitCode?: number;
  /** Why there is no shell here (`unsupported`). */
  reason?: string;
  /** Rows the view is scrolled back from the live tail. */
  scrolled: number;
  /** The keys go to the shell. */
  typing: boolean;
  confirm: ShellConfirm;
}

export interface ShellFrameInput {
  /** Columns of the viewer, its border included. */
  width: number;
  /** Rows of the viewer, its head row included. */
  height: number;
  /** A column beside the Thread: the border, and the prompt row inside. */
  border: boolean;
  ascii?: boolean;
}

/** The target of the terminal viewer in session `sid`. */
export function shellTarget(sid: string): Extract<ViewerTarget, { kind: "shell" }> {
  return { kind: "shell", sid, title: SHELL_TITLE };
}

/** The columns and rows the PTY gets inside a viewer of this size: the
 * head row and (beside the chat) the border and the prompt row are ours. */
export function shellSize(input: ShellFrameInput): { cols: number; rows: number } {
  const chrome = input.border ? 2 : 1;
  return { cols: Math.max(1, Math.floor(input.width) - (input.border ? 1 : 0)), rows: Math.max(1, Math.floor(input.height) - chrome) };
}

const CONFIRM_TEXT: Readonly<Record<Exclude<ShellConfirm, "">, string>> = {
  new: "replace shell? enter yes · esc no",
  kill: "end this shell? enter yes · esc no",
};

function exitedText(face: ShellFace): string {
  return `exited (${face.exitCode ?? "?"})${SEP}enter restarts`;
}

function scrolledText(face: ShellFace): string {
  return `scrolled ${face.scrolled}${SEP}${face.typing ? "shift+pgdn" : "end"} returns`;
}

/** The words of the terminal's prompt row: a question first, then what the
 * shell did, then who has the keys. */
export function shellPromptText(face: ShellFace): string {
  if (face.confirm !== "") return CONFIRM_TEXT[face.confirm];
  if (face.status === "unsupported") return "no local shell on this host";
  if (face.status === "exited") return exitedText(face);
  if (face.scrolled > 0) return scrolledText(face);
  return face.typing ? "typing in the shell · ^] leaves" : "the shell waits · ^] to type";
}

/** The prompt row's spans: a question is bold, the rest dim. */
export function shellPrompt(face: ShellFace): Span[] {
  return [pad(1), span(shellPromptText(face), face.confirm === "" ? "dim" : "needsYou")];
}

/** The footer keys while the terminal has them: the way out of the shell
 * first while it is typing; a question's two answers; else the viewer's
 * three. */
export function shellFooterKeys(state: ViewerState, face: ShellFace): readonly string[] {
  if (state.menu) return verbFooterKeys(state.menu.items);
  if (face.confirm !== "") return [KEY.confirm, KEY.cancel];
  if (face.status === "exited") return [KEY.restart, KEY.actions, KEY.close];
  if (face.status === "unsupported") return [KEY.actions, KEY.close];
  // `idle` is a shell on its way (the first frame sizes and starts it).
  return face.typing ? [KEY.shellLeave, KEY.shellScroll] : [KEY.actions, KEY.shellType, KEY.close];
}

/** The verbs of the terminal's menu (`verbs.ts` `KIND_VERBS.shell`): each
 * is its typed form, so the menu and `/term …` do the same thing. */
export function shellVerbs(): ViewerVerb[] {
  return [
    { id: "type", label: "type", run: { kind: "command", line: "/term" } },
    { id: "share", label: "share with the agent", run: { kind: "command", line: "/term share" } },
    { id: "new", label: "new shell", run: { kind: "command", line: "/term new" } },
    { id: "kill", label: "end the shell", run: { kind: "command", line: "/term kill" } },
    { id: "send", label: "send ^]", run: { kind: "command", line: "/term send" } },
  ];
}

function headRow(face: ShellFace, cols: number): Span[] {
  const right = face.scrolled > 0 ? `shell${SEP}scrolled ${face.scrolled}` : "shell";
  return justify([span(` ${MARK.artifact} `, "bold"), span(SHELL_TITLE, "bold")], [span(right, "dim")], cols);
}

/** Why the body is empty: no shell can run here. */
function bodyLines(face: ShellFace): readonly Line[] {
  if (face.status !== "unsupported") return face.lines;
  return [{ spans: [span(face.reason ?? "a local shell cannot run on this host", "dim")] }];
}

export interface ShellWindow {
  rows: Row[];
  /** Body rows on screen (the shell's rows). */
  page: number;
  lines: number;
  top: number;
}

/** The terminal as exactly `input.height` rows. The open verb menu is
 * drawn over the last rows, as on every viewer. */
export function shellWindow(state: ViewerState, face: ShellFace, input: ShellFrameInput): ShellWindow {
  const height = Math.max(0, Math.floor(input.height));
  const { cols, rows: page } = shellSize(input);
  const lead: Span[] = input.border ? [span(input.ascii ? "|" : "│", "border")] : [];
  const framed = (spans: readonly Span[]): Row => ({ region: "thread", spans: [...lead, ...truncateSpans([...spans], cols)] });
  const body = bodyLines(face);
  const tail = input.border ? [framed(shellPrompt(face))] : [];
  const menu = state.menu ? menuRows(state.menu, cols, { ascii: input.ascii === true }).map((row) => framed(row.spans)) : [];
  const shown = Array.from({ length: page }, (_unused, index) => framed(body[index]?.spans ?? []));
  const under = [...shown, ...tail];
  const kept = under.slice(0, Math.max(0, under.length - menu.length));
  const rows = [framed(headRow(face, cols)), ...kept, ...menu.slice(0, under.length)].slice(0, height);
  return { rows, page, lines: body.length, top: 0 };
}

/** The terminal on a whole page (under 100 columns, or Enter-wide), as a
 * pane: `project › Terminal` in the header, the shell's rows, and in the
 * composer's place the terminal's prompt row (who has the keys, the way
 * out), where every other viewer says `read-only`. F1 stays the console's help while the
 * shell types (`terminal-keys.ts`). */
export function shellPageScreen(base: Screen, rows: readonly Row[], chrome: PaneChrome, width: number, keys: readonly string[], prompt: string): Screen {
  const pane: Pane = { crumbs: ["Terminal"], body: rows, prompt: hintPrompt(prompt), keys, help: helpKey("typing") };
  return paneScreen(base, pane, chrome, width);
}
