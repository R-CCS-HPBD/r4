/**
 * A row of tabs: one is selected and says so by more than colour (a bar under
 * it, bold text, a lighter fill; index.css `.r4-tab`). Tab reaches the
 * selected tab only; the arrow keys, Home and End choose another, unless a
 * modifier is held (Alt+Left is the browser's Back).
 */

import type { KeyboardEvent } from "react";

export interface TabItem<Id extends string> {
  id: Id;
  label: string;
}

const STEPS: Record<string, (index: number, count: number) => number> = {
  // No prototype: a key named like an Object method is not a tab key.
  __proto__: null as never,
  ArrowRight: (index, count) => (index + 1) % count,
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  Home: () => 0,
  End: (_index, count) => count - 1,
};

/** The tab a key moves to from `current`; null when the key is not a tab key. */
export function nextTab<Id extends string>(ids: readonly Id[], current: Id, key: string): Id | null {
  const step = STEPS[key];
  const index = ids.indexOf(current);
  if (!step || index < 0) return null;
  return ids[step(index, ids.length)];
}

export interface TabKey {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/**
 * The tab a key press moves to. A key held with a modifier is not a tab key:
 * Alt+Left and Cmd+Left are the browser's Back and stay the browser's.
 */
export function tabForKey<Id extends string>(ids: readonly Id[], current: Id, press: TabKey): Id | null {
  if (press.altKey || press.ctrlKey || press.metaKey || press.shiftKey) return null;
  return nextTab(ids, current, press.key);
}

export function tabId(prefix: string, id: string): string {
  return `${prefix}-${id}-tab`;
}

export function panelId(prefix: string, id: string): string {
  return `${prefix}-${id}-panel`;
}

export function Tabs<Id extends string>({ label, prefix, tabs, selected, onSelect }: {
  label: string;
  /** Ids are `<prefix>-<id>-tab`, and each controls `<prefix>-<id>-panel`. */
  prefix: string;
  tabs: readonly TabItem<Id>[];
  selected: Id;
  onSelect: (id: Id) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = tabForKey(tabs.map((tab) => tab.id), selected, event);
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    document.getElementById(tabId(prefix, next))?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="r4-tabs" onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={tabId(prefix, tab.id)}
          className="r4-tab"
          aria-selected={tab.id === selected}
          aria-controls={panelId(prefix, tab.id)}
          tabIndex={tab.id === selected ? 0 : -1}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
