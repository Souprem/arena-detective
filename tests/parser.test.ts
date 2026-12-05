import { describe, expect, it } from 'vitest';
import { LogParser, normalizeTimestamp, parseBareHeaderUtc } from '../src/core/log/parser';
import { parseLines } from './helpers';

describe('timestamps', () => {
  it('parses bare headers as UTC', () => {
    expect(parseBareHeaderUtc('12/5/2026 12:54:20 AM')).toBe(Date.UTC(2026, 11, 5, 0, 54, 20));
    expect(parseBareHeaderUtc('12/4/2026 7:59:25 PM')).toBe(Date.UTC(2026, 11, 4, 19, 59, 25));
    expect(parseBareHeaderUtc('12/4/2026 7:59:25 PM: Match to X: GreToClientEvent')).toBeNull();
  });

  it('handles epoch ms and .NET ticks', () => {
    expect(normalizeTimestamp('1796432365938')).toBe(1796432365938);
    // 639320291657555965 ticks == 2026-12-05T00:59:25.755Z
    expect(normalizeTimestamp('639320291657555965')).toBe(Date.UTC(2026, 11, 5, 0, 59, 25, 755));
    expect(normalizeTimestamp('abc')).toBeNull();
  });
});

describe('LogParser', () => {
  it('parses an inline request body', () => {
    const req = JSON.stringify({
      EventName: 'Traditional_Ladder',
      Summary: { DeckId: 'd1', Name: 'Mono Red', Attributes: [{ name: 'Version', value: '3' }] },
      Deck: { MainDeck: [{ cardId: 1, quantity: 4 }], Sideboard: [{ cardId: 2, quantity: 2 }] },
    });
    const line = `[UnityCrossThreadLogger]==> EventSetDeckV3 ${JSON.stringify({ id: 'x', request: req })}`;
    expect(parseLines([line])).toEqual([
      {
        kind: 'deckSet',
        ts: null,
        eventName: 'Traditional_Ladder',
        deck: { deckId: 'd1', name: 'Mono Red', arenaVersion: 3, main: [{ grpId: 1, qty: 4 }], side: [{ grpId: 2, qty: 2 }] },
      },
    ]);
  });

  it('parses a response body on the following line, stamped with the preceding UTC header', () => {
    const events = parseLines([
      '[UnityCrossThreadLogger]12/5/2026 12:54:20 AM',
      '<== RankGetCombinedRankInfo(abc)',
      '{"constructedSeasonOrdinal":96,"constructedClass":"Platinum","constructedLevel":3,"constructedMatchesWon":21,"constructedMatchesLost":19}',
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'rank',
      ts: Date.UTC(2026, 11, 5, 0, 54, 20),
      rank: { season: 96, constructedClass: 'Platinum', constructedLevel: 3, constructedMatchesWon: 21 },
    });
  });

  it('does not attach a response marker to an unrelated later JSON body', () => {
    const events = parseLines([
      '<== RankGetCombinedRankInfo(abc)',
      'UnityEngine.DebugLogHandler:Internal_Log(LogType, LogOption, String, Object)',
      '{"constructedSeasonOrdinal":96}',
    ]);
    expect(events).toEqual([]);
  });

  it('reassembles pretty-printed multi-line JSON, including braces inside strings', () => {
    const p = new LogParser();
    const lines = [
      '[UnityCrossThreadLogger]12/4/2026 8:05:20 PM: X to Match: ClientToGremessage',
      '{',
      '  "timestamp": "639320295205790250",',
      '  "note": "a } brace and \\" quote",',
      '  "payload": {',
      '    "type": "ClientMessageType_SubmitDeckResp",',
      '    "submitDeckResp": { "deck": { "deckCards": [1, 1, 2], "sideboardCards": [3] } }',
      '  }',
      '}',
    ];
    const events = lines.flatMap((l) => p.feed(l));
    expect(events).toEqual([
      { kind: 'clientDeckSubmit', ts: Date.UTC(2026, 11, 5, 1, 5, 20, 579), deckCards: [1, 1, 2], sideboardCards: [3] },
    ]);
  });

  it('survives malformed JSON', () => {
    expect(parseLines(['{ "greToClientEvent": { oops }'])).toEqual([]);
  });
});
