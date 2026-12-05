import { useEffect, useRef, useState } from 'react';
import type { RankPoint } from '../../../shared/ipc';
import { rankLabel } from './format';

const TIERS = ['Bronze', 'Silver', 'Gold', 'Plat', 'Diamond', 'Mythic'];

/**
 * Rank over time as a thin step line. Y is the rank score (4 units per class), with dashed
 * gridlines at class boundaries; X is snapshot order (time gaps between sessions are noise).
 */
export function RankChart({ points, height = 140 }: { points: Array<RankPoint & { score: number }>; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length === 0]);
  if (points.length === 0) return <div ref={ref} className="muted" style={{ height, display: 'grid', placeItems: 'center' }}>No rank snapshots yet</div>;
  const H = height;
  const pad = { l: 64, r: 12, t: 14, b: 10 };
  const scores = points.map((p) => p.score);
  const lo = Math.max(0, Math.floor(Math.min(...scores) - 1));
  const hi = Math.min(28, Math.ceil(Math.max(...scores) + 1));
  const x = (i: number) => pad.l + (points.length === 1 ? 0.5 : i / (points.length - 1)) * (W - pad.l - pad.r);
  const y = (s: number) => pad.t + (1 - (s - lo) / Math.max(1, hi - lo)) * (H - pad.t - pad.b);
  let d = `M${x(0)},${y(scores[0]!)}`;
  for (let i = 1; i < points.length; i++) d += ` H${x(i)} V${y(scores[i]!)}`;
  const last = points.at(-1)!;
  // One gridline per rank level (score s = class*4 + (4 - level)); class boundaries are dashed.
  const gridlines: Array<{ s: number; label: string; major: boolean }> = [];
  for (let s = Math.ceil(lo); s <= Math.floor(hi); s++) {
    const cls = Math.floor(s / 4);
    if (cls >= TIERS.length) continue;
    const label = TIERS[cls] === 'Mythic' ? (s % 4 === 0 ? 'Mythic' : '') : `${TIERS[cls]} ${4 - (s % 4)}`;
    if (label) gridlines.push({ s, label, major: s % 4 === 0 });
  }
  return (
    <div ref={ref}>
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: 'block' }}>
      {gridlines.map((g) => (
        <g key={g.s}>
          <line x1={pad.l} x2={W - pad.r} y1={y(g.s)} y2={y(g.s)} stroke={g.major ? 'var(--border-dashed)' : 'var(--border)'} strokeDasharray={g.major ? '3 4' : undefined} />
          <text x={pad.l - 8} y={y(g.s) + 3} textAnchor="end" fill="var(--text-3)" fontFamily="var(--font-mono)" fontSize="10">
            {g.label}
          </text>
        </g>
      ))}
      <path d={d} fill="none" stroke="var(--text-2)" strokeWidth="1.5" />
      <circle cx={x(points.length - 1)} cy={y(last.score)} r="4" fill="var(--accent)" />
      <circle cx={x(points.length - 1)} cy={y(last.score)} r="8" fill="none" stroke="var(--accent)" strokeOpacity="0.35" />
      <text x={x(points.length - 1) - 10} y={y(last.score) - 10} textAnchor="end" fill="var(--text)" fontFamily="var(--font-mono)" fontSize="10">
        {rankLabel(last)}
      </text>
    </svg>
    </div>
  );
}
