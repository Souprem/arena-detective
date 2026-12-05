import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { RendererApi } from '../../shared/ipc';
import { App } from './app/App';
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

// One bundle, three windows: ?view=app | library | opponent
const view = new URLSearchParams(location.search).get('view') ?? 'app';
if (view !== 'app') document.body.classList.add('overlay');
if (view === 'preview') import('./overlay/overlay.css');
document.title = view === 'app' || view === 'badge' ? 'Arena Detective' : view === 'library' ? 'Library' : 'Opponent';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {view === 'preview' ? (
      <PreviewWindow />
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
