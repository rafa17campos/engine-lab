import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { diagnose } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { pedalStep } from '../src/core/analysis';

const at = (rpm: number, throttle = 1, vgt = false) => {
  const e = cloneConfig(PRESETS.vw_14tsi);
  e.operating = { rpm, throttle };
  e.turbo = { ...e.turbo!, variableGeometry: vgt };
  return e;
};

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

  it('falls short below the threshold, and variable geometry spools up sooner', () => {
    const fixed = simulate(at(1250), { trace: false });
    expect(fixed.turbo!.boost).toBeLessThan(0.9 * fixed.turbo!.target);
    expect(diagnose(at(1250), fixed).map((d) => d.id)).toContain('boostShort');
    const vgt = simulate(at(1250, 1, true), { trace: false });
    expect(vgt.turbo!.boost).toBeGreaterThan(fixed.turbo!.boost + 0.1e5);
  }, 240000);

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
