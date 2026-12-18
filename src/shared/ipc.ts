/** Typed contract between the main process and renderer windows. */
import type { DeckStats, MatchRow, MulliganStats, RankPoint, WinLoss } from '../core/db/stats';
import type { ArchiveDeck } from '../core/archive/archiveStore';
import type { OpponentAnalysis } from '../core/matching/opponent';
import type { TypedCard } from './cardTypes';
import type { ReplayFrame } from '../core/match/replay';
import type { MetaArchetype, MetaArchetypeDetail, MetaEvents, MetaSource, MetaWindow } from '../core/archive/meta';

export type { DeckStats, MatchRow, MulliganStats, RankPoint, WinLoss };

export interface LiveStatus {
  logPath: string;
  logFound: boolean;
  cardDbFound: boolean;
  cardCount: number;
  matchesSeen: number;
  inMatch: { matchId: string; eventId: string | null; opponent: string | null; game: number | null } | null;
}

/** A decklist entry with its type section and mana value (for grouped display). */
export type DeckCard = TypedCard & { qty: number };

/** A scraped list with typed cards. */
export interface ListDeck extends Omit<ArchiveDeck, 'main' | 'side'> {
  main: DeckCard[];
  side: DeckCard[];
}

/** Payload for the "my library" overlay. */
/** Lists the library panel can pop out beside itself. */
export type FlyoutKind = 'lands' | 'side';

export interface LibraryView {
  matchId: string;
  gameNumber: number;
  librarySize: number;
  /** inDeck = copies in this game's main deck; sidedIn = copies added from the sideboard vs game 1. */
  cards: Array<{ grpId: number; name: string; remaining: number; next: number; within: number[]; inDeck: number; isLand: boolean; sidedIn: number } & TypedCard>;
  /** Games 2+: what changed from the game 1 main deck. */
  sideboarding: { in: Array<{ name: string; qty: number }>; out: Array<{ name: string; qty: number }> } | null;
  /** Odds of drawing any land: next draw, and within 1..3 draws. */
  land: {
    remaining: number;
    next: number;
    within: number[];
    /** Per mana color the deck's lands make (WUBRG order); a dual land counts toward each. */
    colors: Array<{ color: string; remaining: number; next: number; within: number[] }>;
  };
  /** My sideboard this game. */
  side: Array<{ grpId: number; name: string; qty: number } & TypedCard>;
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
  /** Up to 4 likely non-land cards not seen yet (empty before any card is seen). */
  watchFor: Array<{ name: string; probability: number; avgCopies: number }>;
  /** Set once one archetype is ≥90% likely: its best-fitting archived list. */
  locked: { archetype: string; probability: number; deck: ListDeck } | null;
  /** Between games (the sideboarding screen). */
  sideboarding: boolean;
  /**
   * While sideboarding: the leading archetype's sideboard cards across all its archived lists,
   * most common first (share = fraction of lists running it, avgCopies among those).
   */
  sideboardOptions: { archetype: string; lists: number; cards: Array<{ name: string; share: number; avgCopies: number }> } | null;
}

/** Opponent page in the app: a live or stored match, with every list of the likely archetypes. */
export interface OpponentDetail extends OpponentView {
  live: boolean;
  outcome: string | null;
  gamesWon: number;
  gamesLost: number;
  startedAt: number | null;
}

/** A match's step-by-step replay; frames reference cards by grpId, named in `names`. */
export interface ReplayView {
  matchId: string;
  live: boolean;
  opponentName: string | null;
  games: Array<{
    gameNumber: number;
    outcome: string | null;
    onPlay: boolean | null;
    frames: ReplayFrame[];
    /** Per side: land grpId -> WUBRG colors it can make ('' = colorless). */
    landColors: Record<'me' | 'opp', Record<number, string>>;
  }>;
  names: Record<number, string>;
  /** grpId -> Arena card types (2 Creature, 1 Artifact, 3 Enchantment, 8 Planeswalker, 14 Battle, 5 Land). */
  types: Record<number, number[]>;
}

export interface SyncStatusView {
  running: boolean;
  /** What is running: scraping the sites ('sync') or fetching the server's snapshot ('pull'). */
  job: 'sync' | 'pull' | null;
  lastSuccess: number | null;
  sites: Array<{ site: string; format: string; finishedAt: number | null; decksAdded: number; total: number; error: string | null }>;
  progress: { site: string; format: string; phase: string; done: number; total: number } | null;
  /** Set when the archive comes from an archive server instead of local scraping. */
  server: ServerSyncView | null;
}

export interface ServerSyncView {
  url: string;
  /** Snapshot version imported, null before the first successful download. */
  version: string | null;
  /** When the server built the snapshot (epoch ms). */
  builtAt: number | null;
  lists: number | null;
  sources: Array<{ site: string; format: string; lists: number; labels?: number; lastRunAt: number | null; error: string | null }>;
  warnings: string[];
  /** Lists the server dropped for containing cards not legal in their format. */
  excludedIllegal: number;
  lastCheck: number | null;
  lastError: string | null;
  /** No snapshot yet, or the newest one is over 2 days old. */
  stale: boolean;
}

export type FormatFilter = 'all' | 'standard' | 'pioneer';

export interface OverviewData {
  matches: WinLoss;
  games: WinLoss;
  play: WinLoss;
  draw: WinLoss;
  mulligans: MulliganStats;
  rank: (RankPoint & { score: number }) | null;
  /** Rank score change since the first snapshot of the local day. */
  rankDeltaToday: number;
  decks: DeckStats[];
  rankHistory: Array<RankPoint & { score: number }>;
}

export interface DeckListView {
  versionId: number;
  main: DeckCard[];
  side: DeckCard[];
}

export type { MetaWindow, MetaSource, MetaArchetype, MetaCard, MetaListRef, MetaEvent, MetaEventEntry } from '../core/archive/meta';

export interface MetaQuery {
  format: 'standard' | 'pioneer';
  window: MetaWindow;
  source: MetaSource;
}

export interface MetaView extends MetaQuery {
  lists: number;
  events: number;
  archetypes: MetaArchetype[];
}

export type MetaArchetypeView = MetaArchetypeDetail;

export type MetaEventsView = MetaEvents;

export type OverlayMode = 'auto' | 'shown' | 'hidden';
export type OverlayKind = 'library' | 'opponent';

/** How overlay card lists are ordered: type sections then mana value, or one list by mana value. */
export type OverlaySort = 'type' | 'cmc';

/** Overlay display preferences, set on the app's Settings page. */
export interface OverlayPrefs {
  sort: OverlaySort;
  /** Card rows: mana cost above the name (true) or the name above the cost (false). */
  costOnTop: boolean;
}

export const DEFAULT_OVERLAY_PREFS: OverlayPrefs = { sort: 'type', costOnTop: true };

/** For the edge badge: is a match on, and are the panels showing. */
export interface OverlayState {
  inMatch: boolean;
  panelsVisible: boolean;
  /** The badge sits flush with the screen's left edge (otherwise it floats where it was dragged). */
  badgeDocked: boolean;
}

export interface RendererApi {
  // status
  getStatus(): Promise<LiveStatus>;
  onStatus(cb: (s: LiveStatus) => void): () => void;
  /** Fires when stored stats changed (match saved, rank, sync finished). */
  onDataChanged(cb: () => void): () => void;
  // dashboard
  getOverview(format: FormatFilter): Promise<OverviewData>;
  getMatches(format: FormatFilter): Promise<MatchRow[]>;
  getDeckList(versionId: number): Promise<DeckListView>;
  setArchetypeOverride(deckId: string, archetype: string | null): Promise<void>;
  getMeta(q: MetaQuery): Promise<MetaView>;
  getMetaArchetype(q: MetaQuery, archetype: string): Promise<MetaArchetypeView>;
  getMetaEvents(q: MetaQuery): Promise<MetaEventsView>;
  /** null = the live match, else the most recent match. */
  getOpponentDetail(matchId: string | null): Promise<OpponentDetail | null>;
  getArchiveDeck(id: number): Promise<ListDeck | null>;
  /** null when the match has no recorded replay. */
  getReplay(matchId: string): Promise<ReplayView | null>;
  openExternal(url: string): Promise<void>;
  // sync
  getSyncStatus(): Promise<SyncStatusView>;
  /** Pulls from the archive server when one is set; `local` scrapes the sites instead. */
  syncNow(opts?: { local?: boolean }): Promise<void>;
  /** Sets the archive server address ('' = none, scrape locally). */
  setArchiveServer(url: string): Promise<{ ok: boolean; error?: string }>;
  onSyncStatus(cb: (s: SyncStatusView) => void): () => void;
  // overlays
  getLibrary(): Promise<LibraryView | null>;
  getOpponent(): Promise<OpponentView | null>;
  onLibrary(cb: (v: LibraryView | null) => void): () => void;
  onOpponent(cb: (v: OpponentView | null) => void): () => void;
  getOverlayMode(): Promise<OverlayMode>;
  setOverlayMode(mode: OverlayMode): Promise<void>;
  onOverlayMode(cb: (m: OverlayMode) => void): () => void;
  getOverlayPrefs(): Promise<OverlayPrefs>;
  setOverlayPrefs(prefs: Partial<OverlayPrefs>): Promise<void>;
  onOverlayPrefs(cb: (p: OverlayPrefs) => void): () => void;
  /** `contentHeight`: expanded panels shrink to fit their content (up to their set height). */
  setOverlayCollapsed(kind: OverlayKind, collapsed: boolean, contentHeight?: number): Promise<void>;
  resetOverlayPositions(): Promise<void>;
  /** Drag-resize from the panel's own handles (inner edge = width, bottom = height). */
  resizeOverlay(kind: OverlayKind, size: { width?: number; height?: number }): Promise<void>;
  /** Header drag: move the panel's top-left corner to this screen point. */
  moveOverlay(kind: OverlayKind, pos: { x: number; y: number }): Promise<void>;
  /** Badge drag: move the calling badge's top-left corner to this screen point. */
  moveBadge(pos: { x: number; y: number }): Promise<void>;
  onOverlayExpanded(cb: () => void): () => void;
  getOverlayState(): Promise<OverlayState>;
  onOverlayState(cb: (s: OverlayState) => void): () => void;
  /** Overlay card hover: show (name + the row's position in the panel) or hide (null) the preview beside the panel. */
  previewCard(kind: OverlayKind, hover: { name: string; top: number; height: number } | null): Promise<void>;
  /** Preview window: the card to show, and a signal once its image has loaded. */
  onPreviewCard(cb: (name: string | null) => void): () => void;
  /** Overlay panels: cursor position inside the panel (null when outside), polled by the main process. */
  onOverlayCursor(cb: (p: { x: number; y: number } | null) => void): () => void;
  previewReady(name: string): Promise<void>;
  /** Library panel: pop a list (lands or sideboard) out beside the panel at `top` (panel px), or close it (null). */
  setFlyout(kind: OverlayKind, f: { which: FlyoutKind; top: number } | null): Promise<void>;
  /** Flyout window: its list's rendered height, reported whenever it changes. */
  flyoutHeight(which: FlyoutKind, height: number): Promise<void>;
  /** Brings the main app window to the front. */
}

export const IPC = {
  getStatus: 'status:get',
  status: 'status:push',
  dataChanged: 'data:changed',
  getOverview: 'stats:overview',
  getMatches: 'stats:matches',
  getDeckList: 'stats:decklist',
  setArchetypeOverride: 'deck:archetype',
  getMeta: 'meta:get',
  getMetaArchetype: 'meta:archetype',
  getMetaEvents: 'meta:events',
  getOpponentDetail: 'opponent:detail',
  getArchiveDeck: 'archive:deck',
  getReplay: 'match:replay',
  openExternal: 'shell:open',
  getSyncStatus: 'sync:get',
  syncNow: 'sync:now',
  setArchiveServer: 'sync:server:set',
  syncStatus: 'sync:push',
  getLibrary: 'library:get',
  getOpponent: 'opponent:get',
  library: 'library:push',
  opponent: 'opponent:push',
  getOverlayMode: 'overlay:mode:get',
  setOverlayMode: 'overlay:mode:set',
  overlayMode: 'overlay:mode:push',
  getOverlayPrefs: 'overlay:prefs:get',
  setOverlayPrefs: 'overlay:prefs:set',
  overlayPrefs: 'overlay:prefs:push',
  setOverlayCollapsed: 'overlay:collapse',
  resetOverlayPositions: 'overlay:reset',
  resizeOverlay: 'overlay:resize',
  moveOverlay: 'overlay:move',
  moveBadge: 'badge:move',
  overlayExpanded: 'overlay:expanded',
  getOverlayState: 'overlay:state:get',
  overlayState: 'overlay:state:push',
  previewCard: 'preview:hover',
  previewPush: 'preview:card',
  overlayCursor: 'overlay:cursor',
  previewReady: 'preview:ready',
  setFlyout: 'overlay:flyout',
  flyoutHeight: 'flyout:height',
} as const;
