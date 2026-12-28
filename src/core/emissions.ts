/**
 * Pollutant formation and exhaust aftertreatment.
 *
 * The cylinder is a single zone, so these are estimates layered on top of it:
 * - NO: thermal (extended Zeldovich) mechanism, integrated in the burned gas whose
 *   temperature is split out of the single-zone mean with a two-zone mixing rule.
 * - CO: CO2 <-> CO + 1/2 O2 equilibrium in the burned gas, frozen as the gas cools
 *   through FREEZE_T during expansion (rich mixtures add the CO they cannot oxidise).
 * - HC: empirical: fuel hidden in crevices and quench layers, more when lean or diluted.
 * - Three-way catalyst: conversion window around lambda 1 and light-off temperature.
 * - Pressure drop of catalyst monoliths and wall-flow particulate filters.
 */

import { DIESEL_DATA } from './config';
import { I_CO, I_CO2, I_O2, NS } from './thermo/species';

const RU = 8.314462618;
export const M_NO2 = 46.0055e-3;
export const M_CO = 28.0101e-3;
/** HC are reported as CH1.85 (13.87 g per mole of carbon), the usual regulatory basis. */
export const M_HC1 = 13.87e-3;
/** Temperature at which the CO equilibrium is taken as frozen during expansion, K. */
export const FREEZE_T = 2300;

/** Burned-gas mole fractions (no NO) from species moles. */
export function moleFractions(n: ArrayLike<number>): Float64Array {
  let tot = 0;
  for (let k = 0; k < NS; k++) tot += n[k];
  const x = new Float64Array(NS);
  for (let k = 0; k < NS; k++) x[k] = tot > 0 ? n[k] / tot : 0;
  return x;
}

/**
 * Equilibrium of CO2 <-> CO + 1/2 O2 starting from mole fractions x at T, p.
 * Returns the extra O2 mole fraction formed by dissociation (CO rises by twice that).
 */
export function co2Dissociation(x: ArrayLike<number>, T: number, p: number): number {
  // Kp from dH = 283 kJ/mol, dS = 86.5 J/(mol K); within a few % of JANAF over 1800-3000 K.
  const Kp = Math.exp(-283000 / (RU * T) + 86.5 / RU) / Math.sqrt(p / 101325);
  const co2 = x[I_CO2], co = x[I_CO], o2 = x[I_O2];
  // f(d) = (co + 2d) sqrt(o2 + d) - Kp (co2 - 2d): increasing in d, so bisect.
  let lo = 0, hi = co2 / 2;
  if (hi <= 0) return 0;
  for (let it = 0; it < 40; it++) {
    const d = 0.5 * (lo + hi);
    const f = (co + 2 * d) * Math.sqrt(o2 + d) - Kp * (co2 - 2 * d);
    if (f > 0) hi = d;
    else lo = d;
  }
  return 0.5 * (lo + hi);
}

/**
 * Burned-gas temperature once dissociation (CO2 and, scaled from it, H2O) has absorbed
 * its share of the heat: the single-zone energy balance has no dissociation, so its
 * burned-zone estimate T0 runs a few hundred kelvin hot at peak.
 */
export function dissociatedTemperature(x: ArrayLike<number>, T0: number, p: number): number {
  const co2 = x[I_CO2], co = x[I_CO], o2 = x[I_O2];
  if (T0 < 2000 || co2 <= 0) return T0;
  // 283 kJ per mol of CO2 split, x1.6 for the water that splits alongside; burned-gas cp ~ 42 J/(mol K) near 2500 K.
  const K = (2 * 283e3 * 1.6) / 42;
  // T = T0 - K d with d the split of co2Dissociation at that T: one root in d, by Newton kept in its bracket.
  const scale = Math.sqrt(p / 101325);
  let lo = 0, hi = Math.min(co2 / 2, (T0 - 1800) / K);
  let d = 0.5 * hi;
  for (let it = 0; it < 40; it++) {
    const T = T0 - K * d;
    const Kp = Math.exp(-283000 / (RU * T) + 86.5 / RU) / scale;
    const root = Math.sqrt(o2 + d);
    const f = (co + 2 * d) * root - Kp * (co2 - 2 * d);
    if (f > 0) hi = d;
    else lo = d;
    const slope = 2 * root + (0.5 * (co + 2 * d)) / root + 2 * Kp + Kp * (co2 - 2 * d) * ((283000 * K) / (RU * T * T));
    let next = d - f / slope;
    if (!(next > lo && next < hi)) next = 0.5 * (lo + hi);
    const moved = Math.abs(next - d);
    d = next;
    if (moved < 1e-10) break;
  }
  return T0 - K * d;
}

/**
 * Share of a diesel flame's hot products still hot after dt seconds, the spray mixing at `mix` (1/s):
 * the same turbulence that burns the fuel takes them into the cooler gas. With no mixing they stay hot.
 */
export function flameKeep(dt: number, mix: number): number {
  return Math.exp((-dt * mix) / DIESEL_DATA.flameMixing);
}

/**
 * Net thermal NO formation rate, mol/(m^3 s), for NO mole fraction xNO in burned gas
 * at T, p with equilibrium O2 and N2 mole fractions. Extended Zeldovich (Heywood
 * eqs. 11.8 and 11.9): 2 R1 (1 - a^2) / (1 + a R1 / (R2 + R3)), a = [NO]/[NO]e. R3 (the
 * OH step) is left out of the denominator, which slightly underestimates late formation.
 */
export function zeldovichRate(T: number, p: number, xO2: number, xN2: number, xNO: number): number {
  if (T < 1500 || xO2 <= 0) return 0;
  const c = p / (RU * T) * 1e-6; // mol/cm^3
  const o2 = xO2 * c, n2 = xN2 * c;
  const forward = (6e16 / Math.sqrt(T)) * Math.exp(-69090 / T) * Math.sqrt(o2) * n2; // 2 R1, mol/(cm^3 s)
  const xEq = Math.sqrt(20.3 * Math.exp(-21650 / T) * xO2 * xN2);
  if (xEq <= 0) return 0;
  const alpha = xNO / xEq;
  // R1/R2 = k1+ [N2] / (k2- [NO]e), Heywood table 11.1 rate constants (cm^3/(mol s)).
  const k1f = 7.6e13 * Math.exp(-38000 / T);
  const k2r = 1.5e9 * T * Math.exp(-19500 / T);
  const r1r2 = (k1f * n2) / (k2r * xEq * c);
  return ((forward * (1 - alpha * alpha)) / (1 + alpha * r1r2)) * 1e6;
}

/**
 * Extra unburned hydrocarbons, as a fraction of the fuel, when the flame weakens (lean
 * or heavily diluted mixtures quench early). The base share hidden in crevices and
 * quench layers is the model's combustion efficiency.
 */
export function hcExtraFraction(lambda: number, residual: number): number {
  return 0.08 * Math.max(0, lambda - 1.2) + 0.03 * Math.max(0, residual - 0.2);
}

export interface CatalystEfficiency {
  co: number;
  hc: number;
  nox: number;
}

const logistic = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Warm three-way catalyst conversion vs exhaust lambda: NOx needs the reducing
 * (rich) side, CO and HC need oxygen (lean side); both work only in a narrow
 * window around lambda 1.
 */
export function twcWindow(lambda: number): CatalystEfficiency {
  return {
    nox: 0.99 * logistic((1.008 - lambda) / 0.002),
    co: 0.99 * logistic((lambda - 0.993) / 0.002),
    hc: 0.98 * logistic((lambda - 0.99) / 0.003),
  };
}

/** Fraction of the warm conversion reached at a mean exhaust gas temperature, K (light-off ~ 520 K). */
export function lightOff(T: number): number {
  return logistic((T - 520) / 25);
}

/** Dynamic viscosity of exhaust gas (Sutherland's law for air), Pa s. */
export function viscosity(T: number): number {
  return (1.458e-6 * T * Math.sqrt(T)) / (T + 110.4);
}

/**
 * Pressure drop law of a porous element: dp = mu Q rLin + 0.5 rho Q^2 kQuad.
 * Monolith channels are laminar (the linear term); entry and exit losses are quadratic.
 */
export interface PorousLaw {
  rLin: number;
  kQuad: number;
}

/** Mass flow through a porous element for a pressure drop dp > 0 (donor density rho, temperature T). */
export function porousMassFlow(law: PorousLaw, dp: number, rho: number, T: number): number {
  const a = viscosity(T) * law.rLin;
  const b = 0.5 * rho * law.kQuad;
  const Q = b > 0 ? (2 * dp) / (a + Math.sqrt(a * a + 4 * b * dp)) : dp / a;
  return rho * Q;
}

/** Catalyst monolith: 600 cpsi / 4 mil, 120 mm long, substrate volume V (m^3). */
export function catalystLaw(V: number): PorousLaw {
  const L = 0.12, Dh = 0.94e-3, ofa = 0.82;
  const A = (V / L) * ofa; // open channel area
  // Laminar square channels: dp = 28.46 mu u L / Dh^2, with u = Q / A.
  return { rLin: (28.46 * L) / (Dh * Dh * A), kQuad: 1.5 / (A * A) };
}

/**
 * Wall-flow gasoline particulate filter, substrate volume V (m^3), soot load in g/L.
 * The porous walls dominate (linear term); a soot cake on the walls adds to it.
 * Calibrated to ~4 kPa clean at the rated flow of a 2 L engine with a 2.4 L filter.
 */
export function filterLaw(V: number, sootLoad: number): PorousLaw {
  const L = 0.15, inletOpen = 0.4;
  const A = (V / L) * inletOpen;
  return { rLin: (5e5 * (1 + 0.35 * sootLoad)) / V, kQuad: 3 / (A * A) };
}

