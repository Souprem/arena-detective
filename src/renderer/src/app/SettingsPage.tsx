import type { ReactNode } from 'react';
import type { OverlaySort } from '../../../shared/ipc';
import { Segmented } from '../ui/Cells';
import { useOverlayPrefs } from '../ui/hooks';

/** App settings. Changes save at once and reach open overlays live. */
export function SettingsPage() {
  const prefs = useOverlayPrefs();
  return (
    <section className="card panel">
      <div className="panel-head">
        <span className="label">Overlay</span>
      </div>
      <div className="settings">
        <Setting title="Card order" hint="How the library and opponent lists are sorted. Lands stay in their own row in the library panel.">
          <Segmented<OverlaySort>
            value={prefs.sort}
            options={[['type', 'Type, then mana value'], ['cmc', 'Mana value']]}
            onChange={(sort) => window.api.setOverlayPrefs({ sort })}
          />
        </Setting>
        <Setting title="Card rows" hint="Which line comes first in each card row.">
          <Segmented<'cost' | 'name'>
            value={prefs.costOnTop ? 'cost' : 'name'}
            options={[['cost', 'Mana cost on top'], ['name', 'Name on top']]}
            onChange={(v) => window.api.setOverlayPrefs({ costOnTop: v === 'cost' })}
          />
        </Setting>
      </div>
    </section>
  );
}

function Setting({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="setting">
      <div>
        <div className="setting-title">{title}</div>
        <div className="muted hint">{hint}</div>
      </div>
      {children}
    </div>
  );
}
