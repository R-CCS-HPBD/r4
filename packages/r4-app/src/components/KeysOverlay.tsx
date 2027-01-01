/**
 * The Keys overlay (UX review 2026-12-30, web-next-rubric-05, decision D8):
 * the smallest real help. It lists the keys and the commands that work in
 * this app, and nothing else.
 *
 *   <div class="r4-app-keys-backdrop">                a click on it closes
 *     <div class="r4-app-keys" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
 *       <header class="r4-app-keys-head">
 *         <h2 id={id}>Keys and commands</h2>
 *         <button type="button" class="r4-app-keys-close">Close</button>   takes the focus
 *       </header>
 *       <div class="r4-app-keys-body" tabIndex={0} role="group" aria-label="Keys and commands list">
 *         <h3>Keys</h3>
 *         <dl class="r4-app-keys-list"><div><dt>{keys}</dt><dd>{does}</dd></div>…</dl>
 *         <h3>Commands</h3>
 *         <p>{COMMANDS_INTRO}</p>
 *         <dl class="r4-app-keys-list"><div><dt>/{name}</dt><dd>{does}</dd></div>…</dl>
 *       </div>
 *     </div>
 *   </div>
 *
 * Escape closes. Tab and Shift+Tab stay inside: they go between Close and
 * the list (which scrolls with the arrow keys when it is taller than the
 * window). Both are heard on the document, before anything else: a click
 * on the dialog's text puts the focus on the dialog itself, and should it
 * ever be on the page, Escape still closes the dialog and is not counted
 * by the conversation behind it (Esc Esc stops an answer). While it is
 * open no key of the page works (lib/page-keys.ts `modalOpen`). The mount
 * gives the focus back to where it was.
 */

import { type MouseEvent, type ReactElement, type RefObject, useEffect, useId, useRef } from "react";

import { COMMANDS } from "../lib/commands";
import { KEY_ROWS } from "../lib/keys";

export const COMMANDS_INTRO =
  "Type a command alone in the message box and press Enter. It is not sent to the assistant. Any other text that starts with a slash is sent as a message.";

function Rows({ rows }: { rows: readonly { term: string; does: string }[] }): ReactElement {
  return (
    <dl className="r4-app-keys-list">
      {rows.map((row) => (
        <div key={row.term}>
          <dt>{row.term}</dt>
          <dd>{row.does}</dd>
        </div>
      ))}
    </dl>
  );
}

const KEY_TERMS = KEY_ROWS.map((row) => ({ term: row.keys, does: row.does }));
const COMMAND_TERMS = COMMANDS.map((command) => ({ term: `/${command.name}`, does: command.does }));

type Stop = RefObject<HTMLElement | null>;

/** Escape and Tab while the overlay is open, wherever the focus is. */
function useOverlayKeys(onClose: () => void, close: Stop, body: Stop): void {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      // Nothing behind the dialog hears the key.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") return latest.current();
      const next = document.activeElement === close.current ? body.current : close.current;
      next?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [close, body]);
}

export function KeysOverlay({ onClose }: { onClose: () => void }): ReactElement {
  const id = useId();
  const close = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => close.current?.focus(), []);
  useOverlayKeys(onClose, close, body);

  function onBackdrop(event: MouseEvent<HTMLElement>): void {
    if (event.target === event.currentTarget) onClose();
  }

  return (
    <div className="r4-app-keys-backdrop" onMouseDown={onBackdrop}>
      <div className="r4-app-keys" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        <header className="r4-app-keys-head">
          <h2 id={id}>Keys and commands</h2>
          <button type="button" className="r4-app-keys-close" ref={close} onClick={onClose}>
            Close
          </button>
        </header>
        <div className="r4-app-keys-body" tabIndex={0} role="group" aria-label="Keys and commands list" ref={body}>
          <h3>Keys</h3>
          <Rows rows={KEY_TERMS} />
          <h3>Commands</h3>
          <p>{COMMANDS_INTRO}</p>
          <Rows rows={COMMAND_TERMS} />
        </div>
      </div>
    </div>
  );
}
