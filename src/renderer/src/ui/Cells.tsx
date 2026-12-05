/** Game results as small squares: win, loss, or not played. */
export function GameCells({ games, slots = 3 }: { games: Array<{ outcome: string | null }>; slots?: number }) {
  return (
    <span className="cells">
      {Array.from({ length: Math.max(slots, games.length) }, (_, i) => {
        const o = games[i]?.outcome;
        return <i key={i} className={o === 'win' ? 'w' : o === 'loss' ? 'l' : ''} />;
      })}
    </span>
  );
}

/** Copies left (bright) out of copies in the deck. */
export function Ticks({ on, total }: { on: number; total: number }) {
  return (
    <span className="ticks">
      {Array.from({ length: Math.min(total, 8) }, (_, i) => (
        <i key={i} className={i < on ? 'on' : ''} />
      ))}
    </span>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {options.map(([v, label]) => (
        <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}
