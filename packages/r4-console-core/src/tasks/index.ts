/**
 * @r4/console-core tasks: the task tree (plan section 2.6, lane UX-T1).
 *
 * Store rows → `task.upsert` payloads (project.ts), the tree of a session
 * (tree.ts), the attention summary and the Ask lookup of Ctrl+G
 * (attention.ts), the Needs you / Running / Done list (sections.ts), one row
 * as cells and as text (row.ts), the list as lines (render.ts) and the verb
 * table (verbs.ts).
 */

export type * from "./sources";
export {
  type TaskUpsert,
  agentsBySession,
  changedUpserts,
  projectAgent,
  projectJob,
  projectLoop,
  projectTasks,
  projectTeam,
  projectTeamRun,
  projectWorkflow,
  taskEnded,
  taskIds,
  taskUpsertOps,
} from "./project";
export {
  type TaskNode,
  type TreeOptions,
  FOLD_AFTER_MS,
  OPEN_ITERATIONS,
  PLAN_KIND,
  askOwners,
  flattenNodes,
  nodePath,
  planTaskId,
  taskTree,
} from "./tree";
export {
  type AskTarget,
  type Attention,
  askQueue,
  attention,
  attentionLabel,
  headerAttention,
  nextAsk,
  oldestAsk,
  sessionAttention,
} from "./attention";
export {
  type AskRowRef,
  type SectionId,
  type SectionOptions,
  type TaskRowRef,
  type TaskSections,
  type TreeRowRef,
  SECTION_TITLES,
  sectionRows,
  taskSections,
} from "./sections";
export {
  type GlyphOptions,
  type GlyphSet,
  type Tone,
  ASCII_GLYPHS,
  GLYPHS,
  STATIC_RUNNING,
  glyphSet,
  kindGlyph,
  toneGlyph,
  toneOf,
} from "./glyphs";
export {
  type RowOptions,
  type RowTextOptions,
  type TaskRowParts,
  NARROW_BELOW,
  clockLabel,
  elapsedLabel,
  taskRow,
  taskRowParts,
  taskRowText,
} from "./row";
export { type TaskListOptions, emptyTasksLine, renderTaskLines, sectionLines } from "./render";
export { type Phase, type Verb, type VerbId, type VerbTask, VERB_IDS, taskVerbIds, taskVerbs, verbLine, verbPhase } from "./verbs";
