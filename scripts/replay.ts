/**
 * Replay a Player.log through the same parser + tracker the app uses, and print a summary.
 *
 *   npm run replay -- [path/to/Player.log ...] [--verbose] [--check-library]
 *
 * With no paths, replays Player-prev.log then Player.log from the default Arena log directory.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findArenaCardDb, frontFaceResolver, loadArenaCards, type ArenaCard } from '../src/core/cards/arenaCardDb';
import { LogParser } from '../src/core/log/parser';
import { defaultLogDir, readLogLines } from '../src/core/log/tailer';
import { MatchTracker, type MatchRecord } from '../src/core/match/tracker';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const checkLibrary = args.includes('--check-library');
let files = args.filter((a) => !a.startsWith('--'));
if (!files.length) {
  files = ['Player-prev.log', 'Player.log'].map((f) => join(defaultLogDir(), f)).filter(existsSync);
}

const dbPath = findArenaCardDb();
const cards: Map<number, ArenaCard> = dbPath ? loadArenaCards(dbPath) : new Map();
if (!dbPath) console.warn('Arena card DB not found; printing grpIds instead of names.');
const name = (id: number) => cards.get(id)?.name ?? `#${id}`;

const fmtTs = (t: number | null) => (t === null ? '?' : new Date(t).toLocaleString());

function printMatch(m: MatchRecord) {
  const bo = m.isBo3 === null ? '?' : m.isBo3 ? 'Bo3' : 'Bo1';
  console.log(
    `\n■ ${fmtTs(m.startedAt)}  ${m.eventId ?? '?'} (${bo})  match ${m.matchId.slice(0, 8)}  → ${(m.outcome ?? 'unknown').toUpperCase()}`,
  );
  console.log(`  deck: ${m.deck ? `${m.deck.name} (v${m.deck.arenaVersion ?? '?'})` : '?'}   vs ${m.opponent?.name ?? '?'} [${m.opponent?.platform ?? '?'}]`);
  for (const g of m.games) {
    const pd = g.onPlay === null ? '?' : g.onPlay ? 'play' : 'draw';
    console.log(
      `  G${g.gameNumber}: ${(g.outcome ?? '?').padEnd(4)} on the ${pd.padEnd(4)}  mull me ${g.myMulligans} / opp ${g.oppMulligans}  turns ${g.turns}  (${g.reason ?? ''})`,
    );
    const seen = [...g.oppSeen.keys()].map(name).sort();
    console.log(`      opp cards: ${seen.join(', ') || '—'}`);
  }
}

const parser = new LogParser();
const tracker = new MatchTracker({ frontFace: frontFaceResolver(cards) });
const ranks: string[] = [];
let libChecks = 0;
let libMismatches = 0;

for (const file of files) {
  console.log(`\n=== ${file}`);
  for await (const line of readLogLines(file)) {
    for (const ev of parser.feed(line)) {
      for (const te of tracker.handle(ev)) {
        if (te.kind === 'matchEnded') printMatch(te.match);
        else if (te.kind === 'rank') {
          ranks.push(`${fmtTs(te.ts)}  ${te.rank.constructedClass} ${te.rank.constructedLevel}  (${te.rank.constructedMatchesWon}-${te.rank.constructedMatchesLost})`);
        } else if (te.kind === 'boardChanged' && checkLibrary) {
          const lib = tracker.library();
          if (lib) {
            libChecks++;
            if (lib.discrepancy !== 0) {
              libMismatches++;
              if (verbose) console.log(`  library mismatch G${te.game.gameNumber} T${te.game.turns}: size ${lib.size}, tracked ${lib.size + lib.discrepancy}`);
            }
          }
        } else if (verbose && te.kind === 'oppCardSeen') {
          console.log(`  [G${te.game.gameNumber} T${te.turn}] opponent revealed ${name(te.grpId)}`);
        }
      }
    }
  }
}

const open = tracker.currentMatch;
if (open && open.outcome === null && open.endedAt === null) {
  console.log('\n(match in progress at end of log)');
  printMatch(open);
}
console.log(`\nRank snapshots:\n  ${ranks.join('\n  ') || '—'}`);
if (checkLibrary) console.log(`\nLibrary consistency: ${libChecks - libMismatches}/${libChecks} board states consistent`);
