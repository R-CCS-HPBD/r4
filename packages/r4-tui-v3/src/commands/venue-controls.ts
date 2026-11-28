/**
 * `/venue pause [<id>]` · `/venue resume [<id>]` — the console's D-09
 * venue verbs (SH-V1, decisions 2026-11-24 SH-D7; ADR-065: venue pause is
 * job-level, a local chat has no pause).
 *
 * The verbs ride the bridge's `session.venue_pause` / `session.venue_resume`
 * (bridge_server → POST /umrs/companion/sessions/{id}/venue/pause|resume),
 * the route `r4 session pause|resume` uses; nothing here keeps state of its
 * own. The answer's row lands on the tab that asked, so the status-bar chip
 * reads `remote:paused` until a resume (from here or any other client)
 * says otherwise. Texts: lib/venue-control.ts (shared with VS Code).
 *
 * Registered in wave-intercepts.ts (VERB_INTERCEPTS) so slash.ts stays as
 * it is.
 */

import { getCompanionBridge } from "../bridge/jsonl-client";
import { rpc, type RpcRail } from "../bridge/rpc";
import { actions, activeTab, eventScopedTab, workspace } from "../stores";
import { applyOnTab } from "../tabs/registry";
import { mapVenueRuntime } from "../lib/venue-runtime";
import {
  VENUE_CONTROL_TIMEOUT_MS,
  venueControlError,
  venueControlNotice,
  venueControlRefusal,
  type VenueControlVerb,
} from "../lib/venue-control";
import type { WaveInterceptResult } from "./wave-intercepts";

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when `sessionId` (if any) is the event tab's own session. */
function ownSession(sessionId?: string): boolean {
  return !sessionId || sessionId === eventScopedTab().sessionId;
}

type ControlAnswer = { venue?: unknown; lease_remaining_sec?: unknown };

/** The verb's answer on the tab that asked (its runtime row and a notice). */
function applyControlAnswer(verb: VenueControlVerb, result: ControlAnswer, sessionId?: string): void {
  if (ownSession(sessionId)) {
    actions.setVenueRuntime(mapVenueRuntime(result.venue, { lease_remaining_sec: result.lease_remaining_sec }));
  }
  actions.sendSystemNotice(venueControlNotice(verb, sessionId));
}

/** Run one verb on the server; every outcome is a notice or an error. */
export async function runVenueControl(
  verb: VenueControlVerb,
  sessionId?: string,
  rail: RpcRail = getCompanionBridge(),
): Promise<WaveInterceptResult> {
  const refusal = venueControlRefusal(sessionId, activeTab().sessionVenue === "frontend");
  if (refusal) return { kind: "error", message: refusal };
  const tabId = workspace.activeChatTabId;
  const params = sessionId ? { session_id: sessionId } : {};
  try {
    const result = await rpc(rail, `session.venue_${verb}`, params, VENUE_CONTROL_TIMEOUT_MS);
    void applyOnTab(tabId, () => applyControlAnswer(verb, result, sessionId));
    return { kind: "handled" };
  } catch (err) {
    return { kind: "error", message: venueControlError(verb, errText(err)) };
  }
}

/** VERB_INTERCEPTS handler: `args` is the line after `/venue`. */
export function handleVenueControl(verb: VenueControlVerb, args: string): Promise<WaveInterceptResult> {
  const sessionId = args.split(/\s+/).filter(Boolean)[1];
  return runVenueControl(verb, sessionId);
}
