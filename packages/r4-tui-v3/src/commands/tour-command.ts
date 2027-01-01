/**
 * /tour command — interactive guided walkthrough wizard.
 *   /tour        resume the wizard where the user left off
 *   /tour <n>    jump to step n (1-based)
 *   /tour <chapter>  jump to a chapter's first step (start, project, data, …)
 *   /tour full   the product tour from its first step
 *   /tour first  the first-run tour (the next shell's bare /tour)
 *   /tour map    print the full r4/umrs function index (catalog-derived)
 */

import { actions } from "../stores";
import { localSlashCommands, PROJECT_SUBCOMMANDS, ENDPOINT_SUBCOMMANDS } from "./slash";
import type { SlashDispatchResult } from "./slash";
import { setTourTrack, tourChapterStart } from "../lib/tour-steps";

/** Where `word` points in the product tour: a step number, a chapter key,
 * or `full` (its first step); -1 for anything else. */
function productTourIndex(word: string): number {
  if (/^\d+$/.test(word)) return Number(word) - 1;
  if (word === "full") return 0;
  return word ? tourChapterStart(word) : -1;
}

export function handleTourCommand(args: string): SlashDispatchResult {
  const q = args.trim().toLowerCase();
  if (q === "map" || q === "index") {
    void import("../lib/tour").then(({ buildTourLines }) => {
      actions.sendSystemNotice(
        buildTourLines({
          entries: localSlashCommands(),
          projectSubs: PROJECT_SUBCOMMANDS,
          endpointSubs: ENDPOINT_SUBCOMMANDS,
        }).join("\n"),
      );
    });
    return { kind: "handled" };
  }
  // A step number or a chapter key (2026-12-04: `/tour hpc` opens that
  // chapter's first step) is a place in the product tour.
  const at = productTourIndex(q);
  if (at >= 0) {
    setTourTrack("full");
    actions.openTour(at);
    return { kind: "handled" };
  }
  if (q === "first") {
    setTourTrack("first");
    actions.openTour(0);
    return { kind: "handled" };
  }
  actions.openTour();
  return { kind: "handled" };
}
