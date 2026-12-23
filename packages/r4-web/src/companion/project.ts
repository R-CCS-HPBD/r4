/**
 * Project selection for the console (GAP-COMP-4). Until a selection is saved,
 * research surfaces use the default project.
 */

export const DEFAULT_PROJECT_ID = "default";
export const PROJECT_STORAGE_KEY = "r4_project_id";
export const PROJECT_SELECTION_CHANGE_EVENT = "r4:project-selection-change";

export interface ProjectSelectionChangeDetail {
  projectId: string;
}

/** Return the saved project, or the console default when none was selected. */
export function getSelectedProject(): string {
  return localStorage.getItem(PROJECT_STORAGE_KEY) || DEFAULT_PROJECT_ID;
}

/**
 * Save an explicit project selection for subsequent browser sessions.
 *
 * A changed selection dispatches `PROJECT_SELECTION_CHANGE_EVENT` on `window`
 * (`globalThis`) with `{ projectId }` as its `CustomEvent.detail`. Console
 * surfaces can listen for that event to refresh their active-project data.
 */
export function setSelectedProject(projectId: string): void {
  const previousProjectId = getSelectedProject();
  localStorage.setItem(PROJECT_STORAGE_KEY, projectId);
  if (projectId !== previousProjectId) {
    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId } },
    ));
  }
}
