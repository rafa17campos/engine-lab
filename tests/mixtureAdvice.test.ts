import { describe, expect, it } from 'vitest';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { diagnose, diagnoseGeometry } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { assess, candidates, problemsLeft, replay } from '../src/core/repair';
import type { CycleResult } from '../src/core/simulator';
import { explain } from '../src/ui/simple/explain';

// Only what the settings say: it runs no engine.
const MIXTURE = ['veryRich', 'veryLean', 'lean', 'catalystRich', 'catalystLean'];
const engine = (change: (e: EngineConfig) => void) => { const e = cloneConfig(PRESETS.mazda_skyactiv_20); change(e); return e; };
const notes = (e: EngineConfig) => diagnoseGeometry(e).filter((d) => MIXTURE.includes(d.id));
const ids = (e: EngineConfig) => notes(e).map((d) => d.id);
const remedy = (e: EngineConfig) => candidates(e, assess(e, [])).find((c) => c.remedy === 'stoichiometric');
const part = (v: number) => (e: EngineConfig) => { const m = e.ecu!.lambda!; m.z = m.z.map((row, j) => (m.y[j] < 0.8 ? row.map(() => v) : row)); };

describe('advice on the mixture', () => {
  it('with the ECU on it is about its maps, which command the mixture, not the setting they replace', () => {
    const e = engine((x) => { x.fuel.equivalenceRatio = 1 / 0.7; });
    expect(ids(e)).toEqual([]);
    expect(remedy(e)).toBeUndefined();
    const lean = engine(part(1.3));
    expect(notes(lean)).toEqual([
      { id: 'lean', severity: 'warning', values: { lambda: 1.3 }, inMap: true },
      { id: 'catalystLean', severity: 'warning', values: { lambda: 1.3 }, inMap: true },
    ]);
  });

  it('the remedy changes those maps, and the notes go', () => {
    for (const v of [0.7, 1.1, 1.3, 1.5]) {
      const e = engine(part(v)), c = remedy(e)!;
      expect(c.values).toEqual({ from: v, to: 1 });
      expect(ids(c.config)).toEqual([]);
      // Full load stays as it was, and the setting under the maps too.
      const row = e.ecu!.lambda!.y.findIndex((y) => y >= 0.8);
      expect(c.config.ecu!.lambda!.z.slice(row)).toEqual(e.ecu!.lambda!.z.slice(row));
      expect(c.config.fuel).toEqual(e.fuel);
      expect(remedy(c.config)).toBeUndefined();
    }
  });

  it('a full-pedal mixture too rich to burn comes back to one that gives power, not to 1', () => {
    const e = engine((x) => { x.ecu!.enrich = { x: [1000, 6000], z: [0.9, 0.7] }; });
    expect(ids(e)).toEqual(['veryRich']);
    const c = remedy(e)!;
    expect(c.values).toEqual({ from: 0.7, to: 0.85 });
    expect(c.config.ecu!.enrich!.z).toEqual([0.9, 0.85]);
  });

  it('only the cells with a note on them change, at both ends', () => {
    const e = engine((x) => {
      const m = x.ecu!.lambda!;
      m.z = m.z.map((row, j) => row.map((_, i) => (m.y[j] < 0.8 ? [0.77, 0.82, 1, 1.01, 1.3][i % 5] : [0.77, 0.79, 0.82, 1.19, 1.3][i % 5])));
      x.ecu!.enrich = { x: [1000, 2000, 3000, 4000, 5000], z: [0.77, 0.79, 0.82, 1.19, 1.3] };
    });
    const m = e.ecu!.lambda!, c = remedy(e)!.config.ecu!;
    m.y.forEach((y, j) => expect(c.lambda!.z[j].slice(0, 5)).toEqual(y < 0.8 ? [1, 0.82, 1, 1.01, 1] : [0.85, 0.79, 0.82, 1.19, 1]));
    expect(c.enrich!.z).toEqual([0.85, 0.79, 0.82, 1.19, 1]);
  });

  it('a map rich for power is not something to undo, as in the calibrations of the app', () => {
    const e = engine((x) => { part(0.95)(x); x.ecu!.enrich = { x: [1000, 6000], z: [0.95, 0.82] }; });
    expect(notes(e)).toEqual([{ id: 'catalystRich', severity: 'info', values: { lambda: 0.95 }, inMap: true }]);
    expect(remedy(e)).toBeUndefined();
    expect(problemsLeft(assess(e, []))).toEqual([]);
    // Nor on the way to fix something else.
    part(0.95)(e);
    e.ecu!.lambda!.z[0][0] = 1.3;
    const c = remedy(e)!.config.ecu!;
    expect([c.lambda!.z[0][0], c.lambda!.z[0][1], c.enrich!.z]).toEqual([1, 0.95, [0.95, 0.82]]);
  });

  it('with a map for full pedal only, part load goes by the setting', () => {
    const e = engine((x) => { delete x.ecu!.lambda; x.ecu!.enrich = { x: [1000, 6000], z: [0.9, 0.85] }; x.fuel.equivalenceRatio = 1.25; });
    expect(notes(e)).toEqual([{ id: 'catalystRich', severity: 'warning', values: { lambda: 0.8 } }]);
    const c = remedy(e)!;
    expect(c.values.from).toBe(0.8);
    expect(c.config.fuel.equivalenceRatio).toBe(1);
    expect(c.config.ecu!.enrich).toEqual(e.ecu!.enrich);
    expect(ids(c.config)).toEqual([]);
  });

  it('with the ECU off, or on without a mixture map, it is the setting', () => {
    for (const f of [(x: EngineConfig) => { x.ecu!.enabled = false; }, (x: EngineConfig) => { delete x.ecu!.lambda; delete x.ecu!.enrich; }]) {
      const e = engine((x) => { f(x); x.fuel.equivalenceRatio = 1 / 0.8; });
      expect(ids(e)).toEqual(['catalystRich']);
      const c = remedy(e)!;
      expect(c.config.fuel.equivalenceRatio).toBe(1);
      expect(c.config.ecu).toEqual(e.ecu);
      expect(ids(c.config)).toEqual([]);
    }
  });

  // What an engine that runs well gives at a point, made up, with the mixture its ECU asks for there.
  const point = (lambda: number, more: Partial<CycleResult> = {}) => ({
    torque: 100, imepNet: 9e5, bmep: 8e5, pMax: 50e5, volumetricEfficiency: 0.9, meanExhaustTemperature: 900, burnedAtExhaustOpen: 1, meanPistonSpeed: 10,
    residualFraction: 0.05, knock: { occurs: false }, emissions: { lambda }, ecu: { knockRetard: 0, phi: 1 / lambda, charge: 0.5 }, converged: true, egrRate: 0, power: 2e4,
    rpm: 2000, throttle: 1, meanIntakePressure: 1e5, brakeEfficiency: 0.3, energy: { friction: 1, pumping: 0, fuel: 20 }, ...more,
  } as unknown as CycleResult);
  const serious = (e: EngineConfig, r: CycleResult) => diagnose(e, r).filter((d) => d.severity !== 'warning' && d.severity !== 'info').map((d) => d.id);

  describe('a cell too lean to light', () => {
    const one = engine((x) => { x.ecu!.lambda!.z[0][0] = 1.5; });
    it('is a note where the engine does not use it', () => {
      expect(serious(one, point(1))).toEqual([]);
      expect(diagnose(one, point(1))).toContainEqual({ id: 'veryLean', severity: 'warning', values: { lambda: 1.5 }, inMap: true });
      expect(explain(one, point(1)).map((x) => x.id)).not.toContain('broken');
    });

    it('stops it where it does', () => {
      expect(diagnose(one, point(1.5)).filter((d) => d.id === 'veryLean')).toEqual([{ id: 'veryLean', severity: 'stall', values: { lambda: 1.5 } }]);
      expect(explain(one, point(1.5))).toEqual([{ id: 'broken' }]);
      const a = assess(one, [{ rpm: 2000, result: point(1) }, { rpm: 3000, result: point(1.5) }]);
      expect(problemsLeft(a).filter((d) => d.id === 'veryLean')).toMatchObject([{ severity: 'stall', rpms: [3000] }]);
      expect(a.score).toBe(300 + 10);
    });

    it('from the setting, which is everywhere, always does', () => {
      const e = engine((x) => { x.ecu!.enabled = false; x.fuel.equivalenceRatio = 1 / 1.5; });
      const r = point(1.5, { ecu: undefined });
      expect(serious(e, r)).toEqual(['veryLean']);
      expect(explain(e, r)).toEqual([{ id: 'broken' }]);
    });
  });

  it('weighs once, not at every speed of the search', () => {
    const points = [1000, 2000, 3000, 4000].map((rpm) => ({ rpm, result: point(1) }));
    // No catalyst, to have one note.
    const score = (f: (e: EngineConfig) => void) => assess(engine((x) => { x.aftertreatment = undefined; f(x); }), points).score;
    expect(score(part(1))).toBe(0);
    expect(score(part(1.3))).toBe(10);
    expect(score((x) => { x.ecu!.enabled = false; x.fuel.equivalenceRatio = 1 / 1.3; })).toBe(40);
  });

  it('the same remedy again on the engine being edited changes the same', () => {
    const e = engine(part(1.3));
    expect(replay(e, ['stoichiometric'])).toEqual(remedy(e)!.config);
  });
});
