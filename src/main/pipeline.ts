import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { findArenaCardDb, frontFaceResolver, loadArenaCards, type ArenaCard } from '../core/cards/arenaCardDb';
import type { Store } from '../core/db/store';
import { LogParser } from '../core/log/parser';
import { defaultLogDir, LogTailer, readLogLines } from '../core/log/tailer';
import { MatchTracker, type TrackerEvent } from '../core/match/tracker';
import type { LiveStatus } from '../shared/ipc';

/**
 * Wires log tailing -> parsing -> match tracking -> persistence for the running app.
 *
 * Startup: Player-prev.log is replayed only if it changed since the last run; Player.log is
 * always replayed from the start (it's small and fast, and gives the tracker full context
 * such as the selected deck and account id) and then tailed. Saves are idempotent, so
 * replaying already-stored matches is harmless.
 */
export class Pipeline {
  readonly cards: Map<number, ArenaCard>;
  private parser = new LogParser();
  private tracker: MatchTracker;
  private tailer: LogTailer | null = null;
  private matchesSeen = 0;
  private listeners = new Set<(e: TrackerEvent) => void>();

  constructor(
    private readonly store: Store | null,
    private readonly logDir = defaultLogDir(),
  ) {
    const dbPath = findArenaCardDb();
    this.cards = dbPath ? loadArenaCards(dbPath) : new Map();
    this.tracker = new MatchTracker({ frontFace: frontFaceResolver(this.cards) });
  }

  get logPath(): string {
    return join(this.logDir, 'Player.log');
  }

  get matchTracker(): MatchTracker {
    return this.tracker;
  }

  onEvent(cb: (e: TrackerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async start(): Promise<void> {
    const prev = join(this.logDir, 'Player-prev.log');
    if (existsSync(prev)) {
      const st = statSync(prev);
      const done = this.store?.getCursor(prev);
      if (!done || done.inode !== st.ino || done.offset !== st.size) {
        for await (const line of readLogLines(prev)) this.feed(line);
        this.store?.setCursor(prev, { inode: st.ino, offset: st.size });
      }
    }
    // Fresh parser for the live file so a half-read entry from the previous file can't leak in.
    this.parser = new LogParser();
    this.tailer = new LogTailer({
      path: this.logPath,
      onLine: (l) => this.feed(l),
      onReset: () => (this.parser = new LogParser()),
      onCursor: (c) => this.store?.setCursor(this.logPath, c),
    });
    this.tailer.start();
  }

  stop(): void {
    this.tailer?.stop();
  }

  private feed(line: string) {
    for (const ev of this.parser.feed(line)) {
      for (const te of this.tracker.handle(ev)) {
        this.persist(te);
        for (const l of this.listeners) l(te);
      }
    }
  }

  private persist(te: TrackerEvent) {
    if (te.kind === 'matchEnded') this.matchesSeen++;
    if (!this.store) return;
    try {
      switch (te.kind) {
        case 'matchEnded':
          // v1 tracks Bo3 only.
          if (te.match.isBo3) this.store.saveMatch(te.match, { cardName: (id) => this.cards.get(id)?.name });
          break;
        case 'rank':
          this.store.addRankSnapshot(te.ts, te.rank);
          break;
        case 'deckUpsert':
          this.store.upsertDeckVersion(te.deck, te.ts);
          break;
      }
    } catch (e) {
      console.error('[pipeline] failed to persist', te.kind, e);
    }
  }

  status(): LiveStatus {
    const m = this.tracker.currentMatch;
    const live = m && m.endedAt === null;
    return {
      logPath: this.logPath,
      logFound: existsSync(this.logPath),
      cardDbFound: this.cards.size > 0,
      cardCount: this.cards.size,
      matchesSeen: this.matchesSeen,
      inMatch: live
        ? { matchId: m.matchId, eventId: m.eventId, opponent: m.opponent?.name ?? null, game: this.tracker.currentGame?.gameNumber ?? null }
        : null,
    };
  }
}
