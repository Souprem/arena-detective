/** Events extracted from Arena's Player.log. Payloads we don't model stay `unknown`-ish JSON. */

export interface CardQty {
  grpId: number;
  qty: number;
}

export interface DeckList {
  deckId: string;
  name: string;
  /** Arena's own `Version` attribute, if present. */
  arenaVersion: number | null;
  main: CardQty[];
  side: CardQty[];
}

export interface RankInfo {
  season: number;
  constructedClass: string;
  constructedLevel: number;
  constructedStep: number | null;
  constructedMatchesWon: number;
  constructedMatchesLost: number;
  constructedPercentile: number | null;
  constructedLeaderboardPlace: number | null;
}

// Loosely-typed GRE (game rules engine) payloads; only fields we read are listed.
export interface GreGameObject {
  instanceId: number;
  grpId: number;
  type: string;
  zoneId: number;
  visibility?: string;
  ownerSeatId: number;
  controllerSeatId?: number;
  isFacedown?: boolean;
  isTapped?: boolean;
  hasSummoningSickness?: boolean;
  attackState?: string;
  blockState?: string;
  cardTypes?: string[];
  power?: { value?: number };
  toughness?: { value?: number };
  damage?: number;
  color?: string[];
  attackInfo?: { targetId?: number };
  blockInfo?: { attackerIds?: number[] };
  /** Abilities and tokens: the card they come from. */
  objectSourceGrpId?: number;
}

export interface GreAnnotation {
  id?: number;
  affectorId?: number;
  affectedIds?: number[];
  type?: string[];
  details?: Array<{ key: string; valueInt32?: number[]; valueString?: string[] }>;
}

export interface GreZone {
  zoneId: number;
  type: string;
  visibility?: string;
  ownerSeatId?: number;
  objectInstanceIds?: number[];
}

export interface GreResult {
  scope: string;
  result: string;
  winningTeamId?: number;
  reason?: string;
}

export interface GreGameInfo {
  matchID?: string;
  gameNumber?: number;
  stage?: string;
  matchState?: string;
  matchWinCondition?: string;
  superFormat?: string;
  results?: GreResult[];
}

export interface GrePlayer {
  systemSeatNumber: number;
  teamId?: number;
  lifeTotal?: number;
  mulliganCount?: number;
  status?: string;
}

export interface GreGameState {
  type?: string; // GameStateType_Full | GameStateType_Diff
  gameStateId?: number;
  gameInfo?: GreGameInfo;
  players?: GrePlayer[];
  turnInfo?: { turnNumber?: number; activePlayer?: number; phase?: string; step?: string };
  zones?: GreZone[];
  gameObjects?: GreGameObject[];
  diffDeletedInstanceIds?: number[];
  annotations?: GreAnnotation[];
  persistentAnnotations?: GreAnnotation[];
}

export interface GreMessage {
  type: string;
  systemSeatIds?: number[];
  connectResp?: { deckMessage?: { deckCards?: number[]; sideboardCards?: number[] } };
  gameStateMessage?: GreGameState;
}

export interface MatchRoomPlayer {
  userId: string;
  playerName?: string;
  systemSeatId: number;
  teamId: number;
  platformId?: string;
  eventId?: string;
}

export interface MatchRoomState {
  matchId: string;
  stateType: string;
  reservedPlayers: MatchRoomPlayer[];
  finalResults: GreResult[] | null;
}

export type LogEvent =
  | { kind: 'auth'; ts: number | null; clientId: string; screenName: string | null }
  | { kind: 'eventJoin'; ts: number | null; eventName: string }
  | { kind: 'deckSet'; ts: number | null; eventName: string; deck: DeckList }
  | { kind: 'deckUpsert'; ts: number | null; deck: DeckList }
  | { kind: 'rank'; ts: number | null; rank: RankInfo }
  | { kind: 'matchRoom'; ts: number | null; room: MatchRoomState }
  | { kind: 'gre'; ts: number | null; messages: GreMessage[] }
  | {
      kind: 'clientDeckSubmit';
      ts: number | null;
      deckCards: number[];
      sideboardCards: number[];
    };
