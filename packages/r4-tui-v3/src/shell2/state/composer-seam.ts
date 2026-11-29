/**
 * The seam between the shell and its composer, as the shell sees it. The
 * declarations are the composer's (`../composer/types.ts`); this module
 * re-exports them, so there is one definition and the two sides cannot
 * drift. `app.tsx` mounts `Composer` of `../composer` unless its caller
 * passes another component of this type.
 *
 * Who owns what (plan sections 2.2, 2.5 and 2.7):
 *
 * - The composer owns the draft text, the cursor, history, mentions, paste
 *   chips, shell mode, `$EDITOR` and every key that edits text. It also
 *   owns the two chords that depend on the draft and on typing rhythm:
 *   Esc Esc (`onStop`, only while `host.busy()`) and Ctrl+C (clear the
 *   draft; twice on an empty one, `onQuit`). Their hints go to `onToast`.
 * - The shell owns the queue and the session. Enter calls `onSend`, or
 *   `onQueue` while `host.busy()`; the composer never talks to the bridge.
 *   Both answer true when the shell took the message and false when it
 *   refused it: the composer empties its draft only on true, so a refused
 *   Enter never destroys what was typed. A message sent while the bridge
 *   starts or is down is queued by the shell (true), and sent in order
 *   when the bridge is up. Up on an empty composer calls `onTakeBack()`
 *   for the last queued message before it walks the prompt history.
 * - The shell draws the queued rows (the core's dock rows), so it mounts
 *   the composer with `showQueued={false}`.
 * - The shell owns the view keys. Ctrl+T, Ctrl+K, Ctrl+G, Ctrl+O, Ctrl+P
 *   and F1 reach it as `onGlobalKey(chord)` (`ctrl+o`, `f1`); PgUp and
 *   PgDn it reads itself, and the composer leaves them alone. Tab on an
 *   empty composer calls `onFocusThread`; the shell focuses its last
 *   semantic Thread object and gives the composer focus back on Tab or Esc.
 *   Every Enter is the composer's: on a draft with no text it calls
 *   `onEnterEmpty`, and the shell restarts a dead bridge on it.
 * - Slash lines go to the composer's `SlashPort`. The shell passes its own
 *   until the command lane (UX-S6c) lands.
 * - The composer sizes itself (one row, growing to the core's
 *   `COMPOSER_MAX_ROWS`, plus any completion rows it draws above its
 *   prompt). The shell measures it and gives the Thread the rest.
 * - Nothing here writes to the transcript: hints and refusals are toasts
 *   (plan principle 4).
 * - `focused` is false while a page, a menu or the Thread owns the keys;
 *   the composer then ignores every key.
 */

export type { ComposerEvents, ComposerHost, ComposerMode, ComposerProps } from "../composer/types";
