import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/engines/presets';
import { runPoint } from '../src/core/analysis';
import { cloneConfig } from '../src/core/config';
import { assess, candidates, hasProblems, Points, repair, replay } from '../src/core/repair';
import type { CycleResult } from '../src/core/simulator';

describe('repair assistant', () => {
  it('offers smaller valves for valves that do not fit, and they fit after', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.intakeValve.diameter = 0.05;
    const a = assess(e, []);
    expect(a.geometry.map((d) => d.id)).toContain('valvesDontFit');
    const c = candidates(e, a).find((x) => x.remedy === 'smallerValves');
    expect(c).toBeDefined();
    expect(assess(c!.config, []).geometry.map((d) => d.id)).not.toContain('valvesDontFit');
  });

  it('replays remedies as rules on another copy of the engine', () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    const out = replay(e, ['lessBoost', 'lowerCompression']);
    expect(out.turbo!.boost).toBeCloseTo(e.turbo!.boost * 0.85);
    expect(out.ecu!.boost!.z[0]).toBeCloseTo(e.ecu!.boost!.z[0] * 0.85);
    expect(out.cylinders.compressionRatio).toBe(e.cylinders.compressionRatio - 1);
    // The original is untouched.
    expect(e.cylinders.compressionRatio).toBe(PRESETS.vw_14tsi.cylinders.compressionRatio);
  });

  it('a stock engine has no geometry problem to fix', () => {
    expect(hasProblems(assess(PRESETS.mazda_skyactiv_20, []))).toBe(false);
  });

  it('prefers on a diesel a change that settles at every speed to one that seems to give more', async () => {
    // Too much peak pressure: the first change cures it and does not settle, the second costs 1 % of power.
    const choice = async (id: string, rpm: number, throttle: number) => {
      const e = cloneConfig(PRESETS[id]);
      e.operating = { rpm, throttle };
      const { result } = runPoint(e, { trace: false });
      const point = (change: Partial<CycleResult>): Points => [{ rpm, result: { ...result, settling: undefined, ...change } }];
      const start = point({ pMax: 300e5 });
      const tried = candidates(e, assess(e, start)).map((c) => c.remedy);
      expect(tried.length).toBeGreaterThan(1);
      const changed = (i: number) => point(i === 0 ? { converged: false } : i === 1 ? { power: 0.99 * result.power } : { pMax: 300e5 });
      const { steps } = await repair(e, async (configs) => configs.map((_, i) => changed(i)), () => {}, 1, start);
      return tried.indexOf(steps[0].remedy);
    };
    expect(await choice('psa_dw10cted4', 2000, 0.5)).toBe(1);
    // Petrol points can settle slowly for harmless reasons: only what they give counts.
    expect(await choice('yamaha_sr500', 4000, 0.35)).toBe(0);
  }, 60000);
});
