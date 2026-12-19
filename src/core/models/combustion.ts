import { Fuel } from '../thermo/fuels';

/** Wiebe mass-fraction-burned law. */
export function wiebe(theta: number, start: number, duration: number, a: number, m: number): number {
  if (theta <= start) return 0;
  const z = (theta - start) / duration;
  return 1 - Math.exp(-a * Math.pow(z, m + 1));
}

/** d(xb)/d(theta), 1/deg. */
export function wiebeRate(theta: number, start: number, duration: number, a: number, m: number): number {
  if (theta <= start) return 0;
  const z = (theta - start) / duration;
  if (z > 2) return 0;
  return ((a * (m + 1)) / duration) * Math.pow(z, m) * Math.exp(-a * Math.pow(z, m + 1));
}

/** Crank angle (deg after start) at which a given fraction has burned. */
export function wiebeAngle(fraction: number, duration: number, a: number, m: number): number {
  return duration * Math.pow(-Math.log(1 - fraction) / a, 1 / (m + 1));
}

/** Metghalchi-Keck laminar flame speed, m/s. */
export function laminarFlameSpeed(fuel: Fuel, phi: number, Tu: number, p: number, residual: number): number {
  const { bm, bphi, phiM } = fuel.flameSpeed;
  const s0 = Math.max(bm + bphi * (phi - phiM) ** 2, 0.02);
  const alpha = 2.18 - 0.8 * (phi - 1);
  const beta = -0.16 + 0.22 * (phi - 1);
  const dilution = Math.max(1 - 2.1 * residual, 0.05);
  return s0 * Math.pow(Tu / 298, alpha) * Math.pow(p / 101325, beta) * dilution;
}

/** Reference charge at spark for which `burnDuration` is specified. */
export const BURN_REFERENCE = { rpm: 3000, phi: 1, Tu: 650, p: 12e5, residual: 0.08 };

/**
 * Semi-empirical burn duration: turbulence scales with engine speed (so duration in
 * crank degrees grows only weakly with rpm), and slow laminar flames (lean, rich,
 * diluted or cold mixtures) stretch it. Exponents are typical literature values
 * and act as calibration knobs.
 */
export function burnDuration(
  refDuration: number,
  fuel: Fuel,
  rpm: number,
  phi: number,
  Tu: number,
  p: number,
  residual: number,
): number {
  const r = BURN_REFERENCE;
  const sl = laminarFlameSpeed(fuel, phi, Tu, p, residual);
  const slRef = laminarFlameSpeed(fuel, r.phi, r.Tu, r.p, r.residual);
  return refDuration * Math.pow(rpm / r.rpm, 0.25) * Math.pow(slRef / sl, 0.5);
}
