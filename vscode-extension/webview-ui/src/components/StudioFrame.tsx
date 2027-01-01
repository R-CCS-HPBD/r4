/**
 * The Studio pane's frame: its failure line first, above the cards, then the
 * pane (review 2026-12-30: at side-bar widths the line sat under the two
 * rail cards, below the fold). Its own file so the unit test can render it
 * without the graph canvas.
 */

import type { ReactElement, ReactNode } from 'react';
import { refreshStudio } from '@/lib/actions';
import PaneError from './PaneError';

export default function StudioFrame({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="r4-studio-pane">
      <PaneError pane="studio" onRetry={refreshStudio} />
      {children}
    </div>
  );
}
