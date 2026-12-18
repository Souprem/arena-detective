import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { ReplayFrame } from '../match/replay';
import type { CardQty, DeckList, RankInfo } from '../log/types';
import type { GameRecord, MatchRecord } from '../match/tracker';
import { formatForEvent, type TrackedFormat } from '../formats';
import type { TailCursor } from '../log/tailer';
import { tx, type Db } from './db';

/** Order-independent identity of a deck's contents. */
export function deckHash(main: CardQty[], side: CardQty[]): string {
  const norm = (xs: CardQty[]) => {
    const m = new Map<number, number>();
    for (const c of xs) m.set(c.grpId, (m.get(c.grpId) ?? 0) + c.qty);
    return [...m].sort((a, b) => a[0] - b[0]).map(([g, q]) => `${g}x${q}`).join(',');
  };
  return createHash('sha1').update(`${norm(main)}|${norm(side)}`).digest('hex');
}

export interface SaveMatchOptions {
  /** grpId -> display name, stored alongside opponent cards for history. */
  cardName?: (grpId: number) => string | undefined;
  /** Overrides the event-derived format (e.g. inferred from deck legality). */
  format?: TrackedFormat;
}

/** Persistence for my matches, decks and rank. All writes are idempotent. */
export class Store {
  constructor(readonly db: Db) {}

  /** Returns the deck_versions.id for this list, creating deck/version rows as needed. */
  upsertDeckVersion(deck: DeckList, ts: number | null): number {
    return tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO decks (deck_id, name, first_seen, last_seen) VALUES (?, ?, ?, ?)
           ON CONFLICT (deck_id) DO UPDATE SET name = excluded.name,
             first_seen = MIN(COALESCE(first_seen, excluded.first_seen), COALESCE(excluded.first_seen, first_seen)),
             last_seen = MAX(COALESCE(last_seen, 0), COALESCE(excluded.last_seen, 0))`,
        )
        .run(deck.deckId, deck.name, ts, ts);
      const hash = deckHash(deck.main, deck.side);
      const existing = this.db
        .prepare('SELECT id FROM deck_versions WHERE deck_id = ? AND hash = ?')
        .get(deck.deckId, hash) as { id: number } | undefined;
      if (existing) return existing.id;
      const { n } = this.db
        .prepare('SELECT COALESCE(MAX(version_no), 0) + 1 AS n FROM deck_versions WHERE deck_id = ?')
        .get(deck.deckId) as { n: number };
      const r = this.db
        .prepare(
          `INSERT INTO deck_versions (deck_id, version_no, hash, arena_version, name, main_json, side_json, first_seen)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(deck.deckId, n, hash, deck.arenaVersion, deck.name, JSON.stringify(deck.main), JSON.stringify(deck.side), ts);
      return Number(r.lastInsertRowid);
    });
  }

  /** Inserts or replaces a finished match with its games and opponent cards. */
  saveMatch(m: MatchRecord, opts: SaveMatchOptions = {}): void {
    tx(this.db, () => {
      const versionId = m.deck ? this.upsertDeckVersion(m.deck, m.startedAt) : null;
      const won = m.games.filter((g) => g.outcome === 'win').length;
      const lost = m.games.filter((g) => g.outcome === 'loss').length;
      // Re-saves (log replays) must not drop the archetype computed when the match ended.
      const prev = this.db.prepare('SELECT opp_archetype, opp_archetype_prob FROM matches WHERE match_id = ?').get(m.matchId) as
        | { opp_archetype: string | null; opp_archetype_prob: number | null }
        | undefined;
      this.db.prepare('DELETE FROM matches WHERE match_id = ?').run(m.matchId);
      this.db
        .prepare(
          `INSERT INTO matches (match_id, event_id, format, deck_version_id, opp_user_id, opp_name, opp_platform,
                                outcome, games_won, games_lost, started_at, ended_at, opp_archetype, opp_archetype_prob)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          m.matchId,
          m.eventId,
          opts.format ?? formatForEvent(m.eventId),
          versionId,
          m.opponent?.userId ?? null,
          m.opponent?.name ?? null,
          m.opponent?.platform ?? null,
          m.outcome,
          won,
          lost,
          m.startedAt,
          m.endedAt,
          prev?.opp_archetype ?? null,
          prev?.opp_archetype_prob ?? null,
        );
      const insGame = this.db.prepare(
        `INSERT INTO games (match_id, game_number, on_play, my_mulligans, opp_mulligans, outcome, reason, turns,
                            deck_json, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insSeen = this.db.prepare(
        'INSERT OR IGNORE INTO opp_cards_seen (match_id, game_number, grp_id, card_name, first_turn) VALUES (?, ?, ?, ?, ?)',
      );
      for (const g of m.games) {
        insGame.run(
          m.matchId,
          g.gameNumber,
          g.onPlay === null ? null : g.onPlay ? 1 : 0,
          g.myMulligans,
          g.oppMulligans,
          g.outcome,
          g.reason,
          g.turns,
          JSON.stringify(gameDeck(g)),
          g.startedAt,
          g.endedAt,
        );
        for (const [grpId, turn] of g.oppSeen) {
          insSeen.run(m.matchId, g.gameNumber, grpId, opts.cardName?.(grpId) ?? null, turn);
        }
        // A replay only partly in the log (e.g. it began in a rotated-out file) never replaces a fuller one.
        if (g.replay.length) {
          const prevLen = this.replayLength(m.matchId, g.gameNumber);
          if (prevLen === null || g.replay.length >= prevLen) {
            this.db
              .prepare('INSERT OR REPLACE INTO game_replays (match_id, game_number, frames) VALUES (?, ?, ?)')
              .run(m.matchId, g.gameNumber, gzipSync(JSON.stringify(g.replay)));
          }
        }
      }
    });
  }

  /** Stored replays for a match, by game number. */
  getReplays(matchId: string): Array<{ gameNumber: number; frames: ReplayFrame[] }> {
    const rows = this.db
      .prepare('SELECT game_number, frames FROM game_replays WHERE match_id = ? ORDER BY game_number')
      .all(matchId) as { game_number: number; frames: Uint8Array }[];
    return rows.map((r) => ({ gameNumber: r.game_number, frames: JSON.parse(gunzipSync(r.frames).toString('utf8')) as ReplayFrame[] }));
  }

  private replayLength(matchId: string, gameNumber: number): number | null {
    const r = this.db.prepare('SELECT frames FROM game_replays WHERE match_id = ? AND game_number = ?').get(matchId, gameNumber) as
      | { frames: Uint8Array }
      | undefined;
    return r ? (JSON.parse(gunzipSync(r.frames).toString('utf8')) as unknown[]).length : null;
  }

  /** Records a rank snapshot; repeated identical states (e.g. re-login) are ignored. */
  addRankSnapshot(ts: number | null, r: RankInfo): void {
    if (ts === null) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO rank_snapshots (ts, season, class, level, step, won, lost, percentile, leaderboard)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ts,
        r.season,
        r.constructedClass,
        r.constructedLevel,
        r.constructedStep,
        r.constructedMatchesWon,
        r.constructedMatchesLost,
        r.constructedPercentile,
        r.constructedLeaderboardPlace,
      );
  }

  getCursor(path: string): TailCursor | null {
    const r = this.db.prepare('SELECT inode, offset FROM log_cursor WHERE path = ?').get(path) as
      | { inode: number; offset: number }
      | undefined;
    return r ? { inode: r.inode, offset: r.offset } : null;
  }

  setCursor(path: string, c: TailCursor): void {
    this.db
      .prepare(
        `INSERT INTO log_cursor (path, inode, offset) VALUES (?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET inode = excluded.inode, offset = excluded.offset`,
      )
      .run(path, c.inode, c.offset);
  }

  getSetting(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  setMatchOpponentArchetype(matchId: string, archetype: string | null, probability: number | null): void {
    this.db.prepare('UPDATE matches SET opp_archetype = ?, opp_archetype_prob = ? WHERE match_id = ?').run(archetype, probability, matchId);
  }

  setArchetypeOverride(deckId: string, archetype: string | null): void {
    this.db.prepare('UPDATE decks SET archetype_override = ? WHERE deck_id = ?').run(archetype, deckId);
  }
}

function gameDeck(g: GameRecord): CardQty[] {
  return [...g.deck].map(([grpId, qty]) => ({ grpId, qty }));
}
