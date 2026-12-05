/**
 * Minimal robots.txt parser (RFC 9309 semantics):
 * - groups are selected by the most specific matching user-agent product token, falling back to `*`;
 *   all groups naming the selected agent are merged (sites often have several `User-agent: *` blocks);
 * - longest matching rule wins, `Allow` wins ties; `*` wildcards and a trailing `$` anchor are supported;
 * - `Crawl-delay` (non-standard) is surfaced so the fetcher can respect it.
 */

interface Rule {
  allow: boolean;
  pattern: string;
  re: RegExp;
}

interface Group {
  agents: string[];
  rules: Rule[];
  crawlDelay: number | null;
}

export interface RobotsPolicy {
  isAllowed(pathAndQuery: string): boolean;
  /** Crawl-delay in seconds for the selected group, if any. */
  crawlDelay: number | null;
}

export const ALLOW_ALL: RobotsPolicy = { isAllowed: () => true, crawlDelay: null };
export const DISALLOW_ALL: RobotsPolicy = { isAllowed: () => false, crawlDelay: null };

function compile(pattern: string): RegExp {
  let anchored = false;
  let p = pattern;
  if (p.endsWith('$')) {
    anchored = true;
    p = p.slice(0, -1);
  }
  const body = p
    .split('*')
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp('^' + body + (anchored ? '$' : ''));
}

function parseGroups(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue; // rules before any user-agent line are ignored
    if (key === 'allow' || key === 'disallow') {
      // An empty Disallow means "allow everything"; it adds no rule.
      if (!value) continue;
      current.rules.push({ allow: key === 'allow', pattern: value, re: compile(value) });
    } else if (key === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return groups;
}

/** Product token of a User-Agent string, e.g. "ArenaDetective/0.1 (...)" -> "arenadetective". */
export function productToken(userAgent: string): string {
  return (userAgent.trim().split(/[/\s]/)[0] ?? '').toLowerCase();
}

export function parseRobots(text: string, userAgent: string): RobotsPolicy {
  const token = productToken(userAgent);
  const groups = parseGroups(text);
  let selected = groups.filter((g) => g.agents.some((a) => a !== '*' && a === token));
  if (!selected.length) selected = groups.filter((g) => g.agents.includes('*'));
  if (!selected.length) return ALLOW_ALL;

  const rules = selected.flatMap((g) => g.rules);
  const delays = selected.map((g) => g.crawlDelay).filter((d): d is number => d !== null);
  return {
    crawlDelay: delays.length ? Math.max(...delays) : null,
    isAllowed(pathAndQuery: string): boolean {
      let path = pathAndQuery || '/';
      try {
        path = decodeURIComponent(path);
      } catch {
        /* keep the raw path */
      }
      let best: Rule | null = null;
      for (const r of rules) {
        if (!r.re.test(path) && !r.re.test(pathAndQuery)) continue;
        if (
          !best ||
          r.pattern.length > best.pattern.length ||
          (r.pattern.length === best.pattern.length && r.allow && !best.allow)
        ) {
          best = r;
        }
      }
      return best ? best.allow : true;
    },
  };
}
