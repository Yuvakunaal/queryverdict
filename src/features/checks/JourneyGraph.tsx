// The row journey's canvas. Each step is a button (Tab visits them in the order they were
// measured; choosing one opens it in the row flow) whose hidden text also says which steps it
// reads, so the connections are not only visual. The page keeps its scroll: drag to pan, use the
// buttons or Ctrl/⌘ + wheel to zoom.
import { Handle, MarkerType, Position, ReactFlowProvider, useReactFlow, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import { createContext, useContext, useMemo, useRef } from 'react';
import type { FlowStep } from '../../core/insight/types';
import { Canvas, MIN_ZOOM, ZoomControls } from '../../ui/graph/Canvas';
import { layered } from '../../ui/graph/layout';
import { EDGE_TYPES, type TravelEdgeType } from '../../ui/graph/TravelEdge';
import { changeOf, group, journeyLabel } from './model';

const WIDTH = 136;
const HEIGHT = 76;
const PAD = 12;
/** Below this the figures are hard to read; a longer journey is panned instead of shrunk. */
const READABLE = 0.7;

type StepNode = Node<{ readonly step: FlowStep; readonly reads: string; readonly flag: boolean }, 'step'>;

interface Steps {
  onStep(id: string): void;
  reveal(button: HTMLElement): void;
}
const StepsContext = createContext<Steps | null>(null);

function Step({ data: { step, reads, flag } }: NodeProps<StepNode>) {
  const steps = useContext(StepsContext)!;
  const change = changeOf(step);
  return (
    <>
      <Handle type="target" position={Position.Left} />
      <button type="button" className="ck-node" data-flag={flag || undefined} style={{ width: WIDTH, height: HEIGHT }} onClick={() => steps.onStep(step.id)} onFocus={(e) => steps.reveal(e.currentTarget)} title={`${step.label} · ${step.scope}`}>
        <span className="ck-node-label">{journeyLabel(step)}</span>{' '}
        <span className="ck-node-rows">{group(step.rowsOut)}</span>{' '}
        <span className="ck-node-change" data-tone={change?.tone}>{change ? change.text : 'rows'}</span>
        <span className="visually-hidden">{`${flag ? ', has a suspicious pattern' : ''}${reads ? `, reads ${reads}` : ''}, show in row flow`}</span>
      </button>
      <Handle type="source" position={Position.Right} />
    </>
  );
}

const NODE_TYPES = { step: Step };

function Graph({ steps, flagged, onStep }: { steps: readonly FlowStep[]; flagged: ReadonlySet<string>; onStep(id: string): void }) {
  const rf = useReactFlow<StepNode, TravelEdgeType>();
  const viewport = useRef<HTMLDivElement>(null);
  const { nodes, edges, width, height } = useMemo(() => {
    const layout = layered(steps.map((s) => ({ id: s.id, inputs: s.inputs ?? [], height: HEIGHT })), { width: WIDTH, columnGap: 28, rowGap: 14 });
    const named = new Map(steps.map((s) => [s.id, journeyLabel(s)] as const));
    return {
      nodes: steps.map((s): StepNode => ({
        id: s.id,
        type: 'step',
        position: layout.positions.get(s.id)!,
        data: { step: s, flag: flagged.has(s.id), reads: (s.inputs ?? []).map((i) => named.get(i)).filter(Boolean).join(' and ') },
        ariaRole: 'presentation',
      })),
      edges: steps.flatMap((s) => (s.inputs ?? []).map((from): TravelEdgeType => ({
        id: `${from}-${s.id}`,
        type: 'travel',
        source: from,
        target: s.id,
        markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--control-border)', width: 16, height: 16 },
        domAttributes: { 'aria-hidden': true },
      }))),
      width: layout.width,
      height: layout.height,
    };
  }, [steps, flagged]);

  const initial = (instance: ReactFlowInstance<StepNode, TravelEdgeType>) => {
    const el = viewport.current;
    if (!el?.clientWidth) return;
    const k = Math.min(1, Math.max(READABLE, Math.min((el.clientWidth - PAD * 2) / width, (el.clientHeight - PAD * 2) / height)));
    // Centred when it fits; a larger journey starts at its beginning.
    void instance.setViewport({ x: Math.max(PAD, (el.clientWidth - width * k) / 2), y: Math.max(PAD, (el.clientHeight - height * k) / 2), zoom: k });
  };

  const api: Steps = {
    onStep,
    reveal(button) {
      const box = viewport.current?.getBoundingClientRect();
      if (!box) return;
      const r = button.getBoundingClientRect();
      const dx = r.left < box.left ? box.left + PAD - r.left : r.right > box.right ? box.right - PAD - r.right : 0;
      const dy = r.top < box.top ? box.top + PAD - r.top : r.bottom > box.bottom ? box.bottom - PAD - r.bottom : 0;
      if (!dx && !dy) return;
      const v = rf.getViewport();
      void rf.setViewport({ x: v.x + dx, y: v.y + dy, zoom: v.zoom });
    },
  };

  return (
    // Room for the graph and the controls below it, within limits.
    <div ref={viewport} className="ck-graph" style={{ height: Math.min(380, Math.max(170, height + 80)) }} onScroll={(e) => e.currentTarget.scrollTo(0, 0)}>
      <StepsContext.Provider value={api}>
        {/* Keyed by the report's steps: a new analysis starts a fresh view. */}
        <Canvas<StepNode, TravelEdgeType>
          key={steps.map((s) => `${s.id}:${s.rowsOut}`).join('|')}
          defaultNodes={nodes}
          defaultEdges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onInit={initial}
          preventScrolling={false}
          zoomOnScroll={false}
        >
          <ZoomControls onFit={() => void rf.fitView({ padding: 0.05, minZoom: MIN_ZOOM, maxZoom: 1 })} />
        </Canvas>
      </StepsContext.Provider>
    </div>
  );
}

export default function JourneyGraph(props: { steps: readonly FlowStep[]; flagged: ReadonlySet<string>; onStep(id: string): void }) {
  return (
    <ReactFlowProvider>
      <Graph {...props} />
    </ReactFlowProvider>
  );
}
