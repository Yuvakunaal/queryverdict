import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ReportView } from '../../stores/reportStore';
import { Button } from '../../ui/Button';
import { buildFlow, FLOW_ORDER, type FlowBanner, type FlowMarker, type FlowNode, type MarkerKind } from './flowModel';

export interface QueryFlowProps {
  readonly view: ReportView;
  /** The selected node id ('left' | 'right' | 'join' | 'output'), or null. */
  readonly selected: string | null;
  onSelect(id: string | null): void;
  /** Shown as an Analyze button in the empty and unavailable states when provided. */
  onAnalyze?(): void;
}

interface Transform {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

const MIN_K = 0.4;
const MAX_K = 2;
const STEP = 1.2;
const PAN = 48;
const PAD = 24;
const DOT = 20;
const IDENTITY: Transform = { x: 0, y: 0, k: 1 };
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

function MarkerIcon({ kind }: { kind: MarkerKind }) {
  const common = { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false, className: 'fl-marker-icon' } as const;
  switch (kind) {
    case 'fan-out':
      return (
        <svg {...common}>
          <path d="M2 8h4m0 0 4-4h4M6 8l4 4h4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'row-loss':
      return (
        <svg {...common}>
          <path d="M2 8h7M12 5l-3 3 3 3M14 3v10" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'suspicious':
      return (
        <svg {...common}>
          <path d="M8 2 15 14H1L8 2Z" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinejoin="round" />
          <path d="M8 6.5v3.5M8 12v.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'violation':
      return (
        <svg {...common}>
          <path d="M5.2 1.5h5.6l3.7 3.7v5.6l-3.7 3.7H5.2l-3.7-3.7V5.2l3.7-3.7Z" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinejoin="round" />
          <path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
  }
}

function Marker({ m }: { m: FlowMarker }) {
  return (
    <span className="fl-marker" data-tone={m.tone} data-kind={m.kind}>
      <MarkerIcon kind={m.kind} />
      <span className="fl-marker-label">{m.label}</span>
      <span className="fl-marker-title">{m.title}</span>
    </span>
  );
}

function Banner({ banner, onAnalyze }: { banner: FlowBanner; onAnalyze?: () => void }) {
  return (
    <div className="fl-banner" data-kind={banner.kind}>
      {banner.status ? <span className="fl-banner-status">{banner.status}</span> : null}
      <p className="fl-banner-title">{banner.title}</p>
      {banner.construct ? (
        <p className="fl-banner-construct">
          Construct: <strong>{banner.construct}</strong>
        </p>
      ) : null}
      {banner.body.map((b) => (
        <p key={b}>{b}</p>
      ))}
      {banner.kind !== 'historical' && banner.next.length ? (
        <ul className="fl-banner-next">
          {banner.next.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
      {onAnalyze ? (
        <Button variant={banner.kind === 'empty' ? 'primary' : 'secondary'} onClick={onAnalyze}>
          {banner.kind === 'empty' ? 'Analyze' : 'Analyze again'}
        </Button>
      ) : null}
    </div>
  );
}

function NodeCard({ node, selected, tabbable, onSelect, onKeyDown, onFocus, setRef }: {
  node: FlowNode;
  selected: boolean;
  tabbable: boolean;
  onSelect(): void;
  onKeyDown(e: KeyboardEvent<HTMLButtonElement>): void;
  onFocus(): void;
  setRef(el: HTMLButtonElement | null): void;
}) {
  return (
    <button
      ref={setRef}
      type="button"
      className="fl-node"
      data-kind={node.kind}
      data-node={node.id}
      data-selected={selected || undefined}
      aria-pressed={selected}
      tabIndex={tabbable ? 0 : -1}
      style={{ left: node.x, top: node.y, width: node.width }}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      <span className="fl-kicker">{node.kicker}</span>
      <span className="fl-title">{node.title}</span>
      {node.detail ? <span className="fl-detail">{node.detail}</span> : null}
      <span className="fl-facts">
        {node.facts.map((f) => (
          <span key={f.label} className="fl-fact">
            <span className="fl-fact-label">{f.label}</span> <span className="fl-fact-value">{f.value}</span>
          </span>
        ))}
      </span>
      {node.markers.length ? (
        <span className="fl-markers">
          {node.markers.map((m) => (
            <Marker key={`${m.key}-${m.kind}`} m={m} />
          ))}
        </span>
      ) : null}
    </button>
  );
}

/**
 * Query Flow: a logical graph of the analysed join (Left and Right inputs → Join → Output), built
 * only from the report's validated, authoritative evidence (flowModel.ts). Not the DuckDB physical
 * plan. Nodes are focusable cards (roving tabindex, arrow keys in reading order, Enter/Space selects,
 * Escape clears); the canvas pans by dragging or with arrow keys when it has focus, and zooms with
 * the controls, +/- keys, or Ctrl/⌘ + wheel. The same flow is repeated as text in a disclosure.
 */
export function QueryFlow({ view, selected, onSelect, onAnalyze }: QueryFlowProps) {
  const flow = useMemo(() => buildFlow(view), [view]);
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const viewport = useRef<HTMLDivElement>(null);
  const nodeEls = useRef(new Map<string, HTMLButtonElement>());
  const [tf, setTf] = useState<Transform>(IDENTITY);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null);
  const [focusId, setFocusId] = useState<string>(selected ?? FLOW_ORDER[0]!);
  const hasGraph = flow.nodes.length > 0;

  // An outside selection moves the roving tab stop to it (state adjusted during render, not in an effect).
  const [prevSelected, setPrevSelected] = useState(selected);
  if (selected !== prevSelected) {
    setPrevSelected(selected);
    if (selected) setFocusId(selected);
  }

  const size = () => {
    const el = viewport.current;
    return el ? { w: el.clientWidth, h: el.clientHeight } : { w: flow.width, h: flow.height };
  };

  const fit = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!w || !h) return;
    const k = clampK(Math.min((w - PAD * 2) / flow.width, (h - PAD * 2) / flow.height, 1));
    setTf({ k, x: (w - flow.width * k) / 2, y: Math.max(PAD, (h - flow.height * k) / 2) });
  }, [flow.width, flow.height]);

  // First view: the graph's full width at a readable size, from the top (the height may need
  // panning in a short panel). Fit shows the whole graph.
  const initial = useCallback(() => {
    const el = viewport.current;
    if (!el || !el.clientWidth) return;
    const k = clampK(Math.min((el.clientWidth - PAD * 2) / flow.width, 1));
    setTf({ k, x: (el.clientWidth - flow.width * k) / 2, y: PAD });
  }, [flow.width]);

  useLayoutEffect(() => {
    if (hasGraph) initial();
  }, [hasGraph, initial]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    setTf((t) => {
      const el = viewport.current;
      const px = cx ?? (el ? el.clientWidth / 2 : 0);
      const py = cy ?? (el ? el.clientHeight / 2 : 0);
      const k = clampK(t.k * factor);
      const r = k / t.k;
      return { k, x: px - (px - t.x) * r, y: py - (py - t.y) * r };
    });
  }, []);
  const pan = useCallback((dx: number, dy: number) => setTf((t) => ({ ...t, x: t.x + dx, y: t.y + dy })), []);
  const reset = () => setTf(IDENTITY);

  // Wheel: Ctrl/⌘ (and trackpad pinch) zooms about the pointer; a plain wheel pans. Native,
  // non-passive listener so the page does not scroll or zoom underneath.
  useEffect(() => {
    const el = viewport.current;
    if (!el || !hasGraph) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
      } else {
        pan(-e.deltaX, -e.deltaY);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [hasGraph, zoomAt, pan]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('.fl-node, .fl-controls')) return;
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: tf.x, y: tf.y, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    if (!d.moved) setDragging(true);
    d.moved = true;
    setTf((t) => ({ ...t, x: d.x + dx, y: d.y + dy }));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    // A click on the empty canvas clears the selection.
    if (!d.moved && e.type === 'pointerup') onSelect(null);
  };

  /** Keyboard on the canvas itself: arrows pan, +/- zoom, 0 resets, F fits, Escape clears. */
  const onCanvasKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const map: Record<string, () => void> = {
      ArrowLeft: () => pan(PAN, 0),
      ArrowRight: () => pan(-PAN, 0),
      ArrowUp: () => pan(0, PAN),
      ArrowDown: () => pan(0, -PAN),
      '+': () => zoomAt(STEP),
      '=': () => zoomAt(STEP),
      '-': () => zoomAt(1 / STEP),
      '0': reset,
      f: fit,
      F: fit,
      Escape: () => onSelect(null),
    };
    const act = map[e.key];
    if (act && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      act();
    }
  };

  const focusNode = (id: string) => {
    setFocusId(id);
    nodeEls.current.get(id)?.focus();
  };

  /** Keep a focused node inside the viewport (pans only when it is outside). */
  const reveal = (node: FlowNode) => {
    const el = nodeEls.current.get(node.id);
    const { w, h } = size();
    const nh = (el?.offsetHeight ?? 160) * tf.k;
    const nw = node.width * tf.k;
    const sx = node.x * tf.k + tf.x;
    const sy = node.y * tf.k + tf.y;
    let dx = 0;
    let dy = 0;
    if (sx < PAD) dx = PAD - sx;
    else if (sx + nw > w - PAD) dx = Math.max(PAD - sx, w - PAD - (sx + nw));
    if (sy < PAD) dy = PAD - sy;
    else if (sy + nh > h - PAD) dy = Math.max(PAD - sy, h - PAD - (sy + nh));
    if (dx || dy) pan(dx, dy);
  };

  const onNodeKey = (index: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = flow.nodes.length - 1;
    if (e.shiftKey && e.key.startsWith('Arrow')) {
      e.preventDefault();
      e.stopPropagation();
      const d = { ArrowLeft: [PAN, 0], ArrowRight: [-PAN, 0], ArrowUp: [0, PAN], ArrowDown: [0, -PAN] }[e.key as 'ArrowLeft'] ?? [0, 0];
      pan(d[0]!, d[1]!);
      return;
    }
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(last, index + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      focusNode(flow.nodes[next]!.id);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onSelect(null);
    }
  };

  const label = (
    <p className="fl-label">
      Logical analysis graph · not the DuckDB physical plan
    </p>
  );

  if (!hasGraph) {
    return (
      <section className="fl" aria-labelledby={`${uid}-h`} data-state={flow.banner?.kind}>
        <h2 id={`${uid}-h`} className="visually-hidden">
          Query Flow
        </h2>
        {label}
        {flow.historical ? (
          <p className="fl-historical">
            <strong>{flow.historical}</strong>
          </p>
        ) : null}
        <div className="fl-empty">{flow.banner ? <Banner banner={flow.banner} {...(onAnalyze ? { onAnalyze } : {})} /> : null}</div>
      </section>
    );
  }

  const canvasStyle: CSSProperties = {
    backgroundSize: `${DOT * tf.k}px ${DOT * tf.k}px`,
    backgroundPosition: `${tf.x}px ${tf.y}px`,
  };
  const worldStyle: CSSProperties = {
    width: flow.width,
    height: flow.height,
    transform: `translate(${tf.x}px, ${tf.y}px) scale(${tf.k})`,
  };
  const tabbableId = flow.nodes.some((n) => n.id === focusId) ? focusId : flow.nodes[0]!.id;

  return (
    <section className="fl" aria-labelledby={`${uid}-h`} data-state={flow.historical ? 'historical' : 'current'}>
      <h2 id={`${uid}-h`} className="visually-hidden">
        Query Flow
      </h2>
      {flow.historical ? (
        <div className="fl-historical" role="note">
          <strong>{flow.historical}</strong>
          {flow.banner?.body.map((b) => (
            <span key={b}> {b}</span>
          ))}
          {onAnalyze ? (
            <Button variant="secondary" onClick={onAnalyze}>
              Analyze again
            </Button>
          ) : null}
        </div>
      ) : null}
      <div
        ref={viewport}
        className="fl-canvas"
        data-dragging={dragging || undefined}
        style={canvasStyle}
        tabIndex={0}
        role="group"
        aria-label="Query Flow canvas"
        aria-describedby={`${uid}-help`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onCanvasKey}
      >
        <p id={`${uid}-help`} className="visually-hidden">
          Drag or use the arrow keys to pan, plus and minus to zoom, 0 to reset, F to fit. On a node, arrow keys move between nodes, Enter or Space selects, Escape clears the selection, Shift and an arrow key pans.
        </p>
        <div className="fl-world" style={worldStyle}>
          <svg className="fl-edges" width={flow.width} height={flow.height} viewBox={`0 0 ${flow.width} ${flow.height}`} aria-hidden="true" focusable="false">
            <defs>
              {(['arrow', 'arrow-loss'] as const).map((m) => (
                <marker key={m} id={`${uid}-${m}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0 0 10 5 0 10Z" className="fl-arrowhead" data-loss={m === 'arrow-loss' || undefined} />
                </marker>
              ))}
            </defs>
            {flow.edges.map((e) => (
              <path key={e.id} d={e.path} className="fl-edge" data-loss={e.loss || undefined} markerEnd={`url(#${uid}-${e.loss ? 'arrow-loss' : 'arrow'})`} />
            ))}
          </svg>
          {flow.edges.map((e) => (
            <span key={e.id} className="fl-edge-label" data-loss={e.loss || undefined} style={{ left: e.labelX, top: e.labelY }} aria-hidden="true">
              {e.labels.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </span>
          ))}
          <div role="group" aria-label="Flow nodes, in reading order">
            {flow.nodes.map((n, i) => (
              <NodeCard
                key={n.id}
                node={n}
                selected={selected === n.id}
                tabbable={tabbableId === n.id}
                onSelect={() => onSelect(n.id)}
                onKeyDown={onNodeKey(i)}
                onFocus={() => {
                  setFocusId(n.id);
                  reveal(n);
                }}
                setRef={(el) => {
                  if (el) nodeEls.current.set(n.id, el);
                  else nodeEls.current.delete(n.id);
                }}
              />
            ))}
          </div>
        </div>
        {label}
        <div className="fl-controls" role="toolbar" aria-label="Zoom">
          <button type="button" className="fl-ctl" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt(1 / STEP)} disabled={tf.k <= MIN_K}>
            <span aria-hidden="true">−</span>
          </button>
          <span className="fl-zoom" aria-hidden="true">
            {Math.round(tf.k * 100)}%
          </span>
          <button type="button" className="fl-ctl" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAt(STEP)} disabled={tf.k >= MAX_K}>
            <span aria-hidden="true">+</span>
          </button>
          <button type="button" className="fl-ctl fl-ctl-text" aria-label="Fit to view" title="Fit to view" onClick={fit}>
            Fit
          </button>
          <button type="button" className="fl-ctl fl-ctl-text" aria-label="Reset zoom" title="Reset zoom to 100%" onClick={reset}>
            Reset
          </button>
        </div>
      </div>
      <details className="fl-summary">
        <summary>Flow as text</summary>
        <ol>
          {flow.summary.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </details>
    </section>
  );
}
