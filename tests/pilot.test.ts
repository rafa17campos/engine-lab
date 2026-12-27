import { describe, expect, it } from 'vitest';
import { assembleEcu, calibrationRules, CellResult, limitsFor, withinLimits } from '../src/core/calibrate';
import { cloneConfig, defaultPilot, DIESEL_DATA, EngineConfig, PilotInjection } from '../src/core/config';
import { defaultEcu, defaultPilotMaps, lookup2D, setPilot } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { candidates, assess } from '../src/core/repair';
import { EngineSimulator } from '../src/core/simulator';
import { calibrationHash } from '../src/ui/calibrationCache';
import { mergeConfig } from '../src/ui/savedEngine';

/** The 2.0 HDi with a pilot injection fixed by the config, unless its ECU has maps. */
const hdi = (rpm: number, pedal: number, pilot?: PilotInjection, patch: (e: EngineConfig) => void = () => {}) => {
  const e = cloneConfig(PRESETS.psa_dw10cted4);
  setPilot(e, undefined);
  e.operating = { rpm, throttle: pedal };
  if (pilot) e.diesel = { ...e.diesel!, pilot };
  patch(e);
  return e;
};
const cycles = (e: EngineConfig, n = 1) => {
  const sim = new EngineSimulator(cloneConfig(e), { trace: false, transient: true });
  let r = sim.step();
  for (let i = 1; i < n; i++) r = sim.step(true);
  return r;
};

describe('pilot injection: the model', () => {
  it('comes out of the same fuel, and ends the dwell asked for before the main injection starts', () => {
    const single = cycles(hdi(2000, 1)).diesel!;
    const d = cycles(hdi(2000, 1, { quantity: 1.5, dwell: 800 })).diesel!;
    expect(single.pilot).toBeUndefined();
    expect(d.pilot!.fuel * 1e6).toBeCloseTo(1.5, 9);
    expect(d.fuelPerStroke / single.fuelPerStroke).toBeCloseTo(1, 6);
    expect(d.injectionStart).toBe(single.injectionStart);
    // 800 us at 2000 rpm: 9.6 deg.
    expect(d.injectionStart - d.pilot!.injectionEnd).toBeCloseTo(9.6, 6);
    // It has its own ignition delay, and lights before the main injection does.
    expect(d.pilot!.ignitionAngle!).toBeGreaterThan(d.pilot!.injectionStart);
    expect(d.pilot!.ignitionAngle!).toBeLessThan(d.ignitionAngle!);
  });

  it('lights the main injection sooner', () => {
    const single = cycles(hdi(2000, 0.4)).diesel!;
    const d = cycles(hdi(2000, 0.4, { quantity: 2, dwell: 1000 })).diesel!;
    expect(d.ignitionDelay).toBeLessThan(single.ignitionDelay);
  });

  it('is left out, with the results of a single injection, below what an injector can meter', () => {
    const single = cycles(hdi(2000, 0.5), 2);
    for (const quantity of [0, 0.9 * DIESEL_DATA.minInjection]) expect(cycles(hdi(2000, 0.5, { quantity, dwell: 800 }), 2)).toEqual(single);
  });

  it('gives way to the main injection when the pedal asks for little fuel, and there is none in a fuel cut', () => {
    const d = cycles(hdi(1500, 0, { quantity: 20, dwell: 800 })).diesel!;
    expect((d.fuelPerStroke - d.pilot!.fuel) * 1e6).toBeCloseTo(DIESEL_DATA.minInjection, 6);
    const sim = new EngineSimulator(hdi(1500, 0.5, { quantity: 1.5, dwell: 800 }), { trace: false, transient: true });
    sim.fuelCut = true;
    const cut = sim.step().diesel;
    expect(cut?.pilot).toBeUndefined();
    expect(cut?.fuelPerStroke ?? 0).toBe(0);
  });

  it('starts no sooner than the intake closes, holding the main injection up', () => {
    // 6000 us at 4500 rpm are 162 deg. Events fall on steps, here of 0.5 deg.
    const e = hdi(4500, 0.5, { quantity: 1.5, dwell: 6000 });
    const d = cycles(e).diesel!;
    expect(d.pilot!.injectionStart).toBeGreaterThanOrEqual(-180 + e.intakeValve.close - 0.5);
    expect(d.injectionStart).toBeGreaterThanOrEqual(d.pilot!.injectionEnd);
    expect(d.pilot!.fuel * 1e6).toBeCloseTo(1.5, 9);
  });
});

describe('pilot injection: the ECU', () => {
  it('follows its maps, and keeps the configured value where there is none', () => {
    const e = hdi(2000, 0.5, { quantity: 1, dwell: 500 }, (c) => {
      c.ecu = { ...c.ecu!, pilotQuantity: { x: [1000, 3000], y: [0, 1], z: [[1, 2], [2, 3]] } };
    });
    const r = cycles(e);
    expect(r.ecu!.pilotQuantity).toBeCloseTo(2, 12);
    expect(r.ecu!.pilotDwell).toBeUndefined();
    expect(r.diesel!.pilot!.fuel * 1e6).toBeCloseTo(2, 9);
    expect(r.diesel!.injectionStart - r.diesel!.pilot!.injectionEnd).toBeCloseTo(6, 6);
  });

  it('by default has none at high speed and high load, and the engine\'s own elsewhere', () => {
    const e = hdi(2000, 1, { quantity: 1.6, dwell: 900 });
    const ecu = defaultEcu(e, { revLimit: 5000 });
    const at = (rpm: number, pedal: number) => lookup2D(ecu.pilotQuantity!, rpm, pedal);
    expect(at(2000, 1)).toBe(1.6);
    expect(at(4500, 0.25)).toBe(1.6);
    expect(at(4500, 1)).toBe(0);
    expect(new Set(ecu.pilotDwell!.z.flat())).toEqual(new Set([900]));
    expect(defaultEcu(hdi(2000, 1), { revLimit: 5000 }).pilotQuantity).toBeUndefined();
  });

  it('an engine given a pilot and rid of it again is the one it was', () => {
    const e = hdi(2000, 1);
    const before = JSON.stringify(e);
    setPilot(e, defaultPilot(e));
    expect(e.diesel!.pilot!.quantity).toBeCloseTo(1.5, 9);
    expect(e.ecu!.pilotQuantity!.x).toEqual(e.ecu!.injection!.x);
    setPilot(e, undefined);
    expect(JSON.stringify(e)).toBe(before);
  });

  it('a saved engine without a pilot does not get the preset\'s', () => {
    const preset = hdi(2000, 1);
    setPilot(preset, defaultPilot(preset));
    const saved = hdi(2000, 1);
    const loaded = mergeConfig(preset, JSON.parse(JSON.stringify(saved)));
    expect(JSON.stringify(loaded)).toBe(JSON.stringify(saved));
    expect(mergeConfig(saved, JSON.parse(JSON.stringify(preset))).diesel!.pilot).toEqual(preset.diesel!.pilot);
  });
});

describe('pilot injection: calibration and repair', () => {
  it('counts the noise as a limit only on an engine with a pilot', () => {
    const e = hdi(2000, 0.5);
    const quiet = cycles(e, 3);
    const loud = { ...quiet, diesel: { ...quiet.diesel!, maxPressureRise: 16e5 } };
    const withOne = hdi(2000, 0.5, { quantity: 1.5, dwell: 1000 });
    const same = withinLimits(e, { ...quiet, diesel: { ...quiet.diesel!, maxPressureRise: 5e5 } }, false, limitsFor('power', e));
    expect(withinLimits(e, loud, false, limitsFor('power', e))).toBe(same);
    expect(limitsFor('power', withOne).warnings.has('harshCombustion')).toBe(true);
    expect(limitsFor('stage1', withOne).warnings.has('harshCombustion')).toBe(true);
    expect(limitsFor('power', e)).toBe(limitsFor('power'));
    expect(withinLimits(withOne, loud, false, limitsFor('power', withOne))).toBe(false);
  });

  it('puts the cells\' pilot into the maps', () => {
    const e = hdi(2000, 1);
    setPilot(e, { quantity: 1.5, dwell: 1000 });
    const outcome = { torque: 1, bsfc: 1, ok: true };
    const cells: CellResult[] = [{ rpm: 2000, pedal: 1, charge: 1, injection: 5, pilotQuantity: 2.2, pilotDwell: 600, before: outcome, after: outcome }];
    const ecu = assembleEcu(e, [], cells);
    expect(lookup2D(ecu.pilotQuantity!, 2000, 1)).toBe(2.2);
    expect(lookup2D(ecu.pilotDwell!, 2000, 1)).toBe(600);
    expect(lookup2D(ecu.pilotQuantity!, 1000, 1)).toBe(1.5);
  });

  it('is offered against a harsh combustion, once', () => {
    const e = hdi(2000, 1);
    const r = cycles(e, 2);
    const harsh = [{ rpm: 2000, result: { ...r, diesel: { ...r.diesel!, maxPressureRise: 20e5 } } }];
    const found = candidates(e, assess(e, harsh)).find((c) => c.remedy === 'addPilot')!;
    expect(found.config.diesel!.pilot).toEqual(defaultPilot(e));
    expect(candidates(found.config, assess(found.config, harsh)).some((c) => c.remedy === 'addPilot')).toBe(false);
  });

  it('leaves the calibrations of the other engines where they were', () => {
    // Petrol and diesel go by their own rules' version: neither has moved.
    expect(calibrationRules(PRESETS.psa_dw10cted4)).toBe(2);
    expect(calibrationRules(PRESETS.vw_15tsi_evo2)).toBe(2);
    expect(calibrationHash(`v1:${JSON.stringify(PRESETS.vw_15tsi_evo2)}`, 'power')).not.toBe(calibrationHash(`v1:${JSON.stringify(PRESETS.vw_15tsi_evo2)}`, 'economy'));
  });
});
