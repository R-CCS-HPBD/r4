import type { LocalFileRecord } from "./local-intake";

export type LocalIntakeLookupState = "absent" | "in_progress" | "present_verified" | "present_changed";

export interface LocalIntakeLookupRecord extends LocalFileRecord {
  readonly state: LocalIntakeLookupState;
}

const LOOKUP_STATES: ReadonlySet<string> = new Set([
  "absent",
  "in_progress",
  "present_verified",
  "present_changed",
]);

/** Attach server states only after validating the complete lookup response. */
export function attachLookupBadges(
  records: readonly LocalFileRecord[],
  response: unknown,
): LocalIntakeLookupRecord[] {
  const items = lookupItems(response, records.length);
  const expected = new Map(records.map((record) => [record.path, record]));
  const states = new Map<string, LocalIntakeLookupState>();

  for (const item of items) {
    const [path, state] = validatedLookupItem(item, expected);
    if (states.has(path)) {
      throw new Error(`lookup response contains a duplicate path: ${path}`);
    }
    states.set(path, state);
  }

  return records.map((record) => ({ ...record, state: states.get(record.path)! }));
}

function lookupItems(response: unknown, expectedCount: number): unknown[] {
  if (!isRecord(response) || !Array.isArray(response.items)) {
    throw new Error("lookup response must contain an 'items' list");
  }
  if (response.items.length !== expectedCount) {
    throw new Error(`lookup response returned ${response.items.length} files; expected ${expectedCount}`);
  }
  return response.items;
}

function validatedLookupItem(
  item: unknown,
  expected: ReadonlyMap<string, LocalFileRecord>,
): [string, LocalIntakeLookupState] {
  if (!isRecord(item) || typeof item.rel_path !== "string") {
    throw new Error("lookup response contains an invalid file entry");
  }
  const path = item.rel_path;
  const local = expected.get(path);
  if (local === undefined) {
    throw new Error(`lookup response contains an unexpected path: ${path}`);
  }
  const state = item.state;
  if (!isLookupState(state)) {
    throw new Error(`lookup response has no valid state for: ${path}`);
  }
  if (state === "present_verified") {
    for (const field of ["size", "sha256"] as const) {
      if (item[field] !== local[field]) {
        throw new Error(`lookup response ${field} mismatch for: ${path}`);
      }
    }
  }
  return [path, state];
}

function isLookupState(value: unknown): value is LocalIntakeLookupState {
  return typeof value === "string" && LOOKUP_STATES.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
