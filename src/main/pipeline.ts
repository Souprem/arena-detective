import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findArenaCardDb, frontFaceResolver, loadArenaCards, type ArenaCard } from '../core/cards/arenaCardDb';
import { LogParser } from '../core/log/parser';
import { defaultLogDir, LogTailer, readLogLines } from '../core/log/tailer';
import { MatchTracker, type TrackerEvent } from '../core/match/tracker';
import type { LiveStatus } from '../shared/ipc';

/**
 * Wires log tailing -> parsing -> match tracking for the running app.
 * On start it backfills Player-prev.log and Player.log, then tails Player.log.
 * (Persistence and cursor resume arrive with the DB layer in M3.)
 */
export class Pipeline {
  readonly cards: Map<number, ArenaCard>;
  private parser = new LogParser();
  private tracker: MatchTracker;
  private tailer: LogTailer | null = null;
  private matchesSeen = 0;
  private listeners = new Set<(e: TrackerEvent) => void>();

  constructor(private readonly logDir = defaultLogDir()) {
    const dbPath = findArenaCardDb();
    this.cards = dbPath ? loadArenaCards(dbPath) : new Map();
    this.tracker = new MatchTracker({ frontFace: frontFaceResolver(this.cards) });
  }

  get logPath(): string {
    return join(this.logDir, 'Player.log');
  }

  onEvent(cb: (e: TrackerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async start(): Promise<void> {
    const prev = join(this.logDir, 'Player-prev.log');
    if (existsSync(prev)) await this.backfill(prev);
    // Fresh parser for the live file so state from the previous file can't leak into it.
    this.parser = new LogParser();
    this.tailer = new LogTailer({
      path: this.logPath,
      onLine: (l) => this.feed(l),
      onReset: () => (this.parser = new LogParser()),
    });
    this.tailer.start();
  }

  stop(): void {
    this.tailer?.stop();
  }

  private async backfill(path: string) {
    for await (const line of readLogLines(path)) this.feed(line);
  }

  private feed(line: string) {
    for (const ev of this.parser.feed(line)) {
      for (const te of this.tracker.handle(ev)) {
        if (te.kind === 'matchEnded') this.matchesSeen++;
        for (const l of this.listeners) l(te);
      }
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
