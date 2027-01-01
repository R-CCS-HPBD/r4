/** Display helpers: owner JSON stays lossless; scalars are shown in the reader's words. */

export const NONE = "—";

export function workflowJson(value: unknown): string {
  if (value === undefined) return "not returned";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function workflowScalar(value: string | number | null): string {
  return value === null ? NONE : String(value);
}

/** A share between 0 and 1 as a percentage; unknown is a dash, never "null". */
export function workflowProgress(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return NONE;
  return `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
}

const TIME_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "medium" };

/** Seconds since the epoch (the run record's clock) as a local date and time. */
export function workflowTime(seconds: number | null | undefined, missing = NONE): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return missing;
  return new Date(seconds * 1000).toLocaleString(undefined, TIME_FORMAT);
}

/** An ISO time as a local date and time; text that is not a time is shown as it is. */
export function workflowIsoTime(value: string): string {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toLocaleString(undefined, TIME_FORMAT);
}

/** A run or step state in plain words: `waiting_approval` reads "waiting for approval". */
export function workflowStatus(status: string): string {
  if (status === "waiting_approval") return "waiting for approval";
  return status.replace(/_/g, " ");
}

export function workflowYesNo(value: boolean): string {
  return value ? "yes" : "no";
}

/** A step's error: a dash when there is none, the owner's text or JSON otherwise. */
export function workflowStepError(error: unknown): string {
  if (error === null || error === undefined || error === "") return NONE;
  return typeof error === "string" ? error : workflowJson(error);
}

function durationPart(amount: number, unit: string): string {
  return amount > 0 ? `${amount} ${unit}` : "";
}

/** Seconds with the same span in hours and minutes: `7200 s (2 h)`. */
export function workflowSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return `${seconds} s`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const span = [durationPart(hours, "h"), durationPart(minutes, "min")].filter(Boolean).join(" ");
  return `${seconds} s (${span})`;
}
