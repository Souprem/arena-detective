import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';

export function defaultLogDir(): string {
  return join(homedir(), 'Library/Logs/Wizards Of The Coast/MTGA');
}

export interface TailCursor {
  inode: number;
  offset: number;
}

export interface LogTailerOptions {
  path: string;
  onLine: (line: string) => void;
  /** Called after each poll that consumed data, with the new cursor (persist it to resume). */
  onCursor?: (c: TailCursor) => void;
  /** Called when the file was truncated or replaced (Arena restarted). */
  onReset?: () => void;
  start?: TailCursor | null;
  intervalMs?: number;
}

/**
 * Polls Player.log for appended data. Polling is more dependable than fs.watch on macOS for
 * files appended by another process, and costs one stat() per interval.
 * Arena truncates/replaces Player.log on launch; we detect that by inode change or shrink.
 */
export class LogTailer {
  private cursor: TailCursor | null;
  private carry = '';
  private decoder = new StringDecoder('utf8');
  private timer: NodeJS.Timeout | null = null;
  private readonly buf = Buffer.allocUnsafe(1 << 20);

  constructor(private readonly opts: LogTailerOptions) {
    this.cursor = opts.start ?? null;
  }

  start(): void {
    this.poll();
    this.timer = setInterval(() => this.poll(), this.opts.intervalMs ?? 250);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One read pass; public for tests. */
  poll(): void {
    let st;
    try {
      st = statSync(this.opts.path);
    } catch {
      return; // Log not there yet (Arena never launched).
    }
    if (!this.cursor || this.cursor.inode !== st.ino || st.size < this.cursor.offset) {
      if (this.cursor) this.opts.onReset?.();
      this.cursor = { inode: st.ino, offset: 0 };
      this.carry = '';
      this.decoder = new StringDecoder('utf8');
    }
    if (st.size === this.cursor.offset) return;

    const fd = openSync(this.opts.path, 'r');
    try {
      let off = this.cursor.offset;
      while (off < st.size) {
        const n = readSync(fd, this.buf, 0, Math.min(this.buf.length, st.size - off), off);
        if (n <= 0) break;
        off += n;
        this.consume(this.decoder.write(this.buf.subarray(0, n)));
      }
      this.cursor = { inode: st.ino, offset: off };
    } finally {
      closeSync(fd);
    }
    // Report the offset of the last complete line, so a resumed tailer re-reads the partial one.
    this.opts.onCursor?.({ inode: st.ino, offset: this.cursor.offset - Buffer.byteLength(this.carry) });
  }

  private consume(chunk: string) {
    const text = this.carry + chunk;
    const lines = text.split(/\r?\n/);
    this.carry = lines.pop() ?? '';
    for (const l of lines) this.opts.onLine(l);
  }
}

/** Read a whole log file line by line (for backfill and replay). */
export async function* readLogLines(path: string): AsyncGenerator<string> {
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) yield line;
}
