import type { ArchiveStore, CandidateList } from '../archive/archiveStore';
import { ARCHIVE_WINDOW_DAYS } from '../archive/sync';
import type { ArchiveFormat } from '../archive/types';
import type { CardQty } from '../log/types';
import type { Db } from '../db/db';
import { classifyDeck } from './opponent';

/**
 * Labels each of my decks (latest version) with the best-matching archive archetype and stores
 * it in decks.archetype_auto. The user's archetype_override always takes precedence in display.
 * Format comes from the matches the deck was played in; decks never played are tried against
 * every format.
 */
export function labelMyDecks(db: Db, archive: ArchiveStore, cardName: (grpId: number) => string | null, now = Date.now()): number {
  const since = new Date(now - ARCHIVE_WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  const cache = new Map<ArchiveFormat, CandidateList[]>();
  const lists = (f: ArchiveFormat) => cache.get(f) ?? (cache.set(f, archive.candidates(f, since)), cache.get(f)!);

  const decks = db
    .prepare(
      `SELECT d.deck_id,
              (SELECT main_json FROM deck_versions v WHERE v.deck_id = d.deck_id ORDER BY version_no DESC LIMIT 1) AS main_json,
              (SELECT GROUP_CONCAT(DISTINCT m.format) FROM matches m JOIN deck_versions v ON v.id = m.deck_version_id
                 WHERE v.deck_id = d.deck_id AND m.format != 'unknown') AS formats
       FROM decks d`,
    )
    .all() as { deck_id: string; main_json: string | null; formats: string | null }[];

  const upd = db.prepare('UPDATE decks SET archetype_auto = ?, archetype_score = ? WHERE deck_id = ?');
  let labelled = 0;
  for (const d of decks) {
    if (!d.main_json) continue;
    const main = new Map<string, number>();
    for (const c of JSON.parse(d.main_json) as CardQty[]) {
      const name = cardName(c.grpId);
      if (name) main.set(name, (main.get(name) ?? 0) + c.qty);
    }
    const formats = (d.formats?.split(',') ?? ['standard', 'pioneer']) as ArchiveFormat[];
    const res = classifyDeck(main, formats.flatMap(lists));
    upd.run(res.archetype, res.score, d.deck_id);
    if (res.archetype) labelled++;
  }
  return labelled;
}
