import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { diagnoseRange } from '../src/core/diagnostics';
import { CycleResult } from '../src/core/simulator';

/** A healthy full-load point, with the fields the checks read; `patch` makes it sick. */
function point(rpm: number, patch: Record<string, unknown> = {}): { rpm: number; result: CycleResult } {
  const base = {
    torque: 200, imepNet: 12e5, pMax: 70e5, volumetricEfficiency: 0.9, meanExhaustTemperature: 1100,
    burnedAtExhaustOpen: 0.99, knock: { occurs: false, integral: 0 }, ecu: { knockRetard: 0 },
    meanPistonSpeed: 12, bmep: 12e5, residualFraction: 0.06, emissions: { lambda: 1 }, converged: true,
  };
  return { rpm, result: { ...base, ...patch } as unknown as CycleResult };
}

describe('diagnosis across the range', () => {
  const e = cloneConfig(PRESETS.mazda_skyactiv_20);

  it('a healthy engine has nothing to report', () => {
    expect(diagnoseRange(e, [point(2000), point(4000), point(6000)])).toEqual([]);
  });

  it('one finding per problem, at its worst, with the speeds where it shows; the hot exhaust follows from the knock', () => {
    const knocking = { knock: { occurs: true, integral: 2 }, ecu: { knockRetard: 30 } };
    const f = diagnoseRange(e, [
      point(2000, { ecu: { knockRetard: 15 } }),
      point(3000, { ...knocking, meanExhaustTemperature: 273.15 + 1000 }),
      point(4000, { ...knocking, meanExhaustTemperature: 273.15 + 1080, bmep: 31e5 }),
    ]);
    const knock = f.find((x) => x.id === 'knockLimit')!;
    expect(knock.severity).toBe('damage');
    expect(knock.rpms).toEqual([2000, 3000, 4000]);
    expect(f.some((x) => x.id === 'knockRetard')).toBe(false);
    // Note and damage of the same quantity are one finding, under its worst form.
    const exhaust = f.filter((x) => x.id === 'exhaustHot' || x.id === 'exhaustWarm');
    expect(exhaust).toHaveLength(1);
    expect(exhaust[0].id).toBe('exhaustHot');
    expect(exhaust[0].worstRpm).toBe(4000);
    expect(exhaust[0].causedBy).toBe('knockRetard');
    expect(f.find((x) => x.id === 'bmepExtreme')!.rpms).toEqual([4000]);
    // Damage first.
    const order = f.map((x) => x.severity);
    expect(order.indexOf('warning') === -1 || order.lastIndexOf('damage') < order.indexOf('warning')).toBe(true);
  });
});
