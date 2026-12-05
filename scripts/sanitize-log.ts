/**
 * Produce a privacy-safe, trimmed copy of a Player.log for use as a test fixture.
 *
 *   npm run sanitize-log -- <in.log> <out.log.gz> [--match <matchId-prefix>]
 *
 * - Drops Unity stack-trace noise and any line mentioning Steam or a home directory.
 * - Replaces account ids, session ids, player names and screen names with placeholders.
 * - With --match, keeps only the lines from the deck selection before that match to its end.
 * - Fails if any original identifier survives.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const [input, output, ...rest] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: sanitize-log <in.log> <out.log.gz> [--match <matchId-prefix>]');
  process.exit(1);
}
const matchPrefix = rest[rest.indexOf('--match') + 1];
const text = readFileSync(input, 'utf8');

// 1. Collect identifiers to scrub.
const ids = new Map<string, string>();
const add = (value: string | undefined, placeholder: string) => {
  if (value && value.length > 2 && !ids.has(value)) ids.set(value, placeholder);
};
let n = 0;
for (const m of text.matchAll(/"userId":\s*"([^"]+)"[^}]*?"playerName":\s*"([^"]*)"/g)) {
  n++;
  add(m[1], `USER${n}ID000000000000000000`.slice(0, 26));
  add(m[2], `Player${n}`);
}
for (const m of text.matchAll(/"(?:clientId|screenName|personaId|accountId|displayName)":\s*"([^"]+)"/g)) add(m[1], 'REDACTED');
for (const m of text.matchAll(/"sessionId":\s*"([^"]+)"/g)) add(m[1], '00000000-0000-0000-0000-000000000000');

// 2. Keep only lines the parser can use.
const NOISE = /^(UnityEngine\.|System\.|Wotc\.|Wizards\.|Core\.|PAPA:|MatchManager|FrontDoor|<\w|\w+:\w|\(Filename)/;
let lines = text.split(/\r?\n/).filter((l) => !/steam ?id|steam_api|steamclient|minidump|\/Users\//i.test(l) && !NOISE.test(l) && l.trim() !== '');

if (matchPrefix) {
  const first = lines.findIndex((l) => l.includes(`"matchId": "${matchPrefix}`));
  const last = lines.findLastIndex((l) => l.includes(matchPrefix) && l.includes('MatchCompleted'));
  if (first < 0 || last < 0) throw new Error(`match ${matchPrefix} not found or incomplete`);
  // Back up to the EventSetDeck / auth lines that precede the match.
  let start = first;
  for (let i = first; i >= 0; i--) {
    if (/==> EventSetDeckV\d|==> EventJoin/.test(lines[i]!)) start = i;
    if (lines[i]!.includes('MatchCompleted')) break;
  }
  const auth = lines.findLastIndex((l, i) => i < first && l.includes('"authenticateResponse"'));
  const head = auth >= 0 ? lines.slice(auth - 1, auth + 1) : [];
  lines = [...head, ...lines.slice(Math.min(start - 1, first), last + 1)];
}

// 3. Scrub.
let out = lines.join('\n') + '\n';
const sorted = [...ids.entries()].sort((a, b) => b[0].length - a[0].length);
for (const [orig, repl] of sorted) out = out.split(orig).join(repl);
for (const orig of ids.keys()) {
  if (out.includes(orig)) throw new Error(`identifier survived sanitization: ${orig.slice(0, 4)}…`);
}

writeFileSync(output, output.endsWith('.gz') ? gzipSync(out) : out);
console.log(`wrote ${output}: ${lines.length} lines, ${ids.size} identifiers scrubbed`);
