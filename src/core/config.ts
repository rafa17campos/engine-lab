import type { EcuConfig } from './ecu';
import { canHaveBanks, firingOffsets as layoutFiringOffsets, setLayout, type Layout } from './layout';
/**
 * Engine description. Everything is SI (m, m^3, Pa, K, kg) and crank angles in
 * degrees. Valve events use the usual cam-card convention (BTDC/ABDC/BBDC/ATDC,
 * seat-to-seat). An engine is data: new layouts are new configs, not new code.
 */
/** Drop of a racing air filter and air box for `intake.filterDrop`, Pa: an order of magnitude (see the Formula 1 presets). */
export const RACING_FILTER_DROP = 400;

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
  /** Lift curve: absent, sin^1.5; 'racing', a Formula 1 intake cam (see valves.ts). */
  cam?: 'racing';
  /** Flow: absent, cd; 'racing', the lift-dependent coefficients of a high performance head (see valves.ts). */
  port?: 'racing';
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
  /** filterDrop: pressure drop of the air filter and air box at 20 m/s of mean piston speed, Pa; absent, a road car's (AIR_FILTER_DROP). */
  intake: { plenumVolume: number; throttleDiameter: number; runnerLength?: number; runnerDiameter?: number; filterDrop?: number };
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
   * Turbocharger. boost: gauge pressure the controller aims for at full pedal (Pa), unless the ECU has a
   * boost map; in a diesel it also sets the fuel the pedal asks for, and the most boost at part pedal.
   * turbineDiameter: equivalent diameter of the turbine nozzle (sets how much exhaust it
   * swallows: in the real thing, the A/R of its housing). compressorDiameter: compressor wheel
   * tip diameter (sets the shaft speed for a given boost and, with it, the rotor inertia).
   * compressor: the kind of compressor (see COMPRESSOR_DATA; by default 'wide', the road
   * one with the wide map), with its
   * trim (inducer over exducer area, %: the flow it passes for its size). restrictor: throat
   * diameter of an air restrictor ahead of the compressor, as racing rules impose (m).
   * compressorCustom: a compressor of one's own, the kind's figures replaced one by one
   * (see CompressorCustom).
   */
  turbo?: {
    enabled: boolean; boost: number; turbineDiameter: number; compressorDiameter: number; intercooler: boolean; variableGeometry?: boolean;
    compressor?: CompressorFamily; compressorTrim?: number; restrictor?: number; compressorCustom?: CompressorCustom;
  };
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
    /**
     * Share of the evaporation heat that port injection takes from the air; absent, PORT_AIR_SHARE.
     * 1: injectors up in the air box, far from the hot port, as racing engines have them.
     */
    airShare?: number;
    /** Cetane number (compression-ignition fuels): how readily the fuel autoignites. */
    cetane?: number;
  };
  /**
   * Common-rail injection of a compression-ignition (diesel) engine. injectionStart: start
   * of the main injection, deg BTDC. railPressure: the highest fuel pressure at the nozzle, Pa,
   * reached at high speed and load; the one used is a share of it, by speed and fuel (RAIL_SHARE).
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
  /**
   * Heat to the walls. With `conductance` (from the gas side of the walls to the coolant, mean of
   * piston, head and liner, W/m2 K) the wall temperature is the one at which the coolant takes
   * away what the gas gives (see WALL_DATA), and `wallTemperature` only starts the search; without it
   * (or with 0) the walls stay at `wallTemperature`, K, at every speed and load.
   */
  heatTransfer: { model: HeatTransferModelId; wallTemperature: number; multiplier: number; conductance?: number };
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
export type CompressorFamily = 'wide' | 'highFlow' | 'racing';
export const COMPRESSOR_FAMILIES: CompressorFamily[] = ['wide', 'highFlow', 'racing'];
/** Names the kinds had when they were told apart by the engine they went on (saved engines keep them). */
const LEGACY_FAMILIES: Record<string, CompressorFamily> = { vgt: 'wide', petrol: 'highFlow' };

/**
 * A kind of compressor, from one measured map, in flow coefficients that carry over to any
 * wheel size: phi = m/(rho1 U D^2) for the efficiency island (U the tip speed, D the wheel's
 * outer diameter), and m/(rho1 a1 D^2) (a1 the inlet speed of sound) for the surge line, whose
 * pressure ratio grows with the tip Mach number. Flows scale with the trim (the inducer's area).
 */
export interface CompressorData {
  /**
   * Work coefficient (power input factor): work per kg = (slip - backsweep * phi) * U^2. With
   * backswept blades the air leaves the wheel slower around as more of it flows (Euler), so
   * each speed line falls towards its high-flow end: slip is the coefficient with no flow,
   * backsweep its fall per unit of flow coefficient (for the measured wheel's trim).
   */
  slip: number;
  backsweep: number;
  /** Peak efficiency, at the best flow coefficient; falls on a parabola to COMPRESSOR_LINE_END at chokeFlow. */
  efficiency: number;
  bestFlow: number;
  chokeFlow: number;
  /** Trim of the measured wheel, %: the flows above are for it. */
  trim: number;
  /** Surge line: least flow coefficient m/(rho1 a1 D^2) at each pressure ratio. */
  surge: { ratio: number[]; flow: number[] };
  /**
   * Maximum tip speed the maker allows, m/s (its maximum shaft speed on the measured wheel).
   * Past it the wheel fatigues and fails early; the speed it bursts at is not published.
   */
  maxTip: number;
  /** Bearing friction relative to journal bearings. */
  bearing: number;
}

/**
 * A compressor of one's own: any of the figures that define a kind, replacing that kind's
 * (for its measured wheel's trim, like them; the turbo's trim then scales the flows).
 * surgeFlow moves the kind's surge line: the flow it surges at, relative to the kind's.
 */
export type CompressorCustom = Partial<Pick<CompressorData, 'slip' | 'backsweep' | 'efficiency' | 'bestFlow' | 'chokeFlow' | 'maxTip' | 'bearing'>> & { surgeFlow?: number };
/** The end of the speed lines is never closer to the best flow than this (ratio of flows). */
export const COMPRESSOR_MIN_RANGE = 1.1;

/**
 * Speed lines read off the maps. The work coefficient on each line comes from its pressure
 * ratio and efficiency, work = cp T1 (PR^0.286 - 1) / efficiency, over U^2: it falls about
 * in a straight line with the flow coefficient, from 0.65-0.8 by the surge line to 0.4-0.5 at
 * the lines' high-flow ends (slip and backsweep are that line's intercept and slope; a single
 * value, as before MAP_PHYSICS 15, made the wheel spin too slowly at high flow, so it passed
 * too little air there at any boost). The island and choke on the lines' ends, the surge line
 * as the smallest stable flow on each line, extended past the last point along its slope.
 * Corrected flows to 1 bar and 293 K (dissertation) or 0.962 bar and 303 K (Garrett). The
 * Garrett maps are drawn, not tabulated: their coefficients are good to about 5 %.
 */
export const COMPRESSOR_DATA: Record<CompressorFamily, CompressorData> = {
  /**
   * Road turbo with a wide map: Garrett GT1749V, 49 mm, 55 trim, cast wheel, journal
   * bearings, measured on a gas stand (Shaaban, Univ. Hannover dissertation 2004, Fig. A-91:
   * pressure ratio and efficiency against flow on five speed lines, which give the work
   * coefficient 0.865 - 3.9 phi and the 58 % efficiency at phi 0.10-0.114; the PSA DW10C's GTB1449VZL, Garrett 783248, has the same 36.4/49 mm, 55 trim wheel). Built wide on the surge
   * side, for torque at low engine speed: what diesels and downsized petrol engines ask
   * of it, with variable geometry or a wastegate. The default. Maximum speed:
   * 206 500 rpm (Garrett Performance Catalog vol. 9, GT1749V: "maximum allowable turbocharger
   * speed"), 530 m/s on the 49 mm wheel, as the catalogue's other cast wheels (GT2052 194 700
   * rpm and GT2252 195 000 rpm, both 52 mm); the measured map's top speed line is 520 m/s.
   */
  wide: {
    slip: 0.865, backsweep: 3.9, efficiency: 0.74, bestFlow: 0.075, chokeFlow: 0.11, trim: 55,
    surge: { ratio: [1.16, 1.29, 1.45, 1.67, 1.95, 2.29, 2.7], flow: [0.0104, 0.0156, 0.0218, 0.0286, 0.0438, 0.0531, 0.0656] },
    maxTip: 530, bearing: 1,
  },
  /**
   * Road turbo for more flow: Garrett GT2052, 52 mm, 53 trim, cast wheel, journal
   * bearings (Garrett Performance Catalog vol. 9, 2023: max 194 700 rpm). Its island sits at
   * more flow and its surge line about 1.5 times the wide-map wheel's flow, trim for trim:
   * more air at high rpm for the wheel's size, less boost held at low rpm.
   */
  highFlow: {
    slip: 0.97, backsweep: 3.0, efficiency: 0.77, bestFlow: 0.1, chokeFlow: 0.14, trim: 53,
    surge: { ratio: [1.28, 1.48, 1.72, 2.04, 2.43, 2.87, 3.29], flow: [0.029, 0.0377, 0.0478, 0.071, 0.0956, 0.1123, 0.1275] },
    maxTip: 530, bearing: 1,
  },
  /**
   * Racing: Garrett G25-550, 60 mm, 65 trim (same catalogue): forged and fully machined wheel
   * (max 185 000 rpm, 581 m/s), ball bearings, 80 % peak efficiency, pressure ratio up to 4.
   * Ball bearings take about half the friction of journal ones (an estimate: Garrett quotes
   * the quicker spool, not the loss).
   */
  racing: {
    slip: 1.06, backsweep: 3.8, efficiency: 0.8, bestFlow: 0.13, chokeFlow: 0.17, trim: 65,
    surge: { ratio: [1.29, 1.63, 1.98, 2.31, 2.71, 3.18], flow: [0.0261, 0.0414, 0.056, 0.0691, 0.0865, 0.1039] },
    maxTip: 581, bearing: 0.5,
  },
};

/** The kind of compressor a turbo has: as set, or the road one with the wide map. */
export function compressorFamily(turbo: NonNullable<EngineConfig['turbo']>): CompressorFamily {
  const set = turbo.compressor as string | undefined;
  if (set === undefined) return 'wide';
  const kind = LEGACY_FAMILIES[set] ?? set;
  return kind in COMPRESSOR_DATA ? (kind as CompressorFamily) : 'wide';
}

/** The compressor of a turbo: its kind, with the turbo's own figures over it, and the flows scaled to its trim. */
export function compressorOf(turbo: NonNullable<EngineConfig['turbo']>): CompressorData {
  const base = COMPRESSOR_DATA[compressorFamily(turbo)];
  const c = turbo.compressorCustom ?? {};
  const bestFlow = c.bestFlow ?? base.bestFlow;
  const chokeFlow = Math.max(c.chokeFlow ?? base.chokeFlow, bestFlow * COMPRESSOR_MIN_RANGE);
  const k = (turbo.compressorTrim ?? base.trim) / base.trim;
  const ks = k * (c.surgeFlow ?? 1);
  return {
    slip: c.slip ?? base.slip, backsweep: (c.backsweep ?? base.backsweep) / k, efficiency: c.efficiency ?? base.efficiency,
    bestFlow: bestFlow * k, chokeFlow: chokeFlow * k, trim: base.trim,
    surge: { ratio: base.surge.ratio, flow: base.surge.flow.map((f) => f * ks) },
    maxTip: c.maxTip ?? base.maxTip, bearing: c.bearing ?? base.bearing,
  };
}

/**
 * Compressor efficiency at the high-flow end of the measured speed lines: Garrett draws its
 * maps' choke line where the efficiency falls below 58 % (Garrett Motion, Turbo Tech 103),
 * and the chokeFlow values above are the flow coefficients there. Past it the speed lines
 * drop steeply: on the GT1749V's extended map (Shaaban, Fig. A-91) the efficiency goes from
 * 58 % to nothing within 15-20 % more flow on the 80 000 and 100 000 rpm lines.
 */
export const COMPRESSOR_LINE_END = 0.58;
export const COMPRESSOR_CHOKE_FALL = 0.2;
/**
 * Towards low flow the efficiency falls from its peak as 1 - this x^2, x being how far the flow
 * coefficient is below the best one (as a share of it). On the GT1749V's measured speed lines
 * (Shaaban, Fig. A-91, 80 000 to 160 000 rpm) it is down to 0.90 of the peak at two thirds of
 * the best flow, 0.84 at 0.55 and 0.75-0.78 at 0.4.
 */
export const COMPRESSOR_LOW_FLOW_FALL = 0.65;

/**
 * Air restrictor (racing rules: a ring ahead of the compressor). A smooth venturi: discharge
 * coefficient, and the share of the drop to its throat its diffuser does not give back (so
 * it chokes with the pressure behind it about 7 % down, against 47 % for a sharp orifice).
 * The duct between it and the compressor, relative to the engine's displacement.
 */
export const RESTRICTOR_CD = 0.98;
export const RESTRICTOR_LOSS = 0.15;
export const RESTRICTOR_VOLUME_RATIO = 1;

/**
 * Wall temperature from a heat balance: one mass between the gas and a coolant at a fixed
 * temperature, as in Turesson (Model-Based Optimization of Combustion-Engine Control, Lund
 * University 2018, eq. 2.17, after Roelle et al. 2006). Settled, T = coolant + mean flux /
 * conductance; between cycles of a transient it follows with the metal's heat capacity.
 * The conductances come from measured surface temperatures and the model's own flux at the same
 * points: a piston at 171-274 degC without oil jets and 160-186 degC with them (Yang et al. 2024,
 * a 1.0 turbo three at 1500 and 3000 rpm) gives 1.1-1.7 and 2.7-3.3 kW/m2 K; a chamber at
 * 130-248 degC from 1400 to 5000 rpm at full load (Hayes, White and Peters, SAE 930217) 2.6-4.5.
 * Over piston, head and a liner near the coolant: about 2.7 without jets and 3.8 with them.
 */
export const WALL_DATA = {
  /** Coolant, K: 90 degC, a warm engine's thermostat. */
  coolant: 363,
  /** Heat capacity of the walls per area, J/m2 K: Turesson's 1150 J/K over the walls of his 130 x 160 mm cylinder. */
  capacity: 18e3,
  /** Mean conductance without and with oil jets under the pistons, W/m2 K. */
  conductance: 2700,
  conductanceJets: 3800,
};

export const TURBO_DATA = {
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

/**
 * Share of the full-pedal boost (z) a diesel's pedal (x) asks for (of the engine's configured boost at
 * most: see boostAsked in simulator.ts). From 0.3 up it is the boost of a BMW
 * N57 against its fuel per stroke at 2000-4000 rpm (US EPA test data package, 2018:
 * scripts/data/n57-epa-steady.json), read at the fuel each pedal asks for here: three quarters of the
 * full boost at half pedal. Below 0.3 it goes with the pedal: the N57 holds more there, but in
 * this engine model that only cost fuel.
 */
export const DIESEL_BOOST_BY_PEDAL = {
  x: [0, 0.3, 0.5, 0.62, 0.75, 0.88, 1],
  z: [0, 0.3, 0.74, 0.88, 0.97, 0.99, 1],
};

export type InjectionType = 'vapour' | 'port' | 'direct';

/** Injection settings used when a diesel config does not give them. */
export const DEFAULT_DIESEL_INJECTION = { injectionStart: 6, railPressure: 1600e5 };

/**
 * Rail pressure by engine speed (x) and fuel per stroke, mg per litre of displacement (y), as a share
 * of its maximum (diesel.railPressure): the two axes real ECUs index it on. What a BMW N57 holds over
 * its whole map, 207 steady points from 1000 to 4400 rpm and 1.1 to 24 bar of BMEP, 305 to 1800 bar (US
 * EPA test data package, 2018: scripts/data/n57-epa-steady.json, railBar over 1800). Its points of
 * each speed interpolated every 10 mg/L; readings within 5 bar of 1800 count as 1800, and the few
 * places that fell with speed or with fuel are levelled out (by 0.003 at most). Linear between, flat
 * beyond: from 3500 rpm at the most fuel, and from about 100 mg/L at 4000, it is the maximum.
 */
export const RAIL_SHARE = {
  x: [1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750, 4000, 4250, 4400],
  y: [20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140],
  z: [
    [0.17, 0.188, 0.201, 0.205, 0.227, 0.227, 0.253, 0.302, 0.348, 0.367, 0.383, 0.401, 0.405, 0.41, 0.412],
    [0.17, 0.208, 0.254, 0.254, 0.26, 0.277, 0.307, 0.348, 0.397, 0.407, 0.416, 0.427, 0.433, 0.434, 0.436],
    [0.205, 0.238, 0.284, 0.284, 0.329, 0.35, 0.373, 0.415, 0.443, 0.46, 0.473, 0.482, 0.489, 0.489, 0.493],
    [0.252, 0.297, 0.323, 0.345, 0.394, 0.43, 0.452, 0.485, 0.493, 0.511, 0.523, 0.54, 0.55, 0.55, 0.55],
    [0.287, 0.339, 0.374, 0.435, 0.461, 0.485, 0.5, 0.525, 0.537, 0.559, 0.573, 0.599, 0.634, 0.634, 0.638],
    [0.328, 0.388, 0.418, 0.476, 0.506, 0.529, 0.535, 0.553, 0.573, 0.607, 0.634, 0.676, 0.736, 0.736, 0.742],
    [0.358, 0.419, 0.455, 0.505, 0.535, 0.566, 0.566, 0.584, 0.612, 0.66, 0.701, 0.762, 0.844, 0.844, 0.852],
    [0.379, 0.448, 0.5, 0.534, 0.563, 0.592, 0.597, 0.62, 0.652, 0.725, 0.791, 0.863, 0.937, 0.937, 0.953],
    [0.385, 0.455, 0.512, 0.557, 0.597, 0.616, 0.636, 0.665, 0.711, 0.791, 0.877, 0.936, 0.998, 0.998, 0.998],
    [0.385, 0.457, 0.514, 0.563, 0.626, 0.663, 0.706, 0.744, 0.803, 0.872, 0.947, 0.977, 1, 1, 1],
    [0.385, 0.457, 0.514, 0.567, 0.646, 0.723, 0.781, 0.829, 0.886, 0.938, 0.994, 0.996, 1, 1, 1],
    [0.385, 0.457, 0.514, 0.573, 0.655, 0.737, 0.812, 0.878, 0.935, 0.967, 1, 1, 1, 1, 1],
    [0.385, 0.457, 0.517, 0.575, 0.657, 0.737, 0.817, 0.889, 0.938, 0.969, 1, 1, 1, 1, 1],
  ],
};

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
  /**
   * Mixing-rate and dissipation constants (calibration). The mixing rate is set against the
   * best fuel consumption of 2.0 L common-rail diesels of the DW10C's time (about 198 g/kWh,
   * BMW N47): with 2 the DW10 preset's best was 216 g/kWh and its burn ended 67 deg after
   * TDC at rated speed; with 3, about 210 and 44 deg (with the preset's wall heat and friction
   * of that time). Against the heat release measured on a BMW N57 the burn then ends within
   * 8 deg of the measured at 1500-4400 rpm (scripts/compare-n57.ts).
   */
  mixing: 3,
  dissipation: 0.3,
  /**
   * Thermal NO: products leave the stoichiometric flame at the adiabatic flame temperature and mix
   * away into the cooler gas in this many times the spray's own mixing time (1 / the mixing rate).
   * Calibration: engine-out NOx at 18 bench points of a BMW N57 (scripts/data), with its measured boost,
   * rail pressure, fuel and burn phasing. A constant time, 0.12 ms, gave too little at low speed and too much above.
   */
  flameMixing: 0.263,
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

/** Top of the speed range: the rev limit, or a mean piston speed of 20 m/s without an ECU. */
export function topRpm(e: EngineConfig): number {
  return e.ecu?.enabled ? e.ecu.revLimit : (20 * 60) / (2 * e.cylinders.stroke);
}

/**
 * Last speed the maps, the change-up points, the performance figures and the routes cover: the rev
 * limit. Switching the ECU off takes the limiter away, not range from the engine: up to `topRpm`, and
 * no less than with it on (racing engines go past 20 m/s, and so does a road engine or two).
 */
export function rangeEnd(e: EngineConfig): number {
  return e.ecu?.enabled ? e.ecu.revLimit : Math.max(topRpm(e), e.ecu?.revLimit ?? 0);
}

/** Crank angle of each cylinder's firing TDC (see layout.ts). */
export const firingOffsets = layoutFiringOffsets;

export function cloneConfig(e: EngineConfig): EngineConfig {
  return JSON.parse(JSON.stringify(e));
}
