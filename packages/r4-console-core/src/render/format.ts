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
