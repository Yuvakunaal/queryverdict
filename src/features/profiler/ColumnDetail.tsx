import { Braces, Calendar, Hash, Percent, ToggleLeft, Type, X } from 'lucide-react';
import { useId, useSyncExternalStore, type ReactNode } from 'react';
import type { DatasetEntry } from '../../core/datasets/types';
import type { ColumnProfile, Histogram } from '../../core/profiling/profile';
import type { TypeClass } from '../../core/profiling/sql';
import type { CellText } from '../../core/results/types';
import { slotFor, type ProfilerStore } from '../../stores/profilerStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { groupDigits } from '../explorer/model';
import { barPercent, entryFor, findColumn, percentText, profileCurrency, TYPE_CLASS_LABEL } from './model';

const ICONS = { integer: Hash, decimal: Percent, text: Type, temporal: Calendar, boolean: ToggleLeft, other: Braces } as const;

/** Decorative type icon (the type is always also given as text). */
export function TypeIcon({ typeClass }: { typeClass: TypeClass }) {
  const Icon = ICONS[typeClass];
  return <Icon className="pf-type-icon" data-class={typeClass} size={16} strokeWidth={1.5} aria-hidden="true" focusable="false" />;
}

/** A profiled value: NULL and the empty string are labelled tokens; cut text is marked. */
export function ProfileValue({ cell }: { cell: CellText | null }) {
  if (cell === null) return <span className="pf-muted">—</span>;
  if (cell.kind === 'null') {
    return (
      <span className="pf-token" data-token="null">
        NULL<span className="visually-hidden"> (no value)</span>
      </span>
    );
  }
  if (cell.kind === 'unsupported') return <span className="pf-token">{cell.type} not shown</span>;
  if (cell.text === '') {
    return (
      <span className="pf-token" data-token="empty">
        empty<span className="visually-hidden"> string</span>
      </span>
    );
  }
  return (
    <span className="pf-value" title={cell.text}>
      {cell.text}
      {cell.truncated ? (
        <span className="pf-token" data-token="cut">
          …<span className="visually-hidden"> (text cut)</span>
        </span>
      ) : null}
    </span>
  );
}

const exactText = (s: string | null) => (s === null ? '—' : groupDigits(s));
/** Shortened axis label for a DOUBLE edge (the exact edge text is in the tooltip and table). */
function axisLabel(text: string): string {
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  if (n !== 0 && (Math.abs(n) >= 1e6 || Math.abs(n) < 1e-3)) return n.toExponential(2);
  return String(Number(n.toPrecision(4)));
}

/** 12-bin histogram: SVG bars (decorative for assistive technology) plus a visually hidden table. */
export function HistogramChart({ histogram, column }: { histogram: Histogram; column: string }) {
  const id = useId();
  const W = 288;
  const H = 148;
  const left = 40;
  const right = 8;
  const top = 8;
  const bottom = 28;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const max = histogram.bins.reduce((m, b) => (BigInt(b.count) > m ? BigInt(b.count) : m), 0n);
  const h = (count: string) => (max === 0n ? 0 : (Number((BigInt(count) * 10_000n) / max) / 10_000) * plotH);
  const bw = plotW / histogram.bins.length;
  const first = histogram.bins[0];
  const last = histogram.bins[histogram.bins.length - 1];
  const half = max / 2n;
  const ticks = max === 0n ? ['0'] : max === 1n ? ['0', '1'] : ['0', half.toString(), max.toString()];
  return (
    <figure className="pf-histogram" aria-labelledby={`${id}-cap`}>
      <figcaption id={`${id}-cap`} className="pf-section-label">
        Histogram · {histogram.bins.length === 1 ? 'every value is equal' : `${histogram.bins.length} equal-width bins`}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="pf-histogram-svg" aria-hidden="true" focusable="false">
        {ticks.map((t) => {
          const y = top + plotH - h(t);
          return (
            <g key={t}>
              <line className="pf-grid" x1={left} x2={W - right} y1={y} y2={y} />
              <text className="pf-axis" x={left - 4} y={y + 3} textAnchor="end">
                {groupDigits(t)}
              </text>
            </g>
          );
        })}
        {histogram.bins.map((b, i) => {
          const bh = h(b.count);
          return (
            <rect key={i} className="pf-hist-bar" x={left + i * bw + 1} y={top + plotH - bh} width={Math.max(1, bw - 2)} height={bh}>
              <title>{`${b.lo} to ${b.hi}: ${groupDigits(b.count)} ${b.count === '1' ? 'value' : 'values'}`}</title>
            </rect>
          );
        })}
        <line className="pf-axis-line" x1={left} x2={W - right} y1={top + plotH} y2={top + plotH} />
        {first ? (
          <text className="pf-axis" x={left} y={H - 10} textAnchor="start">
            {axisLabel(first.lo)}
          </text>
        ) : null}
        {last ? (
          <text className="pf-axis" x={W - right} y={H - 10} textAnchor="end">
            {axisLabel(last.hi)}
          </text>
        ) : null}
      </svg>
      <table className="visually-hidden">
        <caption>Histogram of {column}</caption>
        <thead>
          <tr>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Values</th>
          </tr>
        </thead>
        <tbody>
          {histogram.bins.map((b, i) => (
            <tr key={i}>
              <td>{b.lo}</td>
              <td>{b.hi}</td>
              <td>{b.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export interface ColumnDetailProps {
  readonly column: ColumnProfile;
  /** The profile no longer matches the data (the reason is shown). */
  readonly outdatedMessage?: string | null;
  onClose?(): void;
}

/** Detail of one profiled column, for a right-hand inspector. Shows only what was profiled; starts no engine work. */
export function ColumnDetail({ column: c, outdatedMessage, onClose }: ColumnDetailProps) {
  const id = useId();
  const numeric = c.typeClass === 'integer' || c.typeClass === 'decimal';
  const rows: [string, ReactNode][] = [
    ['Type', <span className="pf-mono">{c.type}</span>],
    ['Completeness', percentText(c.nonNull, c.rows)],
    ['NULLs', exactText(c.nulls)],
    ['Distinct', exactText(c.distinct)],
    ['Minimum', <ProfileValue cell={c.min} />],
    ['Maximum', <ProfileValue cell={c.max} />],
  ];
  if (c.typeClass === 'text') rows.push(['Shortest', c.minLength === null ? '—' : `${groupDigits(c.minLength)} characters`], ['Longest', c.maxLength === null ? '—' : `${groupDigits(c.maxLength)} characters`]);
  if (numeric) rows.push(['Mean', c.mean ?? '—'], ['Median', c.median ?? '—'], ['Std. dev.', c.stddev ?? '—']);
  return (
    <section className="pf-detail" aria-labelledby={`${id}-title`}>
      <header className="pf-detail-head">
        <TypeIcon typeClass={c.typeClass} />
        <h2 id={`${id}-title`} className="pf-detail-title">
          {c.name}
        </h2>
        <span className="visually-hidden">{TYPE_CLASS_LABEL[c.typeClass]} column</span>
        {onClose ? (
          <Button variant="quiet" className="pf-icon-btn" aria-label={`Close details of ${c.name}`} onClick={onClose}>
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </Button>
        ) : null}
      </header>
      {outdatedMessage ? (
        <p className="pf-banner" data-tone="neutral">
          <Badge tone="neutral">Outdated</Badge> {outdatedMessage}
        </p>
      ) : null}
      <dl className="pf-stats">
        {rows.map(([k, v]) => (
          <div key={k} className="pf-stat">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="pf-note">
        Counts are exact, computed by DuckDB over every row.
        {numeric ? ` Mean, median and standard deviation are computed by DuckDB over every ${c.finiteOnly ? 'finite ' : ''}non-null value (floating point).` : ''}
      </p>
      {c.nonFinite && c.nonFinite !== '0' ? <p className="pf-note">{groupDigits(c.nonFinite)} NaN or infinite {c.nonFinite === '1' ? 'value is' : 'values are'} excluded from the mean, median, standard deviation and histogram.</p> : null}
      {c.overflowed?.length ? <p className="pf-note" role="note">Not shown because the calculation overflows the range of a DOUBLE: {c.overflowed.join(', ')}.</p> : null}
      {c.momentsError ? <p className="pf-note" role="note">Mean, median and standard deviation could not be computed: {c.momentsError}</p> : null}
      {numeric && c.histogram ? <HistogramChart histogram={c.histogram} column={c.name} /> : null}
      {numeric && c.histogramError ? <p className="pf-note">The histogram could not be computed: {c.histogramError}</p> : null}
      {numeric && !c.histogram && !c.histogramError ? <p className="pf-note">No histogram: the column has no {c.finiteOnly ? 'finite ' : ''}values.</p> : null}
      <div className="pf-common">
        <h3 className="pf-section-label">Most common values</h3>
        {c.topValues.length ? (
          <table className="pf-common-table">
            <caption className="visually-hidden">Most common values of {c.name}, with exact counts</caption>
            <thead className="visually-hidden">
              <tr>
                <th scope="col">Value</th>
                <th scope="col">Share of rows</th>
                <th scope="col">Count</th>
              </tr>
            </thead>
            <tbody>
              {c.topValues.map((v, i) => (
                <tr key={i}>
                  <th scope="row" className="pf-common-value">
                    <ProfileValue cell={v.value} />
                  </th>
                  <td className="pf-common-bar">
                    <span className="pf-meter" aria-hidden="true">
                      <span className="pf-meter-fill" data-tone="info" style={{ width: `${barPercent(v.count, c.rows)}%` }} />
                    </span>
                    <span className="visually-hidden">{percentText(v.count, c.rows)}</span>
                  </td>
                  <td className="pf-num">{groupDigits(v.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="pf-note">No values (the table is empty).</p>
        )}
        {c.topValuesCapped ? <p className="pf-note">Showing the {c.topValues.length} most common values; other values exist.</p> : null}
      </div>
    </section>
  );
}

export interface ProfiledColumnDetailProps {
  readonly store: ProfilerStore;
  readonly entries: readonly DatasetEntry[];
  readonly dataset: string | null;
  readonly column: string | null;
  onClose?(): void;
}

/** Store-connected detail for the shell's inspector; renders nothing when the column has no profile. */
export function ProfiledColumnDetail({ store, entries, dataset, column, onClose }: ProfiledColumnDetailProps) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const profile = slotFor(state, dataset).profile;
  const col = findColumn(profile, column);
  if (!profile || !col) return null;
  const currency = profileCurrency(profile, state.engine, entryFor(entries, dataset));
  return <ColumnDetail column={col} outdatedMessage={currency.message} {...(onClose ? { onClose } : {})} />;
}
