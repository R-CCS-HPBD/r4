import { useEffect, useState } from "react";
import { getSelectedProject, PROJECT_SELECTION_CHANGE_EVENT } from "../companion/project";

/**
 * Run `onChange` each time another project is selected (the title bar's
 * Project). The callback of the latest render runs: it may read state and props.
 */
export function useProjectChange(onChange: () => void): void {
  // One box for the life of the component (state, so that it needs no more of
  // React than the pages already use), refilled after each render.
  const [latest] = useState(() => ({ run: onChange }));
  useEffect(() => {
    latest.run = onChange;
  });
  useEffect(() => {
    const changed = () => latest.run();
    globalThis.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, changed);
    return () => globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, changed);
  }, []);
}

/** The selected project, following the selection while the page is open. */
export function useSelectedProject(): string {
  const [project, setProject] = useState(getSelectedProject);
  useProjectChange(() => setProject(getSelectedProject()));
  return project;
}
