import { describe, expect, it } from 'vitest';
import { runPoint } from '../src/core/analysis';
import { withQuick } from '../src/core/backend';
import { POINT_MAX_CYCLES } from '../src/core/settling';
import { originalEngine } from '../src/ui/originalEngine';
import { effectiveConfig } from '../src/ui/params';
import { SettledStates } from '../src/ui/settledStates';
import { controlRange, SIMPLE_ENGINES } from '../src/ui/simple/engines';
import { explain, HARDLY_FIRES } from '../src/ui/simple/explain';
import { contradictions } from './simpleAgrees';

/** Pedals tried, besides the least the control goes down to. */
const PEDALS = [0.2, 0.5, 1];

// The engines of the cards run well everywhere their two controls reach, and what is said of them has
// to say so: over a coarse grid, each point from where the last one settled, as someone moving the
// controls gets them.
describe('what the simple mode says of the engines on its cards', () => {
  for (const { id } of SIMPLE_ENGINES) {
    it(id, () => {
      const { rpm, pedal } = controlRange(originalEngine(id));
      const speeds = [0, 0.5, 1].map((x) => Math.round((rpm[0] + x * (rpm[1] - rpm[0])) / 100) * 100);
      const pedals = [pedal[0], ...PEDALS.filter((p) => p > pedal[0])];
      const settled = new SettledStates<'point'>();
      // To and fro, so that each point is next to the last one.
      const points = speeds.flatMap((v, i) => (i % 2 ? [...pedals].reverse() : pedals).map((throttle) => ({ rpm: v, throttle })));
      for (const { rpm: v, throttle } of points) {
        const s = originalEngine(id);
        s.config.operating = { rpm: v, throttle };
        const e = effectiveConfig(s), what = `${v} rpm, pedal ${throttle}`;
        const { result: r, state } = withQuick(true, () => runPoint(e, { trace: false, maxCycles: POINT_MAX_CYCLES, warmStart: settled.from(e, 'point', true) }));
        settled.keep(e, 'point', true, r.converged ? state : undefined);
        const said = explain(e, r).map((x) => x.id);
        for (const x of ['broken', 'knock', 'unsettled', 'dieselSmoke', 'holdingBack'] as const) expect.soft(said, what).not.toContain(x);
        // Only a pedal nearly released may leave it braking or running by jerks.
        if (throttle >= 0.5) for (const x of ['braking', 'brakingDiesel', 'rough', 'diluted'] as const) expect.soft(said, what).not.toContain(x);
        expect.soft(contradictions(e, r), what).toEqual([]);
        // Far from the share of fuel burned that would mean it hardly fires.
        expect.soft(r.burnedAtExhaustOpen, what).toBeGreaterThan(3 * HARDLY_FIRES);
      }
    });
  }
});
