import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { EcuConfig, Map2D } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { changed } from '../src/ui/edits';
import { originalEngine } from '../src/ui/originalEngine';
import { PARAMS, SelectDef, UiState } from '../src/ui/params';
import { openSaved, toSave } from '../src/ui/savedEngine';
import { EMPTY, parseSimple, written } from '../src/ui/simple/simpleState';

const fuel = PARAMS.find((p) => p.key === 'fuelType') as SelectDef;
const hdi = PRESETS.psa_dw10cted4;
const axis = hdi.ecu!.egr!.x;
/** A diesel's default EGR map as it was: the same at every speed. */
const old = (x: number[]): Map2D => ({ x: [...x], y: [0, 0.1, 0.5, 0.8, 1], z: [0, 0.35, 0.2, 0.05, 0].map((v) => x.map(() => v)) });
/** Saved before the version was kept with it, and opened. */
const reload = (s: UiState): UiState => openSaved(JSON.parse(JSON.stringify(s)))!;
/** The DW10 with this EGR map, saved and opened again. */
const open = (egr: Map2D, change: (s: UiState) => void = () => {}): UiState => {
  const s: UiState = { presetId: 'psa_dw10cted4', config: cloneConfig(hdi), extras: { frictionScale: 1, altitude: 0 } };
  s.config.ecu!.egr = egr;
  change(s);
  return reload(s);
};

describe('a saved diesel with the EGR map that used to be the default', () => {
  it('opens with the one of now, on its own speeds', () => {
    // To the letter: the stock engine's map and calibrations are found by it.
    expect(JSON.stringify(open(old(axis)).config)).toBe(JSON.stringify(hdi));
    // 1, 0.75 and 0.22 of the rate at low speed, in whole points.
    expect(open(old([900, 2000, 3000])).config.ecu!.egr).toEqual({ x: [900, 2000, 3000], y: [0, 0.1, 0.5, 0.8, 1], z: [[0, 0, 0], [0.35, 0.26, 0.08], [0.2, 0.15, 0.04], [0.05, 0.04, 0.01], [0, 0, 0]] });
  });

  it('keeps any other map', () => {
    const value = old(axis), pedal = old(axis);
    value.z[1][3] = 0.34;
    pedal.y[2] = 0.45;
    for (const egr of [value, pedal, hdi.ecu!.egr!]) expect(open(egr).config.ecu!.egr).toEqual(egr);
  });

  it('is told by its fuel: on petrol the map stays, and the one kept for the diesel changes', () => {
    const s = open(old(axis), (x) => { fuel.set(x, 'gasoline'); x.config.ecu!.egr = old(axis); });
    expect(s.config.ecu!.egr).toEqual(old(axis));
    expect((s.otherFuel!.ecu as EcuConfig).egr).toEqual(hdi.ecu!.egr);
    fuel.set(s, 'diesel');
    expect(JSON.stringify(reload(s).config)).toBe(JSON.stringify(hdi));
  });

  it('keeps it if it was saved with a version that no longer had it as the default: someone typed it', () => {
    const s: UiState = { presetId: 'psa_dw10cted4', config: cloneConfig(hdi), extras: { frictionScale: 1, altitude: 0 } };
    s.config.ecu!.egr = old(axis);
    const petrol: UiState = JSON.parse(JSON.stringify(s));
    fuel.set(petrol, 'gasoline');
    const text = (x: UiState, physics?: number) => JSON.stringify({ ...toSave(x), ...(physics ? { physics } : {}) });
    // As it opens, it carries no version: each save puts its own.
    // The default changed with version 22, whatever today's is.
    for (const x of [s, petrol]) for (const physics of [undefined, 22]) expect(openSaved(JSON.parse(text(x, physics)))).toEqual(x);
    expect(openSaved(JSON.parse(text(s, 21)))!.config.ecu!.egr).toEqual(hdi.ecu!.egr);
    expect((openSaved(JSON.parse(text(petrol, 21)))!.otherFuel!.ecu as EcuConfig).egr).toEqual(hdi.ecu!.egr);
    // The simple mode's list of the visitor's own engines, too.
    const entry = { id: 1, rev: 1, engine: s, stock: false, old: false }, notes = written({ ...EMPTY, own: [entry] });
    expect(parseSimple(notes).own).toEqual([entry]);
    expect(parseSimple(JSON.stringify({ own: [entry] })).own[0].engine.config.ecu!.egr).toEqual(hdi.ecu!.egr);
  });
});

describe('a saved diesel with the start of injection that used to be the default', () => {
  /** A diesel's default injection map as it was, from this start at 2000 rpm and full pedal: hardly later with little pedal. */
  const oldInjection = (x: number[], start: number): Map2D => {
    const y = [0, 0.25, 0.5, 0.75, 1];
    return { x: [...x], y, z: y.map((p) => x.map((r) => Math.round((start + 3 * ((r - 2000) / 1000) - 2 * (1 - p)) * 2) / 2)) };
  };
  const rpms = hdi.ecu!.injection!.x, stock = hdi.diesel!.injectionStart;
  const saved = (injection: Map2D, change: (s: UiState) => void = () => {}): UiState => {
    const s: UiState = { presetId: 'psa_dw10cted4', config: cloneConfig(hdi), extras: { frictionScale: 1, altitude: 0 } };
    s.config.ecu!.injection = injection;
    change(s);
    return s;
  };
  const text = (s: UiState, physics: number) => JSON.stringify({ ...toSave(s), physics });

  it('opens with the one of now, on its own speeds and from its own start', () => {
    expect(oldInjection([2000], 6).z).toEqual([[4], [4.5], [5], [5.5], [6]]);
    for (const old of [reload(saved(oldInjection(rpms, stock))), openSaved(JSON.parse(text(saved(oldInjection(rpms, stock)), 22)))!]) expect(JSON.stringify(old.config)).toBe(JSON.stringify(hdi));
    const other = reload(saved(oldInjection([1000, 2000], 8), (s) => { s.config.diesel!.injectionStart = 8; }));
    expect(other.config.ecu!.injection).toEqual({ x: [1000, 2000], y: [0, 0.25, 0.5, 0.75, 1], z: [[3, 6], [-0.5, 2.5], [0, 3], [2.5, 5.5], [5, 8]] });
    // With the ECU off the start can be moved without the map: it is still the preset's old one.
    const moved = reload(saved(oldInjection(rpms, stock), (s) => { s.config.diesel!.injectionStart = 9; }));
    expect(moved.config.ecu!.injection).toEqual(hdi.ecu!.injection);
  });

  it('changes with the old EGR map, and in the engine kept for the other fuel', () => {
    expect(JSON.stringify(reload(saved(oldInjection(rpms, stock), (s) => { s.config.ecu!.egr = old(axis); })).config)).toBe(JSON.stringify(hdi));
    const petrol = reload(saved(oldInjection(rpms, stock), (s) => fuel.set(s, 'gasoline')));
    expect((petrol.otherFuel!.ecu as EcuConfig).injection).toEqual(hdi.ecu!.injection);
  });

  it('keeps any other map: a cell changed, all of it moved a degree, or typed since', () => {
    const cell = oldInjection(rpms, stock), all = oldInjection(rpms, stock + 1);
    cell.z[2][1] += 0.5;
    for (const m of [cell, all]) expect(reload(saved(m)).config.ecu!.injection).toEqual(m);
    const typed = oldInjection(rpms, stock);
    expect(openSaved(JSON.parse(text(saved(typed), 23)))!.config.ecu!.injection).toEqual(typed);
  });
});

describe('what a saved engine does not have', () => {
  const v12 = Object.keys(PRESETS).find((id) => PRESETS[id].cylinders.layout?.kind === 'v' && PRESETS[id].cylinders.count === 12)!;
  const change = (key: string, value: string): UiState => {
    const s: UiState = { presetId: v12, config: cloneConfig(PRESETS[v12]), extras: { frictionScale: 1, altitude: 0 } };
    (PARAMS.find((p) => p.key === key) as SelectDef).set(s, value);
    return s;
  };

  it('a V engine turned in line, or left with three cylinders, opens as it was saved', () => {
    for (const s of [change('layout', 'inline'), change('cylinderCount', '3')]) {
      expect(s.config.cylinders.layout).toBeUndefined();
      expect(JSON.stringify(reload(s))).toBe(JSON.stringify(s));
    }
  });
});

it('an engine with damaged ECU maps does not open: no engine runs on them', () => {
  const damage: ((ecu: EcuConfig) => void)[] = [
    (x) => { x.injection!.z.pop(); },
    (x) => { x.injection = { x: [], y: [], z: [] }; },
    (x) => { x.boost!.z[0] = null as unknown as number; },
    (x) => { x.revLimit = '5000' as unknown as number; },
  ];
  for (const f of damage) {
    const s: UiState = { presetId: 'psa_dw10cted4', config: cloneConfig(hdi), extras: { frictionScale: 1, altitude: 0 } };
    f(s.config.ecu!);
    expect(openSaved(JSON.parse(JSON.stringify(s)))).toBeUndefined();
    // Told of it, the one who opens it gets the rest, with the ECU it came with.
    s.config.cylinders.bore = 0.08;
    let told = 0;
    const opened = openSaved(JSON.parse(JSON.stringify(s)), () => told++)!;
    expect(told).toBe(1);
    expect(opened.config).toEqual({ ...s.config, ecu: hdi.ecu });
  }
});

it('with the other fuel on, damaged ECU maps are replaced by those for it', () => {
  const s: UiState = { presetId: 'psa_dw10cted4', config: cloneConfig(hdi), extras: { frictionScale: 1, altitude: 0 } };
  fuel.set(s, 'gasoline');
  s.config.ecu!.spark!.z.pop();
  const ecu = openSaved(JSON.parse(JSON.stringify(s)), () => {})!.config.ecu!;
  expect([!!ecu.spark, !!ecu.injection]).toEqual([true, false]);
});

it('what the options of an edit left aside is not saved', () => {
  const s = changed(originalEngine('mazda_skyactiv_20'), PARAMS.find((p) => p.key === 'cylinderCount')!, '6');
  expect(s.aside).toBeDefined();
  expect(toSave(s)).not.toHaveProperty('aside');
});
