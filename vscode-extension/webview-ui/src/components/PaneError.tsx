/**
 * A pane's own failure, said in the pane with its Retry (review 2026-12-30,
 * D4 and D6): Studio, System or Knowledge that could not load is not the
 * chat's connection status. In a chat tab, which has no such pane, the same
 * place says where the pane is (no Retry: there is nothing to retry).
 */

import type { ReactElement } from 'react';
import { useApp, useAppDispatch } from '@/state/store';
import type { PaneId } from '@/state/extras';

/** After a failed action the button reads the pane again; it does not
 * repeat the action, so it is not called Retry. */
const RELOAD_LABEL: Record<PaneId, string> = {
  studio: 'Reload Studio',
  system: 'Reload System',
  knowledge: 'Reload Knowledge',
};

export default function PaneError(props: { pane: PaneId; onRetry: () => void }): ReactElement | null {
  const { extras } = useApp();
  const dispatch = useAppDispatch();
  const error = extras.paneErrors[props.pane];
  if (!error) return null;
  const retry = (): void => {
    dispatch({ type: 'ui/paneRetry', pane: props.pane });
    props.onRetry();
  };
  return (
    <div className="r4-pane-error" role={error.notHere ? 'note' : 'alert'} data-not-here={error.notHere}>
      <span>{error.message}</span>
      {error.notHere ? null : (
        <button type="button" className="r4-btn" onClick={retry}>
          {error.action ? RELOAD_LABEL[props.pane] : 'Retry'}
        </button>
      )}
    </div>
  );
}
