/** Typed contract between the main process and renderer windows. */
import type { OpponentAnalysis } from '../core/matching/opponent';

export interface LiveStatus {
  logPath: string;
  logFound: boolean;
  cardDbFound: boolean;
  cardCount: number;
  matchesSeen: number;
  inMatch: { matchId: string; eventId: string | null; opponent: string | null; game: number | null } | null;
}

/** Payload for the "my library" overlay. */
export interface LibraryView {
  matchId: string;
  gameNumber: number;
  librarySize: number;
  cards: Array<{ grpId: number; name: string; remaining: number; next: number; within: number[] }>;
  /** Non-zero when our count disagrees with the game's; the UI may show a warning. */
  discrepancy: number;
}

/** Payload for the opponent overlay. */
export interface OpponentView {
  matchId: string;
  gameNumber: number;
  format: string;
  opponentName: string | null;
  seenByGame: Array<{ gameNumber: number; cards: Array<{ name: string; turn: number }> }>;
  analysis: OpponentAnalysis;
}

export interface SyncStatusView {
  running: boolean;
  lastSuccess: number | null;
  sites: Array<{ site: string; format: string; finishedAt: number | null; decksAdded: number; total: number; error: string | null }>;
  progress: { site: string; format: string; phase: string; done: number; total: number } | null;
}

export interface RendererApi {
  getStatus(): Promise<LiveStatus>;
  onStatus(cb: (s: LiveStatus) => void): () => void;
  onLibrary(cb: (v: LibraryView | null) => void): () => void;
  onOpponent(cb: (v: OpponentView | null) => void): () => void;
  getSyncStatus(): Promise<SyncStatusView>;
  syncNow(): Promise<void>;
  onSyncStatus(cb: (s: SyncStatusView) => void): () => void;
}

export const IPC = {
  getStatus: 'status:get',
  status: 'status:push',
  library: 'library:push',
  opponent: 'opponent:push',
  getSyncStatus: 'sync:get',
  syncNow: 'sync:now',
  syncStatus: 'sync:push',
} as const;
