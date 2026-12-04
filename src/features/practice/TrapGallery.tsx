import { useRef, useState, useSyncExternalStore } from 'react';
import { PRACTICE_FOLDER, TRAPS } from '../../demo/practice';
import type { EngineRuntime } from '../../app/bootstrap';
import type { Studio } from '../../app/studio';
import { openTrap } from '../../app/practice';
import type { WorkspaceStore } from '../../stores/workspaceStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import '../../styles/practice.css';

/** The trap gallery (P-140): common mistakes on a small synthetic shop, each with its fix. */
export function TrapGallery({ runtime, studio, workspace }: { runtime: EngineRuntime; studio: Studio; workspace: WorkspaceStore }) {
  const open = useSyncExternalStore(studio.ui.subscribe, studio.ui.getSnapshot).practice;
  const engine = useSyncExternalStore(runtime.engine.subscribe, runtime.engine.getSnapshot);
  const ready = engine.state.kind === 'ready' || engine.state.kind === 'busy';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const close = () => {
    setError(null);
    studio.ui.setPractice(false);
  };
  const go = (id: string, variant: 'broken' | 'fixed') => {
    const trap = TRAPS.find((t) => t.id === id);
    if (!trap) return;
    setBusy(true);
    setError(null);
    openTrap(runtime, studio, workspace, trap, variant).then(
      () => {
        setBusy(false);
        close();
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  return (
    <Dialog open={open} title="Practice traps" onClose={close} returnFocus={opener} size="xl">
      <p className="muted">
        Common mistakes that run without an error, on a small synthetic shop with real-world mess. Opening one loads the data into the folder <span className="mono">{PRACTICE_FOLDER}</span> (your other folders are not touched) and runs the checks.
      </p>
      {error ? <p role="alert" className="field-error">{error}</p> : null}
      <ul className="trap-list">
        {TRAPS.map((t) => (
          <li key={t.id} className="trap">
            <Badge tone="neutral">{t.tag}</Badge>
            <h3>{t.title}</h3>
            <p>{t.why}</p>
            <div className="trap-actions">
              <Button className="btn-small" variant="primary" disabled={busy || !ready} onClick={() => go(t.id, 'broken')} aria-label={`Open the broken query: ${t.title}`}>Broken query</Button>
              <Button className="btn-small" disabled={busy || !ready} onClick={() => go(t.id, 'fixed')} aria-label={`Open the fix: ${t.title}`}>The fix</Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        <Button onClick={close}>Close</Button>
      </div>
    </Dialog>
  );
}
