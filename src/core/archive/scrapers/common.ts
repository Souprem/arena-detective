import type { DeckCard } from '../types';

/** Minimal card-name cleanup: trim and collapse whitespace (incl. NBSP). "A // B" is kept as-is. */
export function cleanName(name: string): string {
  return name.replace(/[\s ]+/g, ' ').trim();
}

/** Collapses whitespace in free text (archetype, player, event names); null when empty. */
export function cleanText(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s.replace(/[\s ]+/g, ' ').trim();
  return t || null;
}

/** Decodes entities left over from double-escaped HTML (mtgdecks shows e.g. "Lumra&#039;s Scapeshift"). */
export function decodeResidualEntities(s: string): string {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return named[e.toLowerCase()] ?? m;
  });
}

export function addCard(list: DeckCard[], name: string, qty: number): void {
  const existing = list.find((c) => c.name === name);
  if (existing) existing.qty += qty;
  else list.push({ name, qty });
}

/**
 * Parses a plain-text decklist ("4 Card Name" per line). The sideboard starts after a line reading
 * "Sideboard" (optionally with a colon / count) or, if there is no such header, after the first blank
 * line that follows main-deck cards (MTGO / MTGGoldfish .txt convention).
 */
export function parseDeckText(text: string): { main: DeckCard[]; side: DeckCard[] } {
  const main: DeckCard[] = [];
  const side: DeckCard[] = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const hasHeader = lines.some((l) => /^\s*sideboard\b/i.test(l));
  let inSide = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (!hasHeader && main.length) inSide = true;
      continue;
    }
    if (/^sideboard\b/i.test(line)) {
      inSide = true;
      continue;
    }
    if (/^(deck|main ?deck|companion|commander)\s*:?\s*$/i.test(line)) continue;
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(line);
    if (!m) continue;
    const qty = Number(m[1]);
    const name = cleanName(m[2]!);
    if (!qty || !name) continue;
    addCard(inSide ? side : main, name, qty);
  }
  return { main, side };
}

/** "02/12/26" (DD/MM/YY) -> "2026-12-02". */
export function dmyToIso(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return null;
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return `${year}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

/** ISO "YYYY-MM-DD" -> [y, m, d]. */
export function isoParts(iso: string): [string, string, string] {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) throw new Error(`Expected an ISO date (YYYY-MM-DD), got "${iso}"`);
  return [m[1]!, m[2]!, m[3]!];
}

export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}
