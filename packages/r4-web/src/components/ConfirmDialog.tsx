/**
 * A question asked once before an action that cannot be taken back.
 *
 * It names the object and says what will happen. Focus starts on Cancel, so
 * Enter or Space pressed by habit refuses; Escape refuses too. Tab stays
 * inside the dialog while it is open, and focus returns to the control that
 * opened it when it closes without the action.
 */

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

interface ConfirmDialogProps {
  /** The question, naming the object in full. */
  title: string;
  /** What will happen, and whether it can be undone. */
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

const TITLE_ID = "r4-confirm-title";
const BODY_ID = "r4-confirm-body";

/** Tab from the last control goes to the first, and back: focus stays in the dialog. */
export function nextInDialog(controls: readonly HTMLElement[], current: Element | null, back: boolean): HTMLElement | null {
  if (controls.length === 0) return null;
  const index = controls.findIndex((control) => control === current);
  const step = back ? -1 : 1;
  return controls[(index + step + controls.length) % controls.length];
}

export function ConfirmDialog({
  title, children, confirmLabel, cancelLabel = "Cancel", onConfirm, onCancel,
}: ConfirmDialogProps) {
  const panel = useRef<HTMLDivElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const opener = typeof document === "undefined" ? null : document.activeElement;
    cancel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== "Tab" || !panel.current) return;
    const controls = Array.from(panel.current.querySelectorAll<HTMLElement>("button"));
    const next = nextInDialog(controls, document.activeElement, event.shiftKey);
    event.preventDefault();
    next?.focus();
  };

  return (
    <div className="r4-confirm-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div
        ref={panel}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        aria-describedby={BODY_ID}
        className="r4-confirm"
        onKeyDown={onKeyDown}
      >
        <h2 id={TITLE_ID}>{title}</h2>
        <div id={BODY_ID}>{children}</div>
        <div className="r4-actions">
          <button ref={cancel} type="button" className="r4-action" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="r4-action r4-action-danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
