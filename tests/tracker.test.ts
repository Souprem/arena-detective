import { describe, expect, it } from 'vitest';
import { fixtureLines, runTracker, testFrontFace } from './helpers';

describe('MatchTracker on a real Bo3 (win 2-0, opponent BG)', () => {
  const lines = fixtureLines('bo3-explorer-win.log.gz');

  it('records match, games, play/draw, mulligans and results', () => {
    const { events } = runTracker(lines, { frontFace: testFrontFace });
    const ended = events.filter((e) => e.kind === 'matchEnded');
    expect(ended).toHaveLength(1);
    const m = ended[0]!.match;
    expect(m).toMatchObject({
      matchId: expect.stringMatching(/^cf5bf0dd/),
      eventId: 'Traditional_Explorer_Ladder',
      isBo3: true,
      outcome: 'win',
      opponent: { platform: 'Windows' },
    });
    expect(m.deck?.name).toBe('Pioneer Lifegain');
    expect(m.games.map((g) => [g.gameNumber, g.outcome, g.onPlay, g.myMulligans, g.oppMulligans])).toEqual([
      [1, 'win', false, 0, 1],
      [2, 'win', false, 1, 1],
    ]);
    expect(m.games.every((g) => [...g.deck.values()].reduce((a, b) => a + b, 0) === 60)).toBe(true);
  });

  it('emits each lifecycle event once', () => {
    const { events } = runTracker(lines, { frontFace: testFrontFace });
    const count = (k: string) => events.filter((e) => e.kind === k).length;
    expect([count('matchStarted'), count('gameStarted'), count('gameEnded'), count('matchEnded')]).toEqual([1, 2, 2, 1]);
  });

  it('tracks opponent cards per game, mapping faces to the front face', () => {
    const { events } = runTracker(lines, { frontFace: testFrontFace });
    const m = events.find((e) => e.kind === 'matchEnded')!.match;
    // Game 2 reveals sideboard cards as well, so its set overlaps but differs from game 1.
    const g1 = m.games[0]!.oppSeen;
    const g2 = m.games[1]!.oppSeen;
    expect(g1.size).toBeGreaterThan(5);
    expect(g2.size).toBeGreaterThan(g1.size - 3);
    const seenEvents = events.filter((e) => e.kind === 'oppCardSeen');
    expect(seenEvents).toHaveLength(g1.size + g2.size);
  });

  it('keeps my library consistent with the game at every board state', () => {
    let checks = 0;
    const bad: string[] = [];
    runTracker(lines, { frontFace: testFrontFace }, (e, t) => {
      if (e.kind !== 'boardChanged') return;
      const lib = t.library();
      if (!lib) return;
      checks++;
      if (lib.discrepancy !== 0) bad.push(`G${e.game.gameNumber} T${e.game.turns}: ${lib.discrepancy}`);
    });
    expect(checks).toBeGreaterThan(300);
    expect(bad).toEqual([]);
  });

  it('without face mapping, a disturbed card would break library counts', () => {
    let worst = 0;
    runTracker(lines, {}, (e, t) => {
      if (e.kind === 'boardChanged') worst = Math.max(worst, Math.abs(t.library()?.discrepancy ?? 0));
    });
    expect(worst).toBe(1);
  });

  it('is deterministic across replays', () => {
    const summarize = () =>
      JSON.stringify(
        runTracker(lines, { frontFace: testFrontFace }).events.filter((e) => e.kind === 'matchEnded'),
        (_k, v) => (v instanceof Map ? [...v] : v),
      );
    expect(summarize()).toBe(summarize());
  });
});

describe('MatchTracker on a real Bo3 (loss 1-2)', () => {
  it('records three games and the match loss', () => {
    const { events } = runTracker(fixtureLines('bo3-explorer-loss.log.gz'), { frontFace: testFrontFace });
    const m = events.find((e) => e.kind === 'matchEnded')!.match;
    expect(m.outcome).toBe('loss');
    expect(m.games.map((g) => [g.outcome, g.onPlay, g.myMulligans])).toEqual([
      ['loss', true, 2],
      ['win', true, 0],
      ['loss', false, 1],
    ]);
    expect(m.games.map((g) => g.reason)).toEqual(['ResultReason_Concede', 'ResultReason_Concede', 'ResultReason_Concede']);
  });
});

describe('MatchTracker deck from a ConnectResp logged before the match room', () => {
  it('uses it when no event deck was set (bot matches log no EventSetDeck)', () => {
    // In this log the ConnectResp already precedes the match room event; drop the event's deck too.
    const lines = fixtureLines('bo3-explorer-win.log.gz').filter((l) => !l.includes('EventSetDeck'));
    const { events } = runTracker(lines, { frontFace: testFrontFace });
    const m = events.find((e) => e.kind === 'matchEnded')!.match;
    expect(m.deck).toBeNull();
    const g1 = m.games[0]!;
    expect([...g1.deck.values()].reduce((a, b) => a + b, 0)).toBe(60);
  });
});
