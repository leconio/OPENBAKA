import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { createRoot } from 'react-dom/client';
import { HostProvider, useHost, type HostApi } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { Shell } from '../components/shell.js';
import { Button } from '../components/button.js';

function BootSplash() {
  return (
    <div className="boot boot-splash" role="status">
      <span className="boot-mark" aria-hidden="true" />
      <span className="boot-status visually-hidden">{tr('desktop.startingKakabaka')}</span>
    </div>
  );
}

function StartupError({ message }: { message: string }) {
  const host = useHost();
  return (
    <section className="boot boot-error" role="alert">
      <h1>OPENBAKA</h1>
      <p>{message}</p>
      <Button
        label={tr('desktop.restoreService')}
        icon="refresh"
        variant="primary"
        data-testid="recoverHost"
        onClick={() => void host.recoverHost().catch((error) => host.reportError(error))}
      />
    </section>
  );
}

export function App() {
  const snapshot = useHostStore((state) => state.snapshot);
  const startupError = useUiStore((state) => state.startupError);
  const ready = !!snapshot?.settings;
  if (!ready) {
    const message = startupError || snapshot?.startupError || '';
    return message ? <StartupError message={message} /> : <BootSplash />;
  }
  return <Shell />;
}

export function mountApp(host: HostApi) {
  const container = document.getElementById('app');
  if (!container) return;
  createRoot(container).render(
    <HostProvider host={host}>
      <App />
    </HostProvider>,
  );
}
