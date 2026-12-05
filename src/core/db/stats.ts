import type { Db } from './db';

/** Optional filters shared by all stats queries. */
export interface StatsFilter {
  format?: string;
  deckId?: string;
  deckVersionId?: number;
  /** Epoch ms, inclusive. */
  since?: number;
}

export interface WinLoss {
  wins: number;
  losses: number;
  /** wins / (wins + losses), or null with no decided results. */
  winrate: number | null;
}

export interface DeckVersionStats {
  versionId: number;
  versionNo: number;
  arenaVersion: number | null;
  firstSeen: number | null;
  matches: WinLoss;
  games: WinLoss;
}

export interface DeckStats {
  deckId: string;
  name: string;
  archetypeOverride: string | null;
  /** Best archive match, see labelMyDecks. */
  archetypeAuto: string | null;
  /** What to display: the user's override, else the automatic label. */
  archetype: string | null;
  formats: string[];
  lastPlayed: number | null;
  matches: WinLoss;
  games: WinLoss;
  versions: DeckVersionStats[];
}

const wl = (wins: number, losses: number): WinLoss => ({
  wins,
  losses,
  winrate: wins + losses > 0 ? wins / (wins + losses) : null,
});

function where(f: StatsFilter): { sql: string; params: (string | number)[] } {
  const parts: string[] = [];
  const params: (string | number)[] = [];
  if (f.format) (parts.push('m.format = ?'), params.push(f.format));
  if (f.deckId) (parts.push('dv.deck_id = ?'), params.push(f.deckId));
  if (f.deckVersionId !== undefined) (parts.push('m.deck_version_id = ?'), params.push(f.deckVersionId));
  if (f.since !== undefined) (parts.push('m.started_at >= ?'), params.push(f.since));
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

/** Per-deck totals with a per-version breakdown, most recently played first. */
export function deckStats(db: Db, f: StatsFilter = {}): DeckStats[] {
  const w = where(f);
  const rows = db
    .prepare(
      `SELECT d.deck_id, d.name, d.archetype_override, d.archetype_auto, dv.id AS version_id, dv.version_no, dv.arena_version,
              dv.first_seen, GROUP_CONCAT(DISTINCT m.format) AS formats, MAX(m.started_at) AS last_played,
              SUM(m.outcome = 'win') AS mw, SUM(m.outcome = 'loss') AS ml,
              SUM(m.games_won) AS gw, SUM(m.games_lost) AS gl
       FROM matches m
       JOIN deck_versions dv ON dv.id = m.deck_version_id
       JOIN decks d ON d.deck_id = dv.deck_id
       ${w.sql}
       GROUP BY dv.id
       ORDER BY d.deck_id, dv.version_no`,
    )
    .all(...w.params) as any[];
  const byDeck = new Map<string, DeckStats>();
  for (const r of rows) {
    let d = byDeck.get(r.deck_id);
    if (!d) {
      d = {
        deckId: r.deck_id,
        name: r.name,
        archetypeOverride: r.archetype_override,
        archetypeAuto: r.archetype_auto,
        archetype: r.archetype_override ?? r.archetype_auto ?? null,
        formats: [],
        lastPlayed: null,
        matches: wl(0, 0),
        games: wl(0, 0),
        versions: [],
      };
      byDeck.set(r.deck_id, d);
    }
    d.versions.push({
      versionId: r.version_id,
      versionNo: r.version_no,
      arenaVersion: r.arena_version,
      firstSeen: r.first_seen,
      matches: wl(r.mw, r.ml),
      games: wl(r.gw, r.gl),
    });
    d.matches = wl(d.matches.wins + r.mw, d.matches.losses + r.ml);
    d.games = wl(d.games.wins + r.gw, d.games.losses + r.gl);
    d.lastPlayed = Math.max(d.lastPlayed ?? 0, r.last_played ?? 0) || null;
    for (const fmt of String(r.formats ?? '').split(',')) if (fmt && !d.formats.includes(fmt)) d.formats.push(fmt);
  }
  return [...byDeck.values()].sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
}

/** Match record per format. */
export function formatStats(db: Db, f: StatsFilter = {}): Array<{ format: string; matches: WinLoss; games: WinLoss }> {
  const w = where(f);
  const rows = db
    .prepare(
      `SELECT m.format, SUM(m.outcome = 'win') AS mw, SUM(m.outcome = 'loss') AS ml,
              SUM(m.games_won) AS gw, SUM(m.games_lost) AS gl
       FROM matches m LEFT JOIN deck_versions dv ON dv.id = m.deck_version_id
       ${w.sql} GROUP BY m.format ORDER BY m.format`,
    )
    .all(...w.params) as any[];
  return rows.map((r) => ({ format: r.format, matches: wl(r.mw, r.ml), games: wl(r.gw, r.gl) }));
}

/** Game winrate on the play vs on the draw. */
export function playDrawStats(db: Db, f: StatsFilter = {}): { play: WinLoss; draw: WinLoss } {
  const w = where(f);
  const rows = db
    .prepare(
      `SELECT g.on_play, SUM(g.outcome = 'win') AS w, SUM(g.outcome = 'loss') AS l
       FROM games g JOIN matches m ON m.match_id = g.match_id
       LEFT JOIN deck_versions dv ON dv.id = m.deck_version_id
       ${w.sql ? `${w.sql} AND` : 'WHERE'} g.on_play IS NOT NULL
       GROUP BY g.on_play`,
    )
    .all(...w.params) as any[];
  const get = (v: number) => rows.find((r) => r.on_play === v);
  return { play: wl(get(1)?.w ?? 0, get(1)?.l ?? 0), draw: wl(get(0)?.w ?? 0, get(0)?.l ?? 0) };
}

export interface MulliganStats {
  games: number;
  totalMulligans: number;
  /** Games and record keyed by how many times I mulliganed (0, 1, 2, …). */
  byCount: Array<{ mulligans: number; games: number; record: WinLoss }>;
  oppTotalMulligans: number;
}

export function mulliganStats(db: Db, f: StatsFilter = {}): MulliganStats {
  const w = where(f);
  const from = `FROM games g JOIN matches m ON m.match_id = g.match_id LEFT JOIN deck_versions dv ON dv.id = m.deck_version_id ${w.sql}`;
  const rows = db
    .prepare(
      `SELECT g.my_mulligans AS n, COUNT(*) AS games, SUM(g.outcome = 'win') AS w, SUM(g.outcome = 'loss') AS l
       ${from} GROUP BY g.my_mulligans ORDER BY g.my_mulligans`,
    )
    .all(...w.params) as any[];
  const opp = db.prepare(`SELECT COALESCE(SUM(g.opp_mulligans), 0) AS n ${from}`).get(...w.params) as { n: number };
  return {
    games: rows.reduce((a, r) => a + r.games, 0),
    totalMulligans: rows.reduce((a, r) => a + r.n * r.games, 0),
    byCount: rows.map((r) => ({ mulligans: r.n, games: r.games, record: wl(r.w, r.l) })),
    oppTotalMulligans: opp.n,
  };
}

export interface RankPoint {
  ts: number;
  season: number;
  class: string;
  level: number;
  step: number | null;
  won: number;
  lost: number;
  percentile: number | null;
  leaderboard: number | null;
}

/** Constructed rank snapshots in time order, optionally for one season. */
export function rankHistory(db: Db, season?: number): RankPoint[] {
  const sql = `SELECT ts, season, class, level, step, won, lost, percentile, leaderboard FROM rank_snapshots
               ${season !== undefined ? 'WHERE season = ?' : ''} ORDER BY ts`;
  return db.prepare(sql).all(...(season !== undefined ? [season] : [])) as unknown as RankPoint[];
}

export function latestRank(db: Db): RankPoint | null {
  return (db.prepare('SELECT * FROM rank_snapshots ORDER BY ts DESC LIMIT 1').get() as unknown as RankPoint) ?? null;
}

const RANK_CLASSES = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Mythic'];

/**
 * A monotonic number for charting rank: each class spans 4 units (tier 4 → tier 1), steps
 * add fractions. Mythic is 20+, rising with better percentile (or leaderboard place).
 */
export function rankScore(p: Pick<RankPoint, 'class' | 'level' | 'step' | 'percentile' | 'leaderboard'>): number {
  const idx = RANK_CLASSES.indexOf(p.class);
  if (idx < 0) return 0;
  if (p.class === 'Mythic') {
    if (p.leaderboard) return 24 + 1 / Math.log10(p.leaderboard + 9);
    return 20 + (p.percentile !== null ? 4 * (1 - Math.min(100, p.percentile) / 100) : 0);
  }
  return idx * 4 + (4 - Math.min(4, Math.max(1, p.level))) + (p.step ?? 0) / 6;
}

export interface MatchRow {
  matchId: string;
  eventId: string | null;
  format: string;
  startedAt: number | null;
  outcome: string | null;
  gamesWon: number;
  gamesLost: number;
  deckId: string | null;
  deckName: string | null;
  versionNo: number | null;
  oppName: string | null;
  oppArchetype: string | null;
  oppArchetypeProb: number | null;
  games: Array<{ gameNumber: number; outcome: string | null; onPlay: boolean | null; myMulligans: number; turns: number | null }>;
}

/** Most recent matches first, with per-game results. */
export function listMatches(db: Db, f: StatsFilter & { limit?: number } = {}): MatchRow[] {
  const w = where(f);
  const rows = db
    .prepare(
      `SELECT m.*, dv.deck_id, dv.name AS deck_name, dv.version_no
       FROM matches m LEFT JOIN deck_versions dv ON dv.id = m.deck_version_id
       ${w.sql} ORDER BY m.started_at DESC LIMIT ?`,
    )
    .all(...w.params, f.limit ?? 200) as any[];
  const games = db.prepare('SELECT * FROM games WHERE match_id = ? ORDER BY game_number');
  return rows.map((r) => ({
    matchId: r.match_id,
    eventId: r.event_id,
    format: r.format,
    startedAt: r.started_at,
    outcome: r.outcome,
    gamesWon: r.games_won,
    gamesLost: r.games_lost,
    deckId: r.deck_id,
    deckName: r.deck_name,
    versionNo: r.version_no,
    oppName: r.opp_name,
    oppArchetype: r.opp_archetype,
    oppArchetypeProb: r.opp_archetype_prob,
    games: (games.all(r.match_id) as any[]).map((g) => ({
      gameNumber: g.game_number,
      outcome: g.outcome,
      onPlay: g.on_play === null ? null : !!g.on_play,
      myMulligans: g.my_mulligans,
      turns: g.turns,
    })),
  }));
}
