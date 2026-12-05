import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LogTailer, type TailCursor } from '../src/core/log/tailer';

describe('LogTailer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ad-tail-'));
  const path = join(dir, 'Player.log');
  afterEach(() => rmSync(path, { force: true }));

  it('emits complete lines only and resumes partial lines', () => {
    const lines: string[] = [];
    const t = new LogTailer({ path, onLine: (l) => lines.push(l) });
    writeFileSync(path, 'a\nb\npart');
    t.poll();
    expect(lines).toEqual(['a', 'b']);
    appendFileSync(path, 'ial\nc\n');
    t.poll();
    expect(lines).toEqual(['a', 'b', 'partial', 'c']);
  });

  it('decodes multi-byte UTF-8 split across reads', () => {
    const lines: string[] = [];
    const t = new LogTailer({ path, onLine: (l) => lines.push(l) });
    const bytes = Buffer.from('名前\n', 'utf8');
    writeFileSync(path, bytes.subarray(0, 2));
    t.poll();
    appendFileSync(path, bytes.subarray(2));
    t.poll();
    expect(lines).toEqual(['名前']);
  });

  it('restarts from the beginning when the file is replaced or truncated', () => {
    const lines: string[] = [];
    let resets = 0;
    const t = new LogTailer({ path, onLine: (l) => lines.push(l), onReset: () => resets++ });
    writeFileSync(path, 'old1\nold2\n');
    t.poll();
    renameSync(path, join(dir, 'Player-prev.log'));
    writeFileSync(path, 'new\n');
    t.poll();
    expect(lines).toEqual(['old1', 'old2', 'new']);
    expect(resets).toBe(1);
  });

  it('reports a resumable cursor that excludes the partial line', () => {
    let cursor: TailCursor | null = null;
    const t = new LogTailer({ path, onLine: () => {}, onCursor: (c) => (cursor = c) });
    writeFileSync(path, 'done\nhalf');
    t.poll();
    expect(cursor!.offset).toBe(5);
    const resumed: string[] = [];
    appendFileSync(path, 'way\n');
    new LogTailer({ path, start: cursor, onLine: (l) => resumed.push(l) }).poll();
    expect(resumed).toEqual(['halfway']);
  });
});
