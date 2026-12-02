import { useCallback, useId, useMemo, useState } from 'react';
import type { BoundedResult } from '../../core/results/types';
import { Cell } from '../../ui/Table';
import {
  MAX_SERIES,
  buildChart,
  chartNotes,
  chartScope,
  defaultX,
  defaultYs,
  numericColumns,
  tickLabel,
  type ChartCategory,
  type ChartKind,
  type ChartModel,
} from './chartModel';

export interface ChartViewProps {
  readonly result: BoundedResult | null;
}

interface Picked {
  readonly i: number;
  readonly name: string;
}

const KINDS: readonly { readonly kind: ChartKind; readonly label: string }[] = [
  { kind: 'bar', label: 'Bar' },
  { kind: 'hbar', label: 'Horizontal bar' },
  { kind: 'line', label: 'Line' },
];
const DASH = ['', '6 3', '2 3', '8 3 2 3'];
/** Approximate width of one tick or label character at the chart's 11 px font. */
const CHAR = 6.6;
const HEIGHT = 300;
const ROW = 24;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);

/** A remembered column choice is kept only while it still names the same column. */
const valid = (r: BoundedResult, p: Picked) => r.columns[p.i]?.name === p.name;

function pointTitle(m: ChartModel, c: ChartCategory, s: number): string {
  const p = c.points[s];
  const name = m.series[s]?.name ?? '';
  const v = p?.exact ?? (p?.value != null ? `${p.value} (approximate)` : 'not plotted');
  return `${m.xName} ${c.label} · ${m.sum ? `sum of ${name}` : name}: ${v}${p?.approximate && p.exact !== null ? ' (drawn approximately)' : ''}`;
}

function Plot({ m, width, titleId, descId }: { m: ChartModel; width: number; titleId: string; descId: string }) {
  const [d0, d1] = m.domain;
  const span = d1 - d0 || 1;
  const cats = m.categories;
  const nS = Math.max(1, m.series.length);
  const tickChars = Math.max(...m.ticks.map((t) => tickLabel(t).length), 1);

  if (m.kind === 'hbar') {
    const labelChars = Math.min(24, Math.max(...cats.map((c) => c.label.length), 1));
    const left = Math.round(labelChars * CHAR + 16);
    const right = Math.round((tickChars * CHAR) / 2 + 12);
    const top = 8;
    const ph = cats.length * ROW;
    const height = top + ph + 28;
    const pw = Math.max(40, width - left - right);
    const x = (v: number) => left + ((v - d0) / span) * pw;
    const band = ROW;
    const bh = (band * 0.7) / nS;
    return (
      <svg className="ch-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={`${titleId} ${descId}`}>
        {m.ticks.map((t) => (
          <g key={t}>
            <line className="ch-grid" x1={x(t)} x2={x(t)} y1={top} y2={top + ph} />
            <text className="ch-tick" x={x(t)} y={top + ph + 16} textAnchor="middle">
              {tickLabel(t)}
            </text>
          </g>
        ))}
        <line className="ch-axis" x1={x(Math.max(d0, Math.min(0, d1)))} x2={x(Math.max(d0, Math.min(0, d1)))} y1={top} y2={top + ph} />
        {cats.map((c, ci) => {
          const y0 = top + ci * band + band * 0.15;
          return (
            <g key={c.key}>
              <text className="ch-tick" x={left - 8} y={top + ci * band + band / 2} textAnchor="end" dominantBaseline="middle">
                <title>{c.label}</title>
                {clip(c.label, 24)}
              </text>
              {c.points.map((p, s) => {
                if (p.value === null) return null;
                const a = x(Math.max(d0, Math.min(0, d1)));
                const b = x(p.value);
                return (
                  <rect key={s} className={`ch-bar ch-s${s}`} x={Math.min(a, b)} y={y0 + s * bh} width={Math.max(1, Math.abs(b - a))} height={Math.max(1, bh - 1)}>
                    <title>{pointTitle(m, c, s)}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
      </svg>
    );
  }

  const left = Math.round(tickChars * CHAR + 14);
  const right = 16;
  const top = 12;
  const pw0 = Math.max(40, width - left - right);
  const band = pw0 / Math.max(1, cats.length);
  const fit = Math.floor(band / CHAR);
  const longest = Math.max(...cats.map((c) => c.label.length), 1);
  const rotate = longest > fit;
  const every = band < 14 ? Math.ceil(14 / band) : 1;
  const bottom = rotate ? Math.round(Math.min(16, longest) * CHAR * 0.72 + 20) : 28;
  const ph = HEIGHT - top - bottom;
  const y = (v: number) => top + ph * (1 - (v - d0) / span);
  const cx = (i: number) => left + band * (i + 0.5);
  const zero = y(Math.max(d0, Math.min(0, d1)));

  return (
    <svg className="ch-svg" width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-labelledby={`${titleId} ${descId}`}>
      {m.ticks.map((t) => (
        <g key={t}>
          <line className="ch-grid" x1={left} x2={left + pw0} y1={y(t)} y2={y(t)} />
          <text className="ch-tick" x={left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">
            {tickLabel(t)}
          </text>
        </g>
      ))}
      <line className="ch-axis" x1={left} x2={left + pw0} y1={m.kind === 'line' ? top + ph : zero} y2={m.kind === 'line' ? top + ph : zero} />
      {cats.map((c, i) =>
        i % every === 0 ? (
          <text
            key={c.key}
            className="ch-tick"
            x={cx(i)}
            y={top + ph + 14}
            textAnchor={rotate ? 'end' : 'middle'}
            transform={rotate ? `rotate(-45 ${cx(i)} ${top + ph + 14})` : undefined}
          >
            <title>{c.label}</title>
            {clip(c.label, rotate ? 16 : Math.max(2, fit))}
          </text>
        ) : null,
      )}
      {m.kind === 'bar'
        ? cats.map((c, i) => {
            const bw = (band * 0.75) / nS;
            const x0 = left + band * i + band * 0.125;
            return (
              <g key={c.key}>
                {c.points.map((p, s) => {
                  if (p.value === null) return null;
                  const b = y(p.value);
                  return (
                    <rect key={s} className={`ch-bar ch-s${s}`} x={x0 + s * bw} y={Math.min(zero, b)} width={Math.max(1, bw - (nS > 1 ? 1 : 0))} height={Math.max(1, Math.abs(zero - b))}>
                      <title>{pointTitle(m, c, s)}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })
        : m.series.map((_, s) => {
            // A NULL or skipped value breaks the line (no interpolation across it).
            let d = '';
            let pen = false;
            cats.forEach((c, i) => {
              const v = c.points[s]?.value;
              if (v === null || v === undefined) {
                pen = false;
                return;
              }
              d += `${pen ? 'L' : 'M'}${cx(i).toFixed(2)} ${y(v).toFixed(2)}`;
              pen = true;
            });
            return (
              <g key={s} className={`ch-line ch-s${s}`}>
                <path d={d} strokeDasharray={DASH[s] || undefined} />
                {cats.map((c, i) => {
                  const v = c.points[s]?.value;
                  return v === null || v === undefined ? null : (
                    <circle key={c.key} cx={cx(i)} cy={y(v)} r={3}>
                      <title>{pointTitle(m, c, s)}</title>
                    </circle>
                  );
                })}
              </g>
            );
          })}
    </svg>
  );
}

function DataTable({ m, result }: { m: ChartModel; result: BoundedResult }) {
  return (
    <details className="ch-table">
      <summary>View data as table</summary>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Chart data">
        <table className="data-table">
          <caption className="visually-hidden">
            {m.sum ? `Sum of each Y column by ${m.xName}, over the loaded rows` : `Values drawn in the chart, one row per loaded row`}
          </caption>
          <thead>
            <tr>
              <th scope="col">{m.xName}</th>
              {m.sum ? (
                <th scope="col" data-numeric>
                  Loaded rows
                </th>
              ) : null}
              {m.series.map((s) => (
                <th key={s.column} scope="col" data-numeric>
                  {m.sum ? `Sum of ${s.name}` : s.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.categories.map((c) => {
              const row = c.row === undefined ? undefined : result.rows[c.row];
              return (
                <tr key={c.key}>
                  <th scope="row" className="mono">
                    {c.x ? <Cell cell={c.x} /> : c.label}
                  </th>
                  {m.sum ? <td data-numeric>{c.rows.toLocaleString('en-US')}</td> : null}
                  {m.series.map((s, si) => {
                    const p = c.points[si];
                    if (!m.sum && row) {
                      const cell = row[s.column];
                      return <td key={s.column} data-numeric>{cell ? <Cell cell={cell} /> : null}</td>;
                    }
                    return (
                      <td key={s.column} data-numeric>
                        {p?.exact ?? (p?.value != null ? `≈ ${p.value} (approximate)` : 'no values')}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/**
 * The Results "Chart" tab: a chart of the rows already loaded (never the full result), drawn in
 * SVG from exact text values parsed for plotting only. Every skipped, approximate or capped value
 * is stated, and the drawn values are available as a real table.
 */
export function ChartView({ result }: ChartViewProps) {
  const id = useId();
  const [kind, setKind] = useState<ChartKind>('bar');
  const [xPick, setX] = useState<Picked | null>(null);
  const [yPick, setY] = useState<readonly Picked[] | null>(null);
  const [sum, setSum] = useState(false);
  const [width, setWidth] = useState(640);

  // React 19 ref callback with cleanup: observes the plot box whenever it is mounted.
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth((old) => (old === w ? old : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const numeric = useMemo(() => (result ? numericColumns(result) : []), [result]);
  const x = result && xPick && valid(result, xPick) ? xPick.i : result ? defaultX(result) : 0;
  const ysValid = result && yPick ? yPick.filter((p) => valid(result, p) && numeric.includes(p.i)).map((p) => p.i) : null;
  const ys = result ? (ysValid ?? defaultYs(result, x)) : [];
  // Bounded by the loaded rows; recomputed only when a control changes or the plot resizes.
  const model = result && ys.length ? buildChart(result, kind, { x, ys, sum }) : null;

  if (!result) return <div className="ch-view"><p className="empty-note">Run SQL to chart its result.</p></div>;
  if (!result.columns.length || !result.rows.length) return <div className="ch-view"><p className="empty-note">This result has no rows to chart.</p></div>;
  if (!numeric.length) return <div className="ch-view"><p className="empty-note">This result has no numeric column to chart.</p></div>;

  const pick = (i: number): Picked => ({ i, name: result.columns[i]?.name ?? '' });
  const toggleY = (i: number, on: boolean) => {
    const next = on ? [...ys, i] : ys.filter((v) => v !== i);
    setY(next.map(pick));
  };
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;
  const notes = model ? chartNotes(model) : [];
  const kindLabel = KINDS.find((k) => k.kind === kind)?.label ?? '';

  return (
    <div className="ch-view">
      <div className="ch-controls">
        <label className="ch-field">
          <span className="ch-label">Chart type</span>
          <select className="ch-select" value={kind} onChange={(e) => setKind(e.target.value as ChartKind)}>
            {KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label className="ch-field">
          <span className="ch-label">X column</span>
          <select className="ch-select" value={x} onChange={(e) => setX(pick(Number(e.target.value)))}>
            {result.columns.map((c, i) => (
              <option key={i} value={i}>
                {c.name} ({c.type})
              </option>
            ))}
          </select>
        </label>
        <fieldset className="ch-field ch-ys">
          <legend className="ch-label">Y columns (numeric, up to {MAX_SERIES})</legend>
          <div className="ch-ys-list">
            {numeric.map((i) => {
              const on = ys.includes(i);
              return (
                <label key={i} className="ch-check">
                  <input type="checkbox" checked={on} disabled={!on && ys.length >= MAX_SERIES} onChange={(e) => toggleY(i, e.target.checked)} />
                  <span className="mono">{result.columns[i]?.name}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <label className="ch-check ch-sum">
          <input type="checkbox" checked={sum} onChange={(e) => setSum(e.target.checked)} />
          Sum Y by X over loaded rows
        </label>
      </div>

      {model ? (
        <>
          <p className="ch-scope">{chartScope(model)}</p>
          {notes.length ? (
            <ul className="ch-notes">
              {notes.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : null}
          {model.series.length > 1 ? (
            <ul className="ch-legend" aria-label="Legend">
              {model.series.map((s, i) => (
                <li key={s.column}>
                  <span className={`ch-swatch ch-s${i}`} data-kind={kind === 'line' ? 'line' : 'bar'} data-dash={i} aria-hidden="true" />
                  <span className="mono">{s.name}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {model.hasValues ? (
            <div className="ch-plot" ref={measure}>
              <span id={titleId} className="visually-hidden">
                {`${kindLabel} chart of ${model.series.map((s) => (model.sum ? `sum of ${s.name}` : s.name)).join(', ')} by ${model.xName}.`}
              </span>
              <span id={descId} className="visually-hidden">
                {`${chartScope(model)} The values are in the table under "View data as table".`}
              </span>
              <Plot m={model} width={width} titleId={titleId} descId={descId} />
            </div>
          ) : (
            <p className="empty-note">None of the drawn values can be plotted. The notes above say why.</p>
          )}
          <DataTable m={model} result={result} />
        </>
      ) : (
        <p className="empty-note">Choose at least one Y column. Identifier columns, such as order_id, are not chosen for you: charting them measures nothing.</p>
      )}
    </div>
  );
}
