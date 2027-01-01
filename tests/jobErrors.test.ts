import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import '../src/ui/i18n';
import type { CycleResult } from '../src/core/simulator';
import { DynoTab, SparkTab, TurboTab } from '../src/ui/tabs';

const nothing = () => {};
const point = (advance: number, knocks: boolean) => ({
  advance,
  result: { torque: 100 + advance, imep: 1e6, bsfc: 250, maxPressure: 6e6, exhaustTemperature: 1000, knock: { occurs: knocks, intensity: knocks ? 1 : 0, integral: knocks ? 1.1 : 0.5 } } as unknown as CycleResult,
});

/** A run that fails is not taken for one that was never started, nor for one that ended. */
describe('a run that stops with an error says why', () => {
  const failure = 'RuntimeError: unreachable';

  it('dyno', () => {
    const html = renderToStaticMarkup(createElement(DynoTab, {
      sweep: null, baseline: null, progress: null, error: failure, stale: false, rpm: 3000, maxRpm: 6000, pulling: false, pullAt: null,
      setMaxRpm: nothing, onRun: nothing, onRunFull: nothing, onCancel: nothing, onPin: nothing, onClearPin: nothing, onPull: nothing,
    }));
    expect(html).toContain(failure);
  });

  it('spark, and its points so far do not pass for the whole sweep', () => {
    const tab = (error: string | null, mbt?: number) => renderToStaticMarkup(createElement(SparkTab, {
      data: { key: '', points: [point(0, false), point(10, true)], mbt }, stale: false, current: 5, progress: null, error, onRun: nothing, onCancel: nothing, onApply: nothing,
    }));
    const noSafe = 'class="warn-text">⚠ ';
    expect(tab(null, 10)).toContain(noSafe);
    expect(tab(failure)).toContain(failure);
    expect(tab(failure)).not.toContain(noSafe);
  });

  it('turbo response, with no verdict on the boost', () => {
    const points = [{ time: 0, boost: 1e5, target: 1.8e5 }, { time: 0.2, boost: 1.1e5, target: 1.8e5 }] as never[];
    const tab = (error?: string) => renderToStaticMarkup(createElement(TurboTab, {
      data: { points, key: '', error }, busy: false, stale: false, rpm: 2000, fromPedal: 0.2, seconds: 3, startedAt: 0, onRun: nothing, onCancel: nothing,
    }));
    expect(tab()).toContain('lag-summary');
    expect(tab(failure)).toContain(failure);
    expect(tab(failure)).not.toContain('lag-summary');
  });
});
