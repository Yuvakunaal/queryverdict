import { useId, type ReactNode } from 'react';
import { AlertTriangle, Database, Download, FileCode2, FlaskConical, FolderOpen, Link2, ShieldCheck, X } from 'lucide-react';
import type { CaseV1 } from '../../core/cases/types';
import { CASE_FILE_EXTENSION, CASE_FILE_MIME } from '../../core/cases/codec';
import type { IncomingCase } from '../../stores/caseStore';
import { Logo } from '../../ui/Logo';
import { Button } from '../../ui/Button';
import { downloadBytes } from '../export/download';
import { formatBytes } from '../explorer/model';

export const CASE_TITLE_ID = 'case-title';

export interface CaseViewerProps {
  readonly incoming: IncomingCase | null;
  readonly engineReady: boolean;
  /** The restore step in progress, or null. */
  readonly restoring: string | null;
  /** Another case is open in the workspace (it is closed first). */
  readonly otherOpen: boolean;
  /** The running engine's version, to flag a difference. */
  readonly engineVersion: string | null;
  onOpen(reproduce: boolean): void;
  onClose(): void;
}

const plural = (n: number | string, one: string, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${String(n) === '1' ? one : many}`;

/**
 * The Case Viewer (P-139): a preview of a shared case, decoded and validated, with nothing run and
 * nothing in the workspace changed. Opening it is an explicit action that restores it into its
 * own folder. Reported evidence is labelled as reported, never as verified.
 */
export function CaseViewer({ incoming, engineReady, restoring, otherOpen, engineVersion, onOpen, onClose }: CaseViewerProps) {
  return (
    <div className="landing case-site">
      <header className="lp-header">
        <div className="lp-wrap lp-header-inner">
          <a className="lp-brand" href="#/" aria-label="QueryVerdict home">
            <Logo size={20} />
            QueryVerdict
          </a>
          <span className="dc-crumb" aria-hidden="true">Shared case</span>
          <span className="cv-spacer" />
          <Button className="lp-header-cta" onClick={onClose}><X size={15} aria-hidden="true" /> Close case</Button>
        </div>
      </header>
      <main className="lp-wrap cv-main" id="cv-main">
        {!incoming || incoming.status === 'decoding' ? (
          <section className="cv-state" aria-busy="true">
            <h1 id={CASE_TITLE_ID} tabIndex={-1} className="cv-title">Opening the shared case…</h1>
            <p className="muted">Decoding and checking it in this tab.</p>
          </section>
        ) : incoming.status === 'error' ? (
          <section className="cv-state cv-error">
            <h1 id={CASE_TITLE_ID} tabIndex={-1} className="cv-title"><AlertTriangle size={22} aria-hidden="true" /> This case cannot be opened</h1>
            <p>{incoming.message}</p>
            <p className="muted">Nothing was run and your workspace was not changed. Ask the sender for a new link or the {CASE_FILE_EXTENSION} file.</p>
            <div className="cv-actions"><Button variant="primary" onClick={onClose}>Go to the workspace</Button></div>
          </section>
        ) : (
          <Ready incoming={incoming} engineReady={engineReady} restoring={restoring} otherOpen={otherOpen} engineVersion={engineVersion} onOpen={onOpen} />
        )}
      </main>
    </div>
  );
}

function Ready({ incoming, engineReady, restoring, otherOpen, engineVersion, onOpen }: { incoming: Extract<IncomingCase, { status: 'ready' }> } & Pick<CaseViewerProps, 'engineReady' | 'restoring' | 'otherOpen' | 'engineVersion' | 'onOpen'>) {
  const id = useId();
  const h: CaseV1 = incoming.decoded.header;
  const inv = h.investigation;
  const rows = h.datasets.reduce((n, d) => n + (d.data.kind === 'rows' ? BigInt(d.data.rows) : 0n), 0n);
  const engineDiffers = engineVersion !== null && h.engine.duckdb !== 'unknown' && h.engine.duckdb !== engineVersion;
  const facts: [string, ReactNode][] = [
    ['Type', h.mode === 'investigation' ? 'Investigation' : 'Workspace'],
    ['Datasets', h.datasets.length ? `${plural(h.datasets.length, 'table')}${rows > 0n ? `, ${plural(rows.toString(), 'row')}` : ''}` : 'None'],
    ['SQL', plural(h.queries.length, 'worksheet')],
    ...(inv ? [['Evidence', `${plural(inv.criteria.length, 'measurement')} to reproduce`] as [string, ReactNode]] : []),
    ['Size', `${formatBytes(incoming.decoded.sizes.compressed)} shared, ${formatBytes(incoming.decoded.sizes.expanded)} unpacked`],
    ['Made with', `QueryVerdict ${h.app.version} · DuckDB ${h.engine.duckdb}`],
  ];
  const busy = restoring !== null;
  return (
    <article className="cv-case" aria-labelledby={CASE_TITLE_ID}>
      <p className="cv-kind">{h.mode === 'investigation' ? <FlaskConical size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />} {h.mode === 'investigation' ? 'Shared investigation' : 'Shared workspace'}{incoming.source === 'file' && incoming.fileName ? ` · ${incoming.fileName}` : ''}</p>
      <h1 id={CASE_TITLE_ID} tabIndex={-1} className="cv-title">{h.title || 'Untitled case'}</h1>
      {h.description ? <p className="cv-desc">{h.description}</p> : null}
      <p className="cv-safe"><ShieldCheck size={16} aria-hidden="true" /> No SQL has been run. Your workspace has not been changed.</p>
      {engineDiffers ? <p className="cv-warn"><AlertTriangle size={15} aria-hidden="true" /> Made with DuckDB {h.engine.duckdb}; this browser runs {engineVersion}. Results can differ between engine versions.</p> : null}

      <dl className="cv-facts">
        {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>

      <div className="cv-actions">
        <Button variant="primary" onClick={() => onOpen(false)} disabled={!engineReady || busy}><FolderOpen size={16} aria-hidden="true" /> {otherOpen ? 'Close the open case and open this one' : 'Open in QueryVerdict'}</Button>
        {inv ? <Button onClick={() => onOpen(true)} disabled={!engineReady || busy}><FlaskConical size={16} aria-hidden="true" /> Open and reproduce</Button> : null}
        <Button onClick={() => downloadBytes(`${(h.title || 'queryverdict-case').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'queryverdict-case'}${CASE_FILE_EXTENSION}`, incoming.compressed, CASE_FILE_MIME)}><Download size={16} aria-hidden="true" /> Export {CASE_FILE_EXTENSION}</Button>
      </div>
      <p className="cv-hint muted" id={`${id}-hint`}>
        {busy ? `${restoring}…` : !engineReady ? 'Starting the database engine in this tab…' : `Opening restores it into its own new folder: your tables, SQL and settings stay as they are, and nothing is saved in this browser unless you choose Keep.`}
      </p>

      {inv ? (
        <section className="cv-section" aria-labelledby={`${id}-ev`}>
          <h2 id={`${id}-ev`}>Reported evidence <span className="cv-tag">Not independently verified</span></h2>
          <p>{inv.headline}</p>
          <table className="cv-table">
            <thead><tr><th scope="col">Measurement</th><th scope="col" className="num">Reported</th></tr></thead>
            <tbody>{inv.criteria.map((c) => <tr key={c.key}><th scope="row">{c.label}</th><td className="num mono">{c.reported}</td></tr>)}</tbody>
          </table>
          {inv.findings.length ? <ul className="cv-findings">{inv.findings.map((f, i) => <li key={i}><strong>{f.label}: {f.title}.</strong> {f.message}</li>)}</ul> : null}
          {inv.notes ? <p className="cv-notes"><strong>Notes:</strong> {inv.notes}</p> : null}
        </section>
      ) : null}

      <section className="cv-section" aria-labelledby={`${id}-ds`}>
        <h2 id={`${id}-ds`}>Datasets</h2>
        {h.datasets.length ? (
          <ul className="cv-datasets">
            {h.datasets.map((d) => (
              <li key={d.name}>
                <p className="cv-ds-head"><Database size={15} aria-hidden="true" /> <span className="mono">{d.name}</span> <span className="cv-tag">{d.data.kind === 'schema' ? 'Schema only' : d.data.limited ? `First ${plural(d.data.rows, 'row')}` : plural(d.data.rows, 'row')}</span></p>
                <p className="cv-cols mono">{d.columns.map((c) => `${c.name} ${c.type}`).join(' · ')}</p>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No datasets: this case shares SQL only.</p>}
      </section>

      {h.queries.length ? (
        <section className="cv-section" aria-labelledby={`${id}-sql`}>
          <h2 id={`${id}-sql`}>SQL</h2>
          {h.queries.map((q, i) => (
            <div key={i} className="cv-query">
              <p className="cv-query-name"><FileCode2 size={14} aria-hidden="true" /> <span className="mono">{q.name}.sql</span></p>
              <pre className="cv-sql" tabIndex={0} aria-label={`SQL of ${q.name}`}>{q.sql || '(empty)'}</pre>
            </div>
          ))}
        </section>
      ) : null}

      {h.result ? (
        <section className="cv-section" aria-labelledby={`${id}-res`}>
          <h2 id={`${id}-res`}>Last result <span className="cv-tag">As reported by the sender</span></h2>
          {h.result.error ? <pre className="cv-sql">{h.result.error}</pre> : (
            <div className="cv-scroll" role="region" aria-label="Reported result" tabIndex={0}>
              <table className="cv-table">
                <thead><tr>{h.result.columns.map((c, i) => <th key={i} scope="col">{c.name}</th>)}</tr></thead>
                <tbody>{h.result.rows.slice(0, 50).map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className="mono" data-null={v === null || undefined}>{v === null ? 'NULL' : v === '' ? '(empty)' : v}</td>)}</tr>)}</tbody>
              </table>
              {h.result.rows.length > 50 ? <p className="muted">…and {plural(h.result.rows.length - 50, 'more row')}.</p> : null}
            </div>
          )}
        </section>
      ) : null}

      {h.expectations.length || h.rules.length ? (
        <section className="cv-section" aria-labelledby={`${id}-rules`}>
          <h2 id={`${id}-rules`}>Expectations and rules</h2>
          <p className="muted">{plural(h.expectations.length, 'join expectation')} and {plural(h.rules.length, 'data quality rule')} come with this case. They apply only inside its folder.</p>
        </section>
      ) : null}
    </article>
  );
}
