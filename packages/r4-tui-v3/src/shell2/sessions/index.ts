/** The Sessions lane of shell2 (UX-S5): the inbox, the idle screen's recent
 * sessions, the terminal title. The seam is `./types`. */

export * from "./types";
export { type FactsOptions, clip, entryDetail, entryFacts, entryStateKey, isRemoteOnly, isRemoteRunning, onServer, oneLine, wrapParts } from "./entry";
export { listFacts, parseEntry, parseSessionList, parseTime } from "./records";
export { type ExportMeta, exportDocument, exportFrontMatter, exportMeta } from "./export";
export {
  REFUSE_CHILD,
  REFUSE_LOCAL,
  REFUSE_NOT_ON_SCREEN,
  REFUSE_ON_SERVER,
  REFUSE_REMOTE_ONLY,
  REFUSE_UNLISTED,
  RENAME_LETTER,
  type VerbFacts,
  questionHints,
  renameRefusal,
  verbHints,
  verbRefusal,
  verbsFor,
} from "./verbs";
export { liveSession, liveSessions } from "./live";
export { type InboxSection, NEW_TITLE, inboxRows, inboxSections, queryOf, questionLine } from "./inbox";
export { type InboxKeyOptions, applyInboxKey, closeInbox, initialInbox, openInbox, selectedRow } from "./inbox-keys";
export {
  type InboxRenderInput,
  type RowLineOptions,
  DETAIL_ROWS_MAX,
  FILTER_HINT,
  MORE_HINT,
  INBOX_MIN_WIDTH,
  ON_SCREEN,
  TITLE_MAX_WIDTH,
  TITLE_MIN_WIDTH,
  groupTitle,
  inboxFooterKeys,
  inboxLines,
  inboxPrompt,
  inboxRightText,
  inboxRowLine,
  inboxTitleWidth,
  menuItemsOf,
} from "./inbox-render";
export { type RecentOptions, recentSessions } from "./recent";
export { type TitleCounts, type TitleWriter, createTitleWriter, titleSequence, titleText } from "./title";
export { type FeedOptions, SessionsFeed, failureText, listParams, sameQuery } from "./feed";
