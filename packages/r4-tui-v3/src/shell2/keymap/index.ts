/**
 * shell2's key map housekeeping (lane UX-S6c): removed-key toasts and the
 * migration of the classic shell's saved key overrides. The keys
 * themselves live where they act (composer, dock, Tasks, Sessions,
 * `state/nav.ts`); the help page lists them (`../help/keys.ts`).
 */

export { REMOVED_KEYS, removedKeyToast } from "./removed";
export {
  ACTION_RENAMES,
  type DroppedOverride,
  type MigratedOverrides,
  SHELL2_ACTIONS,
  loadMigratedOverrides,
  migrateOverrides,
  migrationToast,
  normalizeChord,
  overrideTarget,
} from "./overrides";
