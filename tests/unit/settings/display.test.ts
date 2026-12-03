// Settings → Results and Editor (v1.1), display side: digit grouping by string manipulation only
// (never through a JavaScript number), NULL display that stays distinct from the empty string,
// row density, and the keyword case used by Format SQL and by keyword suggestions.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EditorState } from '@codemirror/state';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { LanguageSupport } from '@codemirror/language';
import type { DataEpoch, Generation } from '../../../src/core/engine/types';
import type { BoundedResult, CellText, ResultColumn } from '../../../src/core/results/types';
import { displayCell, groupDigits } from '../../../src/features/results/cellFormat';
import { columnWidths, GridCell, ResultGrid } from '../../../src/features/results/ResultGrid';
import { SettingsContext } from '../../../src/features/settings/context';
import { createSettingsStore } from '../../../src/stores/settingsStore';
import { formatSql } from '../../../src/features/editor/formatSql';
import { completionSources, sqlCompletion } from '../../../src/features/editor/completion';
import { DuckDBDialect } from '../../../src/features/editor/editorTheme';
import { editorFontSizeStyle } from '../../../src/features/editor/editorTheme';

const t = (text: string, truncated = false): CellText => ({ kind: 'text', text, truncated });
const NULL: CellText = { kind: 'null' };
function result(columns: readonly ResultColumn[], rows: readonly (readonly CellText[])[]): BoundedResult {
  return {
    columns,
    rows,
    truncation: { rows: false, columns: null, cells: 0, display: false, bytes: false },
    limits: { rows: 1000, columns: 200, cellChars: 500, displayChars: 2_000_000, bytes: 16 * 1024 * 1024, rowsBoundBy: 'query' },
    stamp: { generation: 1 as Generation, epoch: 1 as DataEpoch },
  };
}

describe('groupDigits', () => {
  it('groups the integer part only, keeping the sign and every fraction digit', () => {
    expect(groupDigits('0')).toBe('0');
    expect(groupDigits('999')).toBe('999');
    expect(groupDigits('1000')).toBe('1,000');
    expect(groupDigits('1234567')).toBe('1,234,567');
    expect(groupDigits('-1234567')).toBe('-1,234,567');
    expect(groupDigits('+1234')).toBe('+1,234');
    expect(groupDigits('1234567.891011')).toBe('1,234,567.891011');
    expect(groupDigits('-0.10')).toBe('-0.10');
    expect(groupDigits('-1000.50')).toBe('-1,000.50');
  });
  it('keeps every digit of values beyond 2^53 (no Number conversion)', () => {
    expect(groupDigits('9007199254740993')).toBe('9,007,199,254,740,993');
    expect(groupDigits('-170141183460469231731687303715884105728')).toBe('-170,141,183,460,469,231,731,687,303,715,884,105,728');
    expect(groupDigits('12345678901234567890.123456789012345678')).toBe('12,345,678,901,234,567,890.123456789012345678');
  });
  it('leaves exponents, special values and anything not a plain number alone', () => {
    for (const v of ['1e400', '1.5e+10', '-2.5E-7', 'inf', '-inf', 'nan', 'Infinity', '', ' 1000', '1000 ', '1,000', '.5', '12.', '0x1F', 'abc']) expect(groupDigits(v)).toBe(v);
  });
});

describe('displayCell', () => {
  it('groups numeric columns only, and only when the setting is on', () => {
    expect(displayCell(t('1234567'), 'BIGINT', true)).toEqual(t('1,234,567'));
    expect(displayCell(t('1234.50'), 'DECIMAL(18,2)', true)).toEqual(t('1,234.50'));
    expect(displayCell(t('12345.5'), 'DOUBLE', true)).toEqual(t('12,345.5'));
    expect(displayCell(t('1234567'), 'BIGINT', false)).toEqual(t('1234567'));
    for (const type of ['VARCHAR', 'DATE', 'TIMESTAMP', 'BOOLEAN', 'INTEGER[]', 'STRUCT(a INTEGER)', undefined]) expect(displayCell(t('1234567'), type, true)).toEqual(t('1234567'));
  });
  it('never changes NULL, unsupported, empty or cut values', () => {
    expect(displayCell(NULL, 'BIGINT', true)).toBe(NULL);
    const u: CellText = { kind: 'unsupported', type: 'BLOB', reason: 'binary' };
    expect(displayCell(u, 'BIGINT', true)).toBe(u);
    expect(displayCell(t(''), 'BIGINT', true)).toEqual(t(''));
    expect(displayCell(t('1234567', true), 'BIGINT', true)).toEqual(t('1234567', true));
  });
  it('widens a column for the grouped text', () => {
    const r = result([{ name: 'n', type: 'BIGINT' }], [[t('1234567890')]]);
    expect(columnWidths(r)).toEqual([10]);
    expect(columnWidths(r, true)).toEqual([13]);
  });
});

describe('NULL display', () => {
  const html = (cell: CellText, d: 'NULL' | '∅' | 'null' | 'blank') => renderToStaticMarkup(createElement(GridCell, { cell, nullDisplay: d }));
  it('shows the default exactly as before', () => {
    expect(html(NULL, 'NULL')).toBe('<span class="token" data-token="null">NULL<span class="visually-hidden"> (no value)</span></span>');
  });
  it('keeps the null token (and its spoken name) for every choice', () => {
    expect(html(NULL, '∅')).toBe('<span class="token" data-token="null"><span aria-hidden="true">∅</span><span class="visually-hidden">NULL (no value)</span></span>');
    expect(html(NULL, 'null')).toContain('<span aria-hidden="true">null</span>');
    expect(html(NULL, 'blank')).toBe('<span class="token" data-token="null" data-blank="true"><span class="visually-hidden">NULL (no value)</span></span>');
  });
  it('never changes how the empty string or text is shown', () => {
    for (const d of ['NULL', '∅', 'null', 'blank'] as const) {
      expect(html(t(''), d)).toContain('data-token="empty"');
      expect(html(t('x'), d)).toBe('x');
    }
  });
});

describe('ResultGrid with settings', () => {
  const r = result([{ name: 'n', type: 'BIGINT' }, { name: 's', type: 'VARCHAR' }], [[t('1234567'), NULL], [NULL, t('')]]);
  const render = (patch: Parameters<ReturnType<typeof createSettingsStore>['set']>[] = []) => {
    const store = createSettingsStore(null);
    for (const [k, v] of patch) store.set(k, v as never);
    return renderToStaticMarkup(createElement(SettingsContext.Provider, { value: store }, createElement(ResultGrid, { result: r, caption: 'Result', onDetail: () => undefined })));
  };
  it('renders as before with the defaults', () => {
    const html = render();
    expect(html).not.toContain('data-density');
    expect(html).toContain('>1234567<');
    expect(html.match(/data-token="null">NULL</g)).toHaveLength(2);
  });
  it('applies density, NULL display and digit grouping', () => {
    const html = render([['density', 'compact'], ['nullDisplay', '∅'], ['thousandsSeparators', true]]);
    expect(html).toContain('data-density="compact"');
    expect(html).toContain('>1,234,567<');
    expect(html.match(/<span aria-hidden="true">∅<\/span>/g)).toHaveLength(2);
    expect(html).toContain('data-token="empty"');
  });
});

describe('keyword case', () => {
  const SQL = "select o.id, 'select and' as x, \"From\" from orders o left join c on o.id = c.id where a = 1 and b is not null -- select\norder by 1";
  it('Format SQL upper-cases keywords by default (unchanged behaviour)', () => {
    expect(formatSql(SQL)).toBe(formatSql(SQL, { keywordCase: 'upper' }));
    expect(formatSql(SQL)).toBe("SELECT o.id, 'select and' AS x, \"From\"\nFROM orders o\nLEFT JOIN c\n  ON o.id = c.id\nWHERE a = 1\n  AND b IS NOT NULL  -- select\nORDER BY 1\n");
  });
  it('Format SQL lower-cases keywords and clauses, never literals, quoted identifiers or comments', () => {
    const out = formatSql(SQL.toUpperCase().replace("'SELECT AND'", "'Select And'").replace('"FROM"', '"From"').replace('-- SELECT', '-- Select'), { keywordCase: 'lower' });
    expect(out).toBe("select O.ID, 'Select And' as X, \"From\"\nfrom ORDERS O\nleft join C\n  on O.ID = C.ID\nwhere A = 1\n  and B is not null  -- Select\norder by 1\n");
  });
  const keywordLabels = (keywordCase: 'upper' | 'lower') => {
    const state = EditorState.create({ doc: 'sel', extensions: [new LanguageSupport(DuckDBDialect.language)] });
    const sources = completionSources([], { keywordCase });
    const res = sources[1]?.(new CompletionContext(state, 3, true)) as CompletionResult | null;
    return (res?.options ?? []).map((o) => o.label);
  };
  it('suggests keywords in the chosen case', () => {
    expect(keywordLabels('upper')).toContain('SELECT');
    expect(keywordLabels('upper')).not.toContain('select');
    expect(keywordLabels('lower')).toContain('select');
    expect(keywordLabels('lower')).not.toContain('SELECT');
  });
  it('installs no completion when suggestions are off', () => {
    expect(sqlCompletion([], { enabled: false })).toEqual([]);
    expect(sqlCompletion([])).toHaveLength(2);
  });
});

describe('editor font size', () => {
  it('sets nothing at the default size and keeps the 22:14 line height otherwise', () => {
    expect(editorFontSizeStyle(14, 14)).toEqual({});
    expect(editorFontSizeStyle(16, 14)).toEqual({ style: '--qv-editor-font-size: 1rem; --qv-editor-line-height: 1.5625rem' });
    expect(editorFontSizeStyle(12, 14)).toEqual({ style: '--qv-editor-font-size: 0.75rem; --qv-editor-line-height: 1.1875rem' });
  });
});
