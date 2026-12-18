import type {
  DeckList,
  GreGameObject,
  GreGameState,
  GreMessage,
  GreResult,
  GreZone,
  LogEvent,
  MatchRoomState,
  RankInfo,
} from '../log/types';
import { ReplayRecorder, type ReplayFrame } from './replay';

export type GameOutcome = 'win' | 'loss' | 'draw';

export interface GameRecord {
  gameNumber: number;
  /** null until turn 1 is seen. */
  onPlay: boolean | null;
  myMulligans: number;
  oppMulligans: number;
  outcome: GameOutcome | null;
  reason: string | null;
  turns: number;
  /** grpId -> count for the deck I played this game (main deck only). */
  deck: Map<number, number>;
  /** grpId -> count for my sideboard this game. */
  side: Map<number, number>;
  /** Opponent grpIds revealed this game -> turn first seen. */
  oppSeen: Map<number, number>;
  /** Board snapshot after each action, for the replay viewer. */
  replay: ReplayFrame[];
  startedAt: number | null;
  endedAt: number | null;
}

export interface MatchRecord {
  matchId: string;
  eventId: string | null;
  isBo3: boolean | null;
  mySeat: number | null;
  myTeam: number | null;
  opponent: { userId: string; name: string | null; platform: string | null } | null;
  /** Deck selected for the event (EventSetDeck) when the match started. */
  deck: DeckList | null;
  games: GameRecord[];
  outcome: GameOutcome | null;
  startedAt: number | null;
  endedAt: number | null;
}

export type TrackerEvent =
  | { kind: 'matchStarted'; match: MatchRecord }
  | { kind: 'gameStarted'; match: MatchRecord; game: GameRecord }
  | { kind: 'oppCardSeen'; match: MatchRecord; game: GameRecord; grpId: number; turn: number }
  | { kind: 'boardChanged'; match: MatchRecord; game: GameRecord }
  | { kind: 'gameEnded'; match: MatchRecord; game: GameRecord }
  | { kind: 'matchEnded'; match: MatchRecord }
  | { kind: 'rank'; ts: number | null; rank: RankInfo }
  | { kind: 'deckUpsert'; ts: number | null; deck: DeckList };

export interface LibraryState {
  /** Cards in my library per the zone (authoritative count). */
  size: number;
  /** grpId -> copies believed to remain in library. */
  remaining: Map<number, number>;
  /** sum(remaining) - size; non-zero means our bookkeeping disagrees with the game. */
  discrepancy: number;
}

const ZONE_LIBRARY = 'ZoneType_Library';
const ZONE_SIDEBOARD = 'ZoneType_Sideboard';
/** Zones whose objects are bookkeeping artifacts rather than real cards. */
const IGNORED_ZONES = new Set(['ZoneType_Limbo', 'ZoneType_Suppressed', 'ZoneType_Pending']);

interface LiveGame {
  record: GameRecord;
  zones: Map<number, GreZone>;
  objects: Map<number, GreGameObject>;
  recorder: ReplayRecorder;
  ended: boolean;
}

/**
 * Consumes parsed log events and maintains the current match/game state.
 * Pure and synchronous: feeding the same log twice produces the same output.
 */
export interface MatchTrackerOptions {
  /** Maps a back face / secondary half grpId to its primary face (see frontFaceResolver). */
  frontFace?: (grpId: number) => number;
}

export class MatchTracker {
  private readonly frontFace: (grpId: number) => number;

  constructor(opts: MatchTrackerOptions = {}) {
    this.frontFace = opts.frontFace ?? ((id) => id);
  }

  clientId: string | null = null;
  screenName: string | null = null;
  private deckByEvent = new Map<string, DeckList>();
  private lastJoinedEvent: string | null = null;
  private match: MatchRecord | null = null;
  private game: LiveGame | null = null;
  private connectDeck: { main: number[]; side: number[] } | null = null;
  /**
   * The latest ConnectResp, kept until a game state follows it. Bot matches log ConnectResp before
   * the match room event, so startMatch picks it up from here.
   */
  private pendingConnect: { deck: { main: number[]; side: number[] } | null; seat: number | null } | null = null;
  private nextGameDeck: { main: number[]; side: number[] } | null = null;
  private lastTs: number | null = null;

  get currentMatch(): MatchRecord | null {
    return this.match;
  }

  get currentGame(): GameRecord | null {
    return this.game?.record ?? null;
  }

  /** A game of the current match is over and the next hasn't started (the sideboarding screen). */
  get betweenGames(): boolean {
    const m = this.match;
    return !!m && m.outcome === null && m.endedAt === null && !!this.game?.ended;
  }

  handle(ev: LogEvent): TrackerEvent[] {
    if (ev.ts !== null) this.lastTs = ev.ts;
    switch (ev.kind) {
      case 'auth':
        this.clientId = ev.clientId;
        if (ev.screenName) this.screenName = ev.screenName;
        return [];
      case 'eventJoin':
        this.lastJoinedEvent = ev.eventName;
        return [];
      case 'deckSet':
        this.deckByEvent.set(ev.eventName, ev.deck);
        this.lastJoinedEvent = ev.eventName;
        return [];
      case 'deckUpsert':
        return [{ kind: 'deckUpsert', ts: ev.ts, deck: ev.deck }];
      case 'rank':
        return [{ kind: 'rank', ts: ev.ts, rank: ev.rank }];
      case 'matchRoom':
        return this.onMatchRoom(ev.room);
      case 'clientDeckSubmit':
        this.nextGameDeck = { main: ev.deckCards, side: ev.sideboardCards };
        return [];
      case 'gre':
        return ev.messages.flatMap((m) => this.onGre(m));
    }
  }

  private onMatchRoom(room: MatchRoomState): TrackerEvent[] {
    const out: TrackerEvent[] = [];
    if (!this.match || this.match.matchId !== room.matchId) {
      out.push(...this.startMatch(room));
    }
    const m = this.match!;
    this.fillSeatsFromRoom(room);
    if (room.stateType === 'MatchGameRoomStateType_MatchCompleted' && m.outcome === null) {
      out.push(...this.finishGame());
      const final = room.finalResults?.find((r) => r.scope === 'MatchScope_Match');
      m.outcome = final ? outcomeFor(final, m.myTeam) : null;
      // Backfill per-game outcomes the game states may have missed (e.g. concede between games).
      const gameResults = (room.finalResults ?? []).filter((r) => r.scope === 'MatchScope_Game');
      gameResults.forEach((r, i) => {
        const g = m.games[i];
        if (g && g.outcome === null) {
          g.outcome = outcomeFor(r, m.myTeam);
          g.reason = r.reason ?? null;
        }
      });
      m.endedAt = this.lastTs;
      out.push({ kind: 'matchEnded', match: m });
    }
    return out;
  }

  private startMatch(room: MatchRoomState): TrackerEvent[] {
    const out: TrackerEvent[] = [];
    if (this.match && this.match.outcome === null) {
      // Previous match never completed in the log (crash / truncated log): close it as unknown.
      out.push(...this.finishGame());
      this.match.endedAt = this.lastTs;
      out.push({ kind: 'matchEnded', match: this.match });
    }
    const eventId = room.reservedPlayers[0]?.eventId ?? this.lastJoinedEvent;
    this.match = {
      matchId: room.matchId,
      eventId: eventId ?? null,
      isBo3: null,
      mySeat: null,
      myTeam: null,
      opponent: null,
      deck: (eventId && this.deckByEvent.get(eventId)) || null,
      games: [],
      outcome: null,
      startedAt: this.lastTs,
      endedAt: null,
    };
    this.game = null;
    this.connectDeck = this.pendingConnect?.deck ?? null;
    if (this.pendingConnect?.seat != null) {
      this.match.mySeat = this.pendingConnect.seat;
      this.match.myTeam = this.pendingConnect.seat;
    }
    this.pendingConnect = null;
    this.nextGameDeck = null;
    out.push({ kind: 'matchStarted', match: this.match });
    return out;
  }

  private fillSeatsFromRoom(room: MatchRoomState) {
    const m = this.match!;
    const players = room.reservedPlayers;
    if (!players.length) return;
    let me = this.clientId ? players.find((p) => p.userId === this.clientId) : undefined;
    if (!me && m.mySeat !== null) me = players.find((p) => p.systemSeatId === m.mySeat);
    if (!me) return;
    m.mySeat = me.systemSeatId;
    m.myTeam = me.teamId;
    const opp = players.find((p) => p.userId !== me!.userId);
    if (opp) {
      m.opponent = { userId: opp.userId, name: opp.playerName ?? null, platform: opp.platformId ?? null };
    }
  }

  private onGre(msg: GreMessage): TrackerEvent[] {
    if (msg.type === 'GREMessageType_ConnectResp') {
      const dm = msg.connectResp?.deckMessage;
      const deck = dm?.deckCards ? { main: dm.deckCards, side: dm.sideboardCards ?? [] } : null;
      const seat = msg.systemSeatIds?.[0] ?? null;
      this.pendingConnect = { deck, seat };
      if (!this.match) return [];
      if (this.match.mySeat === null && seat !== null) {
        this.match.mySeat = seat;
        this.match.myTeam ??= seat;
      }
      this.connectDeck = deck;
      return [];
    }
    if (msg.gameStateMessage) this.pendingConnect = null;
    if (!this.match) return [];
    if (msg.gameStateMessage) return this.onGameState(msg.gameStateMessage);
    return [];
  }

  private onGameState(gs: GreGameState): TrackerEvent[] {
    const m = this.match!;
    const out: TrackerEvent[] = [];
    const info = gs.gameInfo;
    if (info?.matchWinCondition) m.isBo3 = info.matchWinCondition === 'MatchWinCondition_Best2of3';

    const gameNumber = info?.gameNumber;
    if (gameNumber !== undefined && (!this.game || this.game.record.gameNumber !== gameNumber)) {
      out.push(...this.finishGame());
      out.push(this.startGame(gameNumber));
    }
    const g = this.game;
    if (!g) return out;

    if (gs.type === 'GameStateType_Full') {
      g.zones.clear();
      g.objects.clear();
    }
    for (const id of gs.diffDeletedInstanceIds ?? []) g.objects.delete(id);
    for (const z of gs.zones ?? []) g.zones.set(z.zoneId, z);
    const newOpp: number[] = [];
    for (const o of gs.gameObjects ?? []) {
      g.objects.set(o.instanceId, o);
      if (m.mySeat !== null && o.ownerSeatId !== m.mySeat && isRealCard(o)) {
        const id = this.frontFace(o.grpId);
        if (!g.record.oppSeen.has(id) && !newOpp.includes(id)) newOpp.push(id);
      }
    }

    for (const p of gs.players ?? []) {
      if (p.mulliganCount === undefined) continue;
      if (p.systemSeatNumber === m.mySeat) g.record.myMulligans = Math.max(g.record.myMulligans, p.mulliganCount);
      else g.record.oppMulligans = Math.max(g.record.oppMulligans, p.mulliganCount);
    }

    const turn = gs.turnInfo?.turnNumber;
    if (turn !== undefined) {
      g.record.turns = Math.max(g.record.turns, turn);
      if (turn === 1 && g.record.onPlay === null && gs.turnInfo?.activePlayer !== undefined) {
        g.record.onPlay = gs.turnInfo.activePlayer === m.mySeat;
      }
    }

    g.recorder.apply(gs, g.zones, g.objects);

    for (const id of newOpp) {
      g.record.oppSeen.set(id, g.record.turns);
      out.push({ kind: 'oppCardSeen', match: m, game: g.record, grpId: id, turn: g.record.turns });
    }

    if (gs.zones?.length || gs.gameObjects?.length || gs.diffDeletedInstanceIds?.length) {
      out.push({ kind: 'boardChanged', match: m, game: g.record });
    }

    if (info?.stage === 'GameStage_GameOver' && !g.ended) {
      const games = (info.results ?? []).filter((r) => r.scope === 'MatchScope_Game');
      const r = games[g.record.gameNumber - 1] ?? games[games.length - 1];
      if (r) {
        g.record.outcome = outcomeFor(r, m.myTeam);
        g.record.reason = r.reason ?? null;
      }
      out.push(...this.finishGame());
    }
    return out;
  }

  private startGame(gameNumber: number): TrackerEvent {
    const m = this.match!;
    const deckCards =
      gameNumber > 1 && this.nextGameDeck ? this.nextGameDeck : (this.connectDeck ?? deckToGrpIds(m.deck));
    this.nextGameDeck = null;
    const record: GameRecord = {
      gameNumber,
      onPlay: null,
      myMulligans: 0,
      oppMulligans: 0,
      outcome: null,
      reason: null,
      turns: 0,
      deck: countIds(deckCards.main),
      side: countIds(deckCards.side),
      oppSeen: new Map(),
      replay: [],
      startedAt: this.lastTs,
      endedAt: null,
    };
    m.games.push(record);
    const recorder = new ReplayRecorder(() => m.mySeat);
    record.replay = recorder.frames;
    this.game = { record, zones: new Map(), objects: new Map(), recorder, ended: false };
    return { kind: 'gameStarted', match: m, game: record };
  }

  private finishGame(): TrackerEvent[] {
    const g = this.game;
    if (!g || g.ended || !this.match) return [];
    g.ended = true;
    g.record.endedAt = this.lastTs;
    return [{ kind: 'gameEnded', match: this.match, game: g.record }];
  }

  /** My library: deck minus my real cards visible in any other zone. */
  library(): LibraryState | null {
    const g = this.game;
    const seat = this.match?.mySeat;
    if (!g || seat === null || seat === undefined) return null;
    let libZone: GreZone | undefined;
    for (const z of g.zones.values()) {
      if (z.type === ZONE_LIBRARY && z.ownerSeatId === seat) libZone = z;
    }
    if (!libZone) return null;
    const remaining = new Map(g.record.deck);
    for (const o of g.objects.values()) {
      if (o.ownerSeatId !== seat || !isRealCard(o)) continue;
      const zone = g.zones.get(o.zoneId);
      if (!zone || zone.type === ZONE_LIBRARY || zone.type === ZONE_SIDEBOARD || IGNORED_ZONES.has(zone.type)) continue;
      // Only count objects the zone still lists (stale instances linger in our map otherwise).
      if (zone.objectInstanceIds && !zone.objectInstanceIds.includes(o.instanceId)) continue;
      const id = remaining.has(o.grpId) ? o.grpId : this.frontFace(o.grpId);
      const left = remaining.get(id);
      if (left !== undefined) remaining.set(id, Math.max(0, left - 1));
    }
    const size = libZone.objectInstanceIds?.length ?? 0;
    let total = 0;
    for (const n of remaining.values()) total += n;
    return { size, remaining, discrepancy: total - size };
  }
}

/** A physical card (not an ability, token, revealed copy or back face) with a known identity. */
function isRealCard(o: GreGameObject): boolean {
  return o.type === 'GameObjectType_Card' && o.grpId > 0 && !o.isFacedown;
}

function outcomeFor(r: GreResult, myTeam: number | null): GameOutcome | null {
  if (r.result === 'ResultType_Draw') return 'draw';
  if (r.winningTeamId === undefined || myTeam === null) return null;
  return r.winningTeamId === myTeam ? 'win' : 'loss';
}

function countIds(ids: number[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const id of ids) m.set(id, (m.get(id) ?? 0) + 1);
  return m;
}

function deckToGrpIds(deck: DeckList | null): { main: number[]; side: number[] } {
  const ids = (cs: DeckList['main']) => cs.flatMap((c) => Array<number>(c.qty).fill(c.grpId));
  return { main: deck ? ids(deck.main) : [], side: deck ? ids(deck.side) : [] };
}
