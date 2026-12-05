import type {
  CardQty,
  DeckList,
  GreMessage,
  GreResult,
  LogEvent,
  MatchRoomPlayer,
  RankInfo,
} from './types';

/**
 * Incremental, line-oriented parser for Arena's Player.log.
 *
 * Log shape (Detailed Logs on):
 *   [UnityCrossThreadLogger]12/5/2026 12:54:20 AM            <- bare header, UTC
 *   <== RankGetCombinedRankInfo(<uuid>)                      <- response marker
 *   {...json...}                                             <- response body (one line)
 *   [UnityCrossThreadLogger]==> EventSetDeckV3 {...json...}  <- request, inline body
 *   [UnityCrossThreadLogger]12/4/2026 7:59:25 PM: Match to X: GreToClientEvent   <- local time
 *   { "transactionId": ..., "greToClientEvent": {...} }     <- single line
 *   [UnityCrossThreadLogger]... : X to Match: ClientToGremessage
 *   {                                                        <- pretty-printed, multi-line
 *     ...
 *   }
 * interleaved with Unity stack-trace noise.
 */
export class LogParser {
  private lastHeaderTs: number | null = null;
  private lastMsgTs: number | null = null;
  /** Name of the API call whose JSON body (request or response) is expected next. */
  private pending: { dir: 'req' | 'resp'; name: string } | null = null;
  private json: JsonAccumulator | null = null;

  /** Feed one line (without trailing newline). Returns zero or more events. */
  feed(line: string): LogEvent[] {
    if (this.json) {
      if (this.json.push(line)) {
        const text = this.json.text;
        this.json = null;
        return this.handleJson(text);
      }
      return [];
    }

    if (line.startsWith('[UnityCrossThreadLogger]')) {
      const rest = line.slice('[UnityCrossThreadLogger]'.length);
      if (rest.startsWith('==> ')) return this.startRequest(rest.slice(4));
      this.pending = null;
      const ts = parseBareHeaderUtc(rest);
      if (ts !== null) this.lastHeaderTs = ts;
      return [];
    }

    if (line.startsWith('<== ')) {
      const m = /^<== (\w+)\(/.exec(line);
      this.pending = m ? { dir: 'resp', name: m[1]! } : null;
      return [];
    }

    if (line.startsWith('{')) return this.beginJson(line);

    // Any other non-empty line breaks a pending request/response association.
    if (line.trim() !== '') this.pending = null;
    return [];
  }

  private startRequest(rest: string): LogEvent[] {
    const m = /^(\w+)\s*(.*)$/.exec(rest);
    if (!m) return [];
    this.pending = { dir: 'req', name: m[1]! };
    const body = m[2]!;
    return body.startsWith('{') ? this.beginJson(body) : [];
  }

  private beginJson(first: string): LogEvent[] {
    const acc = new JsonAccumulator();
    if (acc.push(first)) return this.handleJson(acc.text);
    this.json = acc;
    return [];
  }

  private handleJson(text: string): LogEvent[] {
    const pending = this.pending;
    this.pending = null;
    if (!isInteresting(text, pending)) return [];
    let obj: any;
    try {
      obj = JSON.parse(text);
    } catch {
      return [];
    }
    if (obj && typeof obj === 'object' && 'timestamp' in obj) {
      const ts = normalizeTimestamp(obj.timestamp);
      if (ts !== null) this.lastMsgTs = ts;
    }
    const ts = this.currentTs();
    try {
      if (pending) return this.handleApi(pending, obj, ts);
      return this.handleTopLevel(obj, ts);
    } catch {
      // Malformed or unexpected payload shape: skip rather than kill the pipeline.
      return [];
    }
  }

  private currentTs(): number | null {
    // Prefer whichever source is newer; header timestamps have 1 s resolution.
    if (this.lastMsgTs === null) return this.lastHeaderTs;
    if (this.lastHeaderTs === null) return this.lastMsgTs;
    return Math.max(this.lastMsgTs, this.lastHeaderTs);
  }

  private handleApi(p: { dir: 'req' | 'resp'; name: string }, obj: any, ts: number | null): LogEvent[] {
    if (p.dir === 'req') {
      const req = typeof obj.request === 'string' ? JSON.parse(obj.request) : obj.request;
      if (!req) return [];
      switch (p.name) {
        case 'EventJoin':
          return [{ kind: 'eventJoin', ts, eventName: String(req.EventName) }];
        case 'EventSetDeckV3':
        case 'EventSetDeckV2':
        case 'EventSetDeck': {
          const deck = parseDeck(req.Summary, req.Deck);
          return deck ? [{ kind: 'deckSet', ts, eventName: String(req.EventName), deck }] : [];
        }
        case 'DeckUpsertDeckV3':
        case 'DeckUpsertDeckV2':
        case 'DeckUpsertDeck': {
          const deck = parseDeck(req.Summary, req.Deck);
          return deck ? [{ kind: 'deckUpsert', ts, deck }] : [];
        }
      }
      return [];
    }
    if (p.name === 'RankGetCombinedRankInfo') return [{ kind: 'rank', ts, rank: parseRank(obj) }];
    return [];
  }

  private handleTopLevel(obj: any, ts: number | null): LogEvent[] {
    if (obj.greToClientEvent) {
      const messages = obj.greToClientEvent.greToClientMessages as GreMessage[] | undefined;
      return messages?.length ? [{ kind: 'gre', ts, messages }] : [];
    }
    if (obj.matchGameRoomStateChangedEvent) {
      const info = obj.matchGameRoomStateChangedEvent.gameRoomInfo;
      const cfg = info?.gameRoomConfig ?? {};
      const room = {
        matchId: String(cfg.matchId ?? info?.finalMatchResult?.matchId ?? ''),
        stateType: String(info?.stateType ?? ''),
        reservedPlayers: (cfg.reservedPlayers ?? []) as MatchRoomPlayer[],
        finalResults: (info?.finalMatchResult?.resultList as GreResult[] | undefined) ?? null,
      };
      return room.matchId ? [{ kind: 'matchRoom', ts, room }] : [];
    }
    if (obj.authenticateResponse?.clientId) {
      const a = obj.authenticateResponse;
      return [{ kind: 'auth', ts, clientId: String(a.clientId), screenName: a.screenName ?? null }];
    }
    const payload = obj.payload;
    if (payload?.type === 'ClientMessageType_SubmitDeckResp') {
      const deck = payload.submitDeckResp?.deck ?? {};
      return [
        {
          kind: 'clientDeckSubmit',
          ts,
          deckCards: (deck.deckCards ?? []) as number[],
          sideboardCards: (deck.sideboardCards ?? []) as number[],
        },
      ];
    }
    return [];
  }
}

/** Cheap substring pre-filter so we only JSON.parse payloads we use. */
function isInteresting(text: string, pending: { dir: string; name: string } | null): boolean {
  if (pending) return true;
  return (
    text.includes('"greToClientEvent"') ||
    text.includes('"matchGameRoomStateChangedEvent"') ||
    text.includes('"authenticateResponse"') ||
    text.includes('ClientMessageType_SubmitDeckResp')
  );
}

function parseDeck(summary: any, deck: any): DeckList | null {
  if (!summary?.DeckId || !deck) return null;
  const attrs: { name: string; value: string }[] = summary.Attributes ?? [];
  const version = attrs.find((a) => a.name === 'Version')?.value;
  const toQty = (xs: any[] | undefined): CardQty[] =>
    (xs ?? []).map((c) => ({ grpId: Number(c.cardId), qty: Number(c.quantity) }));
  return {
    deckId: String(summary.DeckId),
    name: String(summary.Name ?? ''),
    arenaVersion: version !== undefined && !Number.isNaN(Number(version)) ? Number(version) : null,
    main: toQty(deck.MainDeck),
    side: toQty(deck.Sideboard),
  };
}

function parseRank(o: any): RankInfo {
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    season: Number(o.constructedSeasonOrdinal ?? 0),
    constructedClass: String(o.constructedClass ?? 'Unknown'),
    constructedLevel: Number(o.constructedLevel ?? 0),
    constructedStep: num(o.constructedStep),
    constructedMatchesWon: Number(o.constructedMatchesWon ?? 0),
    constructedMatchesLost: Number(o.constructedMatchesLost ?? 0),
    constructedPercentile: num(o.constructedPercentile),
    constructedLeaderboardPlace: num(o.constructedLeaderboardPlace),
  };
}

/**
 * Bare headers ("12/5/2026 12:54:20 AM") are UTC. Headers followed by ": Match to ..." are
 * local time and are ignored; GRE messages carry their own epoch timestamps.
 */
export function parseBareHeaderUtc(s: string): number | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([AP]M)\s*$/.exec(s);
  if (!m) return null;
  let h = Number(m[4]) % 12;
  if (m[7] === 'PM') h += 12;
  return Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]), h, Number(m[5]), Number(m[6]));
}

const DOTNET_EPOCH_TICKS = 621355968000000000n;

/** Message timestamps are either epoch milliseconds or .NET ticks (100 ns since year 1). */
export function normalizeTimestamp(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v);
  if (!/^\d+$/.test(s)) return null;
  if (s.length >= 17) return Number((BigInt(s) - DOTNET_EPOCH_TICKS) / 10000n);
  return Number(s);
}

/** Collects lines until the JSON value's braces balance (string- and escape-aware). */
class JsonAccumulator {
  private depth = 0;
  private inString = false;
  private escape = false;
  private parts: string[] = [];

  /** Returns true once the object is complete. */
  push(line: string): boolean {
    this.parts.push(line);
    for (let i = 0; i < line.length; i++) {
      const c = line.charCodeAt(i);
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === 92 /* \ */) this.escape = true;
        else if (c === 34 /* " */) this.inString = false;
      } else if (c === 34) this.inString = true;
      else if (c === 123 /* { */ || c === 91 /* [ */) this.depth++;
      else if (c === 125 /* } */ || c === 93 /* ] */) {
        this.depth--;
        if (this.depth === 0) {
          // Trim anything after the closing brace on this line.
          this.parts[this.parts.length - 1] = line.slice(0, i + 1);
          return true;
        }
      }
    }
    // Guard against runaway accumulation on malformed input.
    if (this.parts.length > 50000) {
      this.depth = 0;
      return true;
    }
    return false;
  }

  get text(): string {
    return this.parts.join('\n');
  }
}
