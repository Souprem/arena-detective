import type { ArchiveStore, CandidateList } from '../core/archive/archiveStore';
import { ARCHIVE_WINDOW_DAYS } from '../core/archive/sync';
import type { ArchiveFormat } from '../core/archive/types';
import { canonicalCardName, type ArenaCard } from '../core/cards/arenaCardDb';
import { formatForEvent } from '../core/formats';
import { arenaAvailabilityPrior } from '../core/matching/arenaPrior';
import { atLeastOne, libraryOdds } from '../core/matching/library';
import { analyzeOpponent } from '../core/matching/opponent';
import type { MatchRecord, MatchTracker, TrackerEvent } from '../core/match/tracker';
import type { LibraryView, OpponentView } from '../shared/ipc';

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

  constructor(
    private readonly tracker: MatchTracker,
    private readonly cards: Map<number, ArenaCard>,
    private readonly archive: ArchiveStore,
    private readonly emit: { library: (v: LibraryView | null) => void; opponent: (v: OpponentView | null) => void },
  ) {
    this.arenaNames = new Set([...cards.values()].filter((c) => !c.isToken).map((c) => canonicalCardName(c.name)));
    this.prior = arenaAvailabilityPrior(this.arenaNames);
  }

  /** Drop cached archive lists (call after a sync). */
  invalidateArchive(): void {
    this.candidates.clear();
    this.prior = arenaAvailabilityPrior(this.arenaNames);
    const m = this.tracker.currentMatch;
    if (m && m.endedAt === null) this.emit.opponent(this.opponentView(m));
  }

  handle(e: TrackerEvent): void {
    switch (e.kind) {
      case 'gameStarted':
      case 'oppCardSeen':
        this.emit.opponent(this.opponentView(e.match));
        if (e.kind === 'gameStarted') this.scheduleLibrary();
        break;
      case 'boardChanged':
        this.scheduleLibrary();
        break;
      case 'matchEnded':
        // Keep the final state visible; the next matchStarted clears it.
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
    if (!m || !g || !lib) return null;
    return {
      matchId: m.matchId,
      gameNumber: g.gameNumber,
      librarySize: lib.size,
      discrepancy: lib.discrepancy,
      ...this.libraryCards(lib.remaining, g.deck, lib.size),
    };
  }

  /** Odds per card name (several printings/grpIds of one card are merged). */
  private libraryCards(remaining: Map<number, number>, deck: Map<number, number>, size: number): Pick<LibraryView, 'cards' | 'land'> {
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
    const cards = libraryOdds(merged, size).map((o) => ({ ...o, ...meta.get(o.grpId)!, isLand: !!this.cards.get(o.grpId)?.isLand }));
    const lands = cards.filter((c) => c.isLand).reduce((a, c) => a + c.remaining, 0);
    return {
      cards,
      land: { remaining: lands, next: size ? lands / size : 0, within: [1, 2, 3].map((n) => atLeastOne(size, lands, n)) },
    };
  }

  opponentView(m: MatchRecord | null = this.tracker.currentMatch): OpponentView | null {
    if (!m) return null;
    const fmt = formatForEvent(m.eventId);
    const seenByGame = m.games.map((g) => ({
      gameNumber: g.gameNumber,
      cards: [...g.oppSeen]
        .map(([id, turn]) => ({ name: this.name(id), turn }))
        .filter((c, i, xs) => xs.findIndex((x) => x.name === c.name) === i),
    }));
    const game1 = seenByGame.find((g) => g.gameNumber === 1)?.cards.map((c) => c.name) ?? [];
    const later = seenByGame.filter((g) => g.gameNumber > 1).flatMap((g) => g.cards.map((c) => c.name));
    const gameNumber = m.games.at(-1)?.gameNumber ?? 1;
    const candidates = fmt === 'unknown' ? [...this.load('standard'), ...this.load('pioneer')] : this.load(fmt);
    return {
      matchId: m.matchId,
      gameNumber,
      format: fmt,
      opponentName: m.opponent?.name ?? null,
      seenByGame,
      analysis: analyzeOpponent(candidates, { game1, later }, {
        gameNumber,
        priorFactor: this.prior,
      }),
    };
  }

  private load(fmt: ArchiveFormat): CandidateList[] {
    let c = this.candidates.get(fmt);
    if (!c) {
      const since = new Date(Date.now() - ARCHIVE_WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
      c = this.archive.candidates(fmt, since);
      this.candidates.set(fmt, c);
    }
    return c;
  }

  private name(grpId: number): string {
    const c = this.cards.get(grpId);
    return c ? canonicalCardName(c.name) : `#${grpId}`;
  }
}
