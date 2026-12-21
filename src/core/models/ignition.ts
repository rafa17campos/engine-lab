/**
 * Hardenberg-Hase ignition delay of a diesel spray (Heywood eq. 10.37), in crank degrees,
 * for the charge at pressure p (Pa) and temperature T (K). Fitted on direct-injection
 * engines; used here in a Livengood-Wu integral from the start of injection, so the
 * delay follows the compression and the cooling by the evaporating fuel.
 * The pressure term multiplies the temperature term inside the exponent, as Heywood's
 * equation is quoted (Perrone et al., Energies 14, 496, 2021, eq. 5); the Ansys Fluent theory
 * guide prints the two added, which doubles the delay. The original (SAE 790493) was not seen.
 */
export function ignitionDelayDegrees(cetane: number, p: number, T: number, meanPistonSpeed: number): number {
  const ea = 618840 / (cetane + 25); // apparent activation energy, J/mol
  const bar = p / 1e5;
  const pressureTerm = Math.pow(21.2 / Math.max(bar - 12.4, 0.5), 0.63);
  return (0.36 + 0.22 * meanPistonSpeed) * Math.exp(ea * (1 / (8.3143 * T) - 1 / 17190) * pressureTerm);
}
