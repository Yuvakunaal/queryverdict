import { useEffect, useId, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { Ban, CircleCheck, CircleDashed, CircleMinus, CircleX, Clock, Copy, Download, ExternalLink, History, LoaderCircle, Pencil, Play, Plus, Power, PowerOff, ShieldCheck, Square, Trash2 } from 'lucide-react';
import type { DatasetEntry } from '../../core/datasets/types';
import type { RuleResult, RuleSample } from '../../core/quality/evaluate';
import type { QualityRule } from '../../core/quality/rules';
import type { QualityStore } from '../../stores/qualityStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { RuleDialog } from './RuleDialog';
import { currentResult, displayStatus, formatCount, plannedSql, REASON_LABEL, resultSentence, ruleTarget, stampText, STATUS_VIEW, summarise, summaryText, type DisplayStatus } from './model';

export interface QualityViewProps {
  readonly store: QualityStore;
  /** The dataset list (the registry snapshot). */
  readonly datasets: readonly DatasetEntry[];
  /** Receives the JSON text of the rules and their results (the shell saves or downloads it). */
  onExport(json: string): void;
  /** Opens a SQL statement in the worksheet (never runs it). */
  onOpenSql(sql: string): void;
  /** The app's single status region. */
  announce?(message: string): void;
}

const ICON = { size: 14, strokeWidth: 2, 'aria-hidden': true, focusable: false } as const;

function StatusIcon({ status }: { status: DisplayStatus }) {
  switch (status) {
    case 'satisfied':
      return <CircleCheck {...ICON} />;
    case 'violated':
      return <CircleX {...ICON} />;
    case 'not-checked':
      return <Ban {...ICON} />;
    case 'outdated':
      return <History {...ICON} />;
    case 'running':
      return <LoaderCircle {...ICON} />;
    case 'queued':
      return <Clock {...ICON} />;
    case 'disabled':
      return <CircleMinus {...ICON} />;
    case 'not-evaluated':
      return <CircleDashed {...ICON} />;
  }
}

function StatusBadge({ status }: { status: DisplayStatus }) {
  const v = STATUS_VIEW[status];
  return (
    <span className="dq-badge" data-tone={v.tone} data-status={status}>
      <StatusIcon status={status} />
      {v.label}
    </span>
  );
}

function SampleValue({ s }: { s: RuleSample }) {
  if (s.value === null) return <span className="dq-token">NULL</span>;
  if (s.value === '') return <span className="dq-token">empty string</span>;
  return (
    <code className="dq-value">
      {s.value}
      {s.truncated ? (
        <>
          <span aria-hidden="true">…</span>
          <span className="visually-hidden"> (value cut to 200 characters)</span>
        </>
      ) : null}
    </code>
  );
}

function Evidence({ rule, result, status, onCopy, onOpenSql }: { rule: QualityRule; result: RuleResult; status: DisplayStatus; onCopy(sql: string): void; onOpenSql(sql: string): void }) {
  const outdated = status === 'outdated';
  const stamp = stampText(result);
  const sqlText = result.sql.join(';\n\n');
  return (
    <div className="dq-evidence" data-outdated={outdated || undefined}>
      {outdated ? <p className="dq-note">The data or engine changed since this check, so it no longer counts as satisfied or violated. Last measurement, for reference:</p> : null}
      {result.status === 'not-checked' ? (
        <p className="dq-sentence">
          <span className="dq-reason">{REASON_LABEL[result.reason]}:</span> {result.message}
        </p>
      ) : (
        <>
          <p className="dq-sentence">{resultSentence(rule, result)}</p>
          <dl className="dq-counts">
            <div>
              <dt>Rows checked</dt>
              <dd>{formatCount(result.counts.rowsChecked)}</dd>
            </div>
            <div>
              <dt>Violating rows</dt>
              <dd>{formatCount(result.counts.violatingRows)}</dd>
            </div>
            {result.counts.duplicateGroups !== null ? (
              <div>
                <dt>Duplicate groups</dt>
                <dd>{formatCount(result.counts.duplicateGroups)}</dd>
              </div>
            ) : null}
            <div>
              <dt>NULL rows</dt>
              <dd>{formatCount(result.counts.nullRows)}</dd>
            </div>
          </dl>
          {result.samples.length ? (
            <div className="dq-samples">
              <p className="dq-samples-title">Sample violating values (up to 5, most frequent first)</p>
              <ul>
                {result.samples.map((s, i) => (
                  <li key={i}>
                    <SampleValue s={s} /> <span className="dq-muted">· {formatCount(s.rows)} {s.rows === '1' ? 'row' : 'rows'}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
      {stamp ? <p className="dq-stamp">Measured on {stamp}</p> : null}
      {sqlText ? (
        <details className="dq-sql">
          <summary>SQL used</summary>
          <pre>
            <code>{sqlText}</code>
          </pre>
          <div className="dq-sql-actions">
            <Button variant="quiet" className="btn-small" onClick={() => onCopy(sqlText)}>
              <Copy {...ICON} /> Copy SQL
            </Button>
            {result.sql[0] ? (
              <Button variant="quiet" className="btn-small" onClick={() => onOpenSql(result.sql[0] ?? '')}>
                <ExternalLink {...ICON} /> Open SQL in worksheet
              </Button>
            ) : null}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/**
 * Dataset-level data quality rules: declared by the user, evaluated only on an explicit action,
 * each result labelled Satisfied, Violated or Not checked (with its reason) and stamped with the
 * engine generation and data epoch it was measured on. Separate from the join expectations that
 * Analyze checks.
 */
export function QualityView({ store, datasets, onExport, onOpenSql, announce }: QualityViewProps) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const headingId = useId();
  const addRef = useRef<HTMLButtonElement>(null);
  const dialogReturn = useRef<HTMLElement | null>(null);
  const deleteReturn = useRef<HTMLElement | null>(null);
  const [editing, setEditing] = useState<{ rule: QualityRule | null } | null>(null);
  const [deleting, setDeleting] = useState<QualityRule | null>(null);
  const busy = snap.running !== null || snap.pending.length > 0;
  const anyEnabled = snap.rules.some((r) => r.enabled);
  const noDatasets = datasets.length === 0;

  // Announce each finished check once (DESIGN_SYSTEM §5: one persistent status region).
  const lastRunning = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastRunning.current;
    lastRunning.current = snap.running;
    if (prev === null || prev === snap.running) return;
    const rule = snap.rules.find((r) => r.id === prev);
    if (!rule) return;
    const status = displayStatus(rule, snap);
    if (status !== 'running' && status !== 'queued') announce?.(`${rule.name}: ${STATUS_VIEW[status].label}`);
  }, [snap, announce]);

  const openDialog = (e: MouseEvent<HTMLElement>, rule: QualityRule | null) => {
    dialogReturn.current = e.currentTarget;
    setEditing({ rule });
  };
  const copy = (sql: string) => {
    const done = () => announce?.('SQL copied.');
    const failed = () => announce?.('The SQL could not be copied. Select it and copy it instead.');
    try {
      void navigator.clipboard.writeText(sql).then(done, failed);
    } catch {
      failed();
    }
  };
  const confirmDelete = () => {
    if (!deleting) return;
    store.remove(deleting.id);
    announce?.(`Rule deleted: ${deleting.name}`);
    deleteReturn.current = addRef.current;
    setDeleting(null);
  };

  const summary = summaryText(summarise(snap));

  return (
    <section className="dq" aria-labelledby={headingId}>
      <header className="dq-head">
        <div className="dq-head-main">
          <h2 id={headingId} className="dq-title">
            Data quality rules
          </h2>
          <p className="dq-intro">Rules about your datasets, checked only when you evaluate them. They are separate from the join expectations that Analyze checks.</p>
        </div>
        <div className="dq-toolbar">
          <Button variant="quiet" onClick={() => onExport(store.exportJson())} disabled={!snap.rules.length}>
            <Download {...ICON} /> Export
          </Button>
          {busy ? (
            <Button onClick={() => store.cancel()}>
              <Square {...ICON} /> Cancel evaluation
            </Button>
          ) : (
            <Button onClick={() => store.evaluateAll()} disabled={!anyEnabled}>
              <Play {...ICON} /> Evaluate all
            </Button>
          )}
          <Button ref={addRef} variant="primary" onClick={(e) => openDialog(e, null)} disabled={noDatasets} aria-describedby={noDatasets ? `${headingId}-nodata` : undefined}>
            <Plus {...ICON} /> Add rule
          </Button>
        </div>
      </header>
      {noDatasets && snap.rules.length ? (
        <p className="dq-note" id={`${headingId}-nodata`}>
          No datasets are loaded. Load a dataset to add rules or to evaluate these.
        </p>
      ) : null}
      {snap.rules.length && summary ? <p className="dq-summary">{summary}</p> : null}

      {!snap.rules.length ? (
        <div className="dq-empty">
          <ShieldCheck size={24} strokeWidth={1.75} aria-hidden="true" focusable={false} />
          <p className="dq-empty-title">No rules declared</p>
          <p id={noDatasets ? `${headingId}-nodata` : undefined}>
            {noDatasets
              ? 'Load a dataset first: rules attach to a column of a loaded dataset.'
              : 'Declare what must hold, for example “payment_id is unique in payments”. QueryVerdict checks it against the actual data when you evaluate it, and shows the counts and the SQL it used.'}
          </p>
          {noDatasets ? null : (
            <Button variant="primary" onClick={(e) => openDialog(e, null)}>
              <Plus {...ICON} /> Add rule
            </Button>
          )}
        </div>
      ) : (
        <ul className="dq-list">
          {snap.rules.map((rule) => {
            const status = displayStatus(rule, snap);
            const result = currentResult(rule, snap);
            const inFlight = status === 'running' || status === 'queued';
            const sql = result?.sql[0] ?? plannedSql(rule, datasets);
            return (
              <li key={rule.id} className="dq-rule" data-status={status} data-enabled={rule.enabled}>
                <div className="dq-rule-main">
                  <p className="dq-rule-head">
                    <StatusBadge status={status} />
                    <span className="dq-rule-name">{rule.name}</span>
                  </p>
                  <p className="dq-rule-target">{ruleTarget(rule)}</p>
                  {result && rule.enabled ? (
                    <Evidence rule={rule} result={result} status={status} onCopy={copy} onOpenSql={onOpenSql} />
                  ) : !rule.enabled ? (
                    <p className="dq-muted">Disabled: not evaluated by Evaluate all.</p>
                  ) : inFlight ? null : (
                    <p className="dq-muted">Not evaluated yet.</p>
                  )}
                </div>
                <div className="dq-rule-actions" role="group" aria-label={`Actions for ${rule.name}`}>
                  <Button variant="quiet" className="btn-small" onClick={() => store.evaluate([rule.id])} disabled={!rule.enabled || inFlight}>
                    <Play {...ICON} /> Evaluate
                  </Button>
                  <Button variant="quiet" className="btn-small" onClick={(e) => openDialog(e, rule)}>
                    <Pencil {...ICON} /> Edit
                  </Button>
                  <Button variant="quiet" className="btn-small" onClick={() => store.setEnabled(rule.id, !rule.enabled)}>
                    {rule.enabled ? <PowerOff {...ICON} /> : <Power {...ICON} />} {rule.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  {sql && !(result && rule.enabled) ? (
                    <Button variant="quiet" className="btn-small" onClick={() => onOpenSql(sql)}>
                      <ExternalLink {...ICON} /> Open SQL in worksheet
                    </Button>
                  ) : null}
                  <Button
                    variant="quiet-destructive"
                    className="btn-small"
                    onClick={(e) => {
                      deleteReturn.current = e.currentTarget;
                      setDeleting(rule);
                    }}
                  >
                    <Trash2 {...ICON} /> Delete
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <RuleDialog
        open={editing !== null}
        rule={editing?.rule ?? null}
        datasets={datasets}
        onSave={(input) => {
          const r = editing?.rule ? store.update(editing.rule.id, input) : store.add(input);
          if (r.ok) announce?.(editing?.rule ? 'Rule saved. Evaluate it to check the data.' : 'Rule added. Evaluate it to check the data.');
          return r;
        }}
        onClose={() => setEditing(null)}
        returnFocus={dialogReturn}
      />
      <Dialog open={deleting !== null} title="Delete rule?" onClose={() => setDeleting(null)} returnFocus={deleteReturn}>
        <p className="dq-confirm">
          Delete <strong>{deleting?.name}</strong>? Its latest result is removed too. This cannot be undone.
        </p>
        <div className="dialog-actions">
          <Button variant="quiet" onClick={() => setDeleting(null)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirmDelete}>
            Delete rule
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
