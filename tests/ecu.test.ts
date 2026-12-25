import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { ecuCommand, lookup1D, lookup2D } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { initWasmSync, WasmEngineSimulator } from '../src/core/wasmSim';

describe('ECU maps', () => {
  it('interpolates and holds flat beyond the axes', () => {
    const m = { x: [1000, 2000], y: [0, 1], z: [[0, 10], [20, 30]] };
    expect(lookup2D(m, 1500, 0.5)).toBeCloseTo(15);
    expect(lookup2D(m, 500, -1)).toBe(0);
    expect(lookup2D(m, 9000, 9)).toBe(30);
    expect(lookup1D({ x: [0, 10], z: [0, 1] }, 5)).toBeCloseTo(0.5);
  });

  it('blends the full-pedal mixture in near the floor', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    const ecu = { ...e.ecu!, enrich: { x: [1000, 7000], z: [0.85, 0.85] } };
    const lambda = (pedal: number) => 1 / ecuCommand(e, ecu, 3000, pedal, 0.9, 0).phi;
    expect(lambda(0.5)).toBeCloseTo(lookup2D(ecu.lambda!, 3000, 0.9), 12);
    expect(lambda(0.85)).toBeCloseTo(lambda(0.5), 12);
    expect(lambda(0.9)).toBeCloseTo((lambda(0.5) + 0.85) / 2, 12);
    expect(lambda(1)).toBeCloseTo(0.85, 12);
  });

  it('shuts the EGR at full pedal and holds the rate the map asks for at part load', () => {
    const e = cloneConfig(PRESETS.toyota_1kr);
    e.operating.rpm = 3600;
    e.operating.throttle = 1;
    const full = simulate(e, { trace: false });
    expect(full.ecu!.egr).toBe(0);
    expect(full.egrRate).toBeLessThan(0.002);
    e.operating.throttle = 0.4;
    const part = simulate(e, { trace: false });
    // 40 % pedal: between the default's 10 % (at 10 % pedal) and 15 % (at half pedal).
    expect(part.ecu!.egr).toBeCloseTo(0.1375, 6);
    // The loop gets there, or the valve is fully open trying.
    const reached = Math.abs(part.egrRate - part.ecu!.egr!) < 0.005;
    expect(reached || part.ecu!.egrValve! > 0.999).toBe(true);
    expect(part.egrRate).toBeGreaterThan(0.03);
  }, 240000);

  it('diesel: the smoke map caps the fuel at full pedal and leaves part pedal alone', () => {
    const run = (pedal: number, smoke: number) => {
      const e = cloneConfig(PRESETS.psa_dw10cted4);
      e.operating = { rpm: 2000, throttle: pedal };
      e.egr = undefined;
      e.ecu = { ...e.ecu!, egr: undefined, smoke: { x: [0, 9000], z: [smoke, smoke] } };
      return simulate(e, { trace: false });
    };
    // Part pedal: the pedal asks for the same fuel whatever the smoke limit (none of these bites).
    expect(run(0.5, 1.6).fuelPerCycle).toBeCloseTo(run(0.5, 1.3).fuelPerCycle, 7);
    // Full pedal: the smoke limiter sets it.
    const lean = run(1, 1.6), stock = run(1, 1.3);
    expect(lean.fuelPerCycle / stock.fuelPerCycle).toBeCloseTo(1.3 / 1.6, 1);
  }, 240000);

  it('stock cams: a turbo with direct injection scavenges at full pedal and low speed, no other engine does', () => {
    const { camIntake, camExhaust } = PRESETS.vw_15etsi.ecu!;
    const at = (m: typeof camIntake, rpm: number, pedal: number) => lookup2D(m!, rpm, pedal);
    // Overlap at 1 mm of lift measured on the Honda L15B7: 30, 22 and 8 deg at 1500, 2000 and 2500 rpm, none from 3000.
    const ramp = 17.5; // crank deg from the seat to 1 mm on this cam (8.5 mm over 225 deg)
    for (const [rpm, overlap] of [[1500, 30], [2000, 22], [2500, 8]]) {
      const v = PRESETS.vw_15etsi;
      const opens = ramp - v.intakeValve.open - at(camIntake, rpm, 1), closes = v.exhaustValve.close - ramp + at(camExhaust, rpm, 1);
      expect(Math.abs(closes - opens - overlap)).toBeLessThanOrEqual(3);
    }
    expect([at(camIntake, 1000, 1), at(camExhaust, 1000, 1), at(camIntake, 3000, 1), at(camExhaust, 3000, 1)]).toEqual([0, 0, 0, 0]);
    expect([at(camIntake, 1500, 0.75), at(camExhaust, 1500, 0.75)]).toEqual([0, 0]);
    // Naturally aspirated: nothing to blow the cylinder out with.
    expect(PRESETS.mazda_skyactiv_20.ecu!.camExhaust!.z.flat().every((x) => x === 0)).toBe(true);
  });

  it('scavenging: the boost blows the burned gas out, the turbo spools and the torque comes in at 1500 rpm', () => {
    // On the Rust core: the turbo takes hundreds of cycles to settle there.
    initWasmSync(readFileSync(new URL('../src/core/wasm/engine_core.wasm', import.meta.url)));
    const run = (c: EngineConfig) => new WasmEngineSimulator(c, { trace: false }).run();
    const e = cloneConfig(PRESETS.vw_15etsi);
    e.operating = { rpm: 1500, throttle: 1 };
    const stock = run(e);
    e.ecu!.camIntake!.z = e.ecu!.camIntake!.z.map((r) => r.map(() => 0));
    e.ecu!.camExhaust!.z = e.ecu!.camExhaust!.z.map((r) => r.map(() => 0));
    const parked = run(e);
    expect(parked.residualFraction).toBeGreaterThan(0.03);
    expect(stock.residualFraction).toBeLessThan(0.005);
    expect(stock.meanIntakePressure).toBeGreaterThan(parked.meanIntakePressure + 0.4e5);
    expect(stock.torque).toBeGreaterThan(1.4 * parked.torque);
    // It costs fuel: the blown-through air is metered for too.
    expect(stock.bsfc).toBeGreaterThan(1.1 * parked.bsfc);
  }, 240000);

  it('cam phasers: parked they change nothing; moved they move the valve events', () => {
    const e = cloneConfig(PRESETS.mazda_skyactiv_20);
    e.operating = { rpm: 2000, throttle: 0.3 };
    const fixed = cloneConfig(e);
    delete fixed.vvt;
    const parked = simulate(e, { trace: false });
    const { camIntake, camExhaust, ...ecuParked } = parked.ecu!;
    expect([camIntake, camExhaust]).toEqual([0, 0]);
    expect({ ...parked, ecu: ecuParked }).toEqual(simulate(fixed, { trace: false }));
    // Intake advanced 30 deg: earlier closing, more overlap; exhaust retarded 20: more overlap still.
    e.ecu!.camIntake!.z = e.ecu!.camIntake!.z.map((r) => r.map(() => 30));
    e.ecu!.camExhaust!.z = e.ecu!.camExhaust!.z.map((r) => r.map(() => 20));
    const moved = simulate(e, { trace: false });
    expect(moved.ecu!.camIntake).toBe(30);
    expect(moved.trapped.theta).toBeCloseTo(parked.trapped.theta - 30, 9);
    expect(moved.residualFraction).toBeGreaterThan(parked.residualFraction);
  }, 240000);

  it('knock control retards an over-advanced map until the engine stops knocking', () => {
    const e = cloneConfig(PRESETS.mazda_skyactiv_20);
    e.operating.rpm = 2000;
    e.ecu!.spark!.z = e.ecu!.spark!.z.map((row) => row.map((v) => v + 8));
    const off = cloneConfig(e);
    off.ecu!.knockControl = false;
    const knocks = simulate(off, { trace: false });
    expect(knocks.knock.occurs).toBe(true);
    const r = simulate(e, { trace: false });
    expect(r.knock.occurs).toBe(false);
    expect(r.ecu!.knockRetard).toBeGreaterThan(5);
    expect(r.sparkAngle).toBeCloseTo(-(r.ecu!.sparkMap! - r.ecu!.knockRetard));
  }, 120000);

  it('follows the boost and lambda maps', () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    e.operating.rpm = 6000;
    const r = simulate(e, { trace: false });
    expect(r.turbo!.target).toBeCloseTo(0.4e5, -3);
    expect(r.emissions.lambda).toBeCloseTo(0.9, 2);
  }, 240000);

  it('without the ECU the configured spark is used as before', () => {
    const e = cloneConfig(PRESETS.mazda_skyactiv_20);
    e.ecu = undefined;
    const r = simulate(e, { trace: false });
    expect(r.ecu).toBeUndefined();
    expect(r.sparkAngle).toBe(-e.combustion.sparkAdvance);
  }, 120000);
});
