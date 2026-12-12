// Chart model for the Results "Chart" tab: pure functions from a BoundedResult to what the SVG
// draws. Only the rows already loaded are charted (never the full result). Values stay exact text;
// they are parsed to JavaScript numbers for plotting only, and every value that is not plotted, or
// plotted inexactly, is counted so the view can say so.
import type { BoundedResult, CellText } from '../../core/results/types';
import { isNumericType } from '../../ui/Table';

export type ChartKind = 'bar' | 'hbar' | 'line';

/** At most this many categories (bars or points per series) are drawn. */
export const MAX_CATEGORIES = 50;
/** At most this many Y columns are drawn at once (one colour each). */
export const MAX_SERIES = 4;

export interface ChartSelection {
  /** Index of the X column in `result.columns`. */
  readonly x: number;
  /** Indexes of the Y columns (numeric columns only), in drawing order. */
  readonly ys: readonly number[];
  /** "Sum Y by X over loaded rows": one category per distinct X value. */
  readonly sum: boolean;
}

export interface ChartPoint {
  /** The value to plot, or null when nothing is plotted for this category. */
  readonly value: number | null;
  /** Exact text of the value (the cell text, or the exact decimal sum); null for SQL NULL / nothing. */
  readonly exact: string | null;
  /** The plotted number differs from the exact value (beyond 2^53, or a floating-point sum). */
  readonly approximate: boolean;
}

export interface ChartCategory {
  /** Stable key (row index, or the X value's kind and text when summing). */
  readonly key: string;
  /** X value as shown: exact text, "NULL", "(empty string)" or a not-shown marker. */
  readonly label: string;
  /** Loaded rows in this category. */
  readonly rows: number;
  /** Index of the loaded row (one row per category, when not summing). */
  readonly row?: number;
  /** The X cell itself (the first one of the category), for an exact table rendering. */
  readonly x?: CellText;
  /** One per series, in series order. */
  readonly points: readonly ChartPoint[];
}

export interface SeriesCounts {
  /** SQL NULL values (skipped). */
  readonly nulls: number;
  /** Text that is not a plain number (skipped). */
  readonly notNumeric: number;
  /** inf, -inf, nan (skipped). */
  readonly nonFinite: number;
  /** Values beyond ±2^53, plotted approximately. */
  readonly imprecise: number;
  /** Cells whose exact text is not available in this result, or was cut (skipped). */
  readonly unavailable: number;
}

export interface ChartModel {
  readonly kind: ChartKind;
  readonly xName: string;
  readonly series: readonly { readonly column: number; readonly name: string }[];
  /** Drawn categories (at most MAX_CATEGORIES). */
  readonly categories: readonly ChartCategory[];
  /** Categories before the cap. */
  readonly totalCategories: number;
  readonly loadedRows: number;
  /** Rows were withheld: the full result has more rows than are loaded. */
  readonly moreRows: boolean;
  /** Not every column of the result is loaded. */
  readonly moreColumns: boolean;
  readonly sum: boolean;
  /** Y columns asked for beyond MAX_SERIES (not drawn). */
  readonly droppedSeries: number;
  /** Counts per series, over every loaded row (not only the drawn categories). */
  readonly counts: readonly SeriesCounts[];
  /** Some sums mix values that cannot be added exactly (exponent notation), so they are approximate. */
  readonly approximateSums: boolean;
  /** Floating-point sums past the largest DOUBLE, which are left out. */
  readonly overflowedSums?: number;
  /** Value axis: [min, max] of the ticks, and the ticks. */
  readonly domain: readonly [number, number];
  readonly ticks: readonly number[];
  /** True when at least one drawn point has a value. */
  readonly hasValues: boolean;
}

const TEXTUAL = /^(VARCHAR|TEXT|STRING|CHAR|BPCHAR|UUID|ENUM|BOOLEAN|BOOL)/i;
const TEMPORAL = /^(DATE|TIME|TIMESTAMP|INTERVAL)/i;
const n = (v: number) => v.toLocaleString('en-US');
const rowsWord = (v: number) => `${n(v)} ${v === 1 ? 'row' : 'rows'}`;

/** Indexes of the numeric columns (by DuckDB type). */
export function numericColumns(result: BoundedResult): number[] {
  return result.columns.flatMap((c, i) => (isNumericType(c.type) ? [i] : []));
}

/** Default X: the first text or date column, else the first non-numeric column, else the first column. */
export function defaultX(result: BoundedResult): number {
  const cols = result.columns;
  const i = cols.findIndex((c) => !isNumericType(c.type) && (TEXTUAL.test(c.type) || TEMPORAL.test(c.type)));
  if (i >= 0) return i;
  const j = cols.findIndex((c) => !isNumericType(c.type));
  return j >= 0 ? j : 0;
}

/** A column named like an identifier (id, order_id, customerId): its values are labels, not amounts. */
export const looksLikeId = (name: string) => /(^|_)id$|^id_|(^|_)(key|code|number|no)$/i.test(name) || /[a-z](Id|ID|Key|Code)$/.test(name);

/**
 * Default Y: the first numeric column that is not the X column and not an identifier. Charting an
 * identifier (an order number, a key) measures nothing, so when only identifiers are numeric no
 * column is chosen and the user picks one.
 */
export function defaultYs(result: BoundedResult, x: number): number[] {
  const y = numericColumns(result).find((i) => i !== x && !looksLikeId(result.columns[i]?.name ?? ''));
  return y === undefined ? [] : [y];
}

/** The X value as a label: exact text, with NULL, the empty string and unavailable values marked. */
export function categoryLabel(c: CellText | undefined): string {
  if (!c || c.kind === 'null') return 'NULL';
  if (c.kind === 'unsupported') return `(${c.type} not shown)`;
  if (c.text === '') return '(empty string)';
  return c.truncated ? `${c.text}…` : c.text;
}

const categoryKey = (c: CellText | undefined) => (!c || c.kind === 'null' ? 'n' : c.kind === 'unsupported' ? `u:${c.type}` : `t:${c.truncated ? 'cut:' : ''}${c.text}`);

const PLAIN = /^([-+]?)(\d*)(?:\.(\d*))?$/;
const EXPONENT = /^[-+]?(\d+\.?\d*|\.\d+)[eE][-+]?\d+$/;
const NON_FINITE = /^[-+]?(inf|infinity|nan)$/i;
const LIMIT = 2 ** 53;
const BIG_LIMIT = 2n ** 53n;

type Parsed =
  | { readonly kind: 'null' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'not-numeric' }
  | { readonly kind: 'non-finite' }
  | { readonly kind: 'number'; readonly text: string; readonly value: number; readonly imprecise: boolean; readonly plain: boolean };

/** One Y cell parsed for plotting (its exact text is kept alongside). */
export function parseValue(c: CellText | undefined): Parsed {
  if (!c || c.kind === 'null') return { kind: 'null' };
  if (c.kind === 'unsupported' || c.truncated) return { kind: 'unavailable' };
  const t = c.text.trim();
  if (NON_FINITE.test(t)) return { kind: 'non-finite' };
  const m = PLAIN.exec(t);
  const plain = m !== null && ((m[2] ?? '') + (m[3] ?? '')).length > 0;
  if (!plain && !EXPONENT.test(t)) return { kind: 'not-numeric' };
  const value = Number(t);
  if (!Number.isFinite(value)) return { kind: 'non-finite' };
  // Beyond ±2^53 is judged on the exact digits: 2^53 + 1 parses to exactly 2^53.
  const intDigits = plain && m ? (m[2] ?? '').replace(/^0+/, '') : '';
  const imprecise = plain ? intDigits.length > 15 && BigInt(intDigits) > BIG_LIMIT : Math.abs(value) > LIMIT;
  return { kind: 'number', text: c.text, value, imprecise, plain };
}

/** Exact sum of plain decimal texts (no exponent), formatted at the largest scale. */
export function exactDecimalSum(texts: readonly string[]): string {
  let scale = 0;
  const parts = texts.map((t) => {
    const m = PLAIN.exec(t.trim());
    if (!m) throw new Error('not a plain decimal');
    const frac = m[3] ?? '';
    scale = Math.max(scale, frac.length);
    return { neg: m[1] === '-', int: m[2] ?? '', frac };
  });
  let total = 0n;
  for (const p of parts) {
    const digits = `${p.int}${p.frac.padEnd(scale, '0')}` || '0';
    const v = BigInt(digits);
    total += p.neg ? -v : v;
  }
  const neg = total < 0n;
  const abs = (neg ? -total : total).toString().padStart(scale + 1, '0');
  const body = scale ? `${abs.slice(0, abs.length - scale)}.${abs.slice(abs.length - scale)}` : abs;
  return `${neg ? '-' : ''}${body}`;
}

/** Significant digits of a plain decimal text (leading and trailing zeros do not count). */
export function significantDigits(text: string): number {
  const digits = text.replace(/[^0-9]/g, '').replace(/^0+/, '');
  const trimmed = text.includes('.') ? digits.replace(/0+$/, '') : digits;
  return trimmed.length;
}

/** "Nice" axis ticks covering [min, max]. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    if (min === 0) return [0, 1];
    const pad = Math.abs(min) * 0.1;
    return niceTicks(Math.min(min - pad, min > 0 ? 0 : min - pad), Math.max(max + pad, max < 0 ? 0 : max + pad), count);
  }
  const span = max - min;
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let i = 0, v = lo; v <= hi + step / 2 && i < 50; i++, v = lo + i * step) out.push(Number(v.toPrecision(12)));
  return out;
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const plainFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
/** Tick label: grouped digits, compact for large magnitudes. */
export function tickLabel(v: number): string {
  return Math.abs(v) >= 1e6 ? compact.format(v) : plainFmt.format(v);
}

/** Builds what the chart draws for one selection. Pure. */
export function buildChart(result: BoundedResult, kind: ChartKind, sel: ChartSelection): ChartModel {
  const numeric = new Set(numericColumns(result));
  const wanted = sel.ys.filter((i) => numeric.has(i));
  const ys = wanted.slice(0, MAX_SERIES);
  const series = ys.map((i) => ({ column: i, name: result.columns[i]?.name ?? '' }));
  const counts = ys.map(() => ({ nulls: 0, notNumeric: 0, nonFinite: 0, imprecise: 0, unavailable: 0 }));
  const t = result.truncation;
  let approximateSums = false;
  let overflowedSums = 0;

  // Parse every loaded Y value once, counting what is skipped or inexact.
  const parsed = result.rows.map((row) =>
    ys.map((ci, s) => {
      const p = parseValue(row[ci]);
      const c = counts[s];
      if (c) {
        if (p.kind === 'null') c.nulls++;
        else if (p.kind === 'unavailable') c.unavailable++;
        else if (p.kind === 'not-numeric') c.notNumeric++;
        else if (p.kind === 'non-finite') c.nonFinite++;
        else if (p.imprecise) c.imprecise++;
      }
      return p;
    }),
  );

  let all: ChartCategory[];
  if (!sel.sum) {
    all = result.rows.map((row, ri) => ({
      key: `r${ri}`,
      row: ri,
      x: row[sel.x],
      label: categoryLabel(row[sel.x]),
      rows: 1,
      points: (parsed[ri] ?? []).map((p) => (p.kind === 'number' ? { value: p.value, exact: p.text, approximate: p.imprecise } : { value: null, exact: null, approximate: false })),
    }));
  } else {
    const groups = new Map<string, { label: string; x: CellText | undefined; rows: number; values: Extract<Parsed, { kind: 'number' }>[][] }>();
    result.rows.forEach((row, ri) => {
      const key = categoryKey(row[sel.x]);
      let g = groups.get(key);
      if (!g) {
        g = { label: categoryLabel(row[sel.x]), x: row[sel.x], rows: 0, values: ys.map(() => []) };
        groups.set(key, g);
      }
      g.rows++;
      (parsed[ri] ?? []).forEach((p, s) => {
        if (p.kind === 'number') g.values[s]?.push(p);
      });
    });
    all = [...groups].map(([key, g]) => ({
      key,
      label: g.label,
      ...(g.x ? { x: g.x } : {}),
      rows: g.rows,
      points: g.values.map((vs) => {
        if (!vs.length) return { value: null, exact: null, approximate: false };
        if (vs.every((p) => p.plain)) {
          const exact = exactDecimalSum(vs.map((p) => p.text));
          // Plotted approximately when the exact sum is beyond 2^53 or has more digits than a double keeps.
          const plotted = Number(exact);
          return { value: plotted, exact, approximate: Math.abs(plotted) > LIMIT || significantDigits(exact) > 15 };
        }
        const total = vs.reduce((a, p) => a + p.value, 0);
        if (!Number.isFinite(total)) {
          overflowedSums++;
          return { value: null, exact: null, approximate: false };
        }
        approximateSums = true;
        return { value: total, exact: null, approximate: true };
      }),
    }));
  }

  const categories = all.slice(0, MAX_CATEGORIES);
  const values = categories.flatMap((c) => c.points.flatMap((p) => (p.value === null ? [] : [p.value])));
  const hasValues = values.length > 0;
  let lo = hasValues ? Math.min(...values) : 0;
  let hi = hasValues ? Math.max(...values) : 1;
  if (kind !== 'line') {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  const ticks = niceTicks(lo, hi);
  return {
    kind,
    xName: result.columns[sel.x]?.name ?? '',
    series,
    categories,
    totalCategories: all.length,
    loadedRows: result.rows.length,
    moreRows: t.rows || t.display || t.bytes,
    moreColumns: t.columns !== null,
    sum: sel.sum,
    droppedSeries: wanted.length - ys.length,
    counts,
    approximateSums,
    overflowedSums,
    domain: [ticks[0] ?? lo, ticks[ticks.length - 1] ?? hi],
    ticks,
    hasValues,
  };
}

/** The scope line, always shown: what the chart covers. */
export function chartScope(m: ChartModel): string {
  const base = `Chart of the ${n(m.loadedRows)} loaded ${m.loadedRows === 1 ? 'row' : 'rows'}`;
  return m.moreRows ? `${base}; the full result has more rows, which are not charted.` : `${base}.`;
}

/** Every caveat of the drawn chart, in plain words (each separately). */
export function chartNotes(m: ChartModel): string[] {
  const notes: string[] = [];
  if (m.sum) notes.push(`Sum of each Y column by ${m.xName} over the loaded rows only (not the full result).`);
  if (m.totalCategories > m.categories.length) {
    notes.push(
      m.sum
        ? `Only the first ${n(m.categories.length)} of ${n(m.totalCategories)} ${m.xName} values are drawn (limit ${MAX_CATEGORIES}).`
        : `Only the first ${n(m.categories.length)} of the ${rowsWord(m.totalCategories)} are drawn (limit ${MAX_CATEGORIES}).`,
    );
  }
  if (m.overflowedSums) notes.push(`${n(m.overflowedSums)} ${m.overflowedSums === 1 ? 'sum overflows' : 'sums overflow'} the range of a DOUBLE and ${m.overflowedSums === 1 ? 'is' : 'are'} not drawn.`);
  if (m.droppedSeries > 0) notes.push(`At most ${MAX_SERIES} Y columns are drawn; ${n(m.droppedSeries)} more ${m.droppedSeries === 1 ? 'was' : 'were'} not drawn.`);
  m.series.forEach((s, i) => {
    const c = m.counts[i];
    if (!c) return;
    const name = m.series.length > 1 ? ` in ${s.name}` : '';
    if (c.nulls) notes.push(`${n(c.nulls)} NULL ${c.nulls === 1 ? 'value' : 'values'}${name} ${c.nulls === 1 ? 'is' : 'are'} skipped.`);
    if (c.notNumeric) notes.push(`${n(c.notNumeric)} ${c.notNumeric === 1 ? 'value' : 'values'}${name} ${c.notNumeric === 1 ? 'is' : 'are'} not a plain number and ${c.notNumeric === 1 ? 'is' : 'are'} skipped.`);
    if (c.nonFinite) notes.push(`${n(c.nonFinite)} ${c.nonFinite === 1 ? 'value' : 'values'}${name} ${c.nonFinite === 1 ? 'is' : 'are'} not finite (inf or nan) and ${c.nonFinite === 1 ? 'is' : 'are'} skipped.`);
    if (c.unavailable) notes.push(`${n(c.unavailable)} ${c.unavailable === 1 ? 'value' : 'values'}${name} ${c.unavailable === 1 ? 'is' : 'are'} not available exactly in this result and ${c.unavailable === 1 ? 'is' : 'are'} skipped.`);
    if (c.imprecise) notes.push(`${n(c.imprecise)} ${c.imprecise === 1 ? 'value' : 'values'}${name} ${c.imprecise === 1 ? 'is' : 'are'} beyond ±2^53, so ${c.imprecise === 1 ? 'its bar or point is' : 'their bars or points are'} drawn approximately; the table shows the exact text.`);
  });
  if (m.sum && m.categories.some((c) => c.points.some((p) => p.approximate && p.exact !== null))) notes.push('Some sums have more digits than the chart can draw exactly; the table shows the exact sums.');
  if (m.approximateSums) notes.push('Some sums include values in exponent notation and are computed in floating point; they are approximate and marked in the table.');
  if (m.moreColumns) notes.push('Not every column of the result is loaded, so not every column can be charted.');
  if (m.kind === 'line') notes.push(m.sum ? `Points follow the order in which each ${m.xName} value first appears in the loaded rows.` : 'Points follow the loaded row order.');
  return notes;
}
