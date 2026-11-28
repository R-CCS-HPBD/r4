/**
 * The layout of shell2 (plan section 2.2): one column, no border, no panel
 * title. Header, Thread, live line, dock, composer, footer, top to bottom.
 * Fixed chrome is 3 rows idle and 4 while a turn runs; the Thread takes the
 * rest.
 *
 * The Side region (lane UX-S4): a drawer or a dock is a second column
 * between the header and the footer, beside Thread, live line, dock and
 * composer. A Tasks page has its list in the Thread's rows and the filter
 * row in the composer's (`tasks/side-screen.ts`): the composer component
 * stays mounted, hidden, so its draft survives the page.
 */

import { type JSX, Show } from "solid-js";
import type { Row } from "../../../r4-console-core/src/render/index";
import { palette } from "../themes";
import type { Screen } from "./state/screen";
import type { SideMode } from "./tasks/types";
import { RowsView } from "./thread/row-view";

interface Sized {
  height: number;
}

export interface ShellLayoutProps {
  screen: Screen;
  width: number;
  height: number;
  /** The composer component, mounted. It sizes itself. */
  composer: JSX.Element;
  /** The composer's height changed (rows). */
  onComposerRows?: (rows: number) => void;
  /** The rows of a drawer or a dock (lane UX-S4). */
  side?: readonly Row[];
  sideMode?: SideMode;
  sideWidth?: number;
}

export function ShellLayout(props: ShellLayoutProps) {
  const measured = function (this: Sized): void {
    props.onComposerRows?.(this.height);
  };
  const page = () => props.sideMode === "page";
  const column = () => props.sideMode === "drawer" || props.sideMode === "dock";
  return (
    <box flexDirection="column" width={props.width} height={props.height} backgroundColor={palette.bg}>
      <RowsView rows={props.screen.header} />
      <box flexDirection="row" flexGrow={1} flexShrink={1} width="100%">
        <box flexDirection="column" flexGrow={1} flexShrink={1}>
          <RowsView rows={props.screen.thread} />
          <RowsView rows={props.screen.live} />
          <RowsView rows={props.screen.dock} />
          <Show when={page()}>
            <RowsView rows={props.screen.composer} />
          </Show>
          <box flexDirection="column" flexShrink={0} width="100%" visible={!page()} onSizeChange={measured}>
            {props.composer}
          </box>
        </box>
        <Show when={column()}>
          <box flexDirection="column" flexShrink={0} width={props.sideWidth}>
            <RowsView rows={props.side ?? []} />
          </box>
        </Show>
      </box>
      <RowsView rows={props.screen.footer} />
    </box>
  );
}
