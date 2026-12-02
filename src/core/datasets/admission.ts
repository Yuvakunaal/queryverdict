// Import admission (docs/ARCHITECTURE.md §10.2): extension and actual byte sizes against the
// release profile, before any engine work. Sizes are the File's real byte length.
import type { DatasetFormat } from './types';

/**
 * File extensions per format (case-insensitive). `.jsonl` is the common alias of `.ndjson`.
 * `.tab` is deliberately not accepted: it is also the extension of MapInfo table files, which are
 * not tab-separated text, so guessing a dialect from it could import the wrong thing.
 */
export const FORMAT_EXTENSIONS: Readonly<Record<DatasetFormat, readonly string[]>> = Object.freeze({
  csv: ['.csv'],
  tsv: ['.tsv'],
  json: ['.json'],
  ndjson: ['.ndjson', '.jsonl'],
  parquet: ['.parquet'],
});

/** The import limits admission needs (the release profile's `imports` section satisfies it). */
export interface ImportLimits {
  readonly maxFileBytes: number;
  readonly maxCombinedBytes: number;
  readonly formats: readonly DatasetFormat[];
}

export function detectFormat(fileName: string): DatasetFormat | null {
  const n = fileName.toLowerCase();
  for (const [format, extensions] of Object.entries(FORMAT_EXTENSIONS) as [DatasetFormat, readonly string[]][]) {
    if (extensions.some((x) => n.endsWith(x))) return format;
  }
  return null;
}

/** Extensions the given formats accept, in order (for the file picker's accept list and messages). */
export function acceptedExtensions(formats: readonly DatasetFormat[]): string[] {
  return formats.flatMap((f) => FORMAT_EXTENSIONS[f] ?? []);
}

/** "a", "a or b", "a, b or c". */
export function orList(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1) ?? ''}`;
}

export type Admission = { readonly ok: true; readonly format: DatasetFormat } | { readonly ok: false; readonly reason: string };

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

/**
 * Admits files in order. `alreadyImportedBytes` counts datasets already imported in this
 * session, because the combined cap applies to everything held in the engine.
 */
export function admit(files: readonly { name: string; size: number }[], limits: ImportLimits, alreadyImportedBytes: number): Admission[] {
  let combined = alreadyImportedBytes;
  return files.map((f) => {
    const format = detectFormat(f.name);
    if (!format || !limits.formats.includes(format)) return { ok: false, reason: `Unsupported file type. Choose a ${orList(acceptedExtensions(limits.formats))} file.` };
    if (!Number.isSafeInteger(f.size) || f.size <= 0) return { ok: false, reason: 'The file is empty.' };
    if (f.size > limits.maxFileBytes) return { ok: false, reason: `The file is ${mb(f.size)}, above the configured limit of ${mb(limits.maxFileBytes)} per file.` };
    if (combined + f.size > limits.maxCombinedBytes) return { ok: false, reason: `Importing it would hold ${mb(combined + f.size)} in this session, above the configured combined limit of ${mb(limits.maxCombinedBytes)}.` };
    combined += f.size;
    return { ok: true, format };
  });
}

/** False when the browser can no longer read the file (for example its access lapsed). */
export async function isReadable(file: Blob): Promise<boolean> {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}
