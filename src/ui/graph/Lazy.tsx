// Diagrams load when first shown (P-143), so React Flow is not part of the page's first download.
import { Component, Suspense, type ReactNode } from 'react';

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    // The same facts are always available as text beside the diagram.
    return this.state.failed ? <p className="muted">The diagram could not be drawn. Reload the page to try again.</p> : this.props.children;
  }
}

export function LazyDiagram({ children }: { readonly children: ReactNode }) {
  return (
    <Boundary>
      <Suspense fallback={<p className="muted" aria-busy="true">Drawing the diagram…</p>}>{children}</Suspense>
    </Boundary>
  );
}
