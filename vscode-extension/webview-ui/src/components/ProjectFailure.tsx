/**
 * A project that could not be created or switched to, said where it was
 * asked: beside the Chat top bar's picker or in Studio's project card
 * (review 2026-12-30, D3 and D6). Creating a project from the top bar
 * failed with no word on screen and the typed id gone: the reason was put
 * in the Studio pane only.
 */

import { useEffect, useRef, type ReactElement } from 'react';
import { createProject, switchProject } from '@/lib/actions';
import { useApp, useAppDispatch } from '@/state/store';
import type { ProjectFailureNote, ProjectOrigin } from '@/state/extras';

export interface ProjectAsks {
  /** The failure of a request made here, if the last one failed. */
  failure: ProjectFailureNote | undefined;
  create: (projectId: string) => void;
  switchTo: (projectId: string) => void;
  /** The user moved on (typed again, or closed the form). */
  seen: () => void;
}

/**
 * Create and switch, remembered as asked from `origin`. When a create fails
 * `restore` gets the id back, once per failure.
 */
export function useProjectAsks(origin: ProjectOrigin, restore: (projectId: string) => void): ProjectAsks {
  const { extras } = useApp();
  const dispatch = useAppDispatch();
  const noted = extras.projectFailure;
  const failure = noted?.origin === origin ? noted : undefined;
  const failedCreate = failure?.action === 'create' ? failure : undefined;
  const failedId = failedCreate?.projectId;
  const failedSeq = failedCreate?.seq;
  // Once per failure: `restore` is a new function on every render.
  const restoreRef = useRef(restore);
  restoreRef.current = restore;

  useEffect(() => {
    if (failedId !== undefined) restoreRef.current(failedId);
  }, [failedId, failedSeq]);

  return {
    failure,
    create: (projectId) => {
      dispatch({ type: 'ui/projectAsk', origin });
      createProject(projectId);
    },
    switchTo: (projectId) => {
      dispatch({ type: 'ui/projectAsk', origin });
      switchProject(projectId);
    },
    seen: () => {
      if (failure) dispatch({ type: 'ui/projectFailureSeen' });
    },
  };
}

export default function ProjectFailure({ failure }: { failure: ProjectFailureNote | undefined }): ReactElement | null {
  if (!failure) return null;
  return (
    <div className="r4-project-failure" role="alert">
      {failure.message}
    </div>
  );
}
