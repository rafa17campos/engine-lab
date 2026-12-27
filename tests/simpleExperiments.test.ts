import { describe, expect, it } from 'vitest';
import { runPoint } from '../src/core/analysis';
import { withQuick } from '../src/core/backend';
import { POINT_MAX_CYCLES } from '../src/core/settling';
import type { CycleResult } from '../src/core/simulator';
import { effectiveConfig, type UiState } from '../src/ui/params';
import { experimentAfter, experimentBefore, EXPERIMENTS } from '../src/ui/simple/experiments';
import { explain } from '../src/ui/simple/explain';
import { figures } from '../src/ui/simple/figures';
import { contradictions } from './simpleAgrees';

/** As the simple mode computes them, and settled: figures on the way there would prove nothing. */
const run = (s: UiState): CycleResult => {
  const r = withQuick(true, () => runPoint(effectiveConfig(s), { trace: false, maxCycles: POINT_MAX_CYCLES })).result;
  const what = `${s.presetId} ${JSON.stringify(s.config.operating)}`;
  expect.soft(r.converged, what).toBe(true);
  // What the screen says of it, beside the experiment's own text.
  const e = effectiveConfig(s), said = explain(e, r).map((x) => x.id);
  for (const id of ['broken', 'knock', 'rough', 'diluted', 'braking', 'brakingDiesel', 'holdingBack', 'dieselSmoke'] as const) expect.soft(said, what).not.toContain(id);
  expect.soft(contradictions(e, r), what).toEqual([]);
  return r;
};

const force = (b: CycleResult, a: CycleResult) => a.torque / b.torque;
const power = (b: CycleResult, a: CycleResult) => a.power / b.power;
const fuel = (b: CycleResult, a: CycleResult) => a.brakeEfficiency / b.brakeEfficiency;
const burned = (b: CycleResult, a: CycleResult) => a.fuelPerCycle / b.fuelPerCycle;
const held = (r: CycleResult) => r.ecu?.knockRetard ?? 0;

/** What each text says happens, by text. Between a floor and a ceiling where it gives an idea of how much. */
const CLAIMS: Record<string, (b: CycleResult, a: CycleResult) => void> = {
  barely: (b, a) => { expect.soft(burned(b, a)).toBeLessThan(0.8); expect.soft(fuel(b, a)).toBeLessThan(0.9); },
  compression: (b, a) => { expect.soft(burned(b, a)).toBeCloseTo(1, 1); expect.soft(force(b, a)).toBeGreaterThan(1.03); expect.soft(fuel(b, a)).toBeGreaterThan(1.03); expect.soft(held(a)).toBeGreaterThanOrEqual(2); },
  lowCompression: (b, a) => { expect.soft(burned(b, a)).toBeCloseTo(1, 1); expect.soft(force(b, a)).toBeLessThan(0.97); expect.soft(fuel(b, a)).toBeLessThan(0.97); },
  tooMuchCompression: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.95); expect.soft(held(a)).toBeGreaterThan(held(b) + 3); },
  premium: (b, a) => { expect.soft(figures(a)).toEqual(figures(b)); expect.soft(held(b)).toBeLessThan(0.5); },
  pumpFuel: (b, a) => { expect.soft(figures(a)).toEqual(figures(b)); expect.soft(held(b)).toBeLessThan(0.5); },
  // "About a third" is what the eTSI's text says of these.
  altitude: (b, a) => { expect.soft(force(b, a)).toBeGreaterThan(0.6); expect.soft(force(b, a)).toBeLessThan(0.71); expect.soft(burned(b, a)).toBeLessThan(0.8); },
  altitudeTurbo: (b, a) => { expect.soft(force(b, a)).toBeGreaterThan(0.78); expect.soft(force(b, a)).toBeLessThan(0.95); },
  mexico: (b, a) => { expect.soft(power(b, a)).toBeLessThan(0.85); expect.soft(burned(b, a)).toBeLessThan(0.9); },
  rev: (b, a) => { expect.soft(Math.abs(force(b, a) - 1)).toBeLessThan(0.15); expect.soft(power(b, a)).toBeGreaterThan(2); expect.soft(fuel(b, a)).toBeLessThan(0.98); },
  revSingle: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.85); expect.soft(power(b, a)).toBeGreaterThan(1); expect.soft(power(b, a)).toBeLessThan(1.1); expect.soft(a.volumetricEfficiency).toBeLessThan(0.95 * b.volumetricEfficiency); },
  revDiesel: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.9); expect.soft(power(b, a)).toBeGreaterThan(1.2); expect.soft(fuel(b, a)).toBeLessThan(0.97); },
  raceCams: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.85); },
  roadCams: (b, a) => { expect.soft(power(b, a)).toBeLessThan(0.85); },
  noTurbo: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.65); expect.soft(burned(b, a)).toBeGreaterThan(0.4); expect.soft(burned(b, a)).toBeLessThan(0.62); },
  noTurboDiesel: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.55); expect.soft(burned(b, a)).toBeGreaterThan(0.42); expect.soft(burned(b, a)).toBeLessThan(0.58); },
  moreBoost: (b, a) => { expect.soft(force(b, a)).toBeGreaterThan(1.05); expect.soft(force(b, a)).toBeLessThan(1.25); expect.soft(held(a)).toBeGreaterThan(held(b) + 3); expect.soft(fuel(b, a)).toBeLessThan(0.98); expect.soft(a.turbo!.boost / b.turbo!.boost).toBeCloseTo(1.5, 1); },
  moreBoostDiesel: (b, a) => { expect.soft(force(b, a)).toBeGreaterThan(1.08); expect.soft(burned(b, a)).toBeGreaterThan(1.08); expect.soft(a.pMax).toBeGreaterThan(1.08 * b.pMax); },
  noIntercooler: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.93); expect.soft(burned(b, a)).toBeLessThan(0.97); expect.soft(held(a)).toBeGreaterThan(held(b)); },
  noIntercoolerDiesel: (b, a) => { expect.soft(force(b, a)).toBeLessThan(0.93); expect.soft(burned(b, a)).toBeLessThan(0.95); },
  oldInjection: (b, a) => { expect.soft(fuel(b, a)).toBeLessThan(0.93); },
  slow: (b, a) => { expect.soft(power(b, a)).toBeLessThan(0.4); expect.soft(force(b, a)).toBeGreaterThan(0.7); expect.soft(a.power / 735.5).toBeGreaterThan(90); expect.soft(a.power / 735.5).toBeLessThan(200); },
};

/** What a text invites to look at next, at another speed: before and after, there. */
const NEXT: Record<string, (b: CycleResult, a: CycleResult) => void> = {
  raceCams: (b, a) => expect.soft(force(b, a)).toBeGreaterThan(0.98),
  roadCams: (b, a) => expect.soft(force(b, a)).toBeGreaterThan(2),
};

describe('the simple mode\'s experiments do what their texts say', () => {
  for (const [id, list] of Object.entries(EXPERIMENTS)) {
    it(id, () => {
      for (const x of list) {
        const text = x.text ?? x.id;
        const b = run(experimentBefore(id, x)), a = run(experimentAfter(id, x));
        CLAIMS[text](b, a);
        if (!x.next) continue;
        const there = { rpm: x.next, throttle: 1 }, after = experimentAfter(id, x);
        after.config.operating = there;
        const b2 = run(experimentBefore(id, x, there)), a2 = run(after);
        NEXT[text](b2, a2);
      }
    });
  }
});
