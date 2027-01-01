import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { ecuCommand } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { mapKey } from '../src/core/engineMap';
import { runTool } from '../src/ui/chat/tools';
import { effectiveConfig, originalEcu, PARAMS, SelectDef, SliderDef, UiState } from '../src/ui/params';
import { openSaved } from '../src/ui/savedEngine';

const fuel = PARAMS.find((p) => p.key === 'fuelType') as SelectDef;
const octane = PARAMS.find((p) => p.key === 'octane') as SliderDef;
const state = (id: string): UiState => ({ presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } });
const other = (id: string) => (PRESETS[id].fuel.id === 'diesel' ? 'gasoline' : 'diesel');
const json = (x: unknown) => JSON.stringify(x);
/** Saved and opened again, as the app does it. */
const reload = (s: UiState): UiState => openSaved(JSON.parse(json(s)))!;
/** An engine switched by the versions before `otherFuel`: the ECU stayed as it was, with the maps of the fuel left. */
function switchedBefore(id: string): UiState {
  const s = state(id), f = s.config.fuel;
  f.id = other(id);
  if (f.id === 'diesel') {
    Object.assign(f, { injection: 'direct', equivalenceRatio: 1 / 1.3, cetane: f.cetane ?? 52 });
    s.config.diesel ??= { injectionStart: 6, railPressure: 1.4e8 };
  } else Object.assign(f, { injection: 'port', equivalenceRatio: 1 });
  return s;
}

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

  it('an engine switched by an earlier version goes back to its preset to the letter, and then has the maps of each fuel', () => {
    for (const id of Object.keys(PRESETS)) {
      const s = reload(switchedBefore(id));
      fuel.set(s, PRESETS[id].fuel.id);
      expect(json(s.config)).toBe(json(PRESETS[id]));
      fuel.set(s, other(id));
      expect([!!s.config.ecu!.spark, !!s.config.ecu!.injection]).toEqual(other(id) === 'diesel' ? [false, true] : [true, false]);
      if (other(id) === 'gasoline') expect(octane.get(s)).toBe(95);
    }
  });

  it('and with the maps and the octane it had been given, not the preset\'s or the default ones', () => {
    const s = switchedBefore('psa_dw10cted4'), map = s.config.ecu!.injection!;
    map.z = map.z.map((row) => row.map((v) => v + 1.5));
    const edited = json(map);
    fuel.set(s, 'diesel');
    expect(json(s.config.ecu!.injection)).toBe(edited);
    const p = switchedBefore('mazda_skyactiv_20');
    p.config.fuel.octane = 98;
    fuel.set(p, 'gasoline');
    expect(octane.get(p)).toBe(98);
    expect(json(p.config.ecu!.enrich)).toBe(json(PRESETS.mazda_skyactiv_20.ecu!.enrich));
  });

  it('at altitude the maps of the switch are still the original ones to reset to', () => {
    for (const id of ['psa_dw10cted4', 'vw_15etsi']) {
      const s = state(id);
      s.extras.altitude = 1500;
      expect(json(originalEcu(s))).toBe(json(PRESETS[id].ecu));
      expect(originalEcu(s)).not.toBe(PRESETS[id].ecu);
      fuel.set(s, other(id));
      expect(json(originalEcu(s))).toBe(json(s.config.ecu));
    }
    // Worked out from the engine with the altitude in it, a petrol's are others.
    const s = state('psa_dw10cted4');
    s.extras.altitude = 1500;
    fuel.set(s, 'gasoline');
    expect(json(originalEcu({ ...s, config: effectiveConfig(s) }))).not.toBe(json(s.config.ecu));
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
      // The preset's own maps then, not the default ones.
      expect(json(s.config.ecu)).toBe(json(PRESETS.psa_dw10cted4.ecu));
    }
    expect(openSaved({ presetId: 'none', config: good.config })).toBeUndefined();
  });

  it('a design loaded by the chat brings nothing of the engine it replaces', async () => {
    let s = state('psa_dw10cted4');
    fuel.set(s, 'gasoline');
    s.extras = { frictionScale: 1.5, altitude: 2000 };
    const config = cloneConfig(PRESETS.vw_15etsi);
    const ctx = { ui: () => s, designs: new Map([['design-1', { config, template: 'vw_15etsi' }]]), setUi: (f: (s: UiState) => UiState) => { s = f(s); }, place: (x: UiState) => { s = x; } } as unknown as Parameters<typeof runTool>[2];
    await runTool('use_design', { design_id: 'design-1' }, ctx);
    expect(s).toEqual({ presetId: 'vw_15etsi', config, extras: { frictionScale: 1, altitude: 0 } });
    fuel.set(s, 'diesel');
    expect(json(s.config.ecu!.injection)).not.toBe(json(PRESETS.psa_dw10cted4.ecu!.injection));
  });
});
