/** Numbers as the console prints them: elapsed time, tokens, cost, clock. */

function units(big: number, bigUnit: string, small: number, smallUnit: string): string {
  return small === 0 ? `${big}${bigUnit}` : `${big}${bigUnit}${String(small).padStart(2, "0")}${smallUnit}`;
}

function wholeSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return units(Math.floor(seconds / 60), "m", seconds % 60, "s");
  return units(Math.floor(seconds / 3600), "h", Math.floor((seconds % 3600) / 60), "m");
}

function clean(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** A finished duration: `0.9s`, `41s`, `1m40s`, `14m`, `2h05m`. */
export function formatElapsed(ms: number): string {
  const value = clean(ms);
  if (value < 10_000) return `${(Math.floor(value / 100) / 10).toFixed(1)}s`;
  return wholeSeconds(Math.round(value / 1000));
}

/** A running clock: whole seconds, so a 1 Hz tick changes it once. */
export function formatLiveElapsed(ms: number): string {
  return wholeSeconds(Math.floor(clean(ms) / 1000));
}

/** `850 tok`, `4.1k tok`, `1.2M tok`. */
export function formatTokens(count: number): string {
  const value = clean(count);
  if (value < 1000) return `${Math.round(value)} tok`;
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k tok`;
  return `${(value / 1_000_000).toFixed(1)}M tok`;
}

/** `$0.012`; a dollar or more keeps two decimals. */
export function formatCost(cost: number): string {
  const value = clean(cost);
  return `$${value.toFixed(value < 1 ? 3 : 2)}`;
}

/** `hh:mm` at a fixed offset from UTC, so the renderer reads no host clock. */
export function formatClock(ms: number, tzOffsetMin = 0): string {
  const minutes = Math.floor(clean(ms) / 60_000) + tzOffsetMin;
  const inDay = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(inDay / 60)).padStart(2, "0")}:${String(inDay % 60).padStart(2, "0")}`;
}

const AGO_STEPS: [number, string][] = [
  [86_400_000, "d"],
  [3_600_000, "h"],
  [60_000, "m"],
];

/** `4d ago`, `2h ago`, `5m ago`, `just now`. */
export function formatAgo(ms: number): string {
  const value = clean(ms);
  const step = AGO_STEPS.find(([size]) => value >= size);
  return step ? `${Math.floor(value / step[0])}${step[1]} ago` : "just now";
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

// ── times a list row shows ──────────────────────────────────────────────────

/** A naive ISO stamp (no zone) is read as UTC: the wire's stamps are. */
const HAS_ZONE = /(?:[zZ]|[+-]\d\d:?\d\d)$/u;
const ISO_SHAPE = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?(?:[zZ]|[+-]\d\d:?\d\d)?$/u;
/** A number below this is epoch seconds, not milliseconds (year 2286 in s). */
const SECONDS_BELOW = 10_000_000_000;

function isoMs(text: string): number | undefined {
  const value = text.trim();
  if (!ISO_SHAPE.test(value)) return undefined;
  const dated = value.length <= 10 ? `${value}T00:00:00` : value.replace(" ", "T");
  const ms = Date.parse(HAS_ZONE.test(dated) ? dated : `${dated}Z`);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * A wire timestamp as epoch milliseconds: an ISO 8601 string (one without a
 * zone is UTC), or a number of epoch seconds or milliseconds. Anything else
 * (`""`, `null`, a word, a negative number) is `undefined`, never a guess.
 */
export function parseStamp(value: unknown): number | undefined {
  if (typeof value === "string") return isoMs(value);
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value < SECONDS_BELOW ? Math.round(value * 1000) : Math.round(value);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

interface LocalParts {
  year: number;
  month: number;
  day: number;
  /** `hh:mm`. */
  clock: string;
  /** `ss`. */
  seconds: string;
}

/** The calendar fields of `ms` at `tzOffsetMin` minutes east of UTC. */
function localParts(ms: number, tzOffsetMin: number): LocalParts {
  const shifted = new Date(ms + tzOffsetMin * 60_000);
  const two = (value: number): string => String(value).padStart(2, "0");
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    clock: `${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}`,
    seconds: two(shifted.getUTCSeconds()),
  };
}

/** `hh:mm:ss` at a fixed offset from UTC: the clock of a log line. */
export function formatClockSeconds(ms: number, tzOffsetMin = 0): string {
  const parts = localParts(clean(ms), tzOffsetMin);
  return `${parts.clock}:${parts.seconds}`;
}

/** `Nov 24`, or `2025-11-24` when the year is not the year of `now`: the
 * local date at `tzOffsetMin` minutes east of UTC. */
export function formatDay(ms: number, now: number, tzOffsetMin = 0): string {
  const at = localParts(clean(ms), tzOffsetMin);
  if (at.year === localParts(clean(now), tzOffsetMin).year) return `${MONTHS[at.month]} ${at.day}`;
  return `${at.year}-${String(at.month + 1).padStart(2, "0")}-${String(at.day).padStart(2, "0")}`;
}

/** `2026-10-24 10:00`: when something began that may be days old (2026-12-25:
 * a loop's `started 00:00` did not say of which day). "" for no real time. */
export function formatStamp(ms: number, tzOffsetMin = 0): string {
  const shifted = new Date(ms + tzOffsetMin * 60_000);
  return Number.isNaN(shifted.getTime()) ? "" : shifted.toISOString().slice(0, 16).replace("T", " ");
}

/** `09:00` of today, `Dec 24 09:00` of another day (2026-12-25). */
export function formatMoment(ms: number, now: number, tzOffsetMin = 0): string {
  const day = formatDay(ms, now, tzOffsetMin);
  const clock = formatClock(ms, tzOffsetMin);
  return day === formatDay(now, now, tzOffsetMin) ? clock : `${day} ${clock}`;
}

/** From this age on a row shows the local date, not `9d ago`. */
export const RELATIVE_MAX_MS = 7 * 86_400_000;

/**
 * When something happened, for a list row: `just now`, `5m ago`, `3h ago`,
 * `4d ago`; a week or more ago the local date (`formatDay`). A time ahead of
 * `now` reads `in 5m` (`soon` under a minute): a clock that is ahead must
 * not read as the past. Never a slice of the wire's UTC string.
 */
export function formatRelative(at: number, now: number, tzOffsetMin = 0): string {
  const age = now - at;
  if (!Number.isFinite(age)) return "";
  if (age >= RELATIVE_MAX_MS) return formatDay(at, now, tzOffsetMin);
  if (age >= 0) return formatAgo(age);
  const ahead = formatAgo(-age);
  return ahead === "just now" ? "soon" : `in ${ahead.replace(/ ago$/u, "")}`;
}

// ── sizes ───────────────────────────────────────────────────────────────────

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/** `0 B`, `512 B`, `1.5 KB`, `20 MB`, `3.2 GB`: binary steps (1 KB is 1024
 * B), one decimal below 10 of a unit, none from 10. */
export function formatBytes(bytes: number): string {
  let value = clean(bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  // 1023.97 KB rounds to 1024: say 1.0 MB instead.
  if (unit < BYTE_UNITS.length - 1 && Number(value.toFixed(digits)) >= 1024) return `1.0 ${BYTE_UNITS[unit + 1]}`;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}
