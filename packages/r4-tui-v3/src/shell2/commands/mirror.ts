/**
 * The classic mirror (plan 2026-12-04, gaps S11 and G5).
 *
 * The frozen `commands/slash.ts` reads the session it acts on from the
 * classic store's active tab: `/fork` and `/session view|pin|rename|fork`
 * read `activeTab().sessionId`, `/save` refuses while
 * `activeTab().chatStreaming` is set, project commands fall back to
 * `activeTab().identityProjectId`. shell2 never fills that store, so those
 * commands said "no active session" or ran mid-turn.
 *
 * Before each frozen dispatch (and before the palette opens), `classic.ts`
 * writes shell2's session id, busy flag and project into the classic active
 * tab through the store's own scoped setter. One way only: shell2 never
 * reads them back.
 */

import { isRail } from "./rail";

/** What the mirror reads: the rail (`rail.ts`), or any source of the three. */
export interface MirrorSource {
  sessionId(): string;
  busy(): boolean;
  project(): string;
}

/** The classic fields the mirror writes. */
export type MirrorField = "sessionId" | "chatStreaming" | "identityProjectId";

/** The classic scoped setter (`stores/index.ts` `setScopedField`). */
export type MirrorWrite = (field: MirrorField, value: string | boolean) => void;

/** The values the mirror writes for `source`. */
export function mirrorValues(source: MirrorSource): ReadonlyArray<readonly [MirrorField, string | boolean]> {
  return [
    ["sessionId", source.sessionId()],
    ["chatStreaming", source.busy()],
    ["identityProjectId", source.project()],
  ];
}

/** Write `source` into the classic active tab. A bridge that is not a rail
 * (offline, a test's stand-in) writes nothing. */
export function mirrorSession(source: unknown, write: MirrorWrite): boolean {
  if (!isRail(source)) return false;
  for (const [field, value] of mirrorValues(source)) write(field, value);
  return true;
}
