// Folder isolation for user SQL (P-136, maintainer decision 2026-12-03). Folders are DuckDB
// schemas; the session makes the active folder the current schema before every operation, so an
// unqualified table name can only resolve inside it. DuckDB itself would still let a statement
// reach another schema by naming it, so every user statement passes this check BEFORE anything
// runs. It refuses, with a reason:
//
//  - a qualified reference to another folder or catalog (`other.t`, `default_folder.t` while
//    another folder is active, `main.t` always: `main` is reserved and kept empty, see
//    DEFAULT_SCHEMA, `memory.main.t`, `system.…`, `temp.…`, `information_schema.…`, `pg_catalog.…`);
//  - changing the folder from SQL (USE, SET/RESET schema or search_path) and folder DDL
//    (CREATE/DROP/ALTER SCHEMA, ALTER … SET SCHEMA): folders are managed in the Explorer;
//  - temporary objects, which DuckDB shows in every schema;
//  - functions and statements that read a table by a name given as text or list other folders'
//    objects: query(), query_table(), duckdb_*() catalog functions, pragma_*(), PRAGMA, SHOW ALL.
//
// The check is lexical over a tokenizer that understands strings, comments, quoted identifiers
// and dollar quotes, so names inside them never count. A table alias or CTE that has the same
// name as another folder is recognised (`FROM t AS sales … sales.x`). A struct field reached
// through a column with a folder's name could be refused by mistake; the message says how to
// avoid it. Being strict is the point: a refused statement never runs. Pure.

export type TokenKind = 'word' | 'quoted' | 'string' | 'number' | 'punct' | 'space' | 'comment';
export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  /** Identifier value: lower-case for words, unquoted and lower-cased for quoted identifiers. */
  readonly value: string;
}

/** Splits SQL into tokens. Never throws; an unterminated literal runs to the end. */
export function tokenizeSql(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = sql.length;
  const push = (kind: TokenKind, from: number, to: number, value?: string) => {
    const text = sql.slice(from, to);
    out.push({ kind, text, value: value ?? text.toLowerCase() });
  };
  while (i < n) {
    const c = sql[i] as string;
    const from = i;
    if (/\s/.test(c)) {
      while (i < n && /\s/.test(sql[i] as string)) i++;
      push('space', from, i);
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') i++;
      push('comment', from, i);
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      push('comment', from, i);
    } else if (c === "'") {
      i++;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i++;
          break;
        } else i++;
      }
      push('string', from, i);
    } else if (c === '"') {
      i++;
      let v = '';
      while (i < n) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          v += '"';
          i += 2;
        } else if (sql[i] === '"') {
          i++;
          break;
        } else v += sql[i++];
      }
      push('quoted', from, i, v.toLowerCase());
    } else if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        i = end < 0 ? n : end + m[0].length;
        push('string', from, i);
      } else {
        i++;
        push('punct', from, i);
      }
    } else if (/[A-Za-z_\u0080-￿]/.test(c)) {
      while (i < n && /[A-Za-z0-9_$\u0080-￿]/.test(sql[i] as string)) i++;
      push('word', from, i);
    } else if (/[0-9]/.test(c)) {
      while (i < n && /[0-9.eE_]/.test(sql[i] as string)) i++;
      push('number', from, i);
    } else {
      i++;
      push('punct', from, i);
    }
  }
  return out;
}

export interface FolderContext {
  /** The active folder (schema); `main` is Default. */
  readonly active: string;
  /** Every folder (schema) name, including `main`. */
  readonly folders: readonly string[];
}

export interface FolderRefusal {
  readonly reason: string;
}

/**
 * The schema of the Default folder. Not `main`: DuckDB resolves an unqualified name in `main`
 * whatever the search path says (verified on 1.5.4), so `main` must stay empty for folders to be
 * isolated. It is reserved: nothing can be created in it from user SQL.
 */
export const DEFAULT_SCHEMA = 'default_folder';

/** Display name of a folder (the Default folder's schema is shown as Default). */
export const folderLabel = (schema: string) => (schema === DEFAULT_SCHEMA ? 'Default' : schema);

const CATALOGS = new Set(['memory', 'system', 'temp']);
const SYSTEM_SCHEMAS = new Set(['information_schema', 'pg_catalog']);
const NAME_FUNCTIONS = new Set(['query', 'query_table', 'getvariable_table']);
const KEYWORDS_BEFORE_ALIAS = new Set(['from', 'join', 'update', 'into', 'table']);
/** Words that can follow a table reference and are never its alias. */
const NOT_ALIAS = new Set([
  'where', 'on', 'using', 'join', 'inner', 'left', 'right', 'full', 'outer', 'cross', 'natural', 'positional', 'asof', 'anti', 'semi',
  'group', 'order', 'having', 'limit', 'offset', 'union', 'except', 'intersect', 'window', 'qualify', 'set', 'values', 'select',
  'returning', 'as', 'by', 'default', 'tablesample', 'using', 'pivot', 'unpivot', 'lateral',
]);

/**
 * Checks one user statement against the active folder. Returns null when it stays inside it,
 * otherwise the reason it is refused. Run before the statement reaches the engine.
 */
export function checkFolderAccess(sql: string, ctx: FolderContext): FolderRefusal | null {
  const all = tokenizeSql(sql);
  const t = all.filter((x) => x.kind !== 'space' && x.kind !== 'comment');
  const active = ctx.active.toLowerCase();
  const here = folderLabel(ctx.active);
  const folders = new Set(ctx.folders.map((f) => f.toLowerCase()));
  folders.add(DEFAULT_SCHEMA);
  const word = (i: number) => (t[i] && (t[i]?.kind === 'word' || t[i]?.kind === 'quoted') ? (t[i] as Token).value : null);
  const isWord = (i: number, ...ws: string[]) => t[i]?.kind === 'word' && ws.includes((t[i] as Token).value);

  // Statement level: folder switching, folder DDL, temporary objects, PRAGMA, SHOW ALL.
  const first = word(0);
  if (first === 'use') return { reason: `Folders are chosen in the Explorer, not with USE. This statement runs in ${here}.` };
  if ((first === 'set' || first === 'reset') && t.some((x, i) => i > 0 && i < 4 && x.kind === 'word' && (x.value === 'schema' || x.value === 'search_path'))) {
    return { reason: `The active folder is chosen in the Explorer, not with ${first.toUpperCase()} ${t[1]?.text ?? ''}.` };
  }
  if (first === 'reset' && isWord(1, 'all')) return { reason: 'RESET ALL would change the active folder; choose folders in the Explorer.' };
  if ((first === 'create' || first === 'drop' || first === 'alter') && t.slice(1, 4).some((x) => x.kind === 'word' && x.value === 'schema')) {
    return { reason: 'Folders are created and removed in the Explorer (Folders), not with SQL.' };
  }
  if (first === 'alter' && t.some((x, i) => x.kind === 'word' && x.value === 'set' && isWord(i + 1, 'schema'))) {
    return { reason: 'Moving a table to another folder with SQL is not allowed; folders keep their tables apart.' };
  }
  if (first === 'create' && t.slice(1, 5).some((x) => x.kind === 'word' && (x.value === 'temp' || x.value === 'temporary'))) {
    return { reason: 'Temporary tables and views are visible in every folder, so they are not allowed. Create a normal table in this folder instead.' };
  }
  if (first === 'pragma') return { reason: 'PRAGMA statements can read other folders; use the Explorer to inspect tables.' };
  if (first === 'show' && isWord(1, 'all')) return { reason: 'SHOW ALL TABLES lists every folder; SHOW TABLES lists the active one.' };
  if ((first === 'attach' || first === 'detach')) return { reason: 'Attaching databases is not allowed.' };

  // Names declared in the statement that may legitimately be followed by a dot: table aliases
  // (`AS x`, `FROM t x`, `JOIN t x`) and CTE names (`WITH x AS`, `, x AS (`).
  const declared = new Set<string>();
  for (let i = 0; i < t.length; i++) {
    const w = word(i);
    if (!w) continue;
    if (isWord(i, 'as') && word(i + 1) && t[i + 2]?.text !== '(') declared.add(word(i + 1) as string);
    if (word(i + 1) && isWord(i + 2, 'as') && t[i + 3]?.text === '(') declared.add(word(i + 1) as string); // WITH x AS ( / , x AS (
    if (t[i]?.kind === 'word' && KEYWORDS_BEFORE_ALIAS.has(t[i]?.value as string)) {
      // FROM a.b.c alias / FROM a alias
      let j = i + 1;
      while (word(j) && t[j + 1]?.text === '.' && word(j + 2)) j += 2;
      const alias = word(j + 1);
      if (word(j) && alias && t[j + 1]?.kind !== 'punct' && !NOT_ALIAS.has(alias)) declared.add(alias);
    }
  }
  // Aliases after a closing parenthesis: (subquery) x, (subquery) AS x is covered above.
  for (let i = 0; i < t.length - 1; i++) if (t[i]?.text === ')' && word(i + 1) && !NOT_ALIAS.has(word(i + 1) as string)) declared.add(word(i + 1) as string);

  // Table positions: right after FROM, JOIN, INTO, UPDATE, TABLE, DESCRIBE, SUMMARIZE, or after a
  // comma inside a FROM list (tracked per parenthesis depth). A name there is a table, never an
  // alias, so the alias exemption below does not apply to it.
  const tablePosition = new Set<number>();
  const clause: string[] = [''];
  for (let i = 0; i < t.length; i++) {
    const x = t[i] as Token;
    if (x.text === '(') clause.push('');
    else if (x.text === ')') clause.pop();
    else if (x.kind === 'word' && ['select', 'from', 'where', 'group', 'having', 'order', 'limit', 'qualify', 'window', 'on', 'using', 'set', 'values', 'returning'].includes(x.value)) clause[clause.length - 1] = x.value;
    const prev = t[i - 1];
    if (prev && prev.kind === 'word' && ['from', 'join', 'into', 'update', 'table', 'describe', 'summarize'].includes(prev.value)) tablePosition.add(i);
    else if (prev?.text === ',' && clause[clause.length - 1] === 'from') tablePosition.add(i);
  }

  for (let i = 0; i < t.length; i++) {
    const w = word(i);
    if (!w) continue;
    // Functions that take a table or query as text, and catalog functions listing every folder.
    if (t[i]?.kind === 'word' && t[i + 1]?.text === '(' && t[i - 1]?.text !== '.') {
      if (NAME_FUNCTIONS.has(w)) return { reason: `${w}() reads a table named in a string, which could reach another folder. Name the table directly.` };
      if (w.startsWith('duckdb_') || w.startsWith('pragma_')) return { reason: `${w}() lists objects in every folder. Use the Explorer to inspect this folder's tables.` };
    }
    // Qualified names: a.b or a.b.c, where a is not a declared alias.
    if (t[i - 1]?.text === '.' || t[i + 1]?.text !== '.' || !word(i + 2)) continue;
    if (declared.has(w) && t[i]?.kind !== 'quoted' && !tablePosition.has(i)) continue;
    if (SYSTEM_SCHEMAS.has(w)) return { reason: `${w} lists objects in every folder. Use the Explorer to inspect this folder's tables.` };
    if (w.startsWith('__qv')) return { reason: `${t[i]?.text} is reserved for QueryVerdict's own work and cannot be queried.` };
    if (w === 'main') {
      return { reason: `main is reserved and holds no tables: every table belongs to a folder. This statement runs in ${here}; name tables without a schema.` };
    }
    if (CATALOGS.has(w)) {
      // memory.<active>.x stays in the folder; anything else in a catalog does not.
      if (w === 'memory' && word(i + 2) === active && t[i + 3]?.text === '.') continue;
      return { reason: `${t[i]?.text}.${t[i + 2]?.text ?? ''} names a database or schema outside the active folder (${here}).` };
    }
    if (folders.has(w) && w !== active) {
      return {
        reason: `${t[i]?.text}.${t[i + 2]?.text ?? ''} is in the folder ${folderLabel(w)}, but the active folder is ${here}. Activate ${folderLabel(w)} in the Explorer to query it.${declared.size ? '' : ' (If this is a column or alias with the same name as a folder, rename it.)'}`,
      };
    }
  }
  return null;
}
