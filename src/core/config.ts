import type { EcuConfig } from './ecu';
import { canHaveBanks, firingOffsets as layoutFiringOffsets, setLayout, type Layout } from './layout';
/**
 * Engine description. Everything is SI (m, m^3, Pa, K, kg) and crank angles in
 * degrees. Valve events use the usual cam-card convention (BTDC/ABDC/BBDC/ATDC,
 * seat-to-seat). An engine is data: new layouts are new configs, not new code.
 */
export interface ValveSpec {
  count: number;
  /** Valve head (seat) diameter, m. */
  diameter: number;
  /** Peak lift, m. */
  maxLift: number;
  /** Opening, deg before TDC (intake) or before BDC (exhaust). */
  open: number;
  /** Closing, deg after BDC (intake) or after TDC (exhaust). */
  close: number;
  /** Discharge coefficient referred to the curtain area. */
  cd: number;
}

export type HeatTransferModelId = 'woschni' | 'adiabatic';
export type CombustionModelId = 'wiebe' | 'instant';

export interface EngineConfig {
  name: string;
  cylinders: {
    count: number;
    bore: number;
    stroke: number;
    rodLength: number;
    compressionRatio: number;
    /**
     * Firing order (1-based cylinder numbers); cylinders fire evenly spaced in this order. With
     * shared crankpins or a boxer the crankshaft sets it instead (see layout.ts).
     */
    firingOrder: number[];
    /** In line (absent), V or boxer, and the crankshaft (see layout.ts). */
    layout?: Layout;
  };
  intakeValve: ValveSpec;
  exhaustValve: ValveSpec;
  intake: { plenumVolume: number; throttleDiameter: number; runnerLength?: number; runnerDiameter?: number };
  exhaust: { plenumVolume: number; tailpipeDiameter: number; runnerLength?: number; runnerDiameter?: number };
  /**
   * Cam phasers (variable valve timing): how far each cam can move from its cam-card
   * position, crank degrees; the intake one advances (opens and closes earlier), the exhaust
   * one retards (later). 0 or absent: a fixed cam. The ECU's cam maps set where they sit.
   */
  vvt?: { intake: number; exhaust: number };
  /** Exhaust gas recirculation: exhaust plenum -> (valve) -> cooler -> intake plenum. */
  egr?: { opening: number; diameter: number; cooled: boolean };
  /**
   * Exhaust aftertreatment after the exhaust plenum: a three-way catalyst and a
   * gasoline particulate filter (wall-flow), with the filter's soot load in g/L.
   */
  aftertreatment?: { catalyst: boolean; filter: boolean; sootLoad: number; scr?: boolean };
  /**
   * Turbocharger. boost: gauge pressure the controller aims for at full pedal (Pa).
   * turbineDiameter: equivalent diameter of the turbine nozzle (sets how much exhaust it
   * swallows). compressorDiameter: compressor wheel tip diameter (sets the shaft speed for
   * a given boost and, with it, the rotor inertia).
   */
  turbo?: { enabled: boolean; boost: number; turbineDiameter: number; compressorDiameter: number; intercooler: boolean; variableGeometry?: boolean };
  /** Calibration of the knock model: multiplies the autoignition delay (higher = less knock). */
  knock?: { delayMultiplier: number };
  fuel: {
    id: string;
    equivalenceRatio: number;
    octane: number;
    /**
     * How the fuel is delivered. 'vapour': already evaporated in the air (no charge
     * cooling, the textbook assumption). 'port': sprayed into the intake port; part of
     * the evaporation heat comes from the air, the rest from the hot port and valve.
     * 'direct': sprayed into the cylinder during the intake stroke; all the evaporation
     * heat comes from the charge. Default 'vapour'.
     */
    injection?: InjectionType;
    /** Cetane number (compression-ignition fuels): how readily the fuel autoignites. */
    cetane?: number;
  };
  /**
   * Common-rail injection of a compression-ignition (diesel) engine. injectionStart: start
   * of the main injection, deg BTDC. railPressure: fuel pressure at the nozzle, Pa.
   * With diesel, equivalenceRatio is the richest mixture the pedal can ask for (the smoke
   * limit) and the pedal meters fuel: there is no throttle.
   */
  diesel?: { injectionStart: number; railPressure: number };
  combustion: {
    model: CombustionModelId;
    /** Spark advance, deg BTDC. */
    sparkAdvance: number;
    /** 0-100 % burn duration at the reference condition (3000 rpm, phi 1, typical charge). */
    burnDuration: number;
    wiebeA: number;
    wiebeM: number;
    /** Fraction of the trapped fuel that actually burns. */
    efficiency: number;
  };
  heatTransfer: { model: HeatTransferModelId; wallTemperature: number; multiplier: number };
  /** Chen-Flynn friction: FMEP[bar] = a + b Pmax[bar] + c Sp[m/s] + d Sp^2. */
  friction: { a: number; b: number; c: number; d: number };
  ambient: { pressure: number; temperature: number };
  operating: { rpm: number; throttle: number };
  /** Engine control unit: calibration maps and knock control (see ecu.ts). */
  ecu?: EcuConfig;
}

/** Usual firing orders: evenly spaced firing for every cylinder count offered. */
export const DEFAULT_FIRING_ORDERS: Record<number, number[]> = {
  1: [1],
  2: [1, 2],
  3: [1, 3, 2],
  4: [1, 3, 4, 2],
  5: [1, 2, 4, 5, 3],
  6: [1, 5, 3, 6, 2, 4],
  8: [1, 8, 4, 3, 6, 5, 7, 2],
  10: [1, 6, 5, 10, 2, 7, 3, 8, 4, 9],
  12: [1, 7, 5, 11, 3, 9, 6, 12, 2, 8, 4, 10],
};

/** Change the cylinder count, keeping a valid firing order. */
export function setCylinderCount(e: EngineConfig, n: number) {
  e.cylinders.count = n;
  e.cylinders.firingOrder = DEFAULT_FIRING_ORDERS[n] ?? Array.from({ length: n }, (_, i) => i + 1);
  // An odd count goes in line; otherwise the crank may set a new firing order.
  setLayout(e, canHaveBanks(n) ? e.cylinders.layout : undefined);
}

export function displacedVolume(e: EngineConfig): number {
  const c = e.cylinders;
  return (Math.PI / 4) * c.bore * c.bore * c.stroke;
}

/** Crank-angle offset of each cylinder (index = cylinder number - 1). */
/** Substrate volumes relative to the engine displacement (typical sizing). */
export const CATALYST_VOLUME_RATIO = 1.0;
export const FILTER_VOLUME_RATIO = 1.2;

/**
 * Turbocharger characteristics without maps: typical values of a small automotive turbo.
 * Compressor: Euler work sigma*U^2 at the wheel tip speed U; the efficiency falls away from
 * the best flow coefficient, steeply towards choke (the speed lines of a map, simplified).
 * Turbine: efficiency peaks at a blade speed ratio U/c_s of 0.7 and falls to zero at
 * standstill (a parabola, the usual radial-turbine shape).
 */
export const TURBO_DATA = {
  /** Peak compressor efficiency, at the flow coefficient m/(rho1*U*D^2) of best efficiency. */
  compressorEfficiency: 0.74,
  /**
   * The efficiency island was set with a work coefficient of 0.9; with the measured 0.65 the
   * wheel turns sqrt(0.9/0.65) faster for the same work, so its flow coefficients are the old
   * ones (0.08, 0.22) over that: the efficiency at each operating point stays as it was. The
   * measured GT1749V map chokes earlier, near 0.10 (left as it is: see the README).
   */
  compressorBestFlow: 0.068,
  /** Flow coefficient where the wheel chokes: efficiency falls on a parabola to zero there. */
  compressorChokeFlow: 0.187,
  /**
   * Work coefficient (power input factor) of the compressor: work per kg = this * U^2. A
   * backswept passenger-car wheel: 0.62-0.67 over the measured map of the Garrett GT1749V
   * (49 mm wheel, 42 deg blade exit angle; Shaaban, Univ. Hannover dissertation 2004, Fig. A-33,
   * A-34, A-91: pressure ratio and efficiency against the speed lines), 0.9 being a radial wheel.
   */
  compressorSlip: 0.65,
  /**
   * Surge line: the least flow the wheel holds at each pressure ratio, as the flow coefficient
   * m / (rho1 a1 D^2) (inlet density and speed of sound, wheel diameter: geometrically similar
   * wheels surge at the same value). From the same GT1749V map (Fig. A-34: the smallest stable
   * flow on each speed line, 60 000-180 000 rpm, reduced to 1 bar and 293 K), beyond the last
   * point extrapolated along its slope. Passenger-car diesel VGT compressors are built wide on
   * this side (low-speed torque): a petrol performance map like Garrett's GT2052 surges at
   * about 1.5 times this flow.
   */
  surgeLine: { ratio: [1.16, 1.29, 1.45, 1.67, 1.95, 2.29, 2.7], flow: [0.0104, 0.0156, 0.0218, 0.0286, 0.0438, 0.0531, 0.0656] },
  turbinePeakEfficiency: 0.72,
  optimumBladeSpeedRatio: 0.7,
  /**
   * Variable geometry (vane position x, 0 closed to 1 open): the peak efficiency falls on a
   * parabola away from x = 0.6, steeper towards open than towards closed: to 75 % of it closed
   * and 84 % fully open; the blade speed
   * ratio of best efficiency goes from 0.44 closed to 0.68 at x = 0.6 and beyond (the nozzle
   * speeds the gas up as it closes). Gas-stand maps of three passenger-car diesel VGTs
   * (Serrano et al., Energy Convers. Manage. 2016): peak 0.70-0.77 at 60 % opening, 0.50-0.66
   * nearly closed, optimum ratio 0.45-0.5 closed and 0.65-0.7 open; DieselNet likewise.
   */
  vgtBestPosition: 0.6,
  vgtEfficiencyFallClosed: 0.7,
  vgtEfficiencyFallOpen: 1,
  vgtBsrClosed: 0.44,
  vgtBsrSlope: 0.4,
  /** Turbine wheel tip diameter relative to the compressor wheel. */
  turbineWheelRatio: 0.9,
  /**
   * Bearing friction (journal and thrust bearings, warm oil), viscous: P = k omega^2 with this
   * k (W s^2) for a 45 mm compressor wheel, scaling with the wheel area. About 110 W at
   * 100 000 rpm and 400 W at 190 000 rpm, as measured on 40-46 mm passenger-car turbos
   * (Serrano et al., Energy 2014): a few % of the turbine power at load, but up to half of
   * it near idle, where a fixed mechanical efficiency leaves the rotor almost unbraked.
   */
  bearingLoss45: 1.0e-6,
  /** Rotor inertia of a turbo with a 45 mm compressor wheel; scales with the diameter^5. */
  inertia45: 1.2e-5,
  /** Boost controller (PI on the boost pressure): gain per relative error, integral time (s). */
  controlGain: 2,
  controlTime: 0.3,
  /** Time for the actuator (VGT vanes, then wastegate) to travel its full stroke, s. */
  actuatorStroke: 0.3,
  intercoolerEffectiveness: 0.75,
  /** Wastegate port area, fully open, relative to the turbine nozzle. */
  wastegateRatio: 1.2,
  /** With a turbo, the first half of the pedal opens the throttle and the second half asks for boost. */
  pedalSplit: 0.5,
  /** Variable geometry: the vanes can close the turbine nozzle down to this share of its area. */
  minVaneOpening: 0.35,
  /**
   * Boost asked for below this (gauge, Pa) is not regulated: like a real ECU at idle and
   * light load, the turbine bypass simply opens. A PI on such a target, often below what the
   * open turbo makes anyway, only crept towards the same place over tens of seconds.
   */
  openLoopBelow: 5000,
  /**
   * Tip speed the rotor starts from (m/s) when the boost asked for needs less: low, since a
   * turbo at idle turns at 5-15 000 rpm and coming down from above took 100+ cycles at ~1 W.
   */
  startTipSpeed: 15,
};

export type InjectionType = 'vapour' | 'port' | 'direct';

/** Injection settings used when a diesel config does not give them. */
export const DEFAULT_DIESEL_INJECTION = { injectionStart: 6, railPressure: 1600e5 };

/**
 * Diesel combustion constants. Spray: total nozzle hole area per unit of cylinder
 * displacement (7 holes of 0.13 mm for half a litre) and its discharge coefficient.
 * Burning: the fuel injected before ignition burns at once as a premixed spike; later
 * fuel burns as fast as the spray mixes it with air (Chmela-Orthaber style: a mixing
 * frequency from the spray's turbulent energy over the chamber size).
 */
export const DIESEL_DATA = {
  nozzleAreaPerVolume: 1.9e-4,
  nozzleCd: 0.75,
  /** Fuel at zero pedal (idle) as a share of the full-pedal fuel per unit of air. */
  idleShare: 0.12,
  /**
   * Near full pedal the driver's wish rises past anything the engine can burn (up to
   * `fullPedalFuel` times the configured full load, from `fullPedalFrom` to `fullPedalTo`), so at
   * full pedal the smoke limiter, not the pedal, sets the fuel: no hidden torque limit.
   */
  fullPedalFrom: 0.85,
  fullPedalTo: 0.95,
  fullPedalFuel: 2,
  /** Duration of the premixed spike, s. */
  premixedDuration: 0.5e-3,
  premixedWiebe: { a: 5, m: 2 },
  /** Share of the spray's kinetic energy that becomes turbulence. */
  turbulenceShare: 0.2,
  /** Air entrained into the burning spray, as lambda (sets the mass the turbulence is spread over). */
  sprayLambda: 1.4,
  /** Swirl ratio of the intake ports: charge rotations per crank revolution. */
  swirlRatio: 4,
  /** Mixing-rate and dissipation constants (calibration). */
  mixing: 2,
  dissipation: 0.3,
  /**
   * Thermal NO: products leave the stoichiometric flame at the adiabatic flame temperature
   * and mix away into the cooler gas with this time constant, s (calibration).
   */
  flameResidence: 0.12e-3,
  /** Hiroyasu soot: formation and oxidation pre-factors (calibration) and activation energies, J/mol. */
  sootFormation: 14,
  sootOxidation: 2000,
  sootFormationEnergy: 52335,
  sootOxidationEnergy: 58615,
  /** Wall-flow filter capture efficiency for soot. */
  filterEfficiency: 0.99,
  /** Peak SCR NOx conversion (urea dosing) and its light-off, K. */
  scrConversion: 0.92,
  scrLightOff: 500,
};

/** Share of the evaporation heat that port injection takes from the air (the rest comes from the port walls). */
export const PORT_AIR_SHARE = 0.3;
/** Direct-injection start, local crank angle (60° after TDC of the intake stroke). */
export const DIRECT_INJECTION_ANGLE = 420;
/** Temperature of the liquid fuel reaching the injector, K. */
export const FUEL_TEMPERATURE = 320;

/** Crank angle of each cylinder's firing TDC (see layout.ts). */
export const firingOffsets = layoutFiringOffsets;

export function cloneConfig(e: EngineConfig): EngineConfig {
  return JSON.parse(JSON.stringify(e));
}
