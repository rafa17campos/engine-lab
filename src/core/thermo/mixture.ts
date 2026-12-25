import { Fuel } from './fuels';
import { CO, CO2, H2, H2O, I_CO, I_CO2, I_FUEL, I_H2, I_H2O, I_N2, I_O2, N2, NS, O2, R_UNIVERSAL, SpeciesThermo } from './species';

/** Output of GasModel.stateFromEnergy (totals for the whole volume). */
export interface MixtureState {
  T: number;
  moles: number;
  mass: number;
  /** Heat capacity at constant pressure, J/K. */
  cp: number;
  /** Absolute enthalpy, J. */
  H: number;
}

/** A temperature correction this small, K, is the last one: what it leaves goes with its square (some 1e-8 K). */
const NEWTON_LAST = 1e-2;

/** Moles of N2 carried per mole of O2 in air (argon lumped into N2). */
export const N2_PER_O2 = 0.79 / 0.21;

/**
 * Thermodynamics of a gas mixture described by species MASSES (kg) and total
 * absolute internal energy U (J). This is the state every gas volume stores.
 */
export class GasModel {
  readonly species: SpeciesThermo[];
  readonly molarMass: Float64Array;

  /** NASA coefficients of species 0..5, flattened [low a1..a7, high a1..a7] per species. */
  private readonly coef: Float64Array;
  /** Scratch: moles of species 0..5 and the mixture's polynomial. */
  private readonly n6 = new Float64Array(6);
  private readonly poly = new Float64Array(6);

  constructor(readonly fuel: Fuel) {
    this.species = [N2, O2, CO2, H2O, CO, H2, fuel.thermo];
    this.molarMass = Float64Array.from(this.species.map((s) => s.molarMass));
    this.coef = new Float64Array(6 * 14);
    for (let k = 0; k < 6; k++) {
      const n = this.species[k].nasa!;
      if (n.tMid !== 1000) throw new Error('mixture polynomials assume a 1000 K range switch');
      this.coef.set(n.low, k * 14);
      this.coef.set(n.high, k * 14 + 7);
    }
  }

  /** The mixture's NASA polynomial (a1..a6) of one temperature range, summed over species 0..5. */
  private sumPoly(high: boolean): void {
    const a = this.poly, n = this.n6, c = this.coef, shift = high ? 7 : 0;
    a.fill(0);
    for (let k = 0; k < 6; k++) {
      const nk = n[k];
      if (nk === 0) continue;
      const b = k * 14 + shift;
      for (let j = 0; j < 6; j++) a[j] += nk * c[b + j];
    }
  }

  /**
   * Fast state evaluation for a volume: temperature from internal energy plus the
   * properties the solver needs, in one pass. NASA polynomials are linear in the
   * mole numbers, so the mixture's polynomial is summed once (only the range the
   * temperature is in) and Newton iterates on a single polynomial (the fuel, with its
   * own law, is added separately). The last correction is applied without another pass:
   * the enthalpy and the heat capacity follow it along their slopes.
   */
  stateFromEnergy(m: ArrayLike<number>, off: number, U: number, guess: number, out: MixtureState): void {
    const a = this.poly, n6 = this.n6, M = this.molarMass;
    let n = 0, mass = 0;
    for (let k = 0; k < 6; k++) {
      const mk = m[off + k];
      mass += mk;
      const nk = mk / M[k];
      n6[k] = nk;
      n += nk;
    }
    const mf = m[off + 6];
    mass += mf;
    const nf = mf / M[6];
    n += nf;
    const fuel = this.species[6];
    const UR = U / R_UNIVERSAL;
    let T = Math.min(Math.max(guess, 150), 5000);
    let hR = 0, cpR = 0;
    let high = !(T < 1000);
    this.sumPoly(high);
    for (let it = 0; it < 30; it++) {
      if (high !== !(T < 1000)) {
        high = !high;
        this.sumPoly(high);
      }
      cpR = a[0] + T * (a[1] + T * (a[2] + T * (a[3] + T * a[4])));
      hR = T * (a[0] + T * (a[1] / 2 + T * (a[2] / 3 + T * (a[3] / 4 + (T * a[4]) / 5)))) + a[5];
      if (nf > 0) {
        cpR += nf * fuel.cpR(T);
        hR += nf * fuel.hR(T);
      }
      const f = hR - n * T - UR;
      const dT = f / (cpR - n);
      if (n <= 0) break;
      if (Math.abs(dT) < NEWTON_LAST) {
        T -= dT;
        hR -= cpR * dT;
        cpR -= (a[1] + T * (2 * a[2] + T * (3 * a[3] + T * 4 * a[4]))) * dT;
        break;
      }
      T -= dT;
      if (T < 100) T = 100;
      if (T > 6000) T = 6000;
    }
    out.T = T;
    out.moles = n;
    out.mass = mass;
    out.cp = cpR * R_UNIVERSAL;
    out.H = hR * R_UNIVERSAL;
  }

  moles(m: ArrayLike<number>, off = 0): number {
    let n = 0;
    for (let k = 0; k < NS; k++) n += m[off + k] / this.molarMass[k];
    return n;
  }

  mass(m: ArrayLike<number>, off = 0): number {
    let s = 0;
    for (let k = 0; k < NS; k++) s += m[off + k];
    return s;
  }

  /** Total absolute internal energy, J. */
  internalEnergy(m: ArrayLike<number>, T: number, off = 0): number {
    let u = 0;
    for (let k = 0; k < NS; k++) u += (m[off + k] / this.molarMass[k]) * (this.species[k].hR(T) - T);
    return u * R_UNIVERSAL;
  }

  /** Total absolute enthalpy, J. */
  enthalpy(m: ArrayLike<number>, T: number, off = 0): number {
    let h = 0;
    for (let k = 0; k < NS; k++) h += (m[off + k] / this.molarMass[k]) * this.species[k].hR(T);
    return h * R_UNIVERSAL;
  }

  /** Total heat capacity at constant pressure, J/K. */
  heatCapacityP(m: ArrayLike<number>, T: number, off = 0): number {
    let c = 0;
    for (let k = 0; k < NS; k++) c += (m[off + k] / this.molarMass[k]) * this.species[k].cpR(T);
    return c * R_UNIVERSAL;
  }

  /** Temperature that matches internal energy U (Newton iteration from a guess). */
  temperature(m: ArrayLike<number>, U: number, guess: number, off = 0): number {
    let T = Math.min(Math.max(guess, 150), 5000);
    const n = this.moles(m, off);
    if (n <= 0) return T;
    for (let it = 0; it < 30; it++) {
      const f = this.internalEnergy(m, T, off) - U;
      const cv = this.heatCapacityP(m, T, off) - n * R_UNIVERSAL;
      const dT = f / cv;
      T -= dT;
      if (T < 100) T = 100;
      if (T > 6000) T = 6000;
      if (Math.abs(dT) < 1e-6) break;
    }
    return T;
  }

  /** Molar composition helper: builds species masses from a mole vector. */
  massesFromMoles(n: ArrayLike<number>, out = new Float64Array(NS)): Float64Array {
    for (let k = 0; k < NS; k++) out[k] = n[k] * this.molarMass[k];
    return out;
  }

  /** Oxygen moles needed to burn one mole of fuel completely. */
  stoichO2(): number {
    const f = this.fuel;
    return f.c + f.h / 4 - f.o / 2;
  }

  /** Stoichiometric air/fuel mass ratio. */
  stoichAfr(): number {
    const nO2 = this.stoichO2();
    const air = nO2 * (this.molarMass[I_O2] + N2_PER_O2 * this.molarMass[I_N2]);
    return air / this.molarMass[I_FUEL];
  }

  /** Unit-mass fresh charge (air + vaporised fuel) at equivalence ratio phi. */
  freshCharge(phi: number): Float64Array {
    const n = new Float64Array(NS);
    if (phi > 0) {
      n[I_O2] = this.stoichO2() / phi;
      n[I_N2] = n[I_O2] * N2_PER_O2;
      n[I_FUEL] = 1;
    } else {
      n[I_O2] = 0.21;
      n[I_N2] = 0.79;
    }
    const m = this.massesFromMoles(n);
    const total = this.mass(m);
    for (let k = 0; k < NS; k++) m[k] /= total;
    return m;
  }

  /**
   * Change in moles of each species when one mole of fuel burns, given the moles of
   * O2 available per mole of fuel that will burn. Lean: complete combustion. Rich:
   * all O2 is used and the C/H split between CO2/CO and H2O/H2 follows the
   * water-gas shift equilibrium with K = 3.5 (Heywood, ICE Fundamentals, 4.3).
   */
  reactionPerMoleFuel(o2Available: number): Float64Array {
    const { c: x, h: y, o: z } = this.fuel;
    const s = this.stoichO2();
    const nu = new Float64Array(NS);
    nu[I_FUEL] = -1;
    if (o2Available >= s) {
      nu[I_O2] = -s;
      nu[I_CO2] = x;
      nu[I_H2O] = y / 2;
      return nu;
    }
    const a = Math.max(o2Available, 0);
    const K = 3.5;
    // Oxygen atoms available for CO2/CO/H2O: c0 = b + d, b = CO2, d = H2O.
    const c0 = 2 * a + z - x;
    // (1-K) b^2 + (K c0 - c0 - x - K y/2) b + c0 x = 0
    const A = 1 - K, B = K * c0 - c0 - x - (K * y) / 2, C = c0 * x;
    const disc = Math.sqrt(Math.max(B * B - 4 * A * C, 0));
    let b = (-B - disc) / (2 * A);
    if (!(b >= 0 && b <= x)) b = (-B + disc) / (2 * A);
    b = Math.min(Math.max(b, 0), x);
    const d = Math.min(Math.max(c0 - b, 0), y / 2);
    nu[I_O2] = -a;
    nu[I_CO2] = b;
    nu[I_CO] = x - b;
    nu[I_H2O] = d;
    nu[I_H2] = y / 2 - d;
    return nu;
  }

  /** Lower heating value of the fuel vapour at 298 K, J/kg (computed from the data). */
  /**
   * Heating value on the basis the fuel is delivered: of the vapour when it arrives
   * already evaporated, of the liquid (vapour value minus latent heat) when injected.
   */
  heatingValue(liquid: boolean): number {
    return this.lowerHeatingValue() - (liquid ? this.fuel.latentHeat : 0);
  }

  lowerHeatingValue(): number {
    const nu = this.reactionPerMoleFuel(this.stoichO2());
    let dh = 0;
    for (let k = 0; k < NS; k++) dh += nu[k] * this.species[k].hR(298.15);
    return (-dh * R_UNIVERSAL) / this.molarMass[I_FUEL];
  }
}
