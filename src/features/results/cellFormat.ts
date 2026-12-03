// Display-only formatting of result cells (Settings → Results, v1.1). The engine's exact text is
// never parsed into a JavaScript number: digit grouping inserts separators into the text itself,
// so values beyond 2^53 and decimals keep every digit. Exports, copies and the value viewer keep
// using the exact text; only the grid shows the grouped form.
import type { CellText } from '../../core/results/types';
import { isNumericType } from '../../ui/Table';

/** Plain decimal notation: optional sign, digits, optional fraction. Exponents, inf and nan do not match. */
const PLAIN_NUMBER = /^([+-]?)(\d+)(\.\d+)?$/;

/**
 * `1234567.891` → `1,234,567.891`: commas every three digits of the integer part (the same
 * grouping the rest of the interface uses). Anything that is not a plain decimal number
 * (exponent forms such as `1e400`, `inf`, `nan`, text) is returned unchanged.
 */
export function groupDigits(text: string): string {
  const m = PLAIN_NUMBER.exec(text);
  if (!m) return text;
  const [, sign = '', int = '', frac = ''] = m;
  return `${sign}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac}`;
}

/** The cell as the grid shows it: numeric columns grouped when `thousands` is on, otherwise unchanged. */
export function displayCell(cell: CellText, type: string | undefined, thousands: boolean): CellText {
  if (!thousands || cell.kind !== 'text' || cell.truncated || !isNumericType(type)) return cell;
  const text = groupDigits(cell.text);
  return text === cell.text ? cell : { ...cell, text };
}
