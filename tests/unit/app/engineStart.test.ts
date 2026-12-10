// The engine is not downloaded for the landing or documentation pages (P-141).
import { describe, expect, it, vi } from 'vitest';
import { startEngineWhenNeeded } from '../../../src/app/engineStart';
import { createStore } from '../../../src/stores/createStore';
import type { View } from '../../../src/stores/navigation';

describe('startEngineWhenNeeded', () => {
  it.each<View>(['workspace', 'case'])('starts at once on the %s view', (view) => {
    const runtime = { start: vi.fn() };
    startEngineWhenNeeded(createStore<View>(view), runtime);
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  it('waits on the landing and documentation pages, then starts once', () => {
    const view = createStore<View>('landing');
    const runtime = { start: vi.fn() };
    startEngineWhenNeeded(view, runtime);
    view.set('docs');
    expect(runtime.start).not.toHaveBeenCalled();
    view.set('workspace');
    expect(runtime.start).toHaveBeenCalledTimes(1);
    // Leaving and coming back does not start (or retry) it again.
    view.set('landing');
    view.set('workspace');
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });
});
