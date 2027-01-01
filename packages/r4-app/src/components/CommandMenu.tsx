/**
 * The command list of the message box (UX review 2026-12-30,
 * web-next-rubric-05, decision D2): it opens when the box holds a slash
 * and the start of one word, and lists the commands that start so.
 *
 *   <ul class="r4-app-commands" role="listbox" aria-label="Commands">
 *     <li role="option" id={…} aria-selected={marked} class="r4-app-command [r4-selected]">
 *       <span class="r4-app-command-name">/{name}</span>
 *       <span class="r4-app-command-does">{does}</span>
 *     </li>
 *   </ul>
 *
 * Nothing is marked until the user presses ↓ or ↑: Enter then runs the
 * marked command. With nothing marked, Enter is the composer's: it runs
 * the command typed in full, and a word that is no command is not sent
 * (lib/commands.ts). A click on a command runs it. Tab writes the marked
 * command into the box. Escape closes the list until the text changes.
 * The focus stays in the message box throughout.
 */

import { type KeyboardEvent, type ReactElement, useState } from "react";

import { type AppCommand, MENU_HINT, commandMenu } from "../lib/commands";

export interface CommandMenuState {
  /** The commands listed; none: no list. */
  items: readonly AppCommand[];
  /** Index of the marked command, or -1. */
  marked: number;
  /** One line for the box's status: what Enter does now. "" without a list. */
  hint: string;
  /** For the wrapper's `onKeyDownCapture`: the list's keys never reach the
   * message box. */
  onKey: (event: KeyboardEvent<HTMLElement>) => void;
}

function markedHint(command: AppCommand): string {
  return `/${command.name}: ${command.does}. Enter runs it · Tab writes it into the box · Esc closes the list`;
}

function hintFor(items: readonly AppCommand[], marked: number): string {
  const command = items[marked];
  if (command !== undefined) return markedHint(command);
  return items.length === 0 ? "" : MENU_HINT;
}

function step(marked: number, count: number, down: boolean): number {
  if (marked < 0) return down ? 0 : count - 1;
  return (marked + (down ? 1 : count - 1)) % count;
}

function isPlainKey(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.nativeEvent.isComposing || event.shiftKey) return false;
  return !event.ctrlKey && !event.altKey && !event.metaKey;
}

/**
 * The list for `text` (the message box's text). `run(name)` runs a
 * command; `write(text)` puts a text into the box.
 */
export function useCommandMenu(text: string, run: (name: string) => void, write: (text: string) => void): CommandMenuState {
  const [mark, setMark] = useState({ text, index: -1 });
  const [closedFor, setClosedFor] = useState<string | undefined>(undefined);
  const items = closedFor === text ? [] : commandMenu(text);
  const marked = mark.text === text && mark.index < items.length ? mark.index : -1;
  const used = (event: KeyboardEvent<HTMLElement>): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  const onMarked: Readonly<Record<string, (command: AppCommand) => void>> = {
    Enter: (command) => {
      write("");
      run(command.name);
    },
    Tab: (command) => write(`/${command.name}`),
  };
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    if (items.length === 0 || !isPlainKey(event)) return;
    const command = items[marked];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      used(event);
      setMark({ text, index: step(marked, items.length, event.key === "ArrowDown") });
    } else if (event.key === "Escape") {
      used(event);
      setClosedFor(text);
    } else if (command !== undefined && Object.hasOwn(onMarked, event.key)) {
      used(event);
      onMarked[event.key]?.(command);
    }
  };
  return { items, marked, hint: hintFor(items, marked), onKey };
}

export function CommandMenu(props: { menu: CommandMenuState; onRun: (name: string) => void }): ReactElement | null {
  const { items, marked } = props.menu;
  if (items.length === 0) return null;
  return (
    <ul className="r4-app-commands" role="listbox" aria-label="Commands">
      {items.map((command, index) => (
        <li
          key={command.name}
          role="option"
          aria-selected={index === marked}
          className={index === marked ? "r4-app-command r4-selected" : "r4-app-command"}
          data-command={command.name}
          // The focus stays in the message box.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => props.onRun(command.name)}
        >
          <span className="r4-app-command-name">/{command.name}</span>
          <span className="r4-app-command-does">{command.does}</span>
        </li>
      ))}
    </ul>
  );
}
