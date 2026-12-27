import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { diagnoseRange } from '../src/core/diagnostics';
import { assess, candidates, hasProblems } from '../src/core/repair';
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

  describe('knock with and without knock control', () => {
    const knocks = { occurs: true, integral: 1, onsetAngle: 24 };
    const ids = (engine: typeof e, patch: Record<string, unknown>) => diagnoseRange(engine, [point(2000, { knock: knocks, ...patch })]).map((f) => `${f.id} ${f.severity}`);
    const off = cloneConfig(e);
    off.ecu!.knockControl = false;

    it('settled under the limit of the retard: the spark is at the edge, a note with the retard', () => {
      expect(diagnoseRange(e, [point(2000, { knock: knocks, ecu: { knockRetard: 5 } })])).toMatchObject([{ id: 'knockEdge', severity: 'info', values: { deg: 5 }, rpms: [2000] }]);
      // Held far behind the map as well: both are said.
      expect(ids(e, { ecu: { knockRetard: 15 } }).sort()).toEqual(['knockEdge info', 'knockRetard info']);
    });

    it('without knock control, or not settled, it is an engine that knocks', () => {
      expect(ids(off, {})).toEqual(['knock damage']);
      expect(ids(off, { ecu: undefined })).toEqual(['knock damage']);
      expect(ids(e, { ecu: { knockRetard: 5 }, converged: false })).toContain('knock damage');
    });

    it('with no retard left the ECU cannot stop it', () => {
      expect(ids(e, { ecu: { knockRetard: 30 } })).toEqual(['knockLimit damage']);
    });

    it('a hot exhaust does not follow from the edge, only from a heavy retard', () => {
      const hot = { knock: knocks, meanExhaustTemperature: 273.15 + 1080 };
      const exhaust = (deg: number) => diagnoseRange(e, [point(2000, { ...hot, ecu: { knockRetard: deg } })]).find((f) => f.id === 'exhaustHot')!;
      expect(exhaust(5).causedBy).toBeUndefined();
      expect(exhaust(15).causedBy).toBe('knockRetard');
    });

    it('is nothing for the repair assistant to cure', () => {
      const a = assess(e, [point(2000, { knock: knocks, ecu: { knockRetard: 5 } })]);
      expect(a.score).toBe(0);
      expect(hasProblems(a)).toBe(false);
      expect(candidates(e, a)).toEqual([]);
    });
  });
});
