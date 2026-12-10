// A connection between two steps: the curve, its labels, and a dot that runs along it twice when
// it first appears, showing which way the rows go (P-143). The dot is decoration: it stops by
// itself, and is not drawn under reduced motion or with Animations off.
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react';

export type TravelEdgeType = Edge<{ readonly labels?: readonly string[]; readonly loss?: boolean }, 'travel'>;

export function TravelEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<TravelEdgeType>) {
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const loss = data?.loss || undefined;
  return (
    <>
      <BaseEdge id={id} path={path} {...(markerEnd ? { markerEnd } : {})} className="fl-edge" data-loss={loss} />
      <circle className="qv-dot" r="3.5" style={{ offsetPath: `path('${path}')` }} />
      {data?.labels?.length ? (
        <EdgeLabelRenderer>
          <span className="fl-edge-label" data-loss={loss} style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }} aria-hidden="true">
            {data.labels.map((l) => (
              <span key={l}>{l}</span>
            ))}
          </span>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

export const EDGE_TYPES = { travel: TravelEdge };
