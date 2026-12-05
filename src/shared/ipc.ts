/** Typed contract between the main process and renderer windows. */

export interface LiveStatus {
  logPath: string;
  logFound: boolean;
  cardDbFound: boolean;
  cardCount: number;
  matchesSeen: number;
  inMatch: { matchId: string; eventId: string | null; opponent: string | null; game: number | null } | null;
}

export interface RendererApi {
  getStatus(): Promise<LiveStatus>;
  onStatus(cb: (s: LiveStatus) => void): () => void;
}

export const IPC = {
  getStatus: 'status:get',
  status: 'status:push',
} as const;
