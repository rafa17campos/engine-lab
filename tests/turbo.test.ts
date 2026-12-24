import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { pedalStep } from '../src/core/analysis';
import { at } from './turboPoint';

describe('turbocharger', () => {
  it('reaches the boost target at mid speed, with the wastegate open and the energy balance closed', () => {
    const r = simulate(at(4000), { trace: false });
    expect(r.converged).toBe(true);
    expect(r.turbo!.boost).toBeGreaterThan(0.95 * r.turbo!.target);
    expect(r.turbo!.boost).toBeLessThan(1.05 * r.turbo!.target);
    expect(r.turbo!.wastegate).toBeGreaterThan(0.05);
    expect(Math.abs(r.energy.closureError)).toBeLessThan(0.01);
    // Shaft balance in steady state: what the turbine gives, the compressor takes.
    expect(r.turbo!.turbinePower).toBeCloseTo(r.turbo!.compressorPower, -2);
    expect(r.volumetricEfficiency).toBeGreaterThan(1.4);
  }, 120000);

  it('asks for no boost in the first half of the pedal', () => {
    const r = simulate(at(3000, 0.45), { trace: false });
    expect(r.turbo!.target).toBe(0);
    expect(r.turbo!.boost).toBeLessThan(0.15e5);
  }, 120000);

  it('the intercooler gives denser, cooler charge', () => {
    const e = at(3000);
    const withIc = simulate(e, { trace: false });
    e.turbo!.intercooler = false;
    const without = simulate(e, { trace: false });
    expect(without.turbo!.chargeT).toBeGreaterThan(withIc.turbo!.chargeT + 30);
    expect(without.airPerCycle).toBeLessThan(withIc.airPerCycle);
  }, 240000);
});

describe('turbo at idle', () => {
  // Next to no boost asked for: the bypass opens instead of a PI creeping on a target the open
  // turbo already passes, and the rotor starts low instead of coasting down from 60 m/s.
  it('a diesel at idle settles in tens of cycles, with the turbine bypass open', () => {
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.operating = { rpm: 900, throttle: 0.005 };
    const r = simulate(e, { trace: false });
    expect(r.converged).toBe(true);
    expect(r.cycles).toBeLessThan(120);
    expect(r.turbo!.wastegate).toBeGreaterThan(0.99);
  });
});

describe('pedal step', () => {
  // Each cylinder carries on where it is in its cycle: none misses its first burn.
  it('keeps the part-pedal torque on the first cycle after the pedal goes down', () => {
    const e = cloneConfig(PRESETS.vw_15etsi);
    e.operating.rpm = 2500;
    const pts = pedalStep(e, 0.25, 0.1);
    expect(pts[1].torque).toBeGreaterThan(0.9 * pts[0].torque);
  });
});
