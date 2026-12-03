import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { AlertTriangle, Check, Copy, Database, Download, ExternalLink, FileCode2, Link2, ShieldCheck } from 'lucide-react';
import type { EngineRuntime } from '../../app/bootstrap';
import type { Studio } from '../../app/studio';
import { assembleCase, dataKeyOf, prepareCaseData, shareables, type BuiltCase, type CaseData, type CaseOptions, type Shareables } from '../../app/caseLink';
import { CASE_FILE_EXTENSION, CASE_FILE_MIME } from '../../core/cases/codec';
import { CASE_LIMITS } from '../../core/cases/limits';
import { defaultCriteriaKeys } from '../../core/cases/verification';
import type { SnapshotRequest } from '../../core/cases/snapshot';
import { folderLabel } from '../../core/query/folderGuard';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { downloadBytes } from '../export/download';
import { formatBytes } from '../explorer/model';

type RowsChoice = 'none' | 'schema' | 'all' | 'first';
interface DatasetChoice {
  readonly rows: RowsChoice;
  readonly first: number;
}

export interface ShareDialogProps {
  readonly open: boolean;
  readonly runtime: EngineRuntime;
  readonly studio: Studio;
  readonly returnFocus: RefObject<HTMLElement | null>;
  /** Opens directly in Investigation mode (from the Verdict panel). */
  readonly initialMode?: 'workspace' | 'investigation';
  onClose(): void;
  announce(message: string): void;
}

/** Investigation: the tables the analysed SQL reads are included with all rows (still reviewed before sharing). */
function withReportTables(d: Record<string, DatasetChoice>, s: Shareables): Record<string, DatasetChoice> {
  const sql = (s.report?.sql ?? '').toLowerCase();
  const reads = (name: string) => new RegExp(`(^|[^a-z0-9_])"?${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?([^a-z0-9_]|$)`).test(sql);
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.rows === 'none' && reads(k) ? { ...v, rows: 'all' as RowsChoice } : v]));
}

const plural = (n: number | string, one: string, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${String(n) === '1' ? one : many}`;
const fileNameOf = (title: string) => `${(title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'queryverdict-case').slice(0, 60)}${CASE_FILE_EXTENSION}`;

/**
 * Share with CaseLink (P-139). Left: what to share. Right: the measured case, its exact contents
 * (read back from the snapshot itself) and the consent. A link or file is produced only from a
 * case the user reviewed: any change to the selection withdraws the consent.
 */
export function ShareDialog(p: ShareDialogProps) {
  // The dialog body mounts on open, so every opening starts from the live workspace.
  return (
    <Dialog open={p.open} title="Share with CaseLink" onClose={p.onClose} returnFocus={p.returnFocus} size="xl">
      {p.open ? <ShareBody {...p} /> : null}
    </Dialog>
  );
}

function ShareBody({ runtime, studio, initialMode, onClose, announce }: ShareDialogProps) {
  const id = useId();
  const s: Shareables = useMemo(() => shareables(runtime, studio), [runtime, studio]);
  const [mode, setMode] = useState<'workspace' | 'investigation'>(initialMode === 'investigation' && s.report ? 'investigation' : 'workspace');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  // Nothing is shared by default except the active worksheet: records always need a choice.
  const startsAsInvestigation = initialMode === 'investigation' && !!s.report;
  const [datasets, setDatasets] = useState<Record<string, DatasetChoice>>(() => {
    const none = Object.fromEntries(s.datasets.map((d) => [d.relation, { rows: 'none' as RowsChoice, first: 100 }]));
    return startsAsInvestigation ? withReportTables(none, s) : none;
  });
  const [sheets, setSheets] = useState<readonly string[]>(() => [s.activeWorksheet]);
  const [includeResult, setIncludeResult] = useState(false);
  const [includeExpectations, setIncludeExpectations] = useState(startsAsInvestigation && s.expectations.length > 0);
  const [includeRules, setIncludeRules] = useState(false);
  const [criteria, setCriteria] = useState<readonly string[]>(() => (s.report ? defaultCriteriaKeys(s.report.criteria) : []));
  const [notes, setNotes] = useState('');
  const [reduce, setReduce] = useState(false);
  const [redact, setRedact] = useState(false);
  // The latest measured case and the selection it was built from (a stale build is never shown).
  const [outcome, setOutcome] = useState<{ key: string; built: BuiltCase | null; error: string | null } | null>(null);
  const [consentKey, setConsentKey] = useState<string | null>(null);
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const linkInput = useRef<HTMLInputElement>(null);

  // Investigation mode needs the report's tables and SQL: select them once when switching to it.
  const switchMode = (m: 'workspace' | 'investigation') => {
    setMode(m);
    if (m === 'investigation' && s.report) {
      setDatasets((d) => withReportTables(d, s));
      setIncludeExpectations(s.expectations.length > 0);
    }
  };

  const options: CaseOptions = useMemo(() => ({
    mode, title, description,
    datasets: s.datasets.filter((d) => datasets[d.relation]?.rows !== 'none').map((d): SnapshotRequest => {
      const c = datasets[d.relation] as DatasetChoice;
      return { relation: d.relation, rows: c.rows === 'first' ? { first: Math.max(1, Math.min(100_000, c.first)) } : (c.rows as 'schema' | 'all') };
    }),
    worksheets: s.worksheets.filter((w) => sheets.includes(w.id)).map((w) => w.id),
    includeResult: includeResult && !!s.result,
    includeExpectations: includeExpectations && s.expectations.length > 0,
    includeRules: includeRules && s.rules.length > 0,
    criteriaKeys: mode === 'investigation' ? criteria : [],
    notes: mode === 'investigation' ? notes : '',
    reduce: mode === 'investigation' && reduce,
    redact: mode === 'investigation' && redact,
  }), [mode, title, description, datasets, sheets, includeResult, includeExpectations, includeRules, criteria, notes, reduce, redact, s]);
  const transformed = mode === 'investigation' && (reduce || redact);
  const key = JSON.stringify(options);
  const dataKey = dataKeyOf(options);
  const empty = !transformed && options.datasets.length === 0 && options.worksheets.length === 0;
  const investigationIncomplete = mode === 'investigation' && (!s.report || criteria.length === 0);

  // The data (snapshot; reduction and redaction for an investigation) is prepared only when the
  // data selections change; text changes re-encode the prepared data, which is fast.
  const [prepared, setPrepared] = useState<{ key: string; data: CaseData | null; error: string | null } | null>(null);
  const [step, setStep] = useState<string | null>(null);
  useEffect(() => {
    if (empty || investigationIncomplete) return;
    let alive = true;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      prepareCaseData(runtime, options, ctrl.signal, (x) => alive && setStep(x))
        .then((data) => alive && setPrepared({ key: dataKey, data, error: null }))
        .catch((e: unknown) => alive && setPrepared({ key: dataKey, data: null, error: e instanceof Error ? e.message : String(e) }))
        .finally(() => alive && setStep(null));
    }, 450);
    return () => {
      alive = false;
      ctrl.abort();
      clearTimeout(t);
    };
    // options are read for the data selections only, which dataKey covers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey, empty, investigationIncomplete, runtime]);
  const data = prepared?.key === dataKey ? prepared : null;
  useEffect(() => {
    if (!data?.data) return;
    let alive = true;
    assembleCase(runtime, options, s, data.data)
      .then((b) => alive && setOutcome({ key, built: b, error: null }))
      .catch((e: unknown) => alive && setOutcome({ key, built: null, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [key, data, runtime, options, s]);

  const failed = data?.error ? { key, built: null, error: data.error } : null;
  const current = empty || investigationIncomplete ? null : failed ?? (outcome?.key === key ? outcome : null);
  const built = current?.built ?? null;
  const error = current?.error ?? null;
  const building = !empty && !investigationIncomplete && !current;
  const link = linkFor === key && built ? built.link : null;
  const consented = consentKey === key && built !== null && !building;
  const linkChars = built?.sizes.linkChars ?? 0;
  const linkOk = built !== null && linkChars <= CASE_LIMITS.maxLinkChars;
  const linkLevel = !built ? null : linkChars <= CASE_LIMITS.compactLinkChars ? 'compact' : linkChars <= CASE_LIMITS.warnLinkChars ? 'ok' : linkChars <= CASE_LIMITS.maxLinkChars ? 'long' : 'too-long';

  const generate = () => {
    if (!built || !consented || !linkOk) return;
    setLinkFor(key);
    announce(`CaseLink created: ${plural(linkChars, 'character')}.`);
    requestAnimationFrame(() => linkInput.current?.select());
  };
  const exportFile = () => {
    if (!built || !consented) return;
    downloadBytes(fileNameOf(title), built.encoded.compressed, CASE_FILE_MIME);
    announce(`Downloaded ${fileNameOf(title)} (${formatBytes(built.sizes.compressed)}).`);
  };
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      announce('CaseLink copied to the clipboard.');
    } catch {
      linkInput.current?.focus();
      linkInput.current?.select();
      announce('Copying was blocked by the browser. The link is selected: press Ctrl+C (Cmd+C on a Mac) to copy it.');
    }
  };

  if (link && built) {
    return (
      <div className="cs-done">
        <p className="cs-done-head"><Check size={18} aria-hidden="true" /> Your CaseLink is ready</p>
        <p className="muted">Anyone with this link can open everything in it. Compression is not encryption, and a link cannot be withdrawn once it is shared.</p>
        <label htmlFor={`${id}-link`} className="field-label">CaseLink ({plural(linkChars, 'character')})</label>
        <input id={`${id}-link`} ref={linkInput} className="text-input cs-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
        <div className="cs-done-actions">
          <Button variant="primary" onClick={() => void copy()}><Copy size={15} aria-hidden="true" /> Copy link</Button>
          <a className="btn" href={link} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" /> Open preview<span className="visually-hidden"> (opens in a new tab)</span></a>
          <Button onClick={exportFile}><Download size={15} aria-hidden="true" /> Export {CASE_FILE_EXTENSION}</Button>
          <span className="cs-spacer" />
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }

  const sizeRows: [string, string][] = built
    ? [
        ['Case contents', formatBytes(built.sizes.container)],
        ['Compressed', formatBytes(built.sizes.compressed)],
        ['Link length', plural(linkChars, 'character')],
      ]
    : [];

  return (
    <div className="cs-shell">
      <p className="cs-lede">Share a portable SQL workspace or a reproducible investigation. Everything is packed in your browser; nothing is uploaded.</p>
      <div className="cs-grid">
        <div className="cs-config">
          <fieldset className="cs-mode">
            <legend className="visually-hidden">Share as</legend>
            {(['workspace', 'investigation'] as const).map((m) => (
              <label key={m} className="cs-mode-opt" data-checked={mode === m || undefined} data-disabled={(m === 'investigation' && !s.report) || undefined}>
                <input type="radio" name={`${id}-mode`} checked={mode === m} disabled={m === 'investigation' && !s.report} onChange={() => switchMode(m)} />
                <span className="cs-mode-title">{m === 'workspace' ? 'Workspace' : 'Investigation'}</span>
                <span className="cs-mode-hint">{m === 'workspace' ? 'Data, SQL and results: any SQL, working or not' : 'A Verdict finding the recipient can reproduce'}</span>
              </label>
            ))}
          </fieldset>
          {!s.report && s.reportNote ? <p className="cs-note">{s.reportNote}</p> : !s.report ? <p className="cs-note">Investigation needs a current Verdict report: run Analyze on a supported join first.</p> : null}

          <div className="cs-field">
            <label htmlFor={`${id}-title`} className="field-label">Title</label>
            <input id={`${id}-title`} className="text-input" value={title} maxLength={200} placeholder="e.g. Orders join fan-out" onChange={(e) => setTitle(e.currentTarget.value)} />
          </div>
          <div className="cs-field">
            <label htmlFor={`${id}-desc`} className="field-label">Description <span className="muted">(optional)</span></label>
            <textarea id={`${id}-desc`} className="text-input cs-textarea" rows={2} value={description} maxLength={CASE_LIMITS.maxTextChars} onChange={(e) => setDescription(e.currentTarget.value)} />
          </div>

          <fieldset className="cs-section">
            <legend>Datasets <span className="muted">in {folderLabel(s.folder)}</span></legend>
            {s.datasets.length ? (
              <table className="cs-table">
                <thead>
                  <tr><th scope="col">Table</th><th scope="col" className="num">Rows</th><th scope="col">Include</th></tr>
                </thead>
                <tbody>
                  {s.datasets.map((d) => {
                    const c = datasets[d.relation] as DatasetChoice;
                    return (
                      <tr key={d.relation} data-off={c.rows === 'none' || undefined}>
                        <th scope="row"><Database size={14} aria-hidden="true" /> <span className="mono">{d.relation}</span><span className="cs-sub">{d.columns.length} columns{d.format ? ` · ${d.format.toUpperCase()}` : ''}</span></th>
                        <td className="num mono">{d.rowCount ? Number(d.rowCount).toLocaleString('en-US') : '–'}</td>
                        <td>
                          <div className="cs-include">
                            <select aria-label={`Include ${d.relation}`} value={c.rows} onChange={(e) => setDatasets({ ...datasets, [d.relation]: { ...c, rows: e.currentTarget.value as RowsChoice } })}>
                              <option value="none">Not included</option>
                              <option value="schema">Schema only</option>
                              <option value="all">All rows</option>
                              <option value="first">First rows…</option>
                            </select>
                            {c.rows === 'first' ? (
                              <input type="number" min={1} max={100000} className="text-input cs-first" aria-label={`Rows of ${d.relation} to include`} value={c.first} onChange={(e) => setDatasets({ ...datasets, [d.relation]: { ...c, first: Number(e.currentTarget.value) || 1 } })} />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : <p className="cs-note">This folder has no tables. You can still share SQL.</p>}
            <p className="field-hint">Schema only shares column names and types, no rows. Data is copied exactly (types, NULLs and precision kept).</p>
          </fieldset>

          <fieldset className="cs-section">
            <legend>SQL worksheets</legend>
            {s.worksheets.map((w) => (
              <div key={w.id} className="set-row">
                <input id={`${id}-ws-${w.id}`} type="checkbox" checked={sheets.includes(w.id)} onChange={(e) => setSheets(e.currentTarget.checked ? [...sheets, w.id] : sheets.filter((x) => x !== w.id))} />
                <label htmlFor={`${id}-ws-${w.id}`}><span className="mono">{w.name}.sql</span></label>
                <p className="set-hint mono cs-sql-hint">{w.sql.trim() ? w.sql.trim().split('\n')[0]?.slice(0, 80) : '(empty)'}</p>
              </div>
            ))}
          </fieldset>

          <fieldset className="cs-section">
            <legend>Also include</legend>
            {([
              [includeResult, setIncludeResult, 'The last result', s.result ? (s.result.error ? `The error of the last Run SQL` : `${plural(s.result.rows.length, 'row')} × ${plural(s.result.columns.length, 'column')}, as reported (not re-run)`) : 'No result yet', !s.result],
              [includeExpectations, setIncludeExpectations, 'Join expectations', s.expectations.length ? plural(s.expectations.length, 'declared expectation') : 'None declared', !s.expectations.length],
              [includeRules, setIncludeRules, 'Data quality rules', s.rules.length ? `Rules on the included tables (${plural(s.rules.length, 'rule')} in total)` : 'No rules', !s.rules.length],
            ] as const).map(([on, set, label, hint, disabled], i) => (
              <div key={label} className="set-row">
                <input id={`${id}-inc-${i}`} type="checkbox" checked={on && !disabled} disabled={disabled} aria-describedby={`${id}-inc-${i}-h`} onChange={(e) => set(e.currentTarget.checked)} />
                <label htmlFor={`${id}-inc-${i}`}>{label}</label>
                <p id={`${id}-inc-${i}-h`} className="set-hint">{hint}</p>
              </div>
            ))}
          </fieldset>

          {mode === 'investigation' && s.report ? (
            <fieldset className="cs-section">
              <legend>Reproduction criteria</legend>
              <p className="field-hint">The recipient&rsquo;s own analysis must measure these values. Reported: {s.report.headline}</p>
              <div className="cs-criteria">
                {s.report.criteria.map((c) => (
                  <label key={c.key} className="cs-criterion">
                    <input type="checkbox" checked={criteria.includes(c.key)} onChange={(e) => setCriteria(e.currentTarget.checked ? [...criteria, c.key] : criteria.filter((k) => k !== c.key))} />
                    <span>{c.label}</span>
                    <span className="mono cs-val">{c.reported}</span>
                  </label>
                ))}
              </div>
              <div className="set-row">
                <input id={`${id}-reduce`} type="checkbox" checked={reduce} aria-describedby={`${id}-reduce-h`} onChange={(e) => setReduce(e.currentTarget.checked)} />
                <label htmlFor={`${id}-reduce`}>Reduce to the rows that show the problem</label>
                <p id={`${id}-reduce-h`} className="set-hint">Starts from Verdict&rsquo;s sample keys and keeps the fewest it can while the selected symptoms still reproduce, checked by analysing every candidate. Small enough for a link.</p>
              </div>
              <div className="set-row">
                <input id={`${id}-redact`} type="checkbox" checked={redact} aria-describedby={`${id}-redact-h`} onChange={(e) => setRedact(e.currentTarget.checked)} />
                <label htmlFor={`${id}-redact`}>Replace values with synthetic ones</label>
                <p id={`${id}-redact-h`} className="set-hint">Join keys are renumbered consistently (equal stays equal) and other values become placeholders; the measurements are checked to be unchanged. Table names, column names and the SQL stay as they are; this is not anonymisation.</p>
              </div>
              {transformed ? <p className="cs-note">A reduced or synthetic case includes only the two joined tables, and leaves out the last result and the rules, which would show the original values.</p> : null}
              <div className="cs-field">
                <label htmlFor={`${id}-notes`} className="field-label">Notes <span className="muted">(optional)</span></label>
                <textarea id={`${id}-notes`} className="text-input cs-textarea" rows={2} value={notes} maxLength={CASE_LIMITS.maxTextChars} onChange={(e) => setNotes(e.currentTarget.value)} />
              </div>
            </fieldset>
          ) : null}
        </div>

        <aside className="cs-preview" aria-labelledby={`${id}-pv`}>
          <h3 id={`${id}-pv`} className="cs-pv-title">Case preview</h3>
          {empty ? (
            <p className="cs-note">Choose at least one dataset or SQL worksheet to share.</p>
          ) : investigationIncomplete ? (
            <p className="cs-note">Choose at least one reproduction criterion.</p>
          ) : building && !built ? (
            <p className="cs-note" aria-busy="true">{step ?? 'Preparing the case'}…</p>
          ) : error ? (
            <p className="field-error" role="alert">{error}</p>
          ) : built ? (
            <>
              <dl className="cs-facts">
                <div><dt>Type</dt><dd>{built.header.mode === 'investigation' ? 'Investigation' : 'Workspace'}</dd></div>
                <div><dt>Datasets</dt><dd>{built.header.datasets.length ? built.header.datasets.map((d) => `${d.name} (${d.data.kind === 'schema' ? 'schema' : plural(d.data.kind === 'rows' ? d.data.rows : 0, 'row')})`).join(', ') : 'None'}</dd></div>
                <div><dt>SQL</dt><dd>{plural(built.header.queries.length, 'worksheet')}</dd></div>
                <div><dt>Result</dt><dd>{built.header.result ? (built.header.result.error ? 'Error message' : plural(built.header.result.rows.length, 'row')) : 'Not included'}</dd></div>
                {built.header.investigation ? <div><dt>Evidence</dt><dd>{plural(built.header.investigation.criteria.length, 'criterion', 'criteria')} to reproduce</dd></div> : null}
                {sizeRows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="mono">{v}{building ? ' …' : ''}</dd></div>)}
              </dl>
              <p className="cs-size" data-level={linkLevel ?? undefined}>
                {linkLevel === 'compact' ? <><Check size={14} aria-hidden="true" /> Compact link: fits anywhere.</>
                  : linkLevel === 'ok' ? <><Link2 size={14} aria-hidden="true" /> Link works in browsers and most chat tools.</>
                  : linkLevel === 'long' ? <><AlertTriangle size={14} aria-hidden="true" /> Long link ({plural(linkChars, 'character')}): some chat and mail tools cut links this long. Prefer the {CASE_FILE_EXTENSION} file.</>
                  : <><AlertTriangle size={14} aria-hidden="true" /> Too long for a link ({plural(linkChars, 'character')}; the limit is {CASE_LIMITS.maxLinkChars.toLocaleString('en-US')}). Share it as a {CASE_FILE_EXTENSION} file, include fewer rows, or choose Schema only.</>}
              </p>
              <details className="cs-contents">
                <summary>Review the exact contents</summary>
                <ExactContents built={built} />
              </details>
              <p className="cs-warning"><ShieldCheck size={15} aria-hidden="true" /> Anyone with this link or file can open everything in it. Compression is not encryption. SQL, names and values may be confidential.</p>
              <div className="set-row cs-consent">
                <input id={`${id}-consent`} type="checkbox" checked={consented} disabled={building} onChange={(e) => setConsentKey(e.currentTarget.checked ? key : null)} />
                <label htmlFor={`${id}-consent`}>I reviewed what this case contains and want to share it</label>
                <p className="set-hint">Changing anything above asks again.</p>
              </div>
            </>
          ) : null}
        </aside>
      </div>
      <div className="dialog-actions cs-actions">
        <Button onClick={onClose}>Cancel</Button>
        <span className="cs-spacer" />
        <Button onClick={exportFile} disabled={!consented}><FileCode2 size={15} aria-hidden="true" /> Export {CASE_FILE_EXTENSION}</Button>
        <Button variant="primary" onClick={generate} disabled={!consented || !linkOk}><Link2 size={15} aria-hidden="true" /> Generate CaseLink</Button>
      </div>
    </div>
  );
}

/** Every part of the case as it will be shared: rows read back from each snapshot, SQL, result, evidence. */
function ExactContents({ built }: { built: BuiltCase }) {
  const h = built.header;
  return (
    <div className="cs-exact">
      <p><strong>Title:</strong> {h.title || '(none)'} · <strong>Description:</strong> {h.description || '(none)'}</p>
      {h.datasets.map((d, i) => {
        const sample = built.samples[i] ?? [];
        const rows = d.data.kind === 'rows' ? Number(d.data.rows) : 0;
        return (
          <section key={d.name} className="cs-exact-part">
            <h4 className="mono">{d.name}</h4>
            <p className="muted">{d.columns.map((c) => `${c.name} ${c.type}`).join(', ')}</p>
            {d.data.kind === 'schema' ? <p className="muted">Schema only: no rows.</p> : (
              <div className="cs-exact-scroll" role="region" aria-label={`Rows of ${d.name}`} tabIndex={0}>
                <table className="cs-exact-table">
                  <thead><tr>{d.columns.map((c) => <th key={c.name} scope="col">{c.name}</th>)}</tr></thead>
                  <tbody>{sample.map((r, j) => <tr key={j}>{r.map((v, k) => <td key={k} data-null={v === null || undefined}>{v === null ? 'NULL' : v === '' ? '(empty)' : v}</td>)}</tr>)}</tbody>
                </table>
                {rows > sample.length ? <p className="muted">…and {plural(rows - sample.length, 'more row')} ({plural(rows, 'row')} in total{d.data.kind === 'rows' && d.data.limited ? `, the first rows of ${plural(d.sourceRows ?? '0', 'row')}` : ''}).</p> : null}
              </div>
            )}
          </section>
        );
      })}
      {h.queries.map((q) => (
        <section key={q.name} className="cs-exact-part">
          <h4 className="mono">{q.name}.sql</h4>
          <pre className="cs-exact-sql">{q.sql || '(empty)'}</pre>
        </section>
      ))}
      {h.result ? (
        <section className="cs-exact-part">
          <h4>Last result (reported)</h4>
          {h.result.error ? <pre className="cs-exact-sql">{h.result.error}</pre> : <p className="muted">{plural(h.result.rows.length, 'row')}: {h.result.columns.map((c) => c.name).join(', ')}</p>}
        </section>
      ) : null}
      {h.expectations.length ? <section className="cs-exact-part"><h4>Expectations</h4><pre className="cs-exact-sql">{JSON.stringify(h.expectations, null, 1)}</pre></section> : null}
      {h.rules.length ? <section className="cs-exact-part"><h4>Rules</h4><pre className="cs-exact-sql">{JSON.stringify(h.rules, null, 1)}</pre></section> : null}
      {h.investigation ? (
        <section className="cs-exact-part">
          <h4>Reported evidence</h4>
          <p>{h.investigation.headline}</p>
          <ul>{h.investigation.criteria.map((c) => <li key={c.key}>{c.label}: <span className="mono">{c.reported}</span></li>)}</ul>
          {h.investigation.notes ? <p>Notes: {h.investigation.notes}</p> : null}
        </section>
      ) : null}
      <p className="muted">Also included: the QueryVerdict version ({h.app.version}) and the engine version ({h.engine.duckdb}).</p>
    </div>
  );
}
