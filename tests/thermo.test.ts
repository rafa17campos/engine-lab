import { describe, expect, it } from 'vitest';
import { GASOLINE } from '../src/core/thermo/fuels';
import { GasModel } from '../src/core/thermo/mixture';
import { CO, CO2, H2, H2O, N2, NS, O2, R_UNIVERSAL } from '../src/core/thermo/species';

describe('species data', () => {
  it('reproduces tabulated heat capacities at 298 K (J/mol K)', () => {
    const cp = (s: typeof N2) => s.cpR(298.15) * R_UNIVERSAL;
    expect(cp(N2)).toBeCloseTo(29.12, 1);
    expect(cp(O2)).toBeCloseTo(29.38, 1);
    expect(cp(CO2)).toBeCloseTo(37.12, 1);
    expect(cp(H2O)).toBeCloseTo(33.58, 1);
    expect(cp(CO)).toBeCloseTo(29.14, 1);
    expect(cp(H2)).toBeCloseTo(28.84, 1);
  });

  it('reproduces enthalpies of formation (kJ/mol)', () => {
    const hf = (s: typeof N2) => (s.hR(298.15) * R_UNIVERSAL) / 1000;
    expect(hf(N2)).toBeCloseTo(0, 0);
    expect(hf(O2)).toBeCloseTo(0, 0);
    expect(hf(H2)).toBeCloseTo(0, 0);
    expect(hf(CO2)).toBeCloseTo(-393.5, 0);
    expect(hf(H2O)).toBeCloseTo(-241.8, 0);
    expect(hf(CO)).toBeCloseTo(-110.5, 0);
  });

  it('is continuous at the 1000 K range switch', () => {
    for (const s of [N2, O2, CO2, H2O, CO, H2]) {
      expect(s.cpR(999.999)).toBeCloseTo(s.cpR(1000.001), 2);
      expect(s.hR(999.999)).toBeCloseTo(s.hR(1000.001), 0);
    }
  });
});

describe('gas model', () => {
  const gas = new GasModel(GASOLINE);

  it('gives the stoichiometric air/fuel ratio of petrol (~14.5)', () => {
    expect(gas.stoichAfr()).toBeGreaterThan(14.4);
    expect(gas.stoichAfr()).toBeLessThan(14.6);
  });

  it('derives the lower heating value of reference petrol from formation enthalpies (43.2 MJ/kg as liquid)', () => {
    expect(gas.heatingValue(true) / 1e6).toBeCloseTo(43.2, 1);
    expect(gas.lowerHeatingValue() / 1e6).toBeCloseTo(43.55, 1);
  });

  it('conserves elements in rich combustion', () => {
    const nu = gas.reactionPerMoleFuel(10); // stoichiometric needs 11.75
    const C = nu[2] + nu[4] + 8 * nu[6];
    const H = 2 * nu[3] + 2 * nu[5] + 15 * nu[6];
    const O = 2 * nu[1] + 2 * nu[2] + nu[3] + nu[4];
    expect(C).toBeCloseTo(0, 9);
    expect(H).toBeCloseTo(0, 9);
    expect(O).toBeCloseTo(0, 9);
    expect(nu[4]).toBeGreaterThan(0); // CO appears
  });

  it('inverts internal energy to temperature', () => {
    const m = gas.freshCharge(1);
    for (const T of [300, 900, 2400]) {
      const U = gas.internalEnergy(m, T);
      expect(gas.temperature(m, U, 1000)).toBeCloseTo(T, 6);
    }
    expect(m.length).toBe(NS);
  });

  it('gives air a ratio of specific heats near 1.4', () => {
    const air = gas.freshCharge(0);
    const cp = gas.heatCapacityP(air, 300);
    const R = gas.moles(air) * R_UNIVERSAL;
    expect(cp / (cp - R)).toBeCloseTo(1.4, 2);
  });
});
