import type { CellValue } from '../../core/insight/types';

const NUMERIC = /^-?\d+(\.\d+)?$/;

export function Value({ value }: { value: CellValue }) {
  if (value === null) return <span className="ck-null">NULL</span>;
  if (value === '') return <span className="ck-null">empty</span>;
  const edges = value !== value.trim();
  if (!edges) return <>{value}</>;
  const lead = value.length - value.trimStart().length;
  const trail = value.length - value.trimEnd().length;
  return (
    <>
      {lead ? <span className="ws-mark" title="Leading space">{'·'.repeat(lead)}</span> : null}
      {value.trim()}
      {trail ? <span className="ws-mark" title="Trailing space">{'·'.repeat(trail)}</span> : null}
    </>
  );
}

/** A small bounded table of exact engine text: samples and evidence. */
export function DataTable({ caption, columns, rows, marks }: { caption: string; columns: readonly string[]; rows: readonly (readonly CellValue[])[]; marks?: readonly (string | null)[] }) {
  const numeric = columns.map((_, i) => rows.length > 0 && rows.every((r) => r[i] === null || r[i] === undefined || NUMERIC.test(r[i] as string)));
  return (
    <div className="ck-table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table className="ck-table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {marks ? <th scope="col">Repeats</th> : null}
            {columns.map((c, i) => (
              <th key={`${c}-${i}`} scope="col" data-numeric={numeric[i] || undefined}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} data-marked={marks?.[ri] ? true : undefined}>
              {marks ? <td className="ck-mark">{marks[ri] ?? ''}</td> : null}
              {columns.map((_, i) => (
                <td key={i} data-numeric={numeric[i] || undefined}><Value value={r[i] ?? null} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
