import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { BarChart3, Download, FileCode2, ShieldCheck, TextCursorInput, Workflow, type LucideIcon } from 'lucide-react';
import { APP_VERSION, SOURCE_URL } from '../../app/links';
import type { ResolvedTheme } from '../../stores/uiPrefsStore';
import { Button } from '../../ui/Button';
import { Logo } from '../../ui/Logo';
import { ThemeButton } from '../../ui/ThemeButton';
import { REVENUE_EXAMPLE } from '../../demo/revenue';
import { groupDigits } from '../results/cellFormat';
import { Reveal, Tally } from '../../ui/motion';
import { Highlight, HighlightItem } from '@animate-ui/react/primitives/effects/highlight';
import { Tilt, TiltContent } from '@animate-ui/react/primitives/effects/tilt';
import { ScrollProgress, ScrollProgressProvider } from '@animate-ui/react/primitives/scroll-progress';
import { HighlightText } from '@animate-ui/react/primitives/texts/highlight';

export const LANDING_TITLE_ID = 'lp-title';

/**
 * Everything the landing page shows about the demo (UI_SPECIFICATION §2 worked sample, with the
 * AM-011 corrections). A static, labelled illustration, not a runtime result: Run SQL and Analyze
 * measure the same numbers on the bundled tables, and tests/unit/demo/demo.test.ts checks the rows
 * against src/demo/*.csv and every count against the generator's brute-force answers
 * (tests/fixtures/demo/expected.json).
 */
export const LANDING_EXAMPLE = {
  /** orders.csv: order_id, customer_id (null is the NULL key). */
  orders: [[7001, 101], [7002, 102], [7003, 103], [7004, 104], [7005, 105], [7006, 106], [7007, 107], [7008, null]] as const,
  /** customers.csv: customer_id, region. */
  customers: [[101, 'North'], [102, 'West'], [102, 'Central'], [103, 'South'], [104, 'East'], [105, 'West'], [105, 'North'], [106, 'East'], [109, 'South']] as const,
  leftRows: 8,
  rightRows: 9,
  outputRows: 8,
  matchedPairs: 8,
  extraCopies: 2,
  leftRowsDropped: 2,
  rightRowsDropped: 1,
  keys: [
    { key: '102', evidence: 'Two matching customers rows', effect: '+1 copy' },
    { key: '105', evidence: 'Two matching customers rows', effect: '+1 copy' },
    { key: '107', evidence: 'No matching customers row', effect: '−1 row' },
  ],
  nullKeyRows: 1,
  rightOnlyKey: '109',
  join: 'orders AS o INNER JOIN customers AS c ON o.customer_id = c.customer_id',
} as const;

export interface LandingProps {
  /** Starts the demo (may ask for confirmation first); the button is passed for focus return. */
  readonly onTryDemo: (opener: HTMLElement) => void;
  /** Opens the broken-revenue walkthrough (P-145). */
  readonly onTryRevenue: () => void;
  readonly onOpenWorkspace: () => void;
  /** A demo load is in progress: Try the demo only opens the workspace. */
  readonly demoLoading: boolean;
  /** The theme in effect, and a switch to the other one (remembered in this browser, like Settings). */
  readonly theme: ResolvedTheme;
  readonly onThemeChange: (theme: ResolvedTheme) => void;
}

export function External({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <svg className="lp-ext" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
        <path d="M4 2.5h5.5V8M9.5 2.5 3 9" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </svg>
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

const themeIcon = (theme: ResolvedTheme) => (
      <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        {theme === 'dark' ? (
          <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <circle cx="10" cy="10" r="3.5" />
            <path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4" />
          </g>
        ) : (
          <path d="M16.5 12.5A7 7 0 0 1 7.5 3.5a7 7 0 1 0 9 9z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        )}
      </svg>
);

export function ThemeSwitch({ theme, onChange }: { theme: ResolvedTheme; onChange: (t: ResolvedTheme) => void }) {
  return <ThemeButton className="lp-theme" theme={theme} onChange={onChange} icon={themeIcon} />;
}

/* --- The join ledger: every demo row, and the lines the join drew between them ------------- */

const ROW_H = 28;
const ROW_GAP = 4;
const TOP = 44;
const COL_W = 196;
const RIGHT_X = 364;
const rowY = (i: number) => TOP + i * (ROW_H + ROW_GAP);

/**
 * The hero's moment: the demo join drawn row by row. Each orders row is linked to the customers
 * rows it matched; keys 102 and 105 fan out to two rows, 107 and the NULL key match nothing, and
 * customer 109 has no order. Decorative SVG; the figure's caption says the same in words.
 */
function JoinLedger() {
  const ex = LANDING_EXAMPLE;
  const links: { from: number; to: number; fan: boolean }[] = [];
  ex.orders.forEach(([, key], i) => {
    if (key === null) return;
    const matches = ex.customers.map((c, j) => (c[0] === key ? j : -1)).filter((j) => j >= 0);
    for (const j of matches) links.push({ from: i, to: j, fan: matches.length > 1 });
  });
  const unmatchedLeft = new Set(ex.orders.map(([, k], i) => (k === null || !ex.customers.some((c) => c[0] === k) ? i : -1)).filter((i) => i >= 0));
  const unmatchedRight = new Set(ex.customers.map(([k], j) => (ex.orders.some((o) => o[1] === k) ? -1 : j)).filter((j) => j >= 0));
  const height = rowY(ex.customers.length) + 4;
  return (
    <svg className="ledger" viewBox={`0 0 560 ${height}`} aria-hidden="true" focusable="false">
      <text className="lg-table" x="0" y="14">orders</text>
      <text className="lg-head" x="0" y="32">order_id</text>
      <text className="lg-head" x={COL_W - 12} y="32" textAnchor="end">customer_id</text>
      <text className="lg-table" x={RIGHT_X} y="14">customers</text>
      <text className="lg-head" x={RIGHT_X} y="32">customer_id</text>
      <text className="lg-head" x={560 - 12} y="32" textAnchor="end">region</text>

      {links.map((l, n) => {
        const y1 = rowY(l.from) + ROW_H / 2;
        const y2 = rowY(l.to) + ROW_H / 2;
        return (
          <path
            key={`${l.from}-${l.to}`}
            className="lg-link"
            data-fan={l.fan || undefined}
            style={{ animationDelay: `${120 + n * 50}ms` }}
            d={`M${COL_W + 6} ${y1} C ${COL_W + 84} ${y1}, ${RIGHT_X - 84} ${y2}, ${RIGHT_X - 6} ${y2}`}
            pathLength={1}
          />
        );
      })}

      {ex.orders.map(([id, key], i) => {
        const lost = unmatchedLeft.has(i);
        return (
          <g key={id} className="lg-row" data-lost={lost || undefined} transform={`translate(0 ${rowY(i)})`}>
            <rect width={COL_W} height={ROW_H} rx="6" />
            <text x="12" y="19">{id}</text>
            <text x={COL_W - 12} y="19" textAnchor="end" className={key === null ? 'lg-null' : undefined}>{key ?? 'NULL'}</text>
            {lost ? <line className="lg-strike" x1="8" x2={COL_W - 8} y1={ROW_H / 2} y2={ROW_H / 2} /> : null}
          </g>
        );
      })}
      {ex.customers.map(([key, region], j) => {
        const lost = unmatchedRight.has(j);
        return (
          <g key={`${key}-${region}`} className="lg-row" data-lost={lost || undefined} transform={`translate(${RIGHT_X} ${rowY(j)})`}>
            <rect width={COL_W} height={ROW_H} rx="6" />
            <text x="12" y="19">{key}</text>
            <text x={COL_W - 12} y="19" textAnchor="end">{region}</text>
            {lost ? <line className="lg-strike" x1="8" x2={COL_W - 8} y1={ROW_H / 2} y2={ROW_H / 2} /> : null}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * The second example, split payments (P-145): the practice trap's own figures, shown before any
 * engine is loaded. It is not the join example beside it, and says so.
 */
function RevenueCard({ onTry }: { onTry(): void }) {
  return (
    <section className="lp-revenue" aria-labelledby="lp-revenue-title">
      <h2 id="lp-revenue-title" className="lp-revenue-title">Or a revenue total that is wrong <span>A second example: split payments</span></h2>
      <dl className="lp-revenue-figures">
        <div data-tone="violation">
          <dt>reported</dt>
          <dd>{groupDigits(REVENUE_EXAMPLE.reported.replace(/\.00$/, ''))}</dd>
        </div>
        <div>
          <dt>expected</dt>
          <dd>{groupDigits(REVENUE_EXAMPLE.expected.replace(/\.00$/, ''))}</dd>
        </div>
      </dl>
      <p>Some purchases have more than one payment row, so summing after the join counts their values more than once.</p>
      <Button className="lp-cta" onClick={onTry}>Try the broken revenue query</Button>
    </section>
  );
}

function HeroFigure() {
  const ex = LANDING_EXAMPLE;
  return (
    <figure className="lp-ledger" aria-labelledby="lp-ledger-caption">
      <div className="lp-ledger-head">
        <span className="lp-ledger-title mono">
          orders
          <svg className="lp-cross" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <span className="visually-hidden"> joined to </span>
          customers
        </span>
        <span className="lp-tag">Illustrative data</span>
      </div>
      <div className="lp-ledger-body">
        <JoinLedger />
        {/* Narrow screens: the same evidence as a short table (the drawing would be too small to read). */}
        <table className="lp-table lp-ledger-table">
          <caption className="visually-hidden">Keys that changed the orders side of the join</caption>
          <thead>
            <tr>
              <th scope="col">customer_id</th>
              <th scope="col">Evidence</th>
              <th scope="col" className="num">Orders</th>
            </tr>
          </thead>
          <tbody>
            {ex.keys.map((k) => (
              <tr key={k.key}>
                <th scope="row" className="mono">{k.key}</th>
                <td>{k.evidence}</td>
                <td className="num mono" data-sign={k.effect.startsWith('+') ? 'plus' : 'minus'}>{k.effect}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="lp-tally">
        <div><dt>In</dt><dd><Tally value={ex.leftRows} /></dd></div>
        <div><dt>Out</dt><dd><Tally value={ex.outputRows} /></dd></div>
        <div data-tone="warning"><dt>Copied</dt><dd><Tally prefix="+" value={ex.extraCopies} /></dd></div>
        <div data-tone="violation"><dt>Left rows dropped</dt><dd><Tally prefix="−" value={ex.leftRowsDropped} /></dd></div>
      </dl>
      <figcaption id="lp-ledger-caption" className="lp-ledger-caption">
        <strong>Same row count. Different rows.</strong> In the demo, customers 102 and 105 each have two rows, so their orders are copied. Order 7007 (customer 107) and order 7008 (a NULL customer_id, which never matches) are dropped, and customer {ex.rightOnlyKey} has no order. {ex.leftRows} orders in, {ex.outputRows} rows out.
      </figcaption>
    </figure>
  );
}

/** The Verdict report on the demo, drawn as the workspace shows it (decorative; captioned). */
function ReportPreview() {
  const ex = LANDING_EXAMPLE;
  return (
    <figure className="lp-report" aria-labelledby="lp-report-caption">
      <div className="pv-window" aria-hidden="true">
        <div className="pv-bar">
          <span className="pv-dots"><i /><i /><i /></span>
          <span className="pv-title">Local workspace</span>
          <span className="lp-tag">Illustrative data</span>
        </div>
        <div className="pv-verdict">
          <div className="pv-vhead">
            <strong>Visual Verdict</strong>
            <span className="mono pv-ident">orders AS o × customers AS c · INNER JOIN</span>
            <span className="pv-pill">Current</span>
            <span className="pv-pill">Validated evidence</span>
          </div>
          <div className="pv-flow">
            <div className="pv-node"><span>Left · orders</span><strong>{ex.leftRows} rows</strong><em>6 matched · 2 dropped · 2 multiplied</em></div>
            <div className="pv-node" data-join=""><span>INNER JOIN on customer_id</span><strong>{ex.outputRows} rows out</strong><em>{ex.matchedPairs} matched pairs</em></div>
            <div className="pv-node"><span>Right · customers</span><strong>{ex.rightRows} rows</strong><em>8 matched · 1 dropped · 2 duplicate keys</em></div>
          </div>
          <div className="pv-finding" data-tone="violation">
            <b>Expectation violated</b>
            <span>No left fan-out: {ex.extraCopies} orders rows appear more than once (+{ex.extraCopies} copies)</span>
          </div>
          <div className="pv-finding" data-tone="warning">
            <b>Row loss and fan-out together</b>
            <span>In orders, {ex.leftRowsDropped} rows are dropped while others gain {ex.extraCopies} copies</span>
          </div>
          <table className="pv-witness">
            <thead><tr><th>Evidence</th><th>customer_id</th><th>Left</th><th>Right</th><th>Output</th></tr></thead>
            <tbody>
              <tr><td>Fan-out</td><td>102</td><td>1</td><td>2</td><td>2</td></tr>
              <tr><td>Fan-out</td><td>105</td><td>1</td><td>2</td><td>2</td></tr>
              <tr><td>Unmatched left</td><td>107</td><td>1</td><td>0</td><td>0</td></tr>
              <tr><td>Unmatched right</td><td>109</td><td>0</td><td>1</td><td>0</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <figcaption id="lp-report-caption" className="lp-report-caption">
        <span className="visually-hidden">
          Illustrative Visual Verdict on the demo: orders, {ex.leftRows} rows, joined to customers, {ex.rightRows} rows, returns {ex.outputRows} rows from {ex.matchedPairs} matched pairs. The declared no-left-fan-out expectation is violated: {ex.extraCopies} orders rows appear more than once. A warning reports rows dropped and copied in orders together. Sample keys: 102 and 105 fan out, 107 has no customer, 109 has no order.{' '}
        </span>
        The report Analyze gives for the demo query. Every count is measured on your tables, in this tab.
      </figcaption>
    </figure>
  );
}

/**
 * How it works: the rail above the three steps fills from 01 to 03 as the section scrolls through
 * the viewport (scroll position only, no timer; with reduced motion it is shown full).
 */
function useScrollRail() {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      el.style.setProperty('--rail', '1');
      el.dataset.reached = '3';
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      // 0 when the list's top reaches 85 % of the viewport, 1 when it reaches 35 %.
      const p = Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (vh * 0.5)));
      el.style.setProperty('--rail', p.toFixed(3));
      el.dataset.reached = String(p >= 0.98 ? 3 : p >= 0.48 ? 2 : p > 0.02 ? 1 : 0);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return ref;
}

/** Marks the navigation link of the section being read (a quiet highlight; no announcement). */
function useSectionSpy(ids: readonly string[]) {
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const links = new Map(ids.map((id) => [id, document.querySelector<HTMLAnchorElement>(`.lp-nav a[href="#${id}"]`)]));
    const visible = new Set<string>();
    const mark = () => {
      const current = ids.find((id) => visible.has(id));
      for (const [id, a] of links) {
        if (!a) continue;
        if (id === current) a.dataset.current = '';
        else delete a.dataset.current;
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.add(e.target.id);
          else visible.delete(e.target.id);
        }
        mark();
      },
      // A section counts while it crosses the band from 30 % to 45 % of the viewport height.
      { rootMargin: '-30% 0px -55% 0px' },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [ids]);
}
const SPY_IDS = ['how-it-works', 'supported-sql', 'privacy'] as const;

function Tool({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: string }) {
  return (
    <HighlightItem asChild value={title}>
      <li>
        <Icon className="lp-tool-icon" size={18} strokeWidth={1.5} aria-hidden="true" />
        <h3>{title}</h3>
        <p>{children}</p>
      </li>
    </HighlightItem>
  );
}

function Fact({ icon, title, children }: { icon: ReactNode; title: string; children: string }) {
  return (
    <li>
      <svg className="lp-icon" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{icon}</g>
      </svg>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </li>
  );
}

/**
 * Landing page (M13; UI_SPECIFICATION §2, DESIGN_SYSTEM §1–§4, PRD QV-UI-002). Every statement on
 * it describes the current build: no performance, capacity, browser-support or licence claim.
 */
export function Landing({ onTryDemo, onTryRevenue, onOpenWorkspace, demoLoading, theme, onThemeChange }: LandingProps) {
  const tryDemo = (e: MouseEvent<HTMLButtonElement>) => onTryDemo(e.currentTarget);
  const rail = useScrollRail();
  useSectionSpy(SPY_IDS);
  // The name in the header and footer returns to the first section: a smooth scroll (instant with
  // reduced motion), then focus on the headline so keyboard and screen-reader users land there too.
  const toTop = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // The URL goes back to the landing address (a section anchor such as #privacy no longer applies).
    if (window.location.hash !== '#/') window.history.replaceState(null, '', '#/');
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    document.getElementById(LANDING_TITLE_ID)?.focus({ preventScroll: true });
  };
  return (
    <div className="landing">
      <a
        className="skip-link"
        href="#lp-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById(LANDING_TITLE_ID)?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="lp-header">
        <div className="lp-wrap lp-header-inner">
          <a className="lp-brand" href="#lp-main" onClick={toTop} aria-label="QueryVerdict, back to the top">
            <Logo size={20} />
            QueryVerdict
          </a>
          <nav className="lp-nav" aria-label="Main">
            <ul>
              <li><a href="#how-it-works">How it works</a></li>
              <li><a href="#supported-sql">Supported SQL</a></li>
              <li><a href="#privacy">Privacy</a></li>
              <li><a href="#/docs">Docs</a></li>
              <li><External href={SOURCE_URL}>GitHub</External></li>
            </ul>
          </nav>
          <div className="lp-header-actions">
            <ThemeSwitch theme={theme} onChange={onThemeChange} />
            <Button className="lp-header-cta" onClick={onOpenWorkspace}>
              Open workspace
            </Button>
          </div>
        </div>
        {/* How far down the page the reader is. Decorative. */}
        <ScrollProgressProvider global>
          <ScrollProgress className="lp-progress" mode="scaleX" aria-hidden="true" />
        </ScrollProgressProvider>
      </header>

      <main id="lp-main" className="lp-main">
        <section className="lp-hero" aria-labelledby={LANDING_TITLE_ID}>
          <div className="lp-wrap lp-hero-inner">
            <div className="lp-hero-copy">
              <p className="lp-status">
                <span className="lp-status-ex">Example</span>
                <span className="mono lp-status-text">
                  <span className="lp-status-mark" aria-hidden="true">✓</span> SQL executed · 8 rows
                </span>
              </p>
              <h1 id={LANDING_TITLE_ID} className="lp-title" tabIndex={-1}>
                <span>Your query passed.</span> <span className="lp-accent"><HighlightText className="lp-marker" text="Did your data?" delay={500} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }} /></span>
              </h1>
              <p className="lp-lede">
                A join can run without an error and return the row count you expected, while it copies some rows and drops others. QueryVerdict runs your SQL in the browser and shows, key by key, what the join did.
              </p>
              <div className="lp-actions">
                <Button variant="primary" className="lp-cta" onClick={tryDemo} aria-describedby="lp-demo-note">
                  Try the demo
                </Button>
                <Button className="lp-cta" onClick={onOpenWorkspace}>
                  Open workspace
                </Button>
              </div>
              <p id="lp-demo-note" className="lp-fine">
                {demoLoading ? 'The demo is loading in the workspace. ' : ''}
                Two small synthetic tables and an example query. Nothing is uploaded.
              </p>
              <RevenueCard onTry={onTryRevenue} />
            </div>
            {/* A slight tilt towards the pointer: the ledger is the one object on the page. */}
            <Tilt className="lp-tilt" maxTilt={2} perspective={1400}>
              <TiltContent>
                <HeroFigure />
              </TiltContent>
            </Tilt>
          </div>
        </section>

        <section className="lp-section" aria-labelledby="report-title">
          <Reveal className="lp-wrap lp-split">
            <div className="lp-split-copy">
              <h2 id="report-title" className="lp-h2">The evidence, not a score</h2>
              <p className="lp-sub">
                Analyze binds your query and measures the join with scoped probes. For a supported query it reports exact counts for each side, validated against the engine, with the keys behind them and whether your declared rules held. When a query is outside what it can measure, it says so and why.
              </p>
            </div>
            <ReportPreview />
          </Reveal>
        </section>

        <section id="how-it-works" className="lp-section" aria-labelledby="how-title">
          <Reveal className="lp-wrap">
            <h2 id="how-title" className="lp-h2">From a local file to join evidence</h2>
            <ol className="lp-steps" ref={rail} data-reached="0">
              <li>
                <span className="lp-step-n mono" aria-hidden="true">01</span>
                <h3>Bring two tables</h3>
                <p>Import CSV, TSV, JSON, NDJSON or Parquet files as session tables in your browser, or load the demo.</p>
              </li>
              <li>
                <span className="lp-step-n mono" aria-hidden="true">02</span>
                <h3>Run, then Analyze</h3>
                <p>Run SQL as usual. Analyze measures the join: duplicate keys, unmatched rows and extra copies, with sample keys.</p>
              </li>
              <li>
                <span className="lp-step-n mono" aria-hidden="true">03</span>
                <h3>Check your intent</h3>
                <p>Declare what the join should do, such as no fan-out or no row loss, and see the evidence behind each outcome.</p>
              </li>
            </ol>
          </Reveal>
        </section>

        <section id="workspace-tools" className="lp-section" aria-labelledby="tools-title">
          <Reveal className="lp-wrap">
            <div className="lp-tools-head">
              <h2 id="tools-title" className="lp-h2">A SQL workspace around the check</h2>
              <p className="lp-sub">Write, explore and share the query in the same tab. Imports CSV, TSV, JSON, NDJSON and Parquet.</p>
            </div>
            {/* One highlight that follows the pointer from tool to tool. */}
            <Highlight mode="parent" hover controlledItems containerClassName="lp-tools-track" className="lp-tool-highlight">
              <ul className="lp-tools">
              <Tool icon={FileCode2} title="Worksheets">
                SQL tabs whose drafts come back after a reload. Run SQL executes the statement at the cursor, or the selection.
              </Tool>
              <Tool icon={TextCursorInput} title="Suggestions">
                Table and column names from the files you imported, with column types, including after a table alias.
              </Tool>
              <Tool icon={BarChart3} title="Profiler">
                Nulls, distinct values, minimum, maximum, common values and a histogram for each column, computed when you choose Profile.
              </Tool>
              <Tool icon={ShieldCheck} title="Data quality rules">
                Declare a column unique, not null, non-negative or within a range, and check it against the data.
              </Tool>
              <Tool icon={Workflow} title="Query Flow">
                The analysed join as a diagram: both inputs, the join and the output, with the counts Verdict measured.
              </Tool>
              <Tool icon={Download} title="Charts and exports">
                Bar and line charts of a result. Results as CSV or JSON, the Verdict report as Markdown or JSON.
              </Tool>
            </ul>
            </Highlight>
          </Reveal>
        </section>

        <section id="supported-sql" className="lp-section" aria-labelledby="supported-title">
          <Reveal className="lp-wrap">
            <div className="lp-compare-head">
              <h2 id="supported-title" className="lp-h2">Supported SQL</h2>
              <p className="lp-sub">
                Run SQL runs DuckDB SQL, compiled to WebAssembly, in this tab, on the CSV, TSV, JSON, NDJSON and Parquet files you import and the tables you create. It runs inside the engine's lockdown: statements that change engine settings or reach the network or files you did not import are refused. Results are shown up to configured limits, and the result view says when it shows only part of one.
              </p>
              <p className="lp-sub">Analyze checks your query two ways. Join Verdict proves one join exactly. Query Checks measure the steps of a larger query.</p>
            </div>
            <div className="lp-compare">
              <div className="lp-sheet">
                <h3 className="lp-sheet-title">Join Verdict</h3>
                <dl className="lp-spec">
                  <div><dt>Query</dt><dd>A single SELECT of columns, or *</dd></div>
                  <div><dt>Inputs</dt><dd>Two tables in this session</dd></div>
                  <div><dt>Join</dt><dd>INNER JOIN or LEFT JOIN</dd></div>
                  <div><dt>Keys</dt><dd>Equality on columns of the same integer type, one or more, with ON or USING</dd></div>
                  <div>
                    <dt>Not analysed</dt>
                    <dd className="mono lp-muted-list">WHERE, GROUP BY, ORDER BY, LIMIT, DISTINCT, CTEs, subqueries, several joins, RIGHT and FULL joins, text keys, views</dd>
                  </div>
                </dl>
                <p className="lp-sheet-note">
                  Queries outside this shape are reported as unsupported by Join Verdict, with the reason, and never as passing. It does not prove a query correct, check business metrics or rewrite SQL.
                </p>
              </div>
              <div className="lp-sheet">
                <h3 className="lp-sheet-title">Query Checks</h3>
                <dl className="lp-spec">
                  <div><dt>Query</dt><dd>A SELECT over tables in this session</dd></div>
                  <div><dt>Follows</dt><dd>CTEs, subqueries in FROM, every join, WHERE, GROUP BY, HAVING, QUALIFY, DISTINCT, set operations and LIMIT</dd></div>
                  <div><dt>Measures</dt><dd>Rows at each step, counted by DuckDB</dd></div>
                  <div><dt>Reports</dt><dd>Suspicious patterns and observations with their evidence, never confirmed errors</dd></div>
                  <div>
                    <dt>Not checked</dt>
                    <dd className="mono lp-muted-list">Random samples, volatile functions, views, file table functions</dd>
                  </div>
                </dl>
                <p className="lp-sheet-note">
                  Anything that could not be measured is listed as not checked. No findings is not proof that a result is right.
                </p>
              </div>
            </div>
          </Reveal>
        </section>

        <section id="privacy" className="lp-section" aria-labelledby="privacy-title">
          <Reveal className="lp-wrap lp-split lp-split-top">
            <div className="lp-split-copy">
              <h2 id="privacy-title" className="lp-h2">Your data stays in this tab</h2>
              <p className="lp-sub">There is no server-side database and no account. The engine is a WebAssembly build of DuckDB that runs where the page runs.</p>
            </div>
            <ul className="lp-facts">
              <Fact icon={<path d="M3 5.5h14v10H3zM3 8.5h14" />} title="Processed locally">
                Your files are read by the database engine in this tab. They are not uploaded.
              </Fact>
              <Fact icon={<path d="M5.5 9V6.5a4.5 4.5 0 0 1 9 0V9M4 9h12v8H4zM10 12v2" />} title="Locked-down engine">
                Before the engine accepts SQL, its external access is turned off, its file reads are limited to the files you import, and these settings are locked and checked. The page loads its code and the engine only from the site that served it.
              </Fact>
              <Fact icon={<path d="M4 6h12M8 6V4h4v2M5.5 6l1 11h7l1-11" />} title="You decide what is kept">
                No cookies, nothing uploaded. Results and reports are never stored. Kept in this browser: your theme, your worksheets’ SQL and a query history (both can be turned off in Settings) and, only if you turn it on, copies of the files you import, in the browser’s private storage.
              </Fact>
              <Fact icon={<path d="M2.5 10s3-5.5 7.5-5.5 7.5 5.5 7.5 5.5-3 5.5-7.5 5.5S2.5 10 2.5 10zM3 17 17 3" />} title="No tracking">
                No analytics or tracking scripts. Copying and downloading (results, reports, SQL) happen only when you choose them.
              </Fact>
            </ul>
          </Reveal>
        </section>

        <section className="lp-section lp-final" aria-labelledby="final-title">
          <div className="lp-wrap lp-final-inner">
            <h2 id="final-title" className="lp-h2">Check a join before you trust its numbers</h2>
            <div className="lp-actions">
              <Button variant="primary" className="lp-cta" onClick={tryDemo}>
                Try the demo
              </Button>
              <Button className="lp-cta" onClick={onOpenWorkspace}>
                Open workspace
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-inner">
          <a className="lp-brand lp-brand-small" href="#lp-main" onClick={toTop} aria-label="QueryVerdict, back to the top">
            <Logo size={16} />
            QueryVerdict
          </a>
          <p className="lp-footer-meta">Version {APP_VERSION} · Open source under the MIT licence</p>
          <ul className="lp-footer-links">
            <li><a href="#/docs">Documentation</a></li>
            <li><a href="#supported-sql">Supported SQL</a></li>
            <li><a href="#privacy">Privacy</a></li>
            <li><a href="LICENSE.txt">Licence</a></li>
            <li><a href="THIRD_PARTY_NOTICES.txt">Third-party notices</a></li>
            <li><External href={SOURCE_URL}>GitHub</External></li>
          </ul>
        </div>
      </footer>
    </div>
  );
}
