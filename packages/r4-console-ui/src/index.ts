/**
 * @r4/console-ui: the shared React components of the web app
 * (`packages/r4-app`, lane UX-W2) and the VS Code webview (lane UX-W5).
 * See README.md.
 */

export * from "./types";
export * from "./tokens";
export { eventsUrl, commandRequest, parseEventData, resultOf } from "./transport/routes";
export { createSseTransport } from "./transport/sse";
export { createPostMessageTransport } from "./transport/post-message";
export { createConsoleStore, gapSessions, ingest, initialConsole, withStream } from "./model/store";
export { rowViews, safeHref } from "./model/rows";
export {
  askCardFor,
  askCardKey,
  askCardKeys,
  askCardLabel,
  askCardMark,
  askCardNoteText,
  askCardOpenNote,
  askCardPick,
  askCardPress,
  askCommand,
  askKindLabel,
  isStandingGrant,
  noteAllowed,
  startSelected,
  startStage,
} from "./model/ask-card";
export { composerInput, composerIntent, composerKey, editQueued, emptyComposer, removeQueued, takeQueued } from "./model/composer";
export { NO_TITLE, flatRows, sessionGroups, sessionKey, sessionRows } from "./model/sessions";
export { clearedFilter, initialTaskList, taskListItems, taskListKey } from "./model/tasks";
export { RowsView, type RowsViewProps } from "./components/RowsView";
export { AskCard, type AskCardProps } from "./components/AskCard";
export { Composer, type ComposerProps } from "./components/Composer";
export { SessionList, type SessionListProps } from "./components/SessionList";
export { TaskTree, type TaskTreeProps } from "./components/TaskTree";
export { useConsoleState } from "./hooks";
