import 'mana-font/css/mana.css';

const WUBRG = 'WUBRG';

/** The colors in a mana cost, in WUBRG order ("" for colorless). */
export function manaColors(mana: string[] = []): string {
  return WUBRG.split('').filter((c) => mana.some((s) => s.split('/').includes(c))).join('');
}

/**
 * One mana symbol (Andrew Gioia's Mana font): "G", "2", "X", "G/W" (hybrid), "2/B", "G/P"
 * (Phyrexian), "G/W/P". Arena writes hybrids in the same color order the font names them.
 */
export function ManaSymbol({ sym }: { sym: string }) {
  return <i className={`ms ms-cost ms-${sym.toLowerCase().replace(/\//g, '')}`} title={`{${sym}}`} />;
}

/** A mana cost as real mana symbols. */
export function ManaCost({ mana }: { mana?: string[] }) {
  if (!mana?.length) return null;
  return (
    <span className="mana">
      {mana.map((sym, i) => (
        <ManaSymbol key={i} sym={sym} />
      ))}
    </span>
  );
}

/** A deck's or archetype's colors ("WU", "" for colorless) as mana symbols. */
export function ColorSymbols({ colors, className }: { colors: string; className?: string }) {
  return (
    <span className={`color-syms ${className ?? ''}`} title={colors || 'Colorless'}>
      {(colors ? [...colors] : ['C']).map((c) => <ManaSymbol key={c} sym={c} />)}
    </span>
  );
}
