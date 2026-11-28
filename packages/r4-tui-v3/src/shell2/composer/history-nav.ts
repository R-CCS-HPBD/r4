/**
 * Prompt-history navigation for the composer (no I/O of its own: the
 * `HistoryPort` reads and writes the shared history file).
 *
 * Up and Down browse only from an empty composer, or while the draft still
 * is the entry they recalled (plan §2.7); in any other draft the keys move
 * the caret. Ctrl+R is a reverse search: the draft is the query.
 */

import { reverseSearch } from "../../lib/tui-parity";
import type { HistoryPort } from "./types";

export interface HistorySearch {
  query: string;
  match: { index: number; text: string } | null;
  /** The draft the search started from; Esc gives it back. */
  saved: string;
}

export interface HistoryNav {
  /** True while `draft` is an untouched recalled entry. */
  browsing(draft: string): boolean;
  /** The entry one step older (-1) or newer (+1); "" on Down past the
   * newest; null when there is nothing in that direction. */
  step(direction: -1 | 1): string | null;
  /** Back to the live draft (after a send, an edit, a clear). */
  reset(): void;
  /** Record a line; false when the port refused it. */
  note(text: string): boolean;
  search(): HistorySearch | null;
  startSearch(saved: string): void;
  setQuery(query: string): void;
  /** Ctrl+R again: the next older match of the same query. */
  older(): void;
  /** Leave the search: the matched entry when accepted, else the saved draft. */
  endSearch(accept: boolean): string;
}

export function createHistoryNav(port: HistoryPort): HistoryNav {
  /** Index of the recalled entry; null on the live draft. */
  let at: number | null = null;
  let recalled: string | null = null;
  let active: HistorySearch | null = null;

  const reset = () => {
    at = null;
    recalled = null;
  };

  const step = (direction: -1 | 1): string | null => {
    const lines = port.list();
    const from = at === null ? lines.length : Math.min(at, lines.length);
    const next = from + direction;
    if (next < 0 || next > lines.length || lines.length === 0) return null;
    if (next === lines.length) {
      reset();
      return "";
    }
    at = next;
    recalled = lines[next] ?? "";
    return recalled;
  };

  return {
    browsing: (draft) => at !== null && draft === recalled,
    step,
    reset,
    note(text) {
      reset();
      return port.append(text);
    },
    search: () => active,
    startSearch(saved) {
      const lines = port.list();
      active = { query: "", match: reverseSearch(lines, "", lines.length), saved };
    },
    setQuery(query) {
      if (!active) return;
      const lines = port.list();
      active = { ...active, query, match: reverseSearch(lines, query, lines.length) };
    },
    older() {
      if (!active) return;
      const lines = port.list();
      const before = active.match ? active.match.index : lines.length;
      const match = reverseSearch(lines, active.query, before);
      if (match) active = { ...active, match };
    },
    endSearch(accept) {
      const done = active;
      active = null;
      reset();
      if (!done) return "";
      return accept ? (done.match?.text ?? done.saved) : done.saved;
    },
  };
}
