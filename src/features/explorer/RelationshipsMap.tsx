// A map of the likely relationships (P-143): a card per table with the columns that look linked,
// and a connection per pair labelled with its measured cardinality. It repeats the list below it,
// which is the text version. Loaded on demand.
import { Handle, Position, ReactFlowProvider, useReactFlow, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import { useMemo, useRef } from 'react';
import type { Relationship } from '../../core/insight/relationships';
import { Canvas, MIN_ZOOM, ZoomControls } from '../../ui/graph/Canvas';
import { EDGE_TYPES, type TravelEdgeType } from '../../ui/graph/TravelEdge';
import { mapOf, type TableCard } from './relationshipsMapModel';

const WIDTH = 190;

type TableNode = Node<{ readonly table: TableCard }, 'table'>;

function Table({ data: { table } }: NodeProps<TableNode>) {
  return (
    <div className="rel-table">
      <p className="rel-table-name">{table.name}</p>
      <ul>
        {table.columns.map((c) => (
          <li key={c.name}>
            <Handle type="target" position={Position.Left} id={c.name} />
            <span className="mono">{c.name}</span>
            {c.unique ? <span className="rel-unique">unique</span> : null}
            <Handle type="source" position={Position.Right} id={c.name} />
          </li>
        ))}
      </ul>
    </div>
  );
}

const NODE_TYPES = { table: Table };

function TableMap({ relationships }: { relationships: readonly Relationship[] }) {
  const rf = useReactFlow<TableNode, TravelEdgeType>();
  const viewport = useRef<HTMLDivElement>(null);
  const map = useMemo(() => mapOf(relationships, WIDTH), [relationships]);
  const nodes: TableNode[] = map.tables.map((t) => ({ id: t.name, type: 'table', position: { x: t.x, y: t.y }, data: { table: t }, style: { width: WIDTH }, ariaRole: 'presentation' }));
  const edges: TravelEdgeType[] = map.links.map((l) => ({
    id: l.id,
    type: 'travel',
    source: l.source,
    sourceHandle: l.sourceColumn,
    target: l.target,
    targetHandle: l.targetColumn,
    data: { labels: [l.label], loss: l.multiplies },
    domAttributes: { 'aria-hidden': true },
  }));
  const initial = (instance: ReactFlowInstance<TableNode, TravelEdgeType>) => {
    void instance.fitView({ padding: 0.08, minZoom: MIN_ZOOM, maxZoom: 1 });
  };
  return (
    <div ref={viewport} className="rel-map" role="group" aria-label="Table map; the same relationships are listed below" style={{ height: Math.min(360, Math.max(190, map.height + 60)) }} onScroll={(e) => e.currentTarget.scrollTo(0, 0)}>
      <Canvas<TableNode, TravelEdgeType> defaultNodes={nodes} defaultEdges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} onInit={initial} preventScrolling={false} zoomOnScroll={false}>
        <ZoomControls onFit={() => void rf.fitView({ padding: 0.08, minZoom: MIN_ZOOM, maxZoom: 1 })} />
      </Canvas>
    </div>
  );
}

export default function RelationshipsMap(props: { relationships: readonly Relationship[] }) {
  return (
    <ReactFlowProvider>
      <TableMap {...props} />
    </ReactFlowProvider>
  );
}
