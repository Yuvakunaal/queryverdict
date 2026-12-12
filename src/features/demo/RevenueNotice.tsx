import type { WalkthroughState } from '../../app/walkthrough';
import type { RevenueStep } from '../../demo/revenue';
import type { EngineSnapshot } from '../../stores/engineStore';
import { Button } from '../../ui/Button';
import { EngineWait } from './DemoNotice';

/** While the revenue example waits for the engine and its tables, or when it could not open. */
export function RevenueNotice({ state, engine, onRetry, onDismiss }: { state: WalkthroughState; engine: Pick<EngineSnapshot, 'state' | 'download'>; onRetry(step: RevenueStep): void; onDismiss(): void }) {
  if (state.status !== 'loading' && state.status !== 'failed') return null;
  const failed = state.status === 'failed';
  return (
    <section className="recovery-notice demo-notice" data-tone={failed ? 'warning' : 'neutral'} aria-labelledby="revenue-notice-title">
      <h2 id="revenue-notice-title" className="recovery-title">{failed ? 'Revenue example not opened' : 'Loading the revenue example'}</h2>
      {failed ? <p>{state.message}</p> : null}
      {!failed && engine.state.kind === 'starting' ? <EngineWait download={engine.download} /> : null}
      {failed ? null : <p>Creating the small synthetic practice shop in its own folder, practice_shop. Your other folders and worksheets are not changed.</p>}
      {failed ? (
        <p className="recovery-actions">
          <Button className="btn-small" onClick={() => onRetry(state.step)}>Try again</Button>
          <Button className="btn-small" variant="quiet" onClick={onDismiss}>Dismiss</Button>
        </p>
      ) : null}
    </section>
  );
}
