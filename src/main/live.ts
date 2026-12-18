import type { ArchiveStore, CandidateList } from '../core/archive/archiveStore';
import { ARCHIVE_WINDOW_DAYS } from '../core/archive/sync';
import type { ArchiveFormat } from '../core/archive/types';
import { canonicalCardName, type ArenaCard } from '../core/cards/arenaCardDb';
import { formatForEvent } from '../core/formats';
import { arenaAvailabilityPrior } from '../core/matching/arenaPrior';
import { atLeastOne, libraryOdds } from '../core/matching/library';
import { analyzeOpponent, type OpponentAnalysis } from '../core/matching/opponent';
import type { MatchRecord, MatchTracker, TrackerEvent } from '../core/match/tracker';
import type { LibraryView, ListDeck, OpponentDetail, OpponentView } from '../shared/ipc';
import { CardIndex } from './cardIndex';

/** Lists returned to the app's opponent page (the overlay shows only the top few). */
const DETAIL_LISTS = 300;
/** Above this archetype probability the overlay switches from odds to the decklist. */
const LOCK_PROBABILITY = 0.9;
/** Sideboard options: at most this many cards, each run by at least this share of the lists. */
const SIDEBOARD_OPTIONS = 12;
const SIDEBOARD_MIN_SHARE = 0.1;
/** Wait this long after a game ends before showing sideboarding (a Bo1 match ends right after). */
const SIDEBOARD_DELAY_MS = 1500;

/**
 * Turns tracker events into overlay payloads: my library odds and the opponent analysis.
 * Library updates are coalesced (board states arrive in bursts).
 */
export class LiveAnalysis {
  private candidates = new Map<ArchiveFormat, CandidateList[]>();
  private readonly arenaNames: Set<string>;
  /** Cached per list id; rebuilt whenever the archive changes (ids can be reused). */
  private prior: (l: CandidateList) => number;
  private libraryTimer: NodeJS.Timeout | null = null;
  private sideboardTimer: NodeJS.Timeout | null = null;
  /** The match the overlays may show: in progress at startup, or started since. */
  private activeMatchId: string | null = null;
  private deckCache = new Map<number, ListDeck | null>();
  readonly index: CardIndex;

  /** A match is being played right now (started this session and not over). */
  get inMatch(): boolean {
    const m = this.tracker.currentMatch;
    return !!m && m.matchId === this.activeMatchId && m.endedAt === null;
  }

  constructor(
    private readonly tracker: MatchTracker,
    private readonly cards: Map<number, ArenaCard>,
    private readonly archive: ArchiveStore,
    private readonly emit: { library: (v: LibraryView | null) => void; opponent: (v: OpponentView | null) => void },
  ) {
    this.arenaNames = new Set([...cards.values()].filter((c) => !c.isToken).map((c) => canonicalCardName(c.name)));
    this.prior = arenaAvailabilityPrior(this.arenaNames);
    this.index = new CardIndex(cards);
  }

  /** A stored list with its cards typed for grouped display. */
  listDeck(id: number): ListDeck | null {
    const d = this.archive.deck(id);
    return d && { ...d, main: this.index.typed(d.main), side: this.index.typed(d.side) };
  }

  /** Drop cached archive lists (call after a sync). */
  invalidateArchive(): void {
    this.candidates.clear();
    this.deckCache.clear();
    this.prior = arenaAvailabilityPrior(this.arenaNames);
    const m = this.tracker.currentMatch;
    if (m && m.endedAt === null) this.emit.opponent(this.opponentView(m));
  }

  /** Call once the log backfill is done: adopts a match that is still in progress. */
  activate(): void {
    const m = this.tracker.currentMatch;
    this.activeMatchId = m && m.endedAt === null ? m.matchId : null;
    this.emit.library(this.libraryView());
    this.emit.opponent(this.opponentView());
  }

  handle(e: TrackerEvent): void {
    if (e.kind === 'matchStarted') this.activeMatchId = e.match.matchId;
    switch (e.kind) {
      case 'gameStarted':
      case 'oppCardSeen':
        this.emit.opponent(this.opponentView(e.match));
        if (e.kind === 'gameStarted') this.scheduleLibrary();
        break;
      case 'boardChanged':
        this.scheduleLibrary();
        break;
      case 'gameEnded':
        if (this.sideboardTimer) clearTimeout(this.sideboardTimer);
        this.sideboardTimer = setTimeout(() => {
          this.sideboardTimer = null;
          if (this.tracker.betweenGames) this.emit.opponent(this.opponentView());
        }, SIDEBOARD_DELAY_MS);
        break;
      case 'matchEnded':
        // Keep the final state visible (minus sideboarding); the next matchStarted clears it.
        this.emit.opponent(this.opponentView(e.match));
        break;
      case 'matchStarted':
        this.emit.library(null);
        this.emit.opponent(this.opponentView(e.match));
        break;
    }
  }

  private scheduleLibrary() {
    if (this.libraryTimer) return;
    this.libraryTimer = setTimeout(() => {
      this.libraryTimer = null;
      this.emit.library(this.libraryView());
    }, 100);
  }

  libraryView(): LibraryView | null {
    const m = this.tracker.currentMatch;
    const g = this.tracker.currentGame;
    const lib = this.tracker.library();
    if (!m || !g || !lib || m.matchId !== this.activeMatchId) return null;
    return {
      matchId: m.matchId,
      gameNumber: g.gameNumber,
      librarySize: lib.size,
      discrepancy: lib.discrepancy,
      ...this.libraryCards(lib.remaining, g.deck, lib.size, g.gameNumber > 1 ? m.games[0]?.deck : undefined),
      side: this.sideboard(g.side),
    };
  }

  /** Sideboard cards merged by name. */
  private sideboard(side: Map<number, number>): LibraryView['side'] {
    const byName = new Map<string, { grpId: number; qty: number }>();
    for (const [grpId, qty] of side) {
      const name = this.name(grpId);
      const e = byName.get(name) ?? { grpId, qty: 0 };
      e.qty += qty;
      byName.set(name, e);
    }
    return [...byName].map(([name, e]) => ({ ...e, name, ...this.index.info(name) }));
  }

  /**
   * Mana colors each land can make. Basic-land fetches ("*") make whatever basics the deck runs.
   */
  private landColors(deck: Map<number, number>): Map<number, string> {
    const produces = (grpId: number) => this.cards.get(grpId)?.produces ?? '';
    const basics = new Set<string>();
    for (const grpId of deck.keys()) {
      if (/^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/.test(this.name(grpId))) produces(grpId).split('').forEach((c) => basics.add(c));
    }
    const out = new Map<number, string>();
    for (const grpId of deck.keys()) {
      if (!this.cards.get(grpId)?.isLand) continue;
      const p = produces(grpId);
      out.set(grpId, p === '*' ? 'WUBRG'.split('').filter((c) => basics.has(c)).join('') : p);
    }
    return out;
  }

  /** Odds per card name (several printings/grpIds of one card are merged). */
  private libraryCards(
    remaining: Map<number, number>,
    deck: Map<number, number>,
    size: number,
    game1Deck?: Map<number, number>,
  ): Pick<LibraryView, 'cards' | 'land' | 'sideboarding'> {
    const byName = new Map<string, { grpId: number; remaining: number; inDeck: number }>();
    for (const [grpId, inDeck] of deck) {
      const name = this.name(grpId);
      const e = byName.get(name) ?? { grpId, remaining: 0, inDeck: 0 };
      e.inDeck += inDeck;
      e.remaining += remaining.get(grpId) ?? 0;
      byName.set(name, e);
    }
    const merged = new Map<number, number>();
    const meta = new Map<number, { name: string; inDeck: number }>();
    for (const [name, e] of byName) {
      merged.set(e.grpId, e.remaining);
      meta.set(e.grpId, { name, inDeck: e.inDeck });
    }
    // Sideboarding (games 2+): per-name copy changes relative to the game 1 main deck.
    const g1ByName = new Map<string, number>();
    for (const [grpId, n] of game1Deck ?? []) g1ByName.set(this.name(grpId), (g1ByName.get(this.name(grpId)) ?? 0) + n);
    const sidedIn = (name: string, inDeck: number) => (game1Deck ? Math.max(0, inDeck - (g1ByName.get(name) ?? 0)) : 0);
    const cards = libraryOdds(merged, size).map((o) => {
      const m = meta.get(o.grpId)!;
      return { ...o, ...m, ...this.index.info(m.name), isLand: !!this.cards.get(o.grpId)?.isLand, sidedIn: sidedIn(m.name, m.inDeck) };
    });
    let sideboarding: LibraryView['sideboarding'] = null;
    if (game1Deck) {
      const ins: Array<{ name: string; qty: number }> = [];
      const outs: Array<{ name: string; qty: number }> = [];
      for (const [name, e] of byName) {
        const d = e.inDeck - (g1ByName.get(name) ?? 0);
        if (d > 0) ins.push({ name, qty: d });
      }
      for (const [name, n] of g1ByName) {
        const d = n - (byName.get(name)?.inDeck ?? 0);
        if (d > 0) outs.push({ name, qty: d });
      }
      sideboarding = { in: ins, out: outs };
    }
    const lands = cards.filter((c) => c.isLand).reduce((a, c) => a + c.remaining, 0);
    // Per color the deck's spells use: remaining lands that can make it (summed over printings,
    // so a dual counts for both). Off-color mana (a tri-land's third color, "any color") is skipped.
    const landColors = this.landColors(deck);
    const deckColors = new Set(cards.filter((c) => !c.isLand && c.inDeck > 0).flatMap((c) => (c.mana ?? []).flatMap((s) => s.split('/'))));
    // No colored costs known (card DB without costs): keep every color the lands make.
    const onColor = (color: string) => !'WUBRG'.split('').some((x) => deckColors.has(x)) || deckColors.has(color);
    const colors: LibraryView['land']['colors'] = [];
    for (const color of 'WUBRG') {
      if (!onColor(color)) continue;
      const ids = [...landColors].filter(([, p]) => p.includes(color)).map(([id]) => id);
      if (!ids.length) continue;
      const k = ids.reduce((a, id) => a + (remaining.get(id) ?? 0), 0);
      colors.push({ color, remaining: k, next: size ? k / size : 0, within: [1, 2, 3].map((n) => atLeastOne(size, k, n)) });
    }
    return {
      cards,
      sideboarding,
      land: { remaining: lands, next: size ? lands / size : 0, within: [1, 2, 3].map((n) => atLeastOne(size, lands, n)), colors },
    };
  }

  opponentView(m: MatchRecord | null = this.tracker.currentMatch): OpponentView | null {
    if (!m || m.matchId !== this.activeMatchId) return null;
    return this.liveView(m, 10);
  }

  private liveView(m: MatchRecord, topLists: number): OpponentView {
    const seenByGame = m.games.map((g) => ({
      gameNumber: g.gameNumber,
      cards: [...g.oppSeen]
        .map(([id, turn]) => ({ name: this.name(id), turn }))
        .filter((c, i, xs) => xs.findIndex((x) => x.name === c.name) === i),
    }));
    const sideboarding = m === this.tracker.currentMatch && this.tracker.betweenGames;
    return this.analyze(m.matchId, formatForEvent(m.eventId), m.opponent?.name ?? null, seenByGame, m.games.at(-1)?.gameNumber ?? 1, topLists, sideboarding);
  }

  /**
   * Opponent analysis for the app: the live match when given no id (or its id), otherwise a
   * stored match; with no id and no live match, the most recent stored match. Includes more
   * lists than the overlay so the app can show every list of the leading archetypes.
   */
  opponentDetail(matchId: string | null): OpponentDetail | null {
    const m = this.tracker.currentMatch;
    if (m && m.matchId === this.activeMatchId && m.endedAt === null && (!matchId || matchId === m.matchId)) {
      return { ...this.liveView(m, DETAIL_LISTS), live: true, outcome: null, gamesWon: 0, gamesLost: 0, startedAt: m.startedAt ?? null };
    }
    // With no pinned match, only show the match played in this session (just finished), never
    // an older one from the log.
    const id = matchId ?? (m && m.matchId === this.activeMatchId ? m.matchId : null);
    if (!id) return null;
    const db = this.archive.db;
    const row = db.prepare('SELECT * FROM matches WHERE match_id = ?').get(id) as { match_id: string; format: string; opp_name: string | null; outcome: string | null; games_won: number; games_lost: number; started_at: number | null } | undefined;
    if (!row) return null;
    const seen = db
      .prepare('SELECT game_number, grp_id, card_name, first_turn FROM opp_cards_seen WHERE match_id = ? ORDER BY game_number, first_turn, grp_id')
      .all(row.match_id) as { game_number: number; grp_id: number; card_name: string | null; first_turn: number | null }[];
    const games = (db.prepare('SELECT game_number FROM games WHERE match_id = ? ORDER BY game_number').all(row.match_id) as { game_number: number }[]).map((g) => g.game_number);
    const seenByGame = games.map((gameNumber) => ({
      gameNumber,
      cards: seen
        .filter((s) => s.game_number === gameNumber)
        .map((s) => ({ name: this.cards.has(s.grp_id) ? this.name(s.grp_id) : canonicalCardName(s.card_name ?? `#${s.grp_id}`), turn: s.first_turn ?? 0 }))
        .filter((c, i, xs) => xs.findIndex((x) => x.name === c.name) === i),
    }));
    const fmt = row.format === 'standard' || row.format === 'pioneer' ? row.format : 'unknown';
    return {
      ...this.analyze(row.match_id, fmt, row.opp_name, seenByGame, games.at(-1) ?? 1, DETAIL_LISTS),
      live: false,
      outcome: row.outcome,
      gamesWon: row.games_won,
      gamesLost: row.games_lost,
      startedAt: row.started_at,
    };
  }

  private analyze(
    matchId: string,
    fmt: ArchiveFormat | 'unknown',
    opponentName: string | null,
    seenByGame: OpponentView['seenByGame'],
    gameNumber: number,
    topLists: number,
    sideboarding = false,
  ): OpponentView {
    const game1 = seenByGame.find((g) => g.gameNumber === 1)?.cards.map((c) => c.name) ?? [];
    const later = seenByGame.filter((g) => g.gameNumber > 1).flatMap((g) => g.cards.map((c) => c.name));
    const candidates = fmt === 'unknown' ? [...this.load('standard'), ...this.load('pioneer')] : this.load(fmt);
    const analysis = analyzeOpponent(candidates, { game1, later }, { gameNumber, priorFactor: this.prior, topLists });
    return {
      matchId,
      gameNumber,
      format: fmt,
      opponentName,
      seenByGame,
      analysis,
      watchFor: analysis.priorOnly ? [] : analysis.likelyUnseen.filter((c) => this.index.info(c.name).group !== 'Lands').slice(0, 4),
      locked: this.lockedDeck(analysis),
      sideboarding,
      sideboardOptions: sideboarding ? this.sideboardOptions(analysis, candidates) : null,
    };
  }

  /** The leading archetype's most common sideboard cards across all of its archived lists. */
  private sideboardOptions(a: OpponentAnalysis, candidates: CandidateList[]): OpponentView['sideboardOptions'] {
    const top = a.archetypes[0];
    if (a.priorOnly || !top || a.unknownProbability > top.probability) return null;
    const lists = candidates.filter((l) => l.archetype === top.archetype && l.side.size > 0);
    if (!lists.length) return null;
    const tally = new Map<string, { n: number; copies: number }>();
    for (const l of lists) {
      for (const [name, qty] of l.side) {
        const t = tally.get(name) ?? { n: 0, copies: 0 };
        t.n++;
        t.copies += qty;
        tally.set(name, t);
      }
    }
    const cards = [...tally]
      .map(([name, t]) => ({ name, share: t.n / lists.length, avgCopies: t.copies / t.n }))
      .filter((c) => c.share >= SIDEBOARD_MIN_SHARE)
      .sort((x, y) => y.share - x.share || y.avgCopies - x.avgCopies || x.name.localeCompare(y.name))
      .slice(0, SIDEBOARD_OPTIONS);
    return { archetype: top.archetype, lists: lists.length, cards };
  }

  /** Once one archetype is ≥ LOCK_PROBABILITY likely, its best-fitting list (for a decklist view). */
  private lockedDeck(a: OpponentAnalysis): OpponentView['locked'] {
    const top = a.archetypes[0];
    if (a.priorOnly || !top || top.probability < LOCK_PROBABILITY) return null;
    const best = a.lists.find((l) => l.archetype === top.archetype);
    if (!best) return null;
    let deck = this.deckCache.get(best.id);
    if (deck === undefined) {
      deck = this.listDeck(best.id);
      this.deckCache.set(best.id, deck);
    }
    return deck ? { archetype: top.archetype, probability: top.probability, deck } : null;
  }

  private load(fmt: ArchiveFormat): CandidateList[] {
    let c = this.candidates.get(fmt);
    if (!c) {
      const since = new Date(Date.now() - ARCHIVE_WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
      c = this.archive.playable(fmt, since); // pre-ban lists can't be what an opponent plays now
      this.candidates.set(fmt, c);
    }
    return c;
  }

  private name(grpId: number): string {
    const c = this.cards.get(grpId);
    return c ? canonicalCardName(c.name) : `#${grpId}`;
  }
}
