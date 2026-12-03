import { useRef, useState } from 'react';
import { CheckCircle2, CircleDashed, FlaskConical, Link2, Save, X, XCircle } from 'lucide-react';
import type { OpenedCase } from '../../app/caseLink';
import type { Verification, VerificationStatus } from '../../core/cases/verification';
import { folderLabel } from '../../core/query/folderGuard';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';

export interface CaseBannerProps {
  readonly opened: OpenedCase;
  readonly verification: Verification | null;
  readonly verifying: boolean;
  readonly engineReady: boolean;
  /** Open the reproduction details now (after Open and reproduce). */
  readonly showDetails?: boolean;
  onDetailsShown?(): void;
  onVerify(): void;
  onKeep(): void;
  onClose(): void;
}

const STATUS: Record<VerificationStatus, { label: string; tone: string }> = {
  'not-verified': { label: 'Not yet verified', tone: 'neutral' },
  reproduced: { label: 'Reproduced', tone: 'success' },
  'partially-reproduced': { label: 'Partially reproduced', tone: 'warning' },
  'not-reproduced': { label: 'Not reproduced', tone: 'violation' },
  inconclusive: { label: 'Inconclusive', tone: 'neutral' },
};

/**
 * The open shared case (P-139): where it lives, that changes affect the copy only, and its
 * actions. For an investigation, Reproduce runs the app's own analysis here and compares the
 * measured values with the reported ones.
 */
export function CaseBanner({ opened, verification, verifying, engineReady, showDetails, onDetailsShown, onVerify, onKeep, onClose }: CaseBannerProps) {
  const [showingLocal, setShowing] = useState(false);
  const showing = showingLocal || !!showDetails;
  const opener = useRef<HTMLButtonElement>(null);
  const inv = opened.header.investigation;
  const st = verification ? STATUS[verification.status] : null;
  return (
    <div className="cb-banner" role="region" aria-label="Shared case">
      <span className="cb-icon" aria-hidden="true">{inv ? <FlaskConical size={16} /> : <Link2 size={16} />}</span>
      <p className="cb-text">
        <strong>{opened.header.title || 'Shared case'}</strong> is open in the folder <span className="mono">{folderLabel(opened.folder)}</span>. Changes affect your copy only{opened.kept ? '; it is kept in this browser' : ''}.
      </p>
      {inv ? (
        <>
          {st ? <button type="button" ref={opener} className="cb-status" data-tone={st.tone} onClick={() => setShowing(true)}>{st.label}</button> : null}
          <Button className="btn-small" variant={verification ? 'secondary' : 'primary'} onClick={() => {
            onVerify();
            setShowing(true);
          }} disabled={verifying || !engineReady}>{verifying ? 'Reproducing…' : verification ? 'Reproduce again' : 'Reproduce investigation'}</Button>
        </>
      ) : null}
      {!opened.kept ? <Button className="btn-small" onClick={onKeep}><Save size={14} aria-hidden="true" /> Keep in this browser</Button> : null}
      <Button className="btn-small" variant="quiet" onClick={onClose}><X size={14} aria-hidden="true" /> Close case</Button>
      {inv ? (
        <Dialog open={showing} title="Reproduction" onClose={() => {
          setShowing(false);
          onDetailsShown?.();
        }} returnFocus={opener} wide>
          {verifying && !verification ? <p aria-busy="true">Analyzing the shared query in this folder…</p> : verification ? (
            <>
              <p className="cb-verdict" data-tone={STATUS[verification.status].tone}>
                {verification.status === 'reproduced' ? <CheckCircle2 size={18} aria-hidden="true" /> : verification.status === 'not-reproduced' ? <XCircle size={18} aria-hidden="true" /> : <CircleDashed size={18} aria-hidden="true" />}
                <strong>{STATUS[verification.status].label}.</strong> {verification.reason}
              </p>
              <table className="cv-table cb-compare">
                <thead><tr><th scope="col">Measurement</th><th scope="col" className="num">Reported</th><th scope="col" className="num">Measured here</th><th scope="col">Same</th></tr></thead>
                <tbody>
                  {verification.checks.map((c) => (
                    <tr key={c.key} data-match={c.matches || undefined}>
                      <th scope="row">{c.label}</th>
                      <td className="num mono">{c.reported}</td>
                      <td className="num mono">{c.measured ?? 'Not measured'}</td>
                      <td>{c.matches ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">Reported values come from the sender. Measured values come from Analyze in this browser, on the shared data. The full analysis is in the Verdict tab.</p>
            </>
          ) : <p>Not yet verified.</p>}
          <div className="dialog-actions"><Button onClick={() => {
            setShowing(false);
            onDetailsShown?.();
          }}>Close</Button></div>
        </Dialog>
      ) : null}
    </div>
  );
}
