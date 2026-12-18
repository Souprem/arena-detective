/**
 * Archetype name normalization across MTGGoldfish, MTGTop8 and mtgdecks.net.
 *
 * Sites disagree on naming ("Rakdos Midrange" / "BR Midrange" / "B/R Midrange", "Mono-Red Aggro" /
 * "Mono Red Aggro" / "Red Deck Wins"). We reduce a raw name to a comparison key in which color
 * words become a WUBRG code, then group raw names by key. Explicit aliases (seeded below or
 * added by the user) map keys whose names differ beyond colors.
 */

const COLOR_WORDS: Record<string, string> = {
  white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G',
  azorius: 'WU', dimir: 'UB', rakdos: 'BR', gruul: 'RG', selesnya: 'GW',
  orzhov: 'WB', izzet: 'UR', golgari: 'BG', boros: 'RW', simic: 'GU',
  esper: 'WUB', grixis: 'UBR', jund: 'BRG', naya: 'RGW', bant: 'GWU',
  abzan: 'WBG', jeskai: 'URW', sultai: 'BGU', mardu: 'RWB', temur: 'GUR',
  // Four-color nicknames used by the sites.
  glint: 'UBRG', dune: 'WBRG', ink: 'WURG', witch: 'WUBG', yore: 'WUBR',
  fivecolor: 'WUBRG',
};

const GUILD_FOR_CODE: Record<string, string> = {
  WU: 'Azorius', UB: 'Dimir', BR: 'Rakdos', RG: 'Gruul', WG: 'Selesnya', WB: 'Orzhov', UR: 'Izzet',
  BG: 'Golgari', WR: 'Boros', UG: 'Simic', WUB: 'Esper', UBR: 'Grixis', BRG: 'Jund', WRG: 'Naya',
  WUG: 'Bant', WBG: 'Abzan', WUR: 'Jeskai', UBG: 'Sultai', WBR: 'Mardu', URG: 'Temur',
  UBRG: '4c', WBRG: '4c', WURG: '4c', WUBG: '4c', WUBR: '4c', WUBRG: '5c',
};

const MONO: Record<string, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
const WUBRG = 'WUBRG';
const SMALL_WORDS = new Set(['to', 'of', 'and', 'the', 'in', 'on']);
const sortColors = (s: string) => [...new Set(s)].sort((a, b) => WUBRG.indexOf(a) - WUBRG.indexOf(b)).join('');

/** Words that carry no archetype identity. */
const NOISE = new Set(['deck', 'the', 'a', 'mtgo', 'arena', 'standard', 'pioneer', 'bo3', 'bo1']);

/** Hand-maintained synonyms (key -> key). Extend as new naming disagreements show up. */
const SEED_ALIASES: Record<string, string> = {
  'mono R': 'mono R aggro',
  'mono W': 'mono W aggro',
  'white weenie': 'mono W aggro',
  'mono G': 'mono G aggro',
  'mono B': 'mono B midrange',
  'mono U': 'mono U tempo',
};

/**
 * Comparison key: lowercase words, color words → sorted WUBRG code (uppercase), "mono-red" → "mono R".
 * E.g. "Rakdos Midrange", "B/R Midrange", "Black-Red Midrange" → "BR midrange".
 */
export function archetypeKey(raw: string): string {
  let s = raw
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\bred deck wins\b|\brdw\b/g, 'mono red aggro')
    // "4/5C", "4-5c", "4 or 5 color": four- or five-color piles; grouped with 4c (before the 5c rule
    // below would turn the "5c" half into "4/fivecolor").
    .replace(/\b(4|four)\s*(?:\/|-|or)\s*(5|five)[\s-]?c(olou?r)?\b/g, '4c')
    .replace(/\b(5|five)[\s-]?c(olou?r)?\b/g, 'fivecolor')
    .replace(/\b(4|four)[\s-]?c(olou?r)?\b/g, '4c')
    .replace(/[^a-z0-9/ -]+/g, ' ');
  // "B/R", "w-u", "UR" as a standalone token are color pairs.
  s = s.replace(/\b([wubrg])\s*[/-]\s*([wubrg])(?:\s*[/-]\s*([wubrg]))?\b/g, (_m, a, b, c) => `${a}${b}${c ?? ''}`);
  // Any separators left over ("Mono-Red", "Control/Combo") just split words.
  s = s.replace(/[-/]/g, ' ');
  const colors: string[] = [];
  const rest: string[] = [];
  let mono = false;
  for (const w of s.split(/\s+/).filter(Boolean)) {
    if (w === 'mono') mono = true;
    else if (COLOR_WORDS[w]) colors.push(COLOR_WORDS[w]);
    else if (/^[wubrg]{2,5}$/.test(w)) colors.push(w.toUpperCase());
    else if (!NOISE.has(w)) rest.push(w);
  }
  const code = sortColors(colors.join(''));
  const head = code ? (mono && code.length === 1 ? `mono ${code}` : code) : mono ? 'mono' : '';
  const key = [head, ...rest].filter(Boolean).join(' ');
  return SEED_ALIASES[key] ?? key;
}

/** A readable canonical name for a key: "BR midrange" → "Rakdos Midrange", "mono R aggro" → "Mono-Red Aggro". */
export function displayName(key: string): string {
  const words = key.split(' ');
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === 'mono' && MONO[words[i + 1] ?? '']) {
      out.push(`Mono-${MONO[words[++i]!]}`);
    } else if (/^[WUBRG]+$/.test(w)) {
      out.push(w.length === 1 ? `Mono-${MONO[w]}` : (GUILD_FOR_CODE[w] ?? w));
    } else if (w === '4c' || (i > 0 && SMALL_WORDS.has(w))) {
      out.push(w);
    } else {
      out.push(w.charAt(0).toUpperCase() + w.slice(1));
    }
  }
  return out.join(' ');
}

/**
 * True for a name that is only colors ("BRG", "WU", "Mono-Red", "Dimir"): MTGGoldfish's name for a
 * deck it couldn't place in an archetype, so not an archetype of its own.
 */
export function isColorOnlyName(raw: string): boolean {
  const key = archetypeKey(raw);
  return /^(mono )?[WUBRG]{1,5}$/.test(key) || key === '4c' || key === 'fivecolor';
}
