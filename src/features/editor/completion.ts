// Editor suggestions (Studio, P-131): table names of the session, the columns of tables (also after
// an alias such as `o.`), and DuckDB SQL keywords. Built from the catalog-reconciled dataset
// registry, so only tables that exist are suggested. Pure: no engine calls, nothing runs. Keywords
// are suggested in upper case by default, or lower case (Settings → Editor → Keyword case); with
// suggestions turned off (Settings → Editor) no completion is installed at all.
import { autocompletion, closeCompletion, completionStatus, type Completion, type CompletionContext, type CompletionSource } from '@codemirror/autocomplete';
import { keywordCompletionSource, schemaCompletionSource, type SQLNamespace } from '@codemirror/lang-sql';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { DuckDBDialect } from './editorTheme';

export interface SchemaTable {
  readonly relation: string;
  /** Exact row count when known, as text. */
  readonly rows?: string;
  readonly columns: readonly { readonly name: string; readonly type: string }[];
}

/** DuckDB's reserved keywords (category 'reserved' in duckdb_keywords()): such names must be quoted. */
const RESERVED = new Set(
  'all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create default deferrable desc describe distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit not null offset on only or order pivot pivot_longer pivot_wider placing primary qualify references returning select show some summarize symmetric table then to trailing true union unique unpivot using variadic when where window with'.split(' '),
);

/** The text to insert for a name: as is when it is a plain identifier, otherwise double-quoted. */
export function identifier(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toLowerCase()) ? name : `"${name.replace(/"/g, '""')}"`;
}

function item(label: string, type: string, detail: string, boost: number): Completion {
  const apply = identifier(label);
  return { label, type, detail, boost, ...(apply !== label ? { apply } : {}) };
}

/** The namespace for lang-sql: each table with a detail line, and its columns with their types. */
export function namespaceOf(tables: readonly SchemaTable[]): SQLNamespace {
  const ns: Record<string, SQLNamespace> = {};
  for (const t of tables) {
    const rows = t.rows !== undefined ? `${Number(t.rows).toLocaleString('en-US')} ${t.rows === '1' ? 'row' : 'rows'}` : 'table';
    ns[t.relation] = {
      self: item(t.relation, 'type', rows, 2),
      children: t.columns.map((c) => item(c.name, 'property', c.type.toLowerCase(), 3)),
    };
  }
  return ns;
}

/** True when the cursor is right after `name.` (a member access): only columns belong there. */
export function afterDot(context: Pick<CompletionContext, 'matchBefore'>): boolean {
  return context.matchBefore(/[\w"]\.[\w"]*$/) !== null;
}

/**
 * The suggestion list is not a native scroll region (axe scrollable-region-focusable: a region
 * only the mouse could scroll). Keyboard users move through it with the arrow keys from the editor
 * (aria-activedescendant), and CodeMirror scrolls the active option into view itself; the wheel
 * and trackpad still scroll it through this listener. The list stays out of the Tab order, so
 * focus never leaves the editor (which would close the list).
 */
const wheelList = ViewPlugin.define((view) => {
  const onWheel = (e: WheelEvent) => {
    const ul = (e.target as Element | null)?.closest?.('.cm-tooltip-autocomplete ul[role="listbox"]');
    if (!(ul instanceof HTMLElement) || ul.scrollHeight <= ul.clientHeight) return;
    e.preventDefault();
    ul.scrollTop += e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
  };
  view.dom.addEventListener('wheel', onWheel, { passive: false });
  return { destroy: () => view.dom.removeEventListener('wheel', onWheel) };
});

export interface CompletionOptions {
  /** Suggest while typing (default on). Off installs no completion. */
  readonly enabled?: boolean;
  /** Case of suggested keywords (default upper). */
  readonly keywordCase?: 'upper' | 'lower';
}

/** The suggestion sources: tables and columns, then keywords (not after `name.`). */
export function completionSources(tables: readonly SchemaTable[], options: Pick<CompletionOptions, 'keywordCase'> = {}): CompletionSource[] {
  const upper = options.keywordCase !== 'lower';
  const schema = schemaCompletionSource({ dialect: DuckDBDialect, schema: namespaceOf(tables), upperCaseKeywords: upper });
  const keywords = keywordCompletionSource(DuckDBDialect, upper);
  const keywordsUnlessMember: CompletionSource = (context) => (afterDot(context) ? null : keywords(context));
  return [schema, keywordsUnlessMember];
}

/**
 * CodeMirror closes an open list when the editor loses focus, but one still being prepared at that
 * moment opens afterwards and stays over the editor, where Escape no longer reaches it. Close it.
 * (activeElement, not hasFocus: that is also false while the browser window itself is behind.)
 */
const closeWhenUnfocused = EditorView.updateListener.of(({ view }) => {
  const unfocused = () => view.root.activeElement !== view.contentDOM && completionStatus(view.state) !== null;
  // A listener may not dispatch while an update is being applied.
  if (unfocused()) queueMicrotask(() => unfocused() && closeCompletion(view));
});

/** How the list behaves once it exists: wheel scrolling, and closing without focus. */
const listBehaviour = [wheelList, closeWhenUnfocused];

export function sqlCompletion(tables: readonly SchemaTable[], options: CompletionOptions = {}) {
  if (options.enabled === false) return [];
  return [
    autocompletion({
      override: completionSources(tables, options),
      activateOnTyping: true,
      maxRenderedOptions: 60,
      icons: true,
      defaultKeymap: false,
    }),
    listBehaviour,
  ];
}
