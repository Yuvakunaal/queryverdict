// In-site documentation (P-135): the Markdown subset parser, the real documents it renders, and
// link resolution (every in-site link points at a page and heading that exist).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown, plainText, slugify, type Block } from '../../../src/features/docs/markdown';

describe('markdown subset', () => {
  it('headings get GitHub anchors, unique within a document', () => {
    const b = parseMarkdown('# Title\n\n## Analyze: checking a join\n\n## Limits\n\n### Limits');
    expect(b.map((x) => (x.kind === 'heading' ? [x.level, x.id] : x.kind))).toEqual([[1, 'title'], [2, 'analyze-checking-a-join'], [2, 'limits'], [3, 'limits-1']]);
    expect(slugify('Current and historical reports')).toBe('current-and-historical-reports');
    expect(slugify('What `queryverdict.theme` holds?')).toBe('what-queryverdicttheme-holds');
  });

  it('inline code, bold and links; anything else is text (never HTML)', () => {
    expect(parseInline('Run **Analyze** with `⌘ Return`, see [Limits](#limits) <b>x</b>')).toEqual([
      { kind: 'text', text: 'Run ' },
      { kind: 'strong', children: [{ kind: 'text', text: 'Analyze' }] },
      { kind: 'text', text: ' with ' },
      { kind: 'code', text: '⌘ Return' },
      { kind: 'text', text: ', see ' },
      { kind: 'link', href: '#limits', children: [{ kind: 'text', text: 'Limits' }] },
      { kind: 'text', text: ' <b>x</b>' },
    ]);
  });

  it('fenced code inside a list item, nested lists, tables and paragraphs', () => {
    const b = parseMarkdown([
      '1. Open the site.',
      '',
      '   ```sql',
      '   SELECT 1',
      '   ```',
      '',
      '2. Choose **Run SQL**:',
      '   - one;',
      '   - two.',
      '',
      '| A | B |',
      '|---|---|',
      '| `x` | y \\| z |',
      '',
      'Closing paragraph',
      'on two lines.',
    ].join('\n'));
    expect(b.map((x) => x.kind)).toEqual(['list', 'table', 'paragraph']);
    const list = b[0] as Extract<Block, { kind: 'list' }>;
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(2);
    expect(list.items[0]?.children).toEqual([{ kind: 'code', lang: 'sql', text: 'SELECT 1' }]);
    expect(list.items[1]?.children[0]).toMatchObject({ kind: 'list', ordered: false });
    const table = b[1] as Extract<Block, { kind: 'table' }>;
    expect(table.rows[0]?.map(plainText)).toEqual(['x', 'y | z']);
    expect(plainText((b[2] as Extract<Block, { kind: 'paragraph' }>).inlines)).toBe('Closing paragraph on two lines.');
  });

  it('an unclosed fence ends at the end of the document (no hang)', () => {
    expect(parseMarkdown('```\nSELECT 1\n')).toEqual([{ kind: 'code', lang: '', text: 'SELECT 1\n' }]);
  });
});

describe('the documents shown in the site', async () => {
  const { DOC_PAGES, sectionsOf } = await import('../../../src/features/docs/pages');
  const { resolveDocLink } = await import('../../../src/features/docs/DocsPage');

  it('the guide and the privacy page parse into titled pages with sections, without the Contents list', () => {
    expect(DOC_PAGES.map((p) => [p.id, p.title])).toEqual([['guide', 'QueryVerdict user guide'], ['privacy', 'Privacy']]);
    const guide = DOC_PAGES[0];
    expect(sectionsOf(guide!).map((s) => s.id)).toEqual(expect.arrayContaining(['the-first-five-minutes', 'reading-a-verdict', 'limits', 'troubleshooting', 'glossary']));
    expect(guide!.blocks.some((b) => b.kind === 'paragraph' && plainText(b.inlines) === 'Contents')).toBe(false);
    // Every table in the guide has as many cells per row as headers.
    for (const b of guide!.blocks) if (b.kind === 'table') for (const r of b.rows) expect(r).toHaveLength(b.head.length);
  });

  it('every link resolves: in-site links to an existing page and heading, others to the repository', () => {
    const ids = new Map(DOC_PAGES.map((p) => [p.id, new Set(p.blocks.flatMap((b) => (b.kind === 'heading' ? [b.id] : [])))]));
    const links: { href: string; page: string }[] = [];
    const walk = (bs: readonly Block[], page: string) => {
      for (const b of bs) {
        const inl = b.kind === 'paragraph' || b.kind === 'heading' ? [b.inlines] : b.kind === 'table' ? [...b.head, ...b.rows.flat()] : b.kind === 'list' ? b.items.map((i) => i.inlines) : [];
        const visit = (xs: readonly import('../../../src/features/docs/markdown').Inline[]) => xs.forEach((x) => (x.kind === 'link' ? links.push({ href: x.href, page }) : x.kind === 'strong' ? visit(x.children) : undefined));
        inl.forEach(visit);
        if (b.kind === 'list') for (const it of b.items) walk(it.children, page);
      }
    };
    for (const p of DOC_PAGES) walk(p.blocks, p.id);
    expect(links.length).toBeGreaterThanOrEqual(5);
    for (const l of links) {
      const to = resolveDocLink(l.href, l.page);
      if (to.kind === 'docs') {
        const [, , page, section] = to.hash.split('/');
        expect(ids.has(page as string), `${l.href} → ${to.hash}`).toBe(true);
        if (section) expect(ids.get(page as string)?.has(decodeURIComponent(section)), `${l.href} → ${to.hash}`).toBe(true);
      } else {
        expect(to.href, l.href).toMatch(/^https:\/\/github\.com\/Yuvakunaal\/queryverdict(\/(blob|tree)\/main\/[\w./-]+(#[\w-]+)?)?$/);
      }
    }
  });

  it('links to other repository files go to that file on GitHub', () => {
    expect(resolveDocLink('../SECURITY.md', 'privacy')).toEqual({ kind: 'external', href: 'https://github.com/Yuvakunaal/queryverdict/blob/main/SECURITY.md' });
    expect(resolveDocLink('PRIVACY.md', 'guide')).toEqual({ kind: 'docs', hash: '#/docs/privacy' });
    expect(resolveDocLink('#limits', 'guide')).toEqual({ kind: 'docs', hash: '#/docs/guide/limits' });
  });

  it('the documents contain no external URL other than the repository (the shipped bundle allows only that one)', () => {
    for (const f of ['docs/USER_GUIDE.md', 'docs/PRIVACY.md']) {
      const urls = readFileSync(f, 'utf8').match(/https?:\/\/[^\s)]+/g) ?? [];
      for (const u of urls) expect(u, f).toBe('https://github.com/Yuvakunaal/queryverdict');
    }
  });
});
