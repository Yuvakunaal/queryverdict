// ChartView rendered to static markup (no DOM in the unit environment): empty states, scope, SVG and the data table.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DataEpoch, Generation } from '../../../src/core/engine/types';
import type { BoundedResult, CellText, ResultColumn, Truncation } from '../../../src/core/results/types';

const t = (text: string, truncated = false): CellText => ({ kind: 'text', text, truncated });
const NULL: CellText = { kind: 'null' };

const NONE: Truncation = { rows: false, columns: null, cells: 0, display: false, bytes: false };

function result(columns: readonly ResultColumn[], rows: readonly (readonly CellText[])[], truncation: Partial<Truncation> = {}): BoundedResult {
  return {
    columns,
    rows,
    truncation: { ...NONE, ...truncation },
    limits: { rows: 1000, columns: 200, cellChars: 10000, displayChars: 2_000_000, bytes: 16 * 1024 * 1024, rowsBoundBy: 'query' },
    stamp: { generation: 1 as Generation, epoch: 1 as DataEpoch },
  };
}
import { ChartView } from '../../../src/features/results/ChartView';

const html = (r: BoundedResult | null) => renderToStaticMarkup(createElement(ChartView, { result: r }));

describe('ChartView', () => {
  it('shows empty states', () => {
    expect(html(null)).toContain('Run SQL to chart its result.');
    expect(html(result([{ name: 's', type: 'VARCHAR' }], [[t('a')]]))).toContain('This result has no numeric column to chart');
    expect(html(result([{ name: 'n', type: 'INTEGER' }], []))).toContain('This result has no rows to chart.');
  });

  it('draws bars with tooltips, the scope line, labelled controls and a data table', () => {
    const r = result([{ name: 'region', type: 'VARCHAR' }, { name: 'amount', type: 'BIGINT' }], [[t('north'), t('9007199254740993')], [t('south'), NULL]], { rows: true });
    const out = html(r);
    expect(out).toContain('Chart of the 2 loaded rows; the full result has more rows, which are not charted.');
    expect(out).toContain('1 NULL value is skipped.');
    expect(out).toMatch(/<rect class="ch-bar ch-s0"[^>]*><title>region north · amount: 9007199254740993 \(drawn approximately\)<\/title>/);
    expect(out).toContain('<summary>View data as table</summary>');
    expect(out).toContain('<td data-numeric="true">9007199254740993</td>');
    expect(out).toContain('<span class="ch-label">Chart type</span>');
    expect(out).toContain('<span class="ch-label">X column</span>');
    expect(out).toContain('Y columns (numeric, up to 4)');
    expect(out).toContain('Sum Y by X over loaded rows');
    expect(out).toMatch(/<svg class="ch-svg"[^>]*role="img"/);
  });
});
