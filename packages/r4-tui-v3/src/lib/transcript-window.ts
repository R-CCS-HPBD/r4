/** Keep native layout work bounded while stored model history remains complete. */
export const TRANSCRIPT_RECENT_MESSAGES = 40;

export function transcriptStart(
  messageCount: number,
  cursor: number | null,
  showOlder: boolean,
): number {
  if (showOlder) return 0;
  const recent = Math.max(0, messageCount - TRANSCRIPT_RECENT_MESSAGES);
  return cursor !== null && cursor >= 0 && cursor < recent ? cursor : recent;
}
