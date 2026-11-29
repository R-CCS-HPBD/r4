/** Lossless display helpers for owner JSON; strings are never turned into links. */

export function workflowJson(value: unknown): string {
  if (value === undefined) return "not returned";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function workflowScalar(value: string | number | null): string {
  return value === null ? "not returned" : String(value);
}
