// CaseLink codec (P-139): case header + binary parts → container → gzip → Base64URL, entirely in
// the browser with the native CompressionStream and DecompressionStream (no dependency, nothing
// sent anywhere).
//
//   container = "QVC1" | header length (uint32, big-endian) | header JSON (UTF-8) | part 1 | part 2 | …
//   link      = <app URL>#case=v1.gz.<Base64URL(gzip(container))>
//   .qvcase   = gzip(container) (binary file)
//
// Decoding treats its input as untrusted. Every step is bounded BEFORE it allocates: the encoded
// length, the compressed size, the expanded size (decompression stops as soon as it would exceed
// the limit, so a decompression bomb never expands in memory), the header size, then strict
// validation (validate.ts) and a SHA-256 check of every part (corruption only: a checksum is not
// proof of who made the case).
import { CASE_LIMITS as L } from './limits';
import type { CaseV1, DecodedCase } from './types';
import { CaseFormatError, validateCase } from './validate';

const MAGIC = [0x51, 0x56, 0x43, 0x31]; // "QVC1"
export const LINK_PREFIX = 'v1.gz.';
export const HASH_KEY = '#case=';
export const CASE_FILE_EXTENSION = '.qvcase';
export const CASE_FILE_MIME = 'application/x-queryverdict-case';

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Base64URL without padding. */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string, maxBytes: number): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new CaseFormatError('The link is damaged: it contains characters a CaseLink never has.');
  if (text.length % 4 === 1) throw new CaseFormatError('The link is damaged: its data has an impossible length (was it cut off?).');
  if (Math.floor((text.length * 3) / 4) > maxBytes) throw new CaseFormatError('The link is larger than QueryVerdict accepts.');
  let bin: string;
  try {
    bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  } catch {
    throw new CaseFormatError('The link is damaged: its data is not valid Base64URL.');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, maxOut: number): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const write = writer.write(bytes as BufferSource).then(() => writer.close()).catch(() => undefined);
  const reader = stream.readable.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxOut) {
        await reader.cancel().catch(() => undefined);
        throw new CaseFormatError(`The case expands to more than ${(maxOut / 1024 / 1024).toFixed(0)} MiB, the most QueryVerdict opens.`);
      }
      parts.push(value);
    }
  } catch (e) {
    if (e instanceof CaseFormatError) throw e;
    throw new CaseFormatError('The case is damaged: its compressed data could not be read.');
  }
  await write;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export const gzip = (bytes: Uint8Array) => pipe(bytes, new CompressionStream('gzip'), Number.MAX_SAFE_INTEGER);
export const gunzip = (bytes: Uint8Array, maxOut: number = L.maxExpandedBytes) => pipe(bytes, new DecompressionStream('gzip'), maxOut);

/** The container bytes of a case (header JSON plus parts); `header.blobs` must describe `blobs`. */
export function containerOf(header: CaseV1, blobs: readonly Uint8Array[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  if (json.byteLength > L.maxHeaderBytes) throw new CaseFormatError('The case description is too large (SQL, results or evidence); include less.');
  const total = 8 + json.byteLength + blobs.reduce((n, b) => n + b.byteLength, 0);
  const out = new Uint8Array(total);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, json.byteLength);
  out.set(json, 8);
  let at = 8 + json.byteLength;
  for (const b of blobs) {
    out.set(b, at);
    at += b.byteLength;
  }
  return out;
}

/** Parses and checks a container (already decompressed). */
export async function parseContainer(bytes: Uint8Array, compressed: number): Promise<DecodedCase> {
  if (bytes.byteLength < 8 || MAGIC.some((m, i) => bytes[i] !== m)) throw new CaseFormatError('This is not a QueryVerdict case.');
  const headerBytes = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
  if (headerBytes > L.maxHeaderBytes || 8 + headerBytes > bytes.byteLength) throw new CaseFormatError('The case is damaged: its description is too large or cut off.');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(8, 8 + headerBytes)));
  } catch {
    throw new CaseFormatError('The case is damaged: its description is not valid.');
  }
  const header = validateCase(raw);
  const blobs: Uint8Array[] = [];
  let at = 8 + headerBytes;
  for (const [i, b] of header.blobs.entries()) {
    if (at + b.bytes > bytes.byteLength) throw new CaseFormatError(`The case is damaged: data part ${i + 1} is cut off.`);
    const part = bytes.slice(at, at + b.bytes);
    if ((await sha256Hex(part)) !== b.sha256) throw new CaseFormatError(`The case is damaged: data part ${i + 1} does not match its checksum.`);
    blobs.push(part);
    at += b.bytes;
  }
  if (at !== bytes.byteLength) throw new CaseFormatError('The case is damaged: it has unexpected data after its last part.');
  return { header, blobs, sizes: { compressed, expanded: bytes.byteLength } };
}

export interface EncodedCase {
  readonly container: Uint8Array;
  readonly compressed: Uint8Array;
  /** The `#case=…` fragment. */
  readonly fragment: string;
}

/** Encodes a case. Throws CaseFormatError if the header would not validate (never emits a case the app could not open). */
export async function encodeCase(header: CaseV1, blobs: readonly Uint8Array[]): Promise<EncodedCase> {
  validateCase(JSON.parse(JSON.stringify(header)));
  const container = containerOf(header, blobs);
  const compressed = await gzip(container);
  return { container, compressed, fragment: `${HASH_KEY}${LINK_PREFIX}${toBase64Url(compressed)}` };
}

/** Decodes a `#case=…` fragment (or the part after `#case=`). */
export async function decodeFragment(fragment: string): Promise<DecodedCase> {
  const text = fragment.startsWith(HASH_KEY) ? fragment.slice(HASH_KEY.length) : fragment;
  if (text.length > L.maxLinkChars * 2) throw new CaseFormatError('The link is larger than QueryVerdict accepts.');
  if (!text.startsWith(LINK_PREFIX)) {
    if (/^v[0-9]+\./.test(text)) throw new CaseFormatError('This CaseLink was made by a newer QueryVerdict. Open it with the latest version.');
    throw new CaseFormatError('This is not a CaseLink.');
  }
  const compressed = fromBase64Url(text.slice(LINK_PREFIX.length), L.maxFileBytes);
  return parseContainer(await gunzip(compressed), compressed.byteLength);
}

/** Decodes a .qvcase file. */
export async function decodeFile(file: Blob): Promise<DecodedCase> {
  if (file.size > L.maxFileBytes) throw new CaseFormatError(`The file is larger than ${(L.maxFileBytes / 1024 / 1024).toFixed(0)} MiB, the most QueryVerdict opens.`);
  const compressed = new Uint8Array(await file.arrayBuffer());
  if (compressed[0] !== 0x1f || compressed[1] !== 0x8b) throw new CaseFormatError('This is not a QueryVerdict case file.');
  return parseContainer(await gunzip(compressed), compressed.byteLength);
}

export { CaseFormatError };
