/**
 * The composer's default ports, on the kept libraries (UI-D1): the shared
 * prompt history file, the workspace file index for `@file`, and
 * `$VISUAL` / `$EDITOR`. The slash port is `slash-adapter.ts`.
 */

import { escInterruptTaps } from "../../lib/esc-interrupt";
import { editorForEnv, openInExternalEditor } from "../../lib/external-editor";
import { rankMentions } from "../../lib/file-mentions";
import { ensureWorkspaceIndex, workspaceFiles } from "../../lib/mention-scan";
import { appendPromptHistory, promptHistory } from "../../lib/prompt-history";
import { createSlashAdapter } from "./slash-adapter";
import type { ComposerPorts, ExternalEditorPort, HistoryPort, MentionPort } from "./types";

/** The most `@file` matches ranked for one query: the popup holds 24 and
 * counts the rest. */
export const MENTION_RANK_MAX = 500;

export const NO_EDITOR_HINT = "Ctrl+E needs $VISUAL or $EDITOR set (e.g. VISUAL=vim)";

/** `<config home>/prompt-history.jsonl`: one file across the r4 surfaces. */
export function fileHistoryPort(): HistoryPort {
  return { list: promptHistory, append: appendPromptHistory };
}

/** `@file` rows from the files under `cwd()`. The index is built off the
 * key press and kept for 30 s, so the first `@` may list nothing yet. */
export function workspaceMentionPort(cwd: () => string = () => process.cwd()): MentionPort {
  return {
    rank(query) {
      ensureWorkspaceIndex(cwd());
      // Every match the popup may count, not the classic popup's 8
      // (2026-12-24, audit G36: `N matches` must be the true number).
      return rankMentions(workspaceFiles(), query, MENTION_RANK_MAX) ?? [];
    },
  };
}

export interface TerminalHold {
  /** Give the terminal to the editor, and take it back. */
  suspend(): void;
  resume(): void;
}

type EditorEnv = { VISUAL?: string; EDITOR?: string };

export function externalEditorPort(
  terminal: TerminalHold,
  env: () => EditorEnv = () => process.env as EditorEnv,
): ExternalEditorPort {
  return {
    edit(text) {
      const choice = editorForEnv(env());
      if (!choice) return { ok: false, error: NO_EDITOR_HINT };
      const result = openInExternalEditor({
        initialText: text,
        editor: choice.editor,
        suspend: terminal.suspend,
        resume: terminal.resume,
      });
      if (result.ok) return { ok: true, text: result.text ?? "" };
      return { ok: false, error: `external editor failed: ${result.error ?? "unknown error"}` };
    },
  };
}

/** The ports the console uses unless its host passes others. */
export function defaultComposerPorts(terminal: TerminalHold): ComposerPorts {
  return {
    history: fileHistoryPort(),
    slash: createSlashAdapter(),
    mentions: workspaceMentionPort(),
    externalEditor: externalEditorPort(terminal),
    now: () => Date.now(),
    escTaps: escInterruptTaps(),
  };
}
