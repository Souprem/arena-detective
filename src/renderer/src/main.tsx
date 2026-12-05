import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { LiveStatus, RendererApi } from '../../shared/ipc';

declare global {
  interface Window {
    api: RendererApi;
  }
}

/** Placeholder until the real UI (M3+) is designed: shows pipeline status only. */
function App() {
  const [status, setStatus] = useState<LiveStatus | null>(null);
  useEffect(() => {
    window.api.getStatus().then(setStatus);
    return window.api.onStatus(setStatus);
  }, []);
  return (
    <main style={{ fontFamily: 'system-ui', padding: 24 }}>
      <h1>Arena Detective</h1>
      <pre>{status ? JSON.stringify(status, null, 2) : 'Loading…'}</pre>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
