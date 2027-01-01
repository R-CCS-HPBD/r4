export interface SourceStaleBadgeModel {
  label: string;
  accessibleText: string;
}

/** Pure view model for the persistent stale-source status-bar badge. */
export function sourceStaleBadgeModel(sourceStaleWarned: boolean): SourceStaleBadgeModel | null {
  if (!sourceStaleWarned) return null;
  return {
    label: '⚠ Source stale',
    accessibleText: 'Running agent source is stale; it differs from the source on disk.',
  };
}
