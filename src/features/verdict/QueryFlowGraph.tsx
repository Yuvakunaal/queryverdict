// The Query Flow canvas (P-143): the four cards of flowModel.ts on React Flow. Cards are focusable
// buttons (roving tabindex, arrow keys in reading order, Enter/Space selects, Escape clears); the
// canvas pans by dragging or with arrow keys when it has focus, and zooms with the controls, +/-
// keys, or Ctrl/⌘ + wheel. Loaded on demand by QueryFlow.tsx.
import { Handle, MarkerType, Panel, Position, ReactFlowProvider, useNodesState, useReactFlow, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import { createContext, useContext, useRef, useState, type KeyboardEvent } from 'react';
import { Canvas, MAX_ZOOM, MIN_ZOOM, ZoomControls } from '../../ui/graph/Canvas';
import { EDGE_TYPES, type TravelEdgeType } from '../../ui/graph/TravelEdge';
import { FLOW_ORDER, type Flow, type FlowMarker, type FlowNode, type MarkerKind } from './flowModel';

const PAD = 24;
/** Room fit leaves for the caption above and the controls below. */
const FIT = { padding: { top: '48px', right: '16px', bottom: '60px', left: '16px' }, minZoom: MIN_ZOOM, maxZoom: 1 } as const;
const PAN = 48;
const STEP = 1.2;
/** Where connections meet a card, from its top; the join's two inputs sit either side of it. */
const ANCHOR = 44;

type CardNode = Node<{ readonly node: FlowNode }, 'card'>;

interface Cards {
  readonly selected: string | null;
  readonly tabbable: string;
  onSelect(id: string): void;
  onKey(id: string, e: KeyboardEvent<HTMLButtonElement>): void;
  onFocus(id: string): void;
  setRef(id: string, el: HTMLButtonElement | null): void;
}
const CardsContext = createContext<Cards | null>(null);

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

function Card({ data: { node } }: NodeProps<CardNode>) {
  const cards = useContext(CardsContext)!;
  const selected = cards.selected === node.id;
  return (
    <>
      {node.kind === 'join' ? (
        <>
          <Handle type="target" position={Position.Left} id="left" style={{ top: ANCHOR - 12 }} />
          <Handle type="target" position={Position.Left} id="right" style={{ top: ANCHOR + 12 }} />
        </>
      ) : node.kind === 'output' ? (
        <Handle type="target" position={Position.Left} style={{ top: ANCHOR }} />
      ) : null}
      <button
        ref={(el) => cards.setRef(node.id, el)}
        type="button"
        className="fl-node"
        data-kind={node.kind}
        data-node={node.id}
        data-selected={selected || undefined}
        aria-pressed={selected}
        tabIndex={cards.tabbable === node.id ? 0 : -1}
        style={{ width: node.width }}
        onClick={() => cards.onSelect(node.id)}
        onKeyDown={(e) => cards.onKey(node.id, e)}
        onFocus={() => cards.onFocus(node.id)}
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
      {node.kind !== 'output' ? <Handle type="source" position={Position.Right} style={{ top: ANCHOR }} /> : null}
    </>
  );
}

const NODE_TYPES = { card: Card };

const nodesOf = (flow: Flow): CardNode[] => flow.nodes.map((n) => ({ id: n.id, type: 'card', position: { x: n.x, y: n.y }, data: { node: n }, ariaRole: 'presentation' }));

const edgesOf = (flow: Flow): TravelEdgeType[] => flow.edges.map((e) => ({
  id: e.id,
  type: 'travel',
  source: e.from,
  target: e.to,
  ...(e.to === 'join' ? { targetHandle: e.from } : {}),
  data: { labels: e.labels, loss: e.loss },
  markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--control-border)', width: 16, height: 16 },
  domAttributes: { 'aria-hidden': true },
}));

interface GraphProps {
  readonly flow: Flow;
  readonly selected: string | null;
  onSelect(id: string | null): void;
  readonly labelledBy: string;
}

function Graph({ flow, selected, onSelect, labelledBy }: GraphProps) {
  const rf = useReactFlow<CardNode, TravelEdgeType>();
  const viewport = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [nodes, setNodes, onNodesChange] = useNodesState<CardNode>(nodesOf(flow));
  const [focusId, setFocusId] = useState<string>(selected ?? FLOW_ORDER[0]!);

  // A new report redraws the cards; an outside selection moves the roving tab stop to it. Both are
  // state adjusted during render, not in an effect.
  const [shown, setShown] = useState(flow);
  if (flow !== shown) {
    setShown(flow);
    setNodes(nodesOf(flow));
  }
  const [prevSelected, setPrevSelected] = useState(selected);
  if (selected !== prevSelected) {
    setPrevSelected(selected);
    if (selected) setFocusId(selected);
  }

  const pan = (dx: number, dy: number) => {
    const v = rf.getViewport();
    void rf.setViewport({ x: v.x + dx, y: v.y + dy, zoom: v.zoom });
  };
  const zoom = (factor: number) => void rf.zoomTo(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rf.getZoom() * factor)));
  const fit = () => void rf.fitView(FIT);
  const reset = () => {
    setNodes(nodesOf(flow));
    void rf.setViewport({ x: 0, y: 0, zoom: 1 });
  };
  // First view: the graph's full width at a readable size, from the top (the height may need
  // panning in a short panel). Fit shows the whole graph.
  const initial = (instance: ReactFlowInstance<CardNode, TravelEdgeType>) => {
    const width = viewport.current?.clientWidth;
    if (!width) return;
    const k = Math.min(1, Math.max(MIN_ZOOM, (width - PAD * 2) / flow.width));
    void instance.setViewport({ x: (width - flow.width * k) / 2, y: PAD * 2, zoom: k });
  };

  /** Keep a focused card inside the viewport (pans only when it is outside). */
  const reveal = (id: string) => {
    const el = viewport.current;
    const card = buttons.current.get(id);
    if (!el || !card) return;
    const box = el.getBoundingClientRect();
    const r = card.getBoundingClientRect();
    const dx = r.left < box.left + PAD ? box.left + PAD - r.left : r.right > box.right - PAD ? Math.max(box.left + PAD - r.left, box.right - PAD - r.right) : 0;
    const dy = r.top < box.top + PAD ? box.top + PAD - r.top : r.bottom > box.bottom - PAD ? Math.max(box.top + PAD - r.top, box.bottom - PAD - r.bottom) : 0;
    if (dx || dy) pan(dx, dy);
  };

  const onCardKey = (id: string, e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.shiftKey && e.key.startsWith('Arrow')) {
      e.preventDefault();
      e.stopPropagation();
      const d = { ArrowLeft: [PAN, 0], ArrowRight: [-PAN, 0], ArrowUp: [0, PAN], ArrowDown: [0, -PAN] }[e.key as 'ArrowLeft'] ?? [0, 0];
      pan(d[0]!, d[1]!);
      return;
    }
    const index = flow.nodes.findIndex((n) => n.id === id);
    const last = flow.nodes.length - 1;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(last, index + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      const to = flow.nodes[next]!.id;
      setFocusId(to);
      buttons.current.get(to)?.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onSelect(null);
    }
  };

  /** Keyboard on the canvas itself: arrows pan, +/- zoom, 0 resets, F fits, Escape clears. */
  const onCanvasKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const map: Record<string, () => void> = {
      ArrowLeft: () => pan(PAN, 0),
      ArrowRight: () => pan(-PAN, 0),
      ArrowUp: () => pan(0, PAN),
      ArrowDown: () => pan(0, -PAN),
      '+': () => zoom(STEP),
      '=': () => zoom(STEP),
      '-': () => zoom(1 / STEP),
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

  const cards: Cards = {
    selected,
    tabbable: flow.nodes.some((n) => n.id === focusId) ? focusId : flow.nodes[0]!.id,
    onSelect,
    onKey: onCardKey,
    onFocus: (id) => {
      setFocusId(id);
      reveal(id);
    },
    setRef: (id, el) => {
      if (el) buttons.current.set(id, el);
      else buttons.current.delete(id);
    },
  };

  return (
    <div ref={viewport} className="fl-canvas" tabIndex={0} role="group" aria-label="Query Flow canvas" aria-describedby={`${labelledBy}-help`} onKeyDown={onCanvasKey} onScroll={(e) => e.currentTarget.scrollTo(0, 0)}>
      <p id={`${labelledBy}-help`} className="visually-hidden">
        Drag or use the arrow keys to pan, plus and minus to zoom, 0 to reset, F to fit. On a node, arrow keys move between nodes, Enter or Space selects, Escape clears the selection, Shift and an arrow key pans.
      </p>
      <CardsContext.Provider value={cards}>
        <Canvas<CardNode, TravelEdgeType>
          nodes={nodes}
          edges={edgesOf(flow)}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onInit={initial}
          onPaneClick={() => onSelect(null)}
          panOnScroll
          zoomOnScroll={false}
        >
          <Panel position="top-left">
            <p className="fl-label">Logical analysis graph · not the DuckDB physical plan</p>
          </Panel>
          <ZoomControls onFit={fit} onReset={reset} />
        </Canvas>
      </CardsContext.Provider>
    </div>
  );
}

export default function QueryFlowGraph(props: GraphProps) {
  return (
    <ReactFlowProvider>
      <Graph {...props} />
    </ReactFlowProvider>
  );
}
