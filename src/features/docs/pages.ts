// The documentation pages shown in the site (P-135), read at build time from the same Markdown
// files that GitHub shows, so the two never disagree.
import guide from '../../../docs/USER_GUIDE.md?raw';
import privacy from '../../../docs/PRIVACY.md?raw';
import { parseMarkdown, type Block } from './markdown';

export interface DocPage {
  readonly id: string;
  /** Short name in the navigation. */
  readonly nav: string;
  /** Repository path of the source file. */
  readonly source: string;
  readonly title: string;
  readonly blocks: readonly Block[];
}

/** Drops the document's own "Contents" list: the site's sidebar replaces it. */
function withoutContents(blocks: Block[]): Block[] {
  const i = blocks.findIndex((b) => b.kind === 'paragraph' && b.inlines.length === 1 && b.inlines[0]?.kind === 'strong' && b.inlines[0].children[0]?.kind === 'text' && b.inlines[0].children[0].text === 'Contents');
  if (i < 0 || blocks[i + 1]?.kind !== 'list') return blocks;
  return [...blocks.slice(0, i), ...blocks.slice(i + 2)];
}

function page(id: string, nav: string, source: string, text: string): DocPage {
  const all = withoutContents(parseMarkdown(text)).filter((b) => b.kind !== 'rule');
  const h1 = all.find((b) => b.kind === 'heading' && b.level === 1);
  return { id, nav, source, title: h1?.kind === 'heading' ? h1.text : nav, blocks: all.filter((b) => b !== h1) };
}

export const DOC_PAGES: readonly DocPage[] = [
  page('guide', 'User guide', 'docs/USER_GUIDE.md', guide),
  page('privacy', 'Privacy', 'docs/PRIVACY.md', privacy),
];

/** Repository files that have a page in the site, by path relative to docs/. */
export const PAGE_OF_FILE: Readonly<Record<string, string>> = { 'USER_GUIDE.md': 'guide', 'PRIVACY.md': 'privacy' };

export interface DocsLocation {
  readonly page: string;
  readonly section: string | null;
}

/** `#/docs`, `#/docs/<page>` or `#/docs/<page>/<section>`; an unknown page is the guide. */
export function docsLocation(hash: string): DocsLocation {
  const [, , p, ...rest] = hash.split('/');
  const known = DOC_PAGES.some((d) => d.id === p);
  return { page: known ? (p as string) : 'guide', section: known && rest.length ? decodeURIComponent(rest.join('/')) : null };
}

export const docsHash = (page: string, section?: string | null) => `#/docs/${page}${section ? `/${encodeURIComponent(section)}` : ''}`;

/** Section headings (level 2) of a page, for the "On this page" list and search. */
export const sectionsOf = (p: DocPage) => p.blocks.flatMap((b) => (b.kind === 'heading' && b.level === 2 ? [{ id: b.id, text: b.text }] : []));
