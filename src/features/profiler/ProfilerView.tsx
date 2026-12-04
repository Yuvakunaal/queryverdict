import { FileJson, FileText, RefreshCw, TriangleAlert } from 'lucide-react';
import { columnFlags } from '../../core/profiling/flags';
import { useId, useSyncExternalStore } from 'react';
import type { DatasetEntry } from '../../core/datasets/types';
import type { DatasetProfile } from '../../core/profiling/profile';
import { slotFor, type ProfilerStore } from '../../stores/profilerStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { groupDigits } from '../explorer/model';
import { ProfileValue, TypeIcon } from './ColumnDetail';
import { barPercent, entryFor, percentText, profilableEntries, profileCurrency, profileNotes, rangeText, topValueHeights, topValuesSummary, TYPE_CLASS_LABEL } from './model';

/** Names of unprofiled columns listed before "and N more". */
const SKIPPED_SHOWN = 20;

export type ProfileExportFormat = 'json' | 'markdown';

export interface ProfilerViewProps {
  /** Created once by the shell with createProfilerStore(session, profile). */
  readonly store: ProfilerStore;
  readonly entries: readonly DatasetEntry[];
  /** Relation name of the dataset shown, or null. */
  readonly dataset: string | null;
  onDataset(relation: string): void;
  readonly selectedColumn: string | null;
  onColumn(column: string | null): void;
  /** When given, JSON and Markdown export buttons are shown; the shell performs the download. */
  onExport?(format: ProfileExportFormat, profile: DatasetProfile): void;
}

/**
 * Column profiler (workspace studio). Choosing a dataset or a column never starts engine work:
 * profiling runs only when the user presses Profile (or Refresh), as one bounded, cancellable
 * operation on the shared session queue.
 */
export function ProfilerView({ store, entries, dataset, onDataset, selectedColumn, onColumn, onExport }: ProfilerViewProps) {
  const id = useId();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const tables = profilableEntries(entries);
  const entry = entryFor(entries, dataset);
  const slot = slotFor(state, dataset);
  const profile = slot.profile;
  const running = slot.run.status === 'running';
  const engineReady = state.engine.generation !== null;
  const currency = profile ? profileCurrency(profile, state.engine, entry) : null;

  const start = () => {
    if (!entry?.identity) return;
    store.start({ relation: entry.relation, identity: entry.identity });
  };

  let status: string;
  if (!tables.length) status = 'No tables are ready to profile. Import a file or load the demo first.';
  else if (dataset === null) status = 'Choose a dataset to profile.';
  else if (!entry) status = `"${dataset}" is not ready to profile (it is not a table in this session).`;
  else if (slot.run.status === 'running') status = slot.run.phase === 'queued' ? `Waiting for the engine to profile ${dataset}…` : `Profiling ${dataset}: reading every row…`;
  else if (slot.run.status === 'error') status = `Profiling failed: ${slot.run.message}`;
  else if (slot.run.status === 'cancelled') status = slot.run.message;
  else if (!profile) status = engineReady ? `${dataset} has not been profiled. Profiling reads every row; nothing runs until you choose Profile.` : 'The engine is not ready.';
  else status = currency?.message ?? `Profile of ${dataset} is current.`;

  return (
    <section className="pf" aria-labelledby={`${id}-title`}>
      <header className="pf-toolbar">
        <h2 id={`${id}-title`} className="pf-title">
          Profiler
        </h2>
        <label className="pf-select-label" htmlFor={`${id}-dataset`}>
          Dataset
        </label>
        <select id={`${id}-dataset`} className="pf-select" value={entry ? entry.relation : ''} disabled={!tables.length} onChange={(e) => e.target.value && onDataset(e.target.value)}>
          {!entry ? <option value="">{tables.length ? 'Choose a dataset' : 'No tables ready'}</option> : null}
          {tables.map((t) => (
            <option key={`${t.identity?.database ?? ''}.${t.identity?.schema ?? ''}.${t.relation}`} value={t.relation}>
              {t.relation}
            </option>
          ))}
        </select>
        <div className="pf-actions">
          <Button variant="primary" onClick={start} disabled={!entry || !engineReady || running}>
            <RefreshCw size={16} strokeWidth={1.5} aria-hidden="true" />
            {running ? 'Profiling…' : profile ? 'Refresh' : 'Profile'}
          </Button>
          {running && dataset !== null ? <Button onClick={() => store.cancel(dataset)}>Cancel</Button> : null}
          {onExport && profile ? (
            <>
              <Button variant="quiet" onClick={() => onExport('json', profile)} aria-label={`Export profile of ${profile.relation} as JSON`}>
                <FileJson size={16} strokeWidth={1.5} aria-hidden="true" />
                JSON
              </Button>
              <Button variant="quiet" onClick={() => onExport('markdown', profile)} aria-label={`Export profile of ${profile.relation} as Markdown`}>
                <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
                Markdown
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <p className="pf-status" data-tone={slot.run.status === 'error' ? 'violation' : currency?.outdated ? 'neutral' : undefined}>
        {currency?.outdated && slot.run.status !== 'running' ? <Badge tone="neutral">Outdated</Badge> : null}
        {slot.run.status === 'error' ? <Badge tone="violation">Error</Badge> : null} {status}
      </p>

      {profile ? <ProfileBody profile={profile} outdated={currency?.outdated ?? false} selectedColumn={selectedColumn} onColumn={onColumn} /> : null}
    </section>
  );
}

function ProfileBody({ profile, outdated, selectedColumn, onColumn }: { profile: DatasetProfile; outdated: boolean; selectedColumn: string | null; onColumn(column: string | null): void }) {
  const id = useId();
  const flags = columnFlags(profile.relation, profile.columns);
  const summary: [string, string][] = [
    ['Rows', groupDigits(profile.rows)],
    ['Columns', groupDigits(String(profile.columnCount))],
    ['Missing values', groupDigits(profile.missingValues)],
    ['Duplicate rows', groupDigits(profile.duplicateRows)],
    ['Profile scope', 'Full table, exact'],
  ];
  return (
    <div className="pf-body" data-outdated={outdated || undefined}>
      <dl className="pf-summary" aria-label="Dataset summary">
        {summary.map(([k, v]) => (
          <div key={k} className="pf-summary-item">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <ul className="pf-notes">
        {profileNotes(profile).map((n) => (
          <li key={n}>{n}</li>
        ))}
        <li>Profiled at {new Date(profile.profiledAt).toLocaleString()}.</li>
      </ul>
      <section className="pf-flags" aria-labelledby={`${id}-flags`}>
        <h3 id={`${id}-flags`}>Data-quality flags{flags.length ? ` (${flags.length})` : ''}</h3>
        {flags.length ? (
          <ul>
            {flags.map((f) => (
              <li key={`${f.column}-${f.code}`}>
                <button type="button" className="pf-flag" onClick={() => onColumn(f.column)} title={`Show details of ${f.column}`}>
                  <TriangleAlert size={14} aria-hidden="true" />
                  <span>{f.text}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pf-muted">No spacing, placeholder, spelling or repeating-identifier flags in the profiled columns. Other problems are not looked for.</p>
        )}
        {profile.duplicateRows !== '0' ? <p className="pf-muted">{groupDigits(profile.duplicateRows)} rows are exact duplicates of another row.</p> : null}
      </section>
      <div className="pf-table-scroll" tabIndex={0} role="region" aria-labelledby={`${id}-caption`}>
        <table className="pf-table">
          <caption id={`${id}-caption`} className="visually-hidden">
            Column profile of {profile.relation}. Choose a column for details.
          </caption>
          <thead>
            <tr>
              <th scope="col">Column</th>
              <th scope="col">Type</th>
              <th scope="col">NULL %</th>
              <th scope="col" className="pf-num">
                Distinct
              </th>
              <th scope="col" className="pf-num">
                Duplicate values
              </th>
              <th scope="col">Top values</th>
              <th scope="col">Range</th>
            </tr>
          </thead>
          <tbody>
            {profile.columns.map((c) => {
              const selected = c.name === selectedColumn;
              const heights = topValueHeights(c.topValues);
              return (
                <tr key={c.name} className="pf-row" data-selected={selected || undefined} onClick={() => onColumn(c.name)}>
                  <th scope="row" className="pf-col-name">
                    <button type="button" className="pf-col-button" aria-pressed={selected} onClick={(e) => { e.stopPropagation(); onColumn(c.name); }}>
                      <TypeIcon typeClass={c.typeClass} />
                      <span className="pf-mono">{c.name}</span>
                      <span className="visually-hidden">, {TYPE_CLASS_LABEL[c.typeClass]}. Show details</span>
                    </button>
                  </th>
                  <td className="pf-mono pf-muted">{c.type}</td>
                  <td>
                    <span className="pf-null">
                      <span className="pf-meter" aria-hidden="true">
                        <span className="pf-meter-fill" data-tone="warning" style={{ width: `${barPercent(c.nulls, c.rows)}%` }} />
                      </span>
                      <span className="pf-num pf-mono">{percentText(c.nulls, c.rows)}</span>
                    </span>
                  </td>
                  <td className="pf-num pf-mono">{groupDigits(c.distinct)}</td>
                  <td className="pf-num pf-mono">{groupDigits(c.duplicateValues)}</td>
                  <td>
                    <span className="pf-spark" aria-hidden="true">
                      {heights.map((h, i) => (
                        <span key={i} className="pf-spark-bar" style={{ height: `${Math.max(h, 4)}%` }} />
                      ))}
                    </span>
                    <span className="visually-hidden">{topValuesSummary(c)}</span>
                  </td>
                  <td className="pf-range pf-mono">
                    {c.min && c.max && c.min.kind !== 'null' ? (
                      <>
                        <ProfileValue cell={c.min} /> <span className="pf-muted">…</span> <ProfileValue cell={c.max} />
                      </>
                    ) : (
                      <span className="pf-muted">{rangeText(c)}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {profile.skippedColumns.length ? (
        <p className="pf-note">
          Not profiled ({groupDigits(String(profile.skippedColumns.length))} columns): {profile.skippedColumns.slice(0, SKIPPED_SHOWN).map((c) => c.name).join(', ')}
          {profile.skippedColumns.length > SKIPPED_SHOWN ? `, and ${groupDigits(String(profile.skippedColumns.length - SKIPPED_SHOWN))} more` : ''}
        </p>
      ) : null}
    </div>
  );
}
