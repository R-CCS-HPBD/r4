/**
 * "Start an endpoint" (next-shell parity wave, 2026-12-24; audit row
 * IC-03): the models an endpoint can serve, as a page of the Compute page's
 * "start an endpoint" row. Pure; never throws.
 *
 * The classic shell had the `/endpoint up` picker for this; the first
 * Compute page offered only `stop`. Enter on a row runs the existing
 * companion command (`/endpoint up <name>`, `row-actions.ts`
 * `models:start`), so the start itself is the classic path.
 *
 * ## `startItems(reply)`: `list_up_models` → `{ models: [{ name, source, label, running }] }`
 *
 * One row per plain-object entry with a name (the first of two with one
 * name), in the order given: `id` `start:<name>`, `group` "start", `title`
 * the name, `detail` the label (when it differs) and the source, `state`
 * and `right` from `running`: a model that runs already is `running`, and
 * its Enter is not offered (the classic picker's "reuse" answer: the
 * endpoint exists); any other is `stopped` and starts on Enter.
 */

import { SEP } from "../../../../r4-console-core/src/render/index";
import { oneLine } from "../sessions/entry";
import type { PickerGroup, PickerItem } from "./types";

export const START_GROUPS: readonly PickerGroup[] = [{ key: "start", title: "Models an endpoint can serve" }];
export const START_EMPTY = "the registry lists no model to serve";

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

function startItem(entry: Rec, name: string): PickerItem {
  const label = text(entry.label);
  const detail = [label === name ? "" : label, text(entry.source)].filter((part) => part !== "").join(SEP);
  if (entry.running === true) return { id: `start:${name}`, group: "start", title: name, detail, right: "running already", state: "running", enterable: false };
  return { id: `start:${name}`, group: "start", title: name, detail, right: "enter starts it", state: "stopped" };
}

export function startItems(reply: unknown): PickerItem[] {
  const list = isRec(reply) && Array.isArray(reply.models) ? reply.models : [];
  const seen = new Set<string>();
  const items: PickerItem[] = [];
  for (const entry of list) {
    const name = isRec(entry) ? text(entry.name) : "";
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    items.push(startItem(entry as Rec, name));
  }
  return items;
}

/** The model of a start row (`start:<name>`), else null. */
export function startModelOf(id: string): string | null {
  return id.startsWith("start:") && id.length > "start:".length ? id.slice("start:".length) : null;
}
