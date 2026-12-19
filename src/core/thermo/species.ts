/**
 * Ideal-gas thermodynamic data.
 *
 * Inorganic species use the NASA 7-coefficient polynomials from the GRI-Mech 3.0
 * thermo database. Enthalpies are ABSOLUTE (they include the enthalpy of formation),
 * so combustion heat release appears naturally when composition changes: no LHV
 * bookkeeping is needed and energy is conserved by construction.
 */

export const R_UNIVERSAL = 8.314462618; // J/(mol K)
export const T_REF = 298.15;

/** Species tracked in every gas volume. FUEL is filled in from the selected fuel. */
export const SPECIES = ['N2', 'O2', 'CO2', 'H2O', 'CO', 'H2', 'FUEL'] as const;
export type SpeciesName = (typeof SPECIES)[number];
export const NS = SPECIES.length;
export const I_N2 = 0, I_O2 = 1, I_CO2 = 2, I_H2O = 3, I_CO = 4, I_H2 = 5, I_FUEL = 6;

/** Thermodynamic description of one species (molar basis, values divided by R). */
export interface SpeciesThermo {
  /** Molar mass, kg/mol. */
  molarMass: number;
  /** Dimensionless heat capacity cp/R. */
  cpR(T: number): number;
  /** Dimensionless absolute enthalpy h/R, in kelvin. */
  hR(T: number): number;
  /** NASA coefficients when the species uses them (lets mixtures pre-sum polynomials). */
  nasa?: { low: Nasa7; high: Nasa7; tMid: number };
}

export type Nasa7 = [number, number, number, number, number, number, number];

function nasaSpecies(molarMass: number, low: Nasa7, high: Nasa7, tMid = 1000): SpeciesThermo {
  const pick = (T: number) => (T < tMid ? low : high);
  return {
    molarMass,
    nasa: { low, high, tMid },
    cpR(T) {
      const a = pick(T);
      return a[0] + T * (a[1] + T * (a[2] + T * (a[3] + T * a[4])));
    },
    hR(T) {
      const a = pick(T);
      return T * (a[0] + T * (a[1] / 2 + T * (a[2] / 3 + T * (a[3] / 4 + (T * a[4]) / 5)))) + a[5];
    },
  };
}

// GRI-Mech 3.0 coefficients: [a1..a7], low range (to 1000 K) and high range.
export const N2 = nasaSpecies(
  0.0280134,
  [3.298677, 1.4082404e-3, -3.963222e-6, 5.641515e-9, -2.444854e-12, -1020.8999, 3.950372],
  [2.92664, 1.4879768e-3, -5.68476e-7, 1.0097038e-10, -6.753351e-15, -922.7977, 5.980528],
);
export const O2 = nasaSpecies(
  0.0319988,
  [3.78245636, -2.99673416e-3, 9.84730201e-6, -9.68129509e-9, 3.24372837e-12, -1063.94356, 3.65767573],
  [3.28253784, 1.48308754e-3, -7.57966669e-7, 2.09470555e-10, -2.16717794e-14, -1088.45772, 5.45323129],
);
export const CO2 = nasaSpecies(
  0.0440095,
  [2.35677352, 8.98459677e-3, -7.12356269e-6, 2.45919022e-9, -1.43699548e-13, -48371.9697, 9.90105222],
  [3.85746029, 4.41437026e-3, -2.21481404e-6, 5.23490188e-10, -4.72084164e-14, -48759.166, 2.27163806],
);
export const H2O = nasaSpecies(
  0.0180153,
  [4.19864056, -2.0364341e-3, 6.52040211e-6, -5.48797062e-9, 1.77197817e-12, -30293.7267, -0.849032208],
  [3.03399249, 2.17691804e-3, -1.64072518e-7, -9.7041987e-11, 1.68200992e-14, -30004.2971, 4.9667701],
);
export const CO = nasaSpecies(
  0.0280101,
  [3.57953347, -6.1035368e-4, 1.01681433e-6, 9.07005884e-10, -9.04424499e-13, -14344.086, 3.50840928],
  [2.71518561, 2.06252743e-3, -9.98825771e-7, 2.30053008e-10, -2.03647716e-14, -14151.8724, 7.81868772],
);
export const H2 = nasaSpecies(
  0.00201588,
  [2.34433112, 7.98052075e-3, -1.9478151e-5, 2.01572094e-8, -7.37611761e-12, -917.935173, 0.683010238],
  [3.3372792, -4.94024731e-5, 4.99456778e-7, -1.79566394e-10, 2.00255376e-14, -950.158922, -3.20502331],
);

/**
 * Species with cp/R = a + bT + cT^2 up to the parabola's peak and constant above it,
 * anchored to a standard enthalpy of formation. Used for fuel vapours, whose exact
 * polynomials matter little: fuel is a few percent of the charge and is gone before
 * the gas gets really hot.
 */
export function quadraticSpecies(molarMass: number, hfJmol: number, a: number, b: number, c: number): SpeciesThermo {
  const tPeak = c < 0 ? -b / (2 * c) : Infinity;
  const cpPeak = a + b * tPeak + c * tPeak * tPeak;
  const integral = (T: number) => a * T + (b * T * T) / 2 + (c * T * T * T) / 3;
  const hfR = hfJmol / R_UNIVERSAL;
  return {
    molarMass,
    cpR: (T) => (T <= tPeak ? a + b * T + c * T * T : cpPeak),
    hR: (T) =>
      T <= tPeak
        ? hfR + integral(T) - integral(T_REF)
        : hfR + integral(tPeak) - integral(T_REF) + cpPeak * (T - tPeak),
  };
}
