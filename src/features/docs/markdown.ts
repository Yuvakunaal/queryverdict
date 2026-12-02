// A small Markdown parser for the project's own documentation (P-135): the documents in docs/ are
// shown inside the site, rendered from the same files GitHub shows, so the two never disagree.
// It covers exactly the syntax those files use: headings, paragraphs, ordered and unordered lists
// (nested by indentation), tables, fenced code, horizontal rules and inline code, bold and links.
// The output is a tree of plain objects rendered as React elements: no HTML string is ever built
// or injected, so the Content Security Policy and React's escaping apply unchanged. Pure.

export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'strong'; readonly children: readonly Inline[] }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly Inline[] };

export interface ListItem {
  readonly inlines: readonly Inline[];
  readonly children: readonly Block[];
}

export type Block =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4; readonly inlines: readonly Inline[]; readonly text: string; readonly id: string }
  | { readonly kind: 'paragraph'; readonly inlines: readonly Inline[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly start: number; readonly items: readonly ListItem[] }
  | { readonly kind: 'table'; readonly head: readonly (readonly Inline[])[]; readonly rows: readonly (readonly (readonly Inline[])[])[] }
  | { readonly kind: 'code'; readonly lang: string; readonly text: string }
  | { readonly kind: 'rule' };

/** GitHub's heading anchor: lower case, punctuation removed, spaces as hyphens. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

/** Inline syntax: `code`, **strong**, [text](href). Anything else is text. */
export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ kind: 'text', text });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out.push({ kind: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 1) {
        flush();
        out.push({ kind: 'strong', children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(src.slice(i));
      if (m) {
        flush();
        out.push({ kind: 'link', href: m[2] as string, children: parseInline(m[1] as string) });
        i += m[0].length;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** Plain text of inlines (for anchors, search and accessible names). */
export function plainText(inlines: readonly Inline[]): string {
  return inlines.map((x) => (x.kind === 'text' || x.kind === 'code' ? x.text : plainText(x.children))).join('');
}

const indentOf = (line: string) => /^ */.exec(line)?.[0].length ?? 0;
const LIST = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => parseInline(c.trim().replace(/\\\|/g, '|')));

/** Parses a document into blocks. Heading ids are unique (GitHub style: a repeat gets -1, -2…). */
export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const used = new Map<string, number>();
  const uniqueId = (text: string) => {
    const base = slugify(text);
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };

  const parseBlocks = (ls: string[]): Block[] => {
    const blocks: Block[] = [];
    let i = 0;
    while (i < ls.length) {
      const line = ls[i] as string;
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = /^\s*(```|~~~)(\w*)\s*$/.exec(line);
      if (fence) {
        const indent = indentOf(line);
        const body: string[] = [];
        i++;
        const close = new RegExp(`^\\s*${fence[1]}\\s*$`);
        while (i < ls.length && !close.test(ls[i] as string)) {
          body.push((ls[i] as string).slice(Math.min(indent, indentOf(ls[i] as string))));
          i++;
        }
        i++; // the closing fence
        blocks.push({ kind: 'code', lang: fence[2] ?? '', text: body.join('\n') });
        continue;
      }
      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) {
        const inlines = parseInline((h[2] as string).trim());
        const text = plainText(inlines);
        blocks.push({ kind: 'heading', level: (h[1] as string).length as 1 | 2 | 3 | 4, inlines, text, id: uniqueId(text) });
        i++;
        continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        blocks.push({ kind: 'rule' });
        i++;
        continue;
      }
      if (/^\s*\|/.test(line) && i + 1 < ls.length && /^\s*\|?\s*:?-{3,}/.test(ls[i + 1] as string)) {
        const head = cells(line);
        i += 2;
        const rows: Inline[][][] = [];
        while (i < ls.length && /^\s*\|/.test(ls[i] as string)) rows.push(cells(ls[i++] as string));
        blocks.push({ kind: 'table', head, rows });
        continue;
      }
      const li = LIST.exec(line);
      if (li) {
        const base = (li[1] as string).length;
        const ordered = /\d/.test(li[2] as string);
        const start = ordered ? Number.parseInt(li[2] as string, 10) : 1;
        const items: ListItem[] = [];
        const sibling = (l: string | undefined) => {
          const m = l === undefined ? null : LIST.exec(l);
          return !!m && (m[1] as string).length === base && /\d/.test(m[2] as string) === ordered;
        };
        while (i < ls.length) {
          // Blank lines between items keep the list going (a "loose" list).
          if (!(ls[i] as string).trim()) {
            const after = ls.slice(i + 1).findIndex((x) => x.trim());
            if (after >= 0 && sibling(ls[i + 1 + after])) {
              i += 1 + after;
              continue;
            }
            break;
          }
          const m = LIST.exec(ls[i] as string);
          if (!m || !sibling(ls[i])) break;
          const text = [m[3] as string];
          const nested: string[] = [];
          i++;
          // The item's own continuation lines, then anything indented deeper (nested lists, code).
          while (i < ls.length) {
            const next = ls[i] as string;
            if (!next.trim()) {
              const after = ls.slice(i + 1).find((x) => x.trim());
              if (after !== undefined && indentOf(after) > base) {
                nested.push('');
                i++;
                continue;
              }
              break;
            }
            if (indentOf(next) <= base) break;
            if (!nested.length && !LIST.test(next) && !/^\s*(```|~~~)/.test(next)) text.push(next.trim());
            else nested.push(next);
            i++;
          }
          items.push({ inlines: parseInline(text.join(' ')), children: parseBlocks(nested) });
        }
        blocks.push({ kind: 'list', ordered, start, items });
        continue;
      }
      const para: string[] = [];
      while (i < ls.length) {
        const l = ls[i] as string;
        if (!l.trim() || /^(#{1,4})\s/.test(l) || LIST.test(l) || /^\s*(```|~~~)/.test(l) || /^\s*\|/.test(l) || /^\s*-{3,}\s*$/.test(l)) break;
        para.push(l.trim());
        i++;
      }
      blocks.push({ kind: 'paragraph', inlines: parseInline(para.join(' ')) });
    }
    return blocks;
  };
  return parseBlocks(lines);
}
