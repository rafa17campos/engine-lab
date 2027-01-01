import { describe, expect, it } from 'vitest';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { diagnoseGeometry } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { assess, candidates } from '../src/core/repair';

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
      { id: 'lean', severity: 'warning', values: { lambda: 1.3 } },
      { id: 'catalystLean', severity: 'warning', values: { lambda: 1.3 } },
    ]);
  });

  it('the remedy changes those maps, and the notes go', () => {
    for (const v of [0.7, 0.93, 1.3, 1.5]) {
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
});
