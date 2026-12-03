import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Search } from 'lucide-react';
import { APP_VERSION, SOURCE_URL } from '../../app/links';
import type { ResolvedTheme } from '../../stores/uiPrefsStore';
import { Logo } from '../../ui/Logo';
import { Button } from '../../ui/Button';
import { External, ThemeSwitch } from '../landing/Landing';
import { plainText, type Block, type Inline } from './markdown';
import { DOC_PAGES, PAGE_OF_FILE, docsHash, docsLocation, sectionsOf, type DocPage } from './pages';

export const DOCS_TITLE_ID = 'docs-title';

const subscribeHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const readHash = () => window.location.hash;

/** Where a Markdown link goes in the site: another docs page or section, or the file on GitHub. */
export function resolveDocLink(href: string, page: string): { readonly kind: 'docs'; readonly hash: string } | { readonly kind: 'external'; readonly href: string } {
  if (href.startsWith('#')) return { kind: 'docs', hash: docsHash(page, href.slice(1)) };
  if (/^https?:/.test(href)) return { kind: 'external', href };
  const [path = '', anchor] = href.split('#');
  const file = path.replace(/^\.\//, '');
  const target = PAGE_OF_FILE[file];
  if (target) return { kind: 'docs', hash: docsHash(target, anchor ?? null) };
  // Other repository files (relative to docs/): their page on GitHub.
  const parts = `docs/${file}`.split('/');
  const resolved: string[] = [];
  for (const p of parts) {
    if (p === '..') resolved.pop();
    else if (p && p !== '.') resolved.push(p);
  }
  const repoPath = resolved.join('/');
  const tree = repoPath.endsWith('/') || !/\.[A-Za-z]+$/.test(repoPath) ? 'tree' : 'blob';
  return { kind: 'external', href: `${SOURCE_URL}/${tree}/main/${repoPath}${anchor ? `#${anchor}` : ''}` };
}

function Inlines({ items, page }: { items: readonly Inline[]; page: string }): ReactNode {
  return items.map((x, i) => {
    if (x.kind === 'text') return <Fragment key={i}>{x.text}</Fragment>;
    if (x.kind === 'code') return <code key={i}>{x.text}</code>;
    if (x.kind === 'strong') return <strong key={i}><Inlines items={x.children} page={page} /></strong>;
    const to = resolveDocLink(x.href, page);
    return to.kind === 'docs' ? (
      <a key={i} href={to.hash}><Inlines items={x.children} page={page} /></a>
    ) : (
      <External key={i} href={to.href}>{plainText(x.children)}</External>
    );
  });
}

function Blocks({ blocks, page }: { blocks: readonly Block[]; page: string }): ReactNode {
  return blocks.map((b, i) => {
    switch (b.kind) {
      case 'heading': {
        const H = `h${Math.min(b.level, 4)}` as 'h2' | 'h3' | 'h4';
        return (
          <H key={i} id={`doc-${b.id}`} className="dc-heading" tabIndex={-1}>
            <Inlines items={b.inlines} page={page} />
            <a className="dc-anchor" href={docsHash(page, b.id)} aria-label={`Link to ${b.text}`}>#</a>
          </H>
        );
      }
      case 'paragraph':
        return <p key={i}><Inlines items={b.inlines} page={page} /></p>;
      case 'list': {
        const L = b.ordered ? 'ol' : 'ul';
        return (
          <L key={i} {...(b.ordered && b.start !== 1 ? { start: b.start } : {})}>
            {b.items.map((it, j) => (
              <li key={j}>
                <Inlines items={it.inlines} page={page} />
                {it.children.length ? <Blocks blocks={it.children} page={page} /> : null}
              </li>
            ))}
          </L>
        );
      }
      case 'table':
        return (
          <div key={i} className="dc-table-wrap" role="region" aria-label="Table" tabIndex={0}>
            <table className="dc-table">
              <thead>
                <tr>{b.head.map((c, j) => <th key={j} scope="col"><Inlines items={c} page={page} /></th>)}</tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j}>{r.map((c, k) => <td key={k}><Inlines items={c} page={page} /></td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'code':
        return (
          <pre key={i} className="dc-code" tabIndex={0} aria-label={b.lang ? `${b.lang.toUpperCase()} example` : 'Example'}>
            <code>{b.text}</code>
          </pre>
        );
      default:
        return null;
    }
  });
}

interface SearchHit {
  readonly page: DocPage;
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
}

/** Every level-2 and level-3 section of every page, with its text, for search. */
function searchIndex(): { page: DocPage; id: string; title: string; text: string }[] {
  const out: { page: DocPage; id: string; title: string; text: string }[] = [];
  const textOf = (b: Block): string =>
    b.kind === 'paragraph' ? plainText(b.inlines)
    : b.kind === 'list' ? b.items.map((it) => `${plainText(it.inlines)} ${it.children.map(textOf).join(' ')}`).join(' ')
    : b.kind === 'table' ? [b.head, ...b.rows].flat().map(plainText).join(' ')
    : b.kind === 'code' ? b.text
    : '';
  for (const page of DOC_PAGES) {
    let cur: { page: DocPage; id: string; title: string; text: string } | null = null;
    for (const b of page.blocks) {
      if (b.kind === 'heading' && b.level <= 3) {
        cur = { page, id: b.id, title: b.text, text: '' };
        out.push(cur);
      } else if (cur) cur.text += ` ${textOf(b)}`;
    }
  }
  return out;
}

function search(index: ReturnType<typeof searchIndex>, q: string): SearchHit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = index
    .map((s) => {
      const title = s.title.toLowerCase();
      const text = s.text.toLowerCase();
      if (!words.every((w) => title.includes(w) || text.includes(w))) return null;
      const score = words.reduce((n, w) => n + (title.includes(w) ? 10 : 0) + (text.includes(w) ? 1 : 0), 0);
      const at = Math.max(0, text.indexOf(words[0] as string));
      const raw = s.text.trim().replace(/\s+/g, ' ');
      const from = Math.max(0, at - 40);
      const snippet = `${from > 0 ? '…' : ''}${raw.slice(from, from + 140).trim()}${raw.length > from + 140 ? '…' : ''}`;
      return { hit: { page: s.page, id: s.id, title: s.title, snippet }, score };
    })
    .filter((x): x is { hit: SearchHit; score: number } => x !== null)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 8).map((x) => x.hit);
}

export interface DocsPageProps {
  readonly theme: ResolvedTheme;
  onThemeChange(theme: ResolvedTheme): void;
  onOpenWorkspace(): void;
}

/**
 * The documentation inside the site (P-135): the user guide and the privacy statement, rendered
 * from docs/*.md. Sidebar with the pages and the current page's sections (the one in view is
 * marked), search across every section, permalinks per heading (`#/docs/<page>/<section>`).
 */
export function DocsPage({ theme, onThemeChange, onOpenWorkspace }: DocsPageProps) {
  const hash = useSyncExternalStore(subscribeHash, readHash);
  const loc = docsLocation(hash);
  const page = DOC_PAGES.find((p) => p.id === loc.page) ?? (DOC_PAGES[0] as DocPage);
  const sections = useMemo(() => sectionsOf(page), [page]);
  const index = useMemo(() => searchIndex(), []);
  const [query, setQuery] = useState('');
  const hits = useMemo(() => search(index, query), [index, query]);
  const [active, setActive] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);

  // Show the requested section (or the top of the page) and move focus there.
  useEffect(() => {
    const target = loc.section ? document.getElementById(`doc-${loc.section}`) : null;
    if (target) {
      target.scrollIntoView({ block: 'start' });
      target.focus({ preventScroll: true });
    } else {
      window.scrollTo(0, 0);
    }
  }, [loc.page, loc.section]);

  // Mark the section in view in the sidebar.
  useEffect(() => {
    const els = sections.map((s) => document.getElementById(`doc-${s.id}`)).filter((e): e is HTMLElement => !!e);
    if (!els.length || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id.slice(4));
      },
      { rootMargin: '-72px 0px -65% 0px' },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [sections]);

  const i = DOC_PAGES.indexOf(page);
  const prev = DOC_PAGES[i - 1];
  const next = DOC_PAGES[i + 1];
  const go = (hashTo: string) => {
    setQuery('');
    window.location.hash = hashTo;
  };

  return (
    <div className="landing docs-site">
      <a className="skip-link" href="#dc-main" onClick={(e) => {
        e.preventDefault();
        document.getElementById(DOCS_TITLE_ID)?.focus();
      }}>
        Skip to content
      </a>
      <header className="lp-header">
        <div className="lp-wrap lp-header-inner dc-header-inner">
          <a className="lp-brand" href="#/" aria-label="QueryVerdict home">
            <Logo size={20} />
            QueryVerdict
          </a>
          <span className="dc-crumb" aria-hidden="true">Docs</span>
          <div className="dc-search" role="search">
            <Search size={15} aria-hidden="true" className="dc-search-icon" />
            <input
              type="search"
              placeholder="Search the docs"
              aria-label="Search the documentation"
              {...(query.trim() ? { 'aria-controls': 'dc-results' } : {})}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setQuery('');
                if (e.key === 'Enter' && hits[0]) go(docsHash(hits[0].page.id, hits[0].id));
              }}
            />
            {query.trim() ? (
              <div id="dc-results" className="dc-results">
                <p className="visually-hidden" aria-live="polite">{hits.length ? `${hits.length} result${hits.length === 1 ? '' : 's'}` : 'No results'}</p>
                {hits.length ? (
                  <ul aria-label="Search results">
                    {hits.map((h) => (
                      <li key={`${h.page.id}-${h.id}`}>
                        <a href={docsHash(h.page.id, h.id)} onClick={() => setQuery('')}>
                          <span className="dc-hit-title">{h.title}</span>
                          <span className="dc-hit-page">{h.page.nav}</span>
                          <span className="dc-hit-snippet">{h.snippet}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="dc-no-results" aria-hidden="true">No section mentions “{query.trim()}”.</p>
                )}
              </div>
            ) : null}
          </div>
          <div className="lp-header-actions">
            <ThemeSwitch theme={theme} onChange={onThemeChange} />
            <Button className="lp-header-cta" onClick={onOpenWorkspace}>
              Open workspace
            </Button>
          </div>
        </div>
      </header>

      <div className="lp-wrap dc-body">
        <nav className="dc-side" aria-label="Documentation">
          <ul className="dc-pages">
            {DOC_PAGES.map((p) => (
              <li key={p.id}>
                <a href={docsHash(p.id)} aria-current={p.id === page.id ? 'page' : undefined}>{p.nav}</a>
                {p.id === page.id ? (
                  <ul className="dc-sections" aria-label={`Sections of ${p.nav}`}>
                    {sections.map((s) => (
                      <li key={s.id}>
                        <a href={docsHash(p.id, s.id)} data-active={active === s.id || undefined} aria-current={active === s.id ? 'location' : undefined}>
                          {s.text}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="dc-side-foot">
            <External href={`${SOURCE_URL}/tree/main/docs`}>All documents on GitHub</External>
          </p>
        </nav>

        <main id="dc-main" className="dc-main" ref={main}>
          <article className="dc-article">
            <p className="dc-eyebrow">Documentation · Version {APP_VERSION}</p>
            <h1 id={DOCS_TITLE_ID} className="dc-title" tabIndex={-1}>{page.title}</h1>
            <Blocks blocks={page.blocks} page={page.id} />
          </article>
          <nav className="dc-pager" aria-label="More documentation">
            {prev ? (
              <a href={docsHash(prev.id)} className="dc-pager-prev">
                <span className="dc-pager-label"><ArrowLeft size={14} aria-hidden="true" /> Previous</span>
                <span className="dc-pager-title">{prev.nav}</span>
              </a>
            ) : <span />}
            {next ? (
              <a href={docsHash(next.id)} className="dc-pager-next">
                <span className="dc-pager-label">Next <ArrowRight size={14} aria-hidden="true" /></span>
                <span className="dc-pager-title">{next.nav}</span>
              </a>
            ) : null}
          </nav>
          <p className="dc-source">
            This page is <code>{page.source}</code> in the repository.{' '}
            <External href={`${SOURCE_URL}/blob/main/${page.source}`}>View or suggest a change on GitHub</External>
          </p>
        </main>
      </div>
    </div>
  );
}
