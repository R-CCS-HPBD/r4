/** Brings the chosen model's details into view when they are under the
 * table (the one-column layout of a narrow window). Beside the table they
 * are already on screen and nothing moves. */

function isBelow(detail: Element, table: Element): boolean {
  return detail.getBoundingClientRect().top >= table.getBoundingClientRect().bottom;
}

export function revealDetail(workspace: Element | null): void {
  if (workspace === null) return;
  const detail = workspace.querySelector(".r4-ms-detail");
  const table = workspace.querySelector(".r4-ms-panel:not(.r4-ms-detail)");
  if (detail === null || table === null) return;
  if (typeof detail.scrollIntoView !== "function" || !isBelow(detail, table)) return;
  // "nearest": the whole panel where it fits, else its heading at the top.
  detail.scrollIntoView({ block: "nearest", inline: "nearest" });
}
