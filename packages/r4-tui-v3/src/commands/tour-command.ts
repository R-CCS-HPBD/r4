/**
 * /tour command — interactive guided walkthrough wizard.
 *   /tour        resume the wizard where the user left off
 *   /tour <n>    jump to step n (1-based)
 *   /tour <chapter>  jump to a chapter's first step (start, project, data, …)
 *   /tour map    print the full r4/umrs function index (catalog-derived)
 */

import { actions } from "../stores";
import { localSlashCommands, PROJECT_SUBCOMMANDS, ENDPOINT_SUBCOMMANDS } from "./slash";
import type { SlashDispatchResult } from "./slash";
import { tourChapterStart } from "../lib/tour-steps";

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
  if (/^\d+$/.test(q)) {
    actions.openTour(Number(q) - 1);
    return { kind: "handled" };
  }
  // A chapter key (2026-12-04): `/tour hpc` opens that chapter's first step.
  const chapterStart = q ? tourChapterStart(q) : -1;
  if (chapterStart >= 0) {
    actions.openTour(chapterStart);
    return { kind: "handled" };
  }
  actions.openTour();
  return { kind: "handled" };
}
