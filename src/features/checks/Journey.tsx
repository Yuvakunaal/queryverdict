// The row journey (P-140, drawn as a graph since P-143): every measured step with the rows it
// produced, connected as the analysis read them, so CTEs, joins and set operations show as the
// branches they are. A step with a suspicious pattern is marked. The graph loads on demand.
import { lazy } from 'react';
import type { CheckFinding, FlowStep } from '../../core/insight/types';
import { LazyDiagram } from '../../ui/graph/Lazy';

const JourneyGraph = lazy(() => import('./JourneyGraph'));

export function Journey({ steps, findings, onStep }: { steps: readonly FlowStep[]; findings: readonly CheckFinding[]; onStep(id: string): void }) {
  if (steps.length < 2) return null;
  const flagged = new Set(findings.filter((f) => f.category === 'suspicious' && f.step).map((f) => f.step as string));
  return (
    <section className="ck-journey" aria-label="Row journey">
      <h3 className="ck-section">Row journey</h3>
      <LazyDiagram>
        <JourneyGraph steps={steps} flagged={flagged} onStep={onStep} />
      </LazyDiagram>
    </section>
  );
}
