import { useRef, type RefObject } from 'react';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import type { DemoImpact } from './model';

export interface DemoDialogProps {
  /** The impact to confirm, or null when the dialog is closed. */
  readonly impact: DemoImpact | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly returnFocus: RefObject<HTMLElement | null>;
}

/**
 * Confirmation before the demo replaces anything (UI_SPECIFICATION §2 "Replacing an active
 * workspace"; DESIGN_SYSTEM §5): it lists what would be replaced and what stays, with Cancel as
 * the initial focus. Cancel changes nothing.
 */
export function DemoDialog({ impact, onCancel, onConfirm, returnFocus }: DemoDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={impact !== null} title="Load the demo?" onClose={onCancel} initialFocus={cancel} returnFocus={returnFocus}>
      {impact ? (
        <>
          <p className="dialog-text">The demo adds two small synthetic session tables, orders and customers, puts an example query in the editor and declares an example expectation. Nothing runs until you choose Run SQL or Analyze.</p>
          {impact.changes.length ? (
            <>
              <p className="dialog-text demo-impact-head">Loading the demo changes this workspace:</p>
              <ul className="demo-impact">
                {impact.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </>
          ) : null}
          {impact.kept.length ? (
            <ul className="demo-impact demo-kept" aria-label="What stays">
              {impact.kept.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : null}
          <div className="dialog-actions">
            <Button ref={cancel} onClick={onCancel}>
              Cancel
            </Button>
            <Button variant={impact.replacesUserWork ? 'destructive' : 'primary'} onClick={onConfirm}>
              {impact.replacesUserWork ? 'Replace and load demo' : 'Load demo'}
            </Button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}
