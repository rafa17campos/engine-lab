import { describe, expect, it } from 'vitest';
import { dynoSweep } from '../src/core/analysis';
import { cloneConfig } from '../src/core/config';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';

describe('intake runner tuning (gas inertia)', () => {
  const rpms = [2500, 3500, 6500];
  const sweep = (length: number) => {
    const e = cloneConfig(REFERENCE_ENGINES.single_500);
    e.intake.runnerLength = length;
    return dynoSweep(e, rpms).map((r) => r.volumetricEfficiency);
  };
  const long = sweep(0.5);
  const short = sweep(0.15);

  it('a long runner fills better at mid speed, a short one at high speed', () => {
    expect(long[1]).toBeGreaterThan(short[1] + 0.03);
    expect(short[2]).toBeGreaterThan(long[2] + 0.03);
  });

  // The filter and the heat the charge picks up in the port take a few points off.
  it('hot walls (port and cylinder) cost filling', () => {
    const e = cloneConfig(REFERENCE_ENGINES.single_500);
    e.operating = { rpm: 3500, throttle: 1 };
    const cold = cloneConfig(e);
    cold.heatTransfer = { ...cold.heatTransfer, model: 'adiabatic' };
    const r = simulate(e, { trace: false });
    // A few points of filling against walls that give no heat, with the energy balance closed.
    expect(r.volumetricEfficiency).toBeLessThan(simulate(cold, { trace: false }).volumetricEfficiency);
    expect(Math.abs(r.energy.closureError)).toBeLessThan(0.01);
  });

  it('ram effect can push volumetric efficiency to about 100 % (air filter included)', () => {
    expect(Math.max(...long)).toBeGreaterThan(0.9);
    expect(Math.max(...long)).toBeLessThan(1.15);
  });
});

describe('exhaust gas recirculation', () => {
  const at = (opening: number) => {
    const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
    e.operating.rpm = 2000;
    e.operating.throttle = 0.12;
    e.combustion.sparkAdvance = 30;
    e.egr = { opening, diameter: 0.016, cooled: true };
    return simulate(e, { trace: false });
  };
  const off = at(0);
  const on = at(0.3);

  it('recirculates exhaust and dilutes the charge', () => {
    expect(off.egrRate).toBe(0);
    expect(on.egrRate).toBeGreaterThan(0.1);
    expect(on.residualFraction).toBeGreaterThan(off.residualFraction + 0.1);
  });

  it('raises manifold pressure, cuts pumping loss and slows the burn', () => {
    expect(on.meanIntakePressure).toBeGreaterThan(off.meanIntakePressure);
    expect(on.pmep).toBeGreaterThan(off.pmep);
    expect(on.burnDuration).toBeGreaterThan(off.burnDuration);
  });

  it('keeps the energy balance exact with the cooler', () => {
    expect(on.energy.coolerHeat).toBeGreaterThan(0);
    expect(Math.abs(on.energy.closureError)).toBeLessThan(1e-9);
  });
});
