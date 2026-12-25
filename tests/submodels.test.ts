import { describe, expect, it } from 'vitest';
import { co2Dissociation, dissociatedTemperature } from '../src/core/emissions';
import { orificeMassFlow } from '../src/core/flow';
import { CylinderGeometry } from '../src/core/geometry';
import { DIESEL, GASOLINE } from '../src/core/thermo/fuels';
import { GasModel } from '../src/core/thermo/mixture';
import { I_CO, I_CO2, I_FUEL, I_O2, NS } from '../src/core/thermo/species';

/** The laws the solver evaluates at every step are written to cost little: here, against their plain form. */
describe('submodels against their plain form', () => {
  it('temperature comes back from the internal energy, wherever the guess starts', () => {
    for (const fuel of [GASOLINE, DIESEL]) {
      const g = new GasModel(fuel);
      const out = { T: 0, moles: 0, mass: 0, cp: 0, H: 0 };
      const m = Float64Array.from({ length: NS }, (_, k) => (k + 1) * 1e-5);
      m[I_FUEL] = 2e-6;
      for (const T of [250, 480, 930, 1080, 1900, 2800, 3600]) {
        const U = g.internalEnergy(m, T);
        for (const guess of [150, T - 0.005, T, T + 0.009, T + 3, 5000]) {
          g.stateFromEnergy(m, 0, U, guess, out);
          expect(Math.abs(out.T - T)).toBeLessThan(1e-6);
          expect(Math.abs(out.H / g.enthalpy(m, T) - 1)).toBeLessThan(1e-7);
          expect(Math.abs(out.cp / g.heatCapacityP(m, T) - 1)).toBeLessThan(1e-5);
        }
      }
    }
  });

  it('orifice flow follows the isentropic nozzle, choked and not', () => {
    const [A, p, T, R] = [1e-4, 2e5, 900, 289];
    for (const g of [1.2, 1.3, 1.4, 5 / 3]) {
      const crit = (2 / (g + 1)) ** (g / (g - 1));
      for (const pr of [0.05, crit - 1e-6, crit + 1e-6, 0.605, 0.615, 0.8, 0.95]) {
        const x = Math.max(pr, crit);
        const plain = ((A * p) / Math.sqrt(R * T)) * Math.sqrt(((2 * g) / (g - 1)) * (x ** (2 / g) - x ** ((g + 1) / g)));
        expect(orificeMassFlow(A, p, T, R, g, pr * p) / plain).toBeCloseTo(1, 9);
      }
    }
  });

  it('volume and its rate from one sine and cosine are those of the crank', () => {
    const g = new CylinderGeometry(0.086, 0.086, 0.143, 11), at = { V: 0, dV: 0 };
    for (let deg = -180; deg < 540; deg += 7.3) {
      g.volumeAndRate(deg, at);
      expect(at.V / g.volume(deg)).toBeCloseTo(1, 12);
      expect(Math.abs(at.dV - g.dVdTheta(deg))).toBeLessThan(1e-15);
    }
  });

  it('dissociation closes its own balance: the heat it takes is the temperature it costs', () => {
    const K = (2 * 283e3 * 1.6) / 42;
    for (const [co2, co, o2] of [[0.12, 0, 0.03], [0.13, 0.002, 0.001], [0.1, 0.06, 0], [0.12, 0, 0]]) {
      const x = new Float64Array(NS);
      x[I_CO2] = co2;
      x[I_CO] = co;
      x[I_O2] = o2;
      for (const T0 of [2050, 2400, 2800, 3300]) for (const p of [3e5, 60e5]) {
        const T = dissociatedTemperature(x, T0, p);
        expect(Math.abs(T + K * co2Dissociation(x, T, p) - T0)).toBeLessThan(0.05);
      }
    }
  });
});
