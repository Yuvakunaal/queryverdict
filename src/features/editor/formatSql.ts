// Format SQL (Studio toolbar): a conservative layout pass, not a parser. It never changes the text
// of string literals, quoted identifiers or comments, and only re-cases words from a fixed keyword
// list (DuckDB keywords are case-insensitive, so this cannot change what the query means), in upper
// case by default or lower case (Settings → Editor → Keyword case). Clauses start on their own
// line; AND/OR conditions are indented; statements are separated by a blank line.

type Token = { readonly kind: 'string' | 'ident' | 'comment' | 'word' | 'space' | 'other'; readonly text: string };

const KEYWORDS = new Set([
  'select', 'distinct', 'from', 'where', 'group', 'by', 'having', 'qualify', 'order', 'limit', 'offset', 'union', 'all', 'intersect', 'except',
  'join', 'inner', 'left', 'right', 'full', 'outer', 'cross', 'natural', 'on', 'using', 'as', 'and', 'or', 'not', 'in', 'is', 'null', 'like', 'ilike',
  'between', 'case', 'when', 'then', 'else', 'end', 'with', 'recursive', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table',
  'view', 'drop', 'alter', 'replace', 'if', 'exists', 'asc', 'desc', 'nulls', 'first', 'last', 'cast', 'true', 'false', 'over', 'partition', 'window',
  'filter', 'begin', 'commit', 'rollback', 'transaction', 'describe', 'explain', 'temporary', 'temp', 'returning', 'lateral', 'any', 'some',
]);

/** Clauses that start a new line (longest first, so "LEFT OUTER JOIN" wins over "JOIN"). */
const CLAUSES = [
  'left outer join', 'right outer join', 'full outer join', 'inner join', 'left join', 'right join', 'full join', 'cross join', 'natural join',
  'group by', 'order by', 'union all', 'select', 'from', 'where', 'having', 'qualify', 'limit', 'offset', 'join', 'union', 'intersect', 'except', 'window', 'values', 'set', 'returning',
].map((c) => c.split(' '));

export function tokenize(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] as string;
    const rest = sql.slice(i);
    let m: RegExpMatchArray | null;
    if (c === "'") {
      m = rest.match(/^'(?:[^']|'')*'?/);
      out.push({ kind: 'string', text: (m as RegExpMatchArray)[0] });
    } else if (c === '"') {
      m = rest.match(/^"(?:[^"]|"")*"?/);
      out.push({ kind: 'ident', text: (m as RegExpMatchArray)[0] });
    } else if (rest.startsWith('--')) {
      m = rest.match(/^--[^\n]*/);
      out.push({ kind: 'comment', text: (m as RegExpMatchArray)[0] });
    } else if (rest.startsWith('/*')) {
      const end = sql.indexOf('*/', i + 2);
      out.push({ kind: 'comment', text: end < 0 ? rest : sql.slice(i, end + 2) });
    } else if (/\s/.test(c)) {
      m = rest.match(/^\s+/);
      out.push({ kind: 'space', text: (m as RegExpMatchArray)[0] });
    } else if (/[A-Za-z_]/.test(c)) {
      m = rest.match(/^[A-Za-z_][A-Za-z0-9_$]*/);
      out.push({ kind: 'word', text: (m as RegExpMatchArray)[0] });
    } else {
      out.push({ kind: 'other', text: c });
    }
    i += (out[out.length - 1] as Token).text.length;
  }
  return out;
}

export interface FormatOptions {
  /** Case for keywords and clauses (default upper). */
  readonly keywordCase?: 'upper' | 'lower';
}

/** The SQL with keywords re-cased (upper by default), clauses on new lines and conditions indented. */
export function formatSql(sql: string, options: FormatOptions = {}): string {
  const lowerCase = options.keywordCase === 'lower';
  const kw = (text: string) => (lowerCase ? text.toLowerCase() : text.toUpperCase());
  // A JOIN clause on the line, as this pass wrote it (in the chosen case).
  const joinLine = lowerCase ? /join\b/ : /JOIN\b/;
  const tokens = tokenize(sql);
  const parts: string[] = [];
  let depth = 0;
  let line = '';
  const lines: string[] = [];
  const pushLine = () => {
    if (line.trim() !== '') lines.push(line.replace(/\s+$/, ''));
    line = '';
  };
  const words = (k: number) => tokens.slice(k).filter((t) => t.kind !== 'space');
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k] as Token;
    if (t.kind === 'space') {
      if (line !== '' && !line.endsWith(' ') && !line.endsWith('(')) line += ' ';
      continue;
    }
    if (t.kind === 'comment') {
      if (t.text.startsWith('--')) {
        line += (line.trim() ? ' ' : '') + t.text;
        pushLine();
      } else line += t.text;
      continue;
    }
    if (t.kind === 'other') {
      if (t.text === '(') depth++;
      if (t.text === ')') depth = Math.max(0, depth - 1);
      if (t.text === ';') {
        line = line.replace(/\s+$/, '') + ';';
        pushLine();
        lines.push('');
        continue;
      }
      if ((t.text === ',' || t.text === ')') && line.endsWith(' ')) line = line.slice(0, -1);
      line += t.text;
      continue;
    }
    if (t.kind === 'word') {
      const lower = t.text.toLowerCase();
      // A clause at the top level (outside parentheses) starts a new line.
      if (depth === 0) {
        const ahead = words(k).slice(0, 3).map((w) => w.text.toLowerCase());
        const clause = CLAUSES.find((c) => c.every((w, j) => ahead[j] === w));
        if (clause) {
          pushLine();
          line = kw(clause.join(' '));
          // Skip the clause's remaining words (and the spaces between them).
          let skipped = 1;
          while (skipped < clause.length) {
            k++;
            if ((tokens[k] as Token).kind === 'word') skipped++;
          }
          continue;
        }
        if ((lower === 'and' || lower === 'or') && line.trim() !== '') {
          pushLine();
          line = `  ${kw(lower)}`;
          continue;
        }
        if (lower === 'on' && line.trim() !== '' && joinLine.test(line)) {
          pushLine();
          line = `  ${kw('on')}`;
          continue;
        }
      }
      line += KEYWORDS.has(lower) ? kw(t.text) : t.text;
      continue;
    }
    line += t.text; // strings and quoted identifiers, unchanged
  }
  pushLine();
  parts.push(...lines);
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '') + '\n';
}
