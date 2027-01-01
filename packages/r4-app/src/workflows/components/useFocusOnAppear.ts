import { useEffect, useRef } from "react";

/**
 * A panel that replaces the control the user just pressed takes the keyboard
 * focus on its heading when it appears; otherwise the focus falls back to the
 * page body and a keyboard or screen-reader user starts again from the top.
 * The element needs `tabIndex={-1}`.
 */
export function useFocusOnAppear<T extends HTMLElement>(): React.RefObject<T | null> {
  const target = useRef<T>(null);
  useEffect(() => {
    target.current?.focus();
  }, []);
  return target;
}
