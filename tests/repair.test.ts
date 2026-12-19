import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { assess, candidates, hasProblems, replay } from '../src/core/repair';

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
});
