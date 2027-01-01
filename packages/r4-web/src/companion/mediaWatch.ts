/**
 * Notices during a review that the played object was replaced (ADR-115 D-10).
 *
 * A media element asks for each later range without the ETag it started with,
 * and shows the bytes of a new object as if they were of the old one. So the
 * page asks for the ETag itself: after every seek, and while it plays.
 */

import { mediaEtagChanged, type PlayedMedia } from "./mediaPlayable";

/** Time between two checks during uninterrupted play. */
export const MEDIA_CHECK_INTERVAL_MS = 10_000;

export interface MediaWatch {
  /** The position moved: by a seek (always checked) or by play. */
  moved: (played: PlayedMedia, seeked: boolean) => Promise<void>;
}

export function createMediaWatch(
  onReplaced: (played: PlayedMedia) => void,
  now: () => number = Date.now,
): MediaWatch {
  let checkedAt = now();
  let running = false;
  let queued: PlayedMedia | undefined;

  async function check(played: PlayedMedia) {
    running = true;
    do {
      const current = queued ?? played;
      queued = undefined;
      checkedAt = now();
      if (await mediaEtagChanged(current)) onReplaced(current);
    } while (queued);
    running = false;
  }

  return {
    moved: async (played, seeked) => {
      if (!seeked && now() - checkedAt < MEDIA_CHECK_INTERVAL_MS) return;
      // One request at a time while the reader drags the seek bar.
      if (running) {
        if (seeked) queued = played;
      } else await check(played);
    },
  };
}
