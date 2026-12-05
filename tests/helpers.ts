import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { LogParser } from '../src/core/log/parser';
import type { LogEvent } from '../src/core/log/types';
import { MatchTracker, type MatchTrackerOptions, type TrackerEvent } from '../src/core/match/tracker';

export function fixtureLines(name: string): string[] {
  return gunzipSync(readFileSync(join(import.meta.dirname, 'fixtures', name))).toString('utf8').split('\n');
}

export function parseLines(lines: string[]): LogEvent[] {
  const p = new LogParser();
  return lines.flatMap((l) => p.feed(l));
}

export function runTracker(lines: string[], opts?: MatchTrackerOptions, onEvent?: (e: TrackerEvent, t: MatchTracker) => void) {
  const p = new LogParser();
  const t = new MatchTracker(opts);
  const events: TrackerEvent[] = [];
  for (const l of lines) {
    for (const ev of p.feed(l)) {
      for (const te of t.handle(ev)) {
        events.push(te);
        onEvent?.(te, t);
      }
    }
  }
  return { tracker: t, events };
}

/** Lunarch Veteran's disturb back face (Luminous Phantom) -> front face. */
export const testFrontFace = (id: number) => (id === 78355 ? 78354 : id);
