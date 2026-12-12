// Sorting and column statistics over the rows already loaded into the grid (display only: nothing
// runs on the engine, and exports keep the engine's order). Values are exact engine text; integers
// and decimals are ordered and summed exactly, floating point is labelled approximate.
import type { BoundedResult, CellText } from '../../core/results/types';
import { isNumericType } from '../../ui/Table';

export interface SortState {
  readonly column: number;
  readonly descending: boolean;
}

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?$/;

const INFINITE = /^([+-]?)inf(inity)?$/i;

/** A numeric text as a number, DuckDB's `inf`, `-inf` and `nan` included (Number reads none of them). */
function toNumber(text: string): number {
  const m = INFINITE.exec(text);
  return m ? (m[1] === '-' ? -Infinity : Infinity) : Number(text);
}

/**
 * The order DuckDB gives numeric texts: -inf, then the finite values, then inf, then NaN (plain
 * decimals exactly; others through Number).
 */
export function compareNumeric(a: string, b: string): number {
  const x = DECIMAL.exec(a);
  const y = DECIMAL.exec(b);
  if (!x || !y) {
    const p = toNumber(a);
    const q = toNumber(b);
    if (Number.isNaN(p) || Number.isNaN(q)) return Number.isNaN(p) === Number.isNaN(q) ? 0 : Number.isNaN(p) ? 1 : -1;
    return p < q ? -1 : p > q ? 1 : 0;
  }
  const places = Math.max(x[3]?.length ?? 0, y[3]?.length ?? 0);
  const big = (m: RegExpExecArray) => BigInt(`${m[1] ?? ''}${m[2]}${(m[3] ?? '').padEnd(places, '0')}`);
  const d = big(x) - big(y);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}

const textOf = (c: CellText | undefined) => (c?.kind === 'text' ? c.text : null);

/** Display order of the loaded rows (original indexes). NULLs and unshown values come last. */
export function sortedOrder(result: BoundedResult, sort: SortState | null): number[] | null {
  if (!sort) return null;
  const numeric = isNumericType(result.columns[sort.column]?.type);
  const order = result.rows.map((_, i) => i);
  order.sort((i, j) => {
    const a = textOf(result.rows[i]?.[sort.column]);
    const b = textOf(result.rows[j]?.[sort.column]);
    if (a === null || b === null) return a === null && b === null ? i - j : a === null ? 1 : -1;
    const c = numeric ? compareNumeric(a, b) : a < b ? -1 : a > b ? 1 : 0;
    return c === 0 ? i - j : sort.descending ? -c : c;
  });
  return order;
}

export interface ColumnStats {
  readonly values: number;
  readonly nulls: number;
  readonly distinct: number;
  readonly min: string | null;
  readonly max: string | null;
  /** Exact for integers and decimals; floating point is marked approximate. */
  readonly sum: string | null;
  readonly average: string | null;
  readonly approximate: boolean;
  /** Floating point: NaN and infinite values, which the sum and average leave out. */
  readonly nonFinite: number;
  /** The finite values add up past the largest DOUBLE, so no sum is given. */
  readonly overflow: boolean;
  /** Some values were cut or not shown, so they are left out. */
  readonly incomplete: boolean;
}

const scaled = (units: bigint, places: number) => {
  if (!places) return units.toString();
  const sign = units < 0n ? '-' : '';
  const digits = (units < 0n ? -units : units).toString().padStart(places + 1, '0');
  return `${sign}${digits.slice(0, -places)}.${digits.slice(-places)}`;
};

/** Twelve significant digits; a value that rounding would push past the largest DOUBLE stays whole. */
function rounded(x: number): string {
  const short = Number(x.toPrecision(12));
  return String(Number.isFinite(short) ? short : x);
}

export function columnStats(result: BoundedResult, column: number): ColumnStats {
  const type = result.columns[column]?.type;
  const numeric = isNumericType(type);
  let nulls = 0;
  let incomplete = false;
  const texts: string[] = [];
  for (const r of result.rows) {
    const c = r[column];
    if (c?.kind === 'null') nulls++;
    else if (c?.kind === 'text' && !c.truncated) texts.push(c.text);
    else incomplete = true;
  }
  const order = numeric ? compareNumeric : (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  let min: string | null = null;
  let max: string | null = null;
  for (const t of texts) {
    if (min === null || order(t, min) < 0) min = t;
    if (max === null || order(t, max) > 0) max = t;
  }
  let sum: string | null = null;
  let average: string | null = null;
  let approximate = false;
  let nonFinite = 0;
  let overflow = false;
  if (numeric && texts.length) {
    const parts = texts.map((t) => DECIMAL.exec(t));
    if (parts.every((p) => p !== null) && !/^(FLOAT|REAL|DOUBLE)/i.test(type ?? '')) {
      const places = Math.max(...parts.map((p) => p![3]?.length ?? 0));
      const total = parts.reduce((s, p) => s + BigInt(`${p![1] ?? ''}${p![2]}${(p![3] ?? '').padEnd(places, '0')}`), 0n);
      sum = scaled(total, places);
      average = String(Number((Number(sum) / texts.length).toPrecision(12)));
    } else {
      const values = texts.map(toNumber).filter((v) => Number.isFinite(v));
      nonFinite = texts.length - values.length;
      if (values.length) {
        const total = values.reduce((s, v) => s + v, 0);
        overflow = !Number.isFinite(total);
        // When the total overflows, the mean is still found by dividing before adding.
        const mean = overflow ? values.reduce((s, v) => s + v / values.length, 0) : total / values.length;
        sum = overflow ? null : rounded(total);
        average = Number.isFinite(mean) ? rounded(mean) : null;
        approximate = true;
      }
    }
  }
  return { values: texts.length, nulls, distinct: new Set(texts).size, min, max, sum, average, approximate, nonFinite, overflow, incomplete };
}
