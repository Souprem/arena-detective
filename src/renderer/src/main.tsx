import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { RendererApi } from '../../shared/ipc';
import { App } from './app/App';
import { Flyout } from './overlay/Flyout';
import { LibraryOverlay } from './overlay/LibraryOverlay';
import { Badge } from './overlay/Badge';
import { OpponentOverlay } from './overlay/OpponentOverlay';
import { CardPreviewHost, OverlayPreviewBridge, PreviewWindow } from './ui/CardPreview';
import './styles.css';

declare global {
  interface Window {
    api: RendererApi;
  }
}

// One bundle, several windows: ?view=app | library | opponent | badge | preview | flyout-lands | flyout-side
const view = new URLSearchParams(location.search).get('view') ?? 'app';
if (view !== 'app') {
  document.body.classList.add('overlay');
  // Card rows put the name above the mana cost when the Settings page says so.
  const applyPrefs = (p: { costOnTop: boolean }) => document.body.classList.toggle('name-top', !p.costOnTop);
  window.api.getOverlayPrefs().then(applyPrefs);
  window.api.onOverlayPrefs(applyPrefs);
}
if (view === 'preview' || view.startsWith('flyout-')) import('./overlay/overlay.css');
document.title = view === 'app' || view === 'badge' ? 'Arena Detective' : view === 'library' ? 'Library' : 'Opponent';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {view === 'preview' ? (
      <PreviewWindow />
    ) : view === 'flyout-lands' || view === 'flyout-side' ? (
      <Flyout which={view === 'flyout-lands' ? 'lands' : 'side'} />
    ) : view === 'badge' ? (
      <Badge />
    ) : view === 'library' || view === 'opponent' ? (
      <>
        {view === 'library' ? <LibraryOverlay /> : <OpponentOverlay />}
        <OverlayPreviewBridge kind={view} />
      </>
    ) : (
      <>
        <App />
        <CardPreviewHost />
      </>
    )}
  </StrictMode>,
);
