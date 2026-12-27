import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { ecuCommand } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { mapKey } from '../src/core/engineMap';
import { PARAMS, SelectDef, SliderDef, UiState } from '../src/ui/params';
import { openSaved } from '../src/ui/savedEngine';

const fuel = PARAMS.find((p) => p.key === 'fuelType') as SelectDef;
const octane = PARAMS.find((p) => p.key === 'octane') as SliderDef;
const state = (id: string): UiState => ({ presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } });
const other = (id: string) => (PRESETS[id].fuel.id === 'diesel' ? 'gasoline' : 'diesel');
const json = (x: unknown) => JSON.stringify(x);
/** Saved and opened again, as the app does it. */
const reload = (s: UiState): UiState => openSaved(JSON.parse(json(s)))!;

describe('switching the fuel', () => {
  it('there and back leaves every preset as it was, to the letter: its maps and calibrations are found by it', () => {
    for (const id of Object.keys(PRESETS)) {
      const s = state(id);
      fuel.set(s, other(id));
      const there = json(s.config);
      expect(there).not.toBe(json(PRESETS[id]));
      fuel.set(s, PRESETS[id].fuel.id);
      expect(json(s.config)).toBe(json(PRESETS[id]));
      expect(mapKey(s.config)).toBe(mapKey(PRESETS[id]));
      fuel.set(s, other(id));
      expect(json(s.config)).toBe(there);
    }
  });

  it('so it does with the page loaded again in between', () => {
    for (const id of Object.keys(PRESETS)) {
      const s = state(id);
      fuel.set(s, other(id));
      const loaded = reload(s);
      expect(json(loaded.config)).toBe(json(s.config));
      fuel.set(loaded, PRESETS[id].fuel.id);
      expect(json(reload(loaded).config)).toBe(json(PRESETS[id]));
    }
  });

  it('the diesel on petrol: an ordinary octane, and a spark map for the knock control to work on', () => {
    const s = state('psa_dw10cted4');
    fuel.set(s, 'gasoline');
    expect(octane.get(s)).toBe(95);
    expect(octane.get(s)).toBeGreaterThanOrEqual(octane.min);
    // The way back to the original's value is not to the diesel's 25.
    expect(octane.get(state('psa_dw10cted4'))).toBe(95);
    const { ecu } = s.config;
    expect(ecu).toMatchObject({ enabled: true, knockControl: true, revLimit: 4800, boost: PRESETS.psa_dw10cted4.ecu!.boost });
    expect([!!ecu!.spark, !!ecu!.lambda, !!ecu!.injection, !!ecu!.smoke]).toEqual([true, true, false, false]);
    expect(ecu!.spark!.x.at(-1)).toBe(4800);
    const cmd = ecuCommand(s.config, ecu!, 2000, 1, 1.5, 6);
    expect(cmd.knockRetard).toBe(6);
    expect(cmd.spark).toBe(cmd.sparkMap! - 6);
  });

  it('a petrol engine on diesel: injection and smoke maps, and none for a spark', () => {
    for (const id of ['vw_15etsi', 'yamaha_sr500']) {
      const s = state(id);
      fuel.set(s, 'diesel');
      const { ecu, diesel } = s.config;
      expect(diesel).toBeDefined();
      expect([!!ecu!.spark, !!ecu!.lambda, !!ecu!.enrich, !!ecu!.injection, !!ecu!.smoke]).toEqual([false, false, false, true, true]);
      expect(ecuCommand(s.config, ecu!, 2000, 1, 1, 0).injectionStart).toBeDefined();
    }
  });

  it('what is not the fuel\'s stays as it was left: hardware, rev limit, boost, ECU off', () => {
    const s = state('psa_dw10cted4');
    fuel.set(s, 'gasoline');
    s.config.cylinders.bore = 0.08;
    s.config.ecu!.revLimit = 6000;
    s.config.ecu!.enabled = false;
    s.config.ecu!.boost!.z = s.config.ecu!.boost!.z.map(() => 0.5e5);
    octane.set(s, 98);
    fuel.set(s, 'diesel');
    expect(s.config.cylinders.bore).toBe(0.08);
    expect(s.config.ecu).toMatchObject({ enabled: false, revLimit: 6000, injection: PRESETS.psa_dw10cted4.ecu!.injection });
    expect(new Set(s.config.ecu!.boost!.z)).toEqual(new Set([0.5e5]));
    // And the petrol's own come back with it.
    fuel.set(s, 'gasoline');
    expect(octane.get(s)).toBe(98);
  });

  it('an engine switched before the ECU got its maps gets them on switching again', () => {
    const s = state('psa_dw10cted4');
    s.config.fuel = { ...s.config.fuel, id: 'gasoline', injection: 'port', equivalenceRatio: 1 };
    fuel.set(s, 'diesel');
    expect(json(s.config.ecu)).toBe(json(PRESETS.psa_dw10cted4.ecu));
    fuel.set(s, 'gasoline');
    expect(s.config.ecu!.spark).toBeDefined();
  });

  it('a file or a saved state with a damaged other fuel opens without it, and switches', () => {
    const good = state('psa_dw10cted4');
    fuel.set(good, 'gasoline');
    expect(json(reload(good).otherFuel)).toBe(json(good.otherFuel));
    const { fuel: f, diesel, ecu } = good.otherFuel!;
    const damaged: unknown[] = [
      'diesel', 7, null, [], {}, { fuel: null }, { fuel: { id: 'diesel' } }, { fuel: { ...f, id: 'constructor' }, diesel, ecu }, { fuel: { ...f, octane: '25' }, diesel, ecu },
      { fuel: f, diesel: null, ecu }, { fuel: f, diesel: {}, ecu }, { fuel: f, diesel, ecu: null }, { fuel: f, diesel, ecu: { ...ecu, revLimit: null } },
      { fuel: f, diesel, ecu: { ...ecu, injection: 'none' } }, { fuel: f, diesel, ecu: { ...ecu, injection: { ...ecu!.injection, z: [[1]] } } }, { fuel: f, diesel, ecu: { ...ecu, smoke: { x: [1000], z: [] } } },
    ];
    for (const otherFuel of damaged) {
      const s = openSaved({ ...JSON.parse(json(good)), otherFuel } as UiState)!;
      expect(s.otherFuel).toBeUndefined();
      expect(json(s.config)).toBe(json(good.config));
      expect(() => fuel.set(s, 'diesel')).not.toThrow();
      expect(s.config.ecu!.injection).toBeDefined();
    }
    expect(openSaved({ presetId: 'none', config: good.config })).toBeUndefined();
  });
});
