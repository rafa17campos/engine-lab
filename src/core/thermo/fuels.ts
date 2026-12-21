import { quadraticSpecies, SpeciesThermo } from './species';

export interface Fuel {
  id: string;
  /** Atoms per molecule of the (surrogate) fuel: CxHyOz. */
  c: number;
  h: number;
  o: number;
  thermo: SpeciesThermo;
  /** Research octane number used by the knock model when the user does not override it. */
  defaultOctane: number;
  /**
   * Metghalchi-Keck laminar flame speed fit:
   * SL = (Bm + Bphi (phi - phiM)^2) (Tu/298)^alpha (p/1 atm)^beta (1 - 2.1 xr), in m/s.
   */
  flameSpeed: { bm: number; bphi: number; phiM: number };
  /** Heat of vaporisation of the liquid fuel, J/kg. */
  latentHeat: number;
  /** Compression-ignition fuel: burns by autoignition of the injected spray, not by a flame from a spark. */
  compressionIgnition?: boolean;
  /** Cetane number used by the ignition-delay model when the user does not override it. */
  defaultCetane?: number;
  /** Density of the liquid fuel, kg/m^3 (injector flow). */
  liquidDensity?: number;
}

/**
 * Gasoline modelled with a C8H15 surrogate: 86.4 % carbon by mass, as the reference petrol
 * of the JEC well-to-wheels study (43.2 MJ/kg lower heating value, 745 kg/m3, 3.17 kg of CO2
 * per kg; no oxygenates, so pump E5/E10 carries 1-4 % less energy still). The formation
 * enthalpy is set so the lower heating value of the liquid is 43.2 MJ/kg (as done for the
 * diesel); the stoichiometric air/fuel ratio comes out at 14.5. Pure iso-octane, used before,
 * has 44.3 MJ/kg and 15.0: consumption in g/kWh and l/100 km read about 2.5 % low with it.
 * cp: iso-octane's fit (~22.7 R at 300 K, ~42 R at 650 K, ~52.9 R at 1000 K), same carbon
 * count. Octane is adjustable separately, so 95 and 98 gasolines share the same
 * thermochemistry (they really are close).
 */
export const GASOLINE: Fuel = {
  id: 'gasoline',
  c: 8,
  h: 15,
  o: 0,
  thermo: quadraticSpecies(0.1112047, -118.8e3, -0.5286, 0.087714, -3.4286e-5),
  defaultOctane: 95,
  flameSpeed: { bm: 0.2632, bphi: -0.8472, phiM: 1.13 },
  // Typical pump gasoline (iso-octane alone is ~308 kJ/kg).
  latentHeat: 350e3,
};

/**
 * Diesel modelled with a C12H23 surrogate (molar mass 167 g/mol, H/C 1.92 as in EN 590
 * fuel). The formation enthalpy is set so the lower heating value of the vapour is
 * 43.1 MJ/kg (42.85 MJ/kg as liquid, the usual figure). cp: the iso-octane fit scaled by
 * the carbon count (12/8), which keeps the per-atom heat capacity of an alkane.
 */
export const DIESEL: Fuel = {
  id: 'diesel',
  c: 12,
  h: 23,
  o: 0,
  thermo: quadraticSpecies(0.167316, -292.0e3, -0.5286 * 1.5, 0.087714 * 1.5, -3.4286e-5 * 1.5),
  defaultOctane: 25,
  flameSpeed: { bm: 0.2632, bphi: -0.8472, phiM: 1.13 },
  latentHeat: 250e3,
  compressionIgnition: true,
  defaultCetane: 52,
  liquidDensity: 830,
};

export const FUELS: Record<string, Fuel> = { gasoline: GASOLINE, diesel: DIESEL };
