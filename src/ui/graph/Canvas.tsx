// The shared React Flow canvas (P-143). Diagrams show measured facts, so nothing can be connected,
// deleted or edited: nodes may only be moved to read them, and the view panned and zoomed. Content
// is drawn by each diagram's own nodes (buttons and text with the app's keyboard behaviour), so
// React Flow's keyboard handling and node focus stay off.
import '@xyflow/react/dist/base.css';
import '../../styles/graph.css';
import { Background, BackgroundVariant, Panel, ReactFlow, useReactFlow, useViewport, type Edge, type Node, type ReactFlowProps } from '@xyflow/react';

export const MIN_ZOOM = 0.4;
export const MAX_ZOOM = 2;
const STEP = 1.2;

export function Canvas<N extends Node, E extends Edge>({ children, ...props }: ReactFlowProps<N, E>) {
  return (
    <ReactFlow<N, E>
      minZoom={MIN_ZOOM}
      maxZoom={MAX_ZOOM}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      edgesReconnectable={false}
      elementsSelectable={false}
      disableKeyboardA11y
      deleteKeyCode={null}
      selectionKeyCode={null}
      multiSelectionKeyCode={null}
      zoomOnDoubleClick={false}
      {...props}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
      {children}
    </ReactFlow>
  );
}

/** Zoom out, the zoom now, zoom in, fit, and optionally reset. */
export function ZoomControls({ onFit, onReset }: { onFit(): void; onReset?(): void }) {
  const { zoomTo } = useReactFlow();
  const { zoom } = useViewport();
  const by = (factor: number) => void zoomTo(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor)));
  return (
    <Panel position="bottom-right">
      <div className="fl-controls" role="toolbar" aria-label="Zoom">
        <button type="button" className="fl-ctl" aria-label="Zoom out" title="Zoom out" onClick={() => by(1 / STEP)} disabled={zoom <= MIN_ZOOM}>
          <span aria-hidden="true">−</span>
        </button>
        <span className="fl-zoom" aria-hidden="true">{Math.round(zoom * 100)}%</span>
        <button type="button" className="fl-ctl" aria-label="Zoom in" title="Zoom in" onClick={() => by(STEP)} disabled={zoom >= MAX_ZOOM}>
          <span aria-hidden="true">+</span>
        </button>
        <button type="button" className="fl-ctl fl-ctl-text" aria-label="Fit to view" title="Fit to view" onClick={onFit}>Fit</button>
        {onReset ? <button type="button" className="fl-ctl fl-ctl-text" aria-label="Reset zoom" title="Reset zoom to 100%" onClick={onReset}>Reset</button> : null}
      </div>
    </Panel>
  );
}
