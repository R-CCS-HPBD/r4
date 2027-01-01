/** The shell2 composer (lane UX-S2): the component, its seam, its model
 * and the headless harness. See README.md. */

export * from "./types";
export { Composer } from "./composer";
export {
  AUTOPILOT_NOTICE,
  GLOBAL_CHORDS,
  NO_SHELL_HINT,
  PLACEHOLDER,
  QUIT_HINT,
  QUIT_HINT_CTRL_D,
  QUIT_WINDOW_MS,
  REWIND_LINE,
  STOPPING_HINT,
  type ComposerModelOptions,
  createComposerModel,
  nextMode,
} from "./model";
export { chordOf, keyOf } from "./keys";
export {
  type ComposerFrame,
  POPUP_KEYS,
  POPUP_ROWS,
  assistRows,
  counterRow,
  hintRow,
  hintRows,
  composerFrameRows,
  composerLines,
  promptRows,
  queuedComposerRows,
} from "./render";
export {
  NO_EDITOR_HINT,
  type TerminalHold,
  defaultComposerPorts,
  externalEditorPort,
  fileHistoryPort,
  workspaceMentionPort,
} from "./ports";
export { type SlashBackend, type SlashEntryLike, createSlashAdapter, loadFrozenSlash } from "./slash-adapter";
export { type BufferEditor, createBufferEditor } from "./buffer-editor";
export { type TextareaLike, caretCell, textareaEditor } from "./textarea-editor";
export {
  type ComposerHarness,
  type ComposerHarnessOptions,
  type HarnessState,
  createComposerHarness,
  listMentionPort,
  listSlashPort,
  memoryHistoryPort,
} from "./harness";
