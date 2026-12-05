import type { ArchiveFormat } from './archive/types';

export type TrackedFormat = ArchiveFormat | 'unknown';

/**
 * Maps an Arena event id to the format we track. "Pioneer" is Arena's Explorer queue.
 * Unranked Bo3 (`Constructed_BestOf3`, "Traditional Play") has no format in its name; callers
 * may refine 'unknown' using deck legality.
 */
export function formatForEvent(eventId: string | null | undefined): TrackedFormat {
  if (!eventId) return 'unknown';
  if (/Explorer|Pioneer/i.test(eventId)) return 'pioneer';
  if (/^(Traditional_Ladder|Ladder|Play|Traditional_Play)$/.test(eventId) || /Standard/i.test(eventId)) return 'standard';
  return 'unknown';
}
