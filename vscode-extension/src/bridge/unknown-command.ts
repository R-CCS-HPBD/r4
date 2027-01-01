/**
 * What the chat says for a slash line no command answers (review
 * 2026-12-30, D2 and D6): that there is no such command, the nearest name
 * there is, and where the list is. It never runs the nearest one.
 */

/** Edit distance between two short names (insert, delete, substitute). */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + cost));
    }
    row = next;
  }
  return row[b.length];
}

/** The catalog name closest to `typed`, when it is close enough to be a typo. */
export function nearestCommand(typed: string, names: readonly string[]): string | undefined {
  const limit = typed.length <= 4 ? 1 : 2;
  let best: string | undefined;
  let bestDistance = limit + 1;
  for (const name of names) {
    const distance = editDistance(typed, name);
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

/** `line` is the slash line as echoed (secrets already masked). */
export function unknownCommandText(line: string, names: readonly string[]): string {
  const typed = line.trim().split(/\s+/)[0].replace(/^\//, "").toLowerCase();
  const nearest = nearestCommand(typed, names);
  const hint = nearest ? ` Did you mean /${nearest}?` : "";
  return `There is no command /${typed}.${hint} Type / to see the list.`;
}
