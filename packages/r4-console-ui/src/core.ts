/**
 * The one door into `@r4/console-core` (packages/r4-console-core). Every
 * module of this package imports the core from here, never by its own
 * relative path, so the reducer, the selectors, the task tree and the row
 * builders are reused, not re-derived (plan section 3.2: "the three clients
 * print the same strings").
 *
 * The core has no package workspace link yet; the path is relative, as the
 * TUI's shell2 imports it. `sessionAttention` exists twice in the core (the
 * renderer's, over a RenderCtx, and the task tree's, over a SessionView);
 * the task tree's is re-exported here as `viewAttention`.
 */

export * from "../../r4-console-core/src/view/index";
export * from "../../r4-console-core/src/render/index";
export {
  type AskRowRef,
  type AskTarget,
  type Attention,
  type RowOptions,
  type SectionId,
  type SectionOptions,
  type TaskListOptions,
  type TaskNode,
  type TaskRowParts,
  type TaskRowRef,
  type TaskSections,
  type Tone,
  type TreeRowRef,
  type Verb,
  type VerbId,
  NARROW_BELOW,
  SECTION_TITLES,
  VERB_IDS,
  askQueue,
  attention,
  attentionLabel,
  oldestAsk,
  renderTaskLines,
  sectionLines,
  sectionRows,
  sessionAttention as viewAttention,
  taskRow,
  taskRowParts,
  taskSections,
  taskTree,
  taskVerbs,
  verbLine,
} from "../../r4-console-core/src/tasks/index";
