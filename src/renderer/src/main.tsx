import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { RendererApi } from '../../shared/ipc';
import { App } from './app/App';
import { LibraryOverlay } from './overlay/LibraryOverlay';
import { Badge } from './overlay/Badge';
import { OpponentOverlay } from './overlay/OpponentOverlay';
import { CardPreviewHost } from './ui/CardPreview';
import './styles.css';

declare global {
  interface Window {
    api: RendererApi;
  }
}

// One bundle, three windows: ?view=app | library | opponent
const view = new URLSearchParams(location.search).get('view') ?? 'app';
if (view !== 'app') document.body.classList.add('overlay');
document.title = view === 'app' || view === 'badge' ? 'Arena Detective' : view === 'library' ? 'Library' : 'Opponent';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {view === 'badge' ? <Badge /> : view === 'library' ? <LibraryOverlay /> : view === 'opponent' ? <OpponentOverlay /> : <App />}
    <CardPreviewHost />
  </StrictMode>,
);
