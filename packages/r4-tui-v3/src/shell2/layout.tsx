/**
 * The layout of shell2 (plan section 2.2): one column, no border, no panel
 * title. Header, Thread, live line, dock, composer, footer, top to bottom.
 * Fixed chrome is 3 rows idle and 4 while a turn runs; the Thread takes the
 * rest.
 *
 * The Side region (lane UX-S4): a drawer or a dock is a second column
 * between the header and the footer, beside Thread, live line, dock and
 * composer. A full-width pane (`pane.ts`: a page, the Sessions inbox, the
 * Tasks page, a viewer page, help) has its body in the Thread's rows and its
 * own prompt row in the composer's: the composer component stays mounted,
 * hidden, so its draft survives the pane.
 */

import { type JSX, Show } from "solid-js";
import type { Row } from "../../../r4-console-core/src/render/index";
import { PANE_PROMPT, type Screen } from "./state/screen";
import type { SideMode } from "./tasks/types";
import { RowsView } from "./thread/row-view";
import { themed } from "./thread/styles";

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
  /** The mouse over the two columns (lane L4 2026-12-04, plans M1 and P5);
   * absent: the layout takes no mouse event. */
  mouse?: LayoutMouse;
}

/** What the app does with the mouse; a wheel `direction` is `up` or `down`. */
export interface LayoutMouse {
  threadWheel(direction: string): void;
  sideWheel(direction: string): void;
  sideClick(): void;
  mainClick(): void;
  /** A click (no drag) on the Thread row at this position. */
  threadClick?(row: number): void;
}

interface WheelEvent {
  scroll?: { direction: string };
}

/** The wheel's direction, `up` or `down`; "" for a sideways scroll. */
function wheelDirection(event: WheelEvent): string {
  const direction = event.scroll?.direction ?? "";
  return direction === "up" || direction === "down" ? direction : "";
}

export function ShellLayout(props: ShellLayoutProps) {
  const measured = function (this: Sized): void {
    props.onComposerRows?.(this.height);
  };
  // A pane (`pane.ts`) has its own prompt row in the composer's place.
  const page = () => props.sideMode === "page" || props.screen[PANE_PROMPT] === true;
  const column = () => props.sideMode === "drawer" || props.sideMode === "dock";
  const wheel = (to: (direction: string) => void) => (event: WheelEvent) => {
    const direction = wheelDirection(event);
    if (direction !== "") to(direction);
  };
  return (
    <box flexDirection="column" width={props.width} height={props.height} backgroundColor={themed("bg")}>
      <RowsView rows={props.screen.header} />
      <box flexDirection="row" flexGrow={1} flexShrink={1} width="100%">
        <box
          flexDirection="column"
          flexGrow={1}
          flexShrink={1}
          onMouseScroll={props.mouse ? wheel(props.mouse.threadWheel) : undefined}
          onMouseDown={props.mouse ? () => props.mouse?.mainClick() : undefined}
        >
          <RowsView rows={props.screen.thread} onRowClick={props.mouse?.threadClick ? (row) => props.mouse?.threadClick?.(row) : undefined} />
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
          <box
            flexDirection="column"
            flexShrink={0}
            width={props.sideWidth}
            onMouseScroll={props.mouse ? wheel(props.mouse.sideWheel) : undefined}
            onMouseDown={props.mouse ? () => props.mouse?.sideClick() : undefined}
          >
            <RowsView rows={props.side ?? []} />
          </box>
        </Show>
      </box>
      <RowsView rows={props.screen.footer} />
    </box>
  );
}
