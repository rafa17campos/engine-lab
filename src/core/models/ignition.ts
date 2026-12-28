/**
 * Hardenberg-Hase ignition delay of a diesel spray (SAE 790493; Heywood eq. 10.37), in crank
 * degrees, for the charge at pressure p (Pa) and temperature T (K). Fitted on direct-injection
 * engines, with the state at the end of compression; used here in a Livengood-Wu integral from the
 * start of injection, so the delay follows the compression and the cooling by the evaporating fuel.
 *
 * The pressure term adds to the temperature term inside the exponent. Texts disagree: some print the
 * two multiplied, which makes the delay less than half as long. Neither the original paper nor
 * Heywood's page was seen, so this rests on other sources and on measurements:
 * - added: S. Beck's thesis (University of Stuttgart, 2012, table 2.2), the Ansys Fluent theory guide,
 *   and a worked example (cetane 51, 2000 rpm: 5.2 deg at 844 K and 76 bar, 7.4 at 818 K and 42 bar),
 *   which the added form gives with a car's stroke (85 mm) and the other does not (2.3 and 2.9).
 *   None of the three cites another;
 * - multiplied: Perrone et al. (Energies 14, 496, 2021, eq. 5) and three more, all with the
 *   layout of Heywood's equation, so perhaps one source copied.
 * Against 30 measured delays of five engines with a single injection (0.4 to 2.2 ms): 27 % too short
 * on average, 35 % RMS; multiplied, 69 % too short and 70 % RMS. In air alone (11 of them) 5 % too short,
 * 19 % RMS. In a constant-volume vessel (Sandia's, in the Engine Combustion Network's data, #2 diesel, 70 points
 * at 850-1010 K) 2 % too long on average, 30 % RMS.
 * Known shortfalls: with EGR (15-17 % O2 in the intake) it is 40 % too short, since it does not
 * know the oxygen (the vessel's delays go about as 1/O2); and it follows the temperature too weakly,
 * about a quarter of the vessel's slope: 45 % too short on average at the vessel's 14 points at 800-807 K,
 * but 9 % in the six cases of an engine at 835-840 K at the end of compression (one of the five above).
 */
export function ignitionDelayDegrees(cetane: number, p: number, T: number, meanPistonSpeed: number): number {
  const ea = 618840 / (cetane + 25); // apparent activation energy, J/mol
  const bar = p / 1e5;
  const pressureTerm = Math.pow(21.2 / Math.max(bar - 12.4, 0.5), 0.63);
  return (0.36 + 0.22 * meanPistonSpeed) * Math.exp(ea * (1 / (8.3143 * T) - 1 / 17190) + pressureTerm);
}
