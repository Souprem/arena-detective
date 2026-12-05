import type { WinLoss } from '../../../shared/ipc';

export const pct = (x: number | null | undefined, digits = 0) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(digits)}`);
export const record = (w: WinLoss) => `${w.wins}–${w.losses}`;

export function timeAgo(ts: number | null, now = Date.now()): string {
  if (!ts) return 'never';
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function clock(ts: number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? t : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${t}`;
}

export const formatLabel = (f: string) => (f === 'pioneer' ? 'Pioneer' : f === 'standard' ? 'Standard' : 'Unknown');

export function rankLabel(r: { class: string; level: number; percentile: number | null; leaderboard: number | null } | null): string {
  if (!r) return '—';
  if (r.class === 'Mythic') return r.leaderboard ? `Mythic #${r.leaderboard}` : r.percentile !== null ? `Mythic ${r.percentile.toFixed(0)}%` : 'Mythic';
  return `${r.class === 'Platinum' ? 'Plat' : r.class} ${r.level}`;
}
