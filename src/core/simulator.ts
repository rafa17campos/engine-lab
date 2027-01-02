import { catalystLaw, co2Dissociation, filterLaw, flameKeep, FREEZE_T, hcExtraFraction, dissociatedTemperature, lightOff, M_CO, M_HC1, M_NO2, moleFractions, PorousLaw, porousMassFlow, twcWindow, viscosity, zeldovichRate } from './emissions';
import { cloneConfig, CATALYST_VOLUME_RATIO, COMPRESSOR_CHOKE_FALL, COMPRESSOR_LINE_END, COMPRESSOR_LOW_FLOW_FALL, compressorOf, CompressorData, DEFAULT_DIESEL_INJECTION, DIESEL_BOOST_BY_PEDAL, DIESEL_DATA, RESTRICTOR_CD, RESTRICTOR_LOSS, RESTRICTOR_VOLUME_RATIO, TURBO_DATA, WALL_DATA, DIRECT_INJECTION_ANGLE, EngineConfig, FILTER_VOLUME_RATIO, FUEL_TEMPERATURE, InjectionType, PORT_AIR_SHARE, firingOffsets } from './config';
import { cylinderBanks, hasBanks } from './layout';
import { orificeMassFlow, throttleArea } from './flow';
import { CylinderGeometry, wrapCycle } from './geometry';
import { burnDuration, wiebe, wiebeAngle, wiebeRate } from './models/combustion';
import { chenFlynnFmep } from './models/friction';
import { EcuCommand, ecuCommand, EGR_CRACK, KNOCK, KnockControl, lookup1D, railPressureAt } from './ecu';
import { adiabatic, HeatTransferModel, woschni } from './models/heatTransfer';
import { ignitionDelayDegrees } from './models/ignition';
import { autoignitionDelay } from './models/knock';
import { FUELS } from './thermo/fuels';
import { GasModel, MixtureState } from './thermo/mixture';
import { I_CO, I_CO2, I_FUEL, I_N2, I_O2, NS, R_UNIVERSAL } from './thermo/species';
import { Valve } from './valves';

/*
 * The engine is a network of gas volumes (fixed-state reservoirs, plenums and
 * cylinders) joined by flow restrictions (throttle, valves, tailpipe). Each
 * non-reservoir volume stores its species masses and absolute internal energy;
 * the system of ODEs is integrated in crank angle with classic RK4.
 */

const SLOT = NS + 1; // species masses + U
const CONN_ACC = 3; // per connection: mass, enthalpy, fuel mass (time integrals)
const CYL_ACC = 4; // per cylinder: gross work, pumping work, wall heat, fuel moles burned
const ACC_W_GROSS = 0, ACC_W_PUMP = 1, ACC_Q = 2, ACC_BURN = 3;

type NodeKind = 'reservoir' | 'plenum' | 'cylinder';

interface Node {
  kind: NodeKind;
  name: string;
  /** Index of the state slot (non-reservoirs). */
  slot: number;
  volume?: number;
  cylinder?: number;
  /** Fixed state for reservoirs. */
  fixed?: { p: number; T: number; Y: Float64Array };
  /** Heat exchanger to a coolant (e.g. EGR cooler): conductance W/K and coolant temperature. */
  heat?: { ua: number; T: number };
  /**
   * Convective loss to a pipe wall at temperature Tw (exhaust ports, manifold, downpipe):
   * Dittus-Boelter with the flow of connection `link`, times `boost` for pulsating flow.
   */
  /** Pipe wall heat loss; the flow is that of `link`, plus `link2` (the wastegate, beside the turbine) if any. */
  wall?: { area: number; D: number; Tw: number; link: number; link2?: number; boost: number };
  /** Intake port of cylinder `cyl` in the head: its walls warm the charge on its way in. */
  port?: { cyl: number };
  /**
   * Segment of a runner: the flow states of the links at its two ends (next to a valve, its one
   * link twice), the connections there, and its section and length.
   */
  pipe?: { links: [number, number]; ends: [number, number]; area: number; length: number };
}

interface Connection {
  name: string;
  a: number;
  b: number;
  /** Effective area (Cd included) at a global crank angle (quasi-steady orifices). */
  area: (theta: number) => number;
  /**
   * A venturi rather than a sharp orifice (an air restrictor): its diffuser gives back this
   * share of the drop to the throat, so the throat sits lower than the pressure behind it and
   * goes sonic with the pressure behind only a few % down.
   */
  venturi?: number;
  /**
   * Pipe element with gas inertia: its mass flow is a state integrated from the
   * momentum equation instead of a quasi-steady orifice relation.
   */
  inertia?: {
    index: number;
    area: number;
    dx: number;
    diameter: number;
    /**
     * Junction loss coefficients (on the pipe's dynamic pressure) for flow a->b and b->a:
     * where a runner meets a plenum the gas expands suddenly (K ~ 1) or enters (bellmouth
     * ~0.1, sharp edge ~0.5). They damp the pipe resonances as in real manifolds.
     */
    minorLoss?: { forward: number; reverse: number };
  };
  /** Porous element (catalyst monolith, particulate filter) instead of an orifice. */
  porous?: PorousLaw;
  /** Turbine: forward flow gives up its isentropic expansion work times the turbine efficiency. */
  turbine?: boolean;
}

/**
 * Lumped segments in each intake and exhaust runner (coarse acoustic discretisation). Against 32
 * in both, the filling of the naturally aspirated presets is off by 0.6-1.8 % rms (4 % in the
 * RA121E); with 4 and 4 by 0.9-2.8 %, and 8 in the exhaust as well costs more than it gains.
 * They are the most a runner has: see INTAKE_SEGMENT_MIN.
 */
export const INTAKE_SEGMENTS = 8;
export const EXHAUST_SEGMENTS = 4;
/**
 * Shortest segments, m: a runner too short for that many takes fewer. At 800 rpm the shortest step there
 * is carries a wave about as far as PIPE_ACCURACY allows in these. In ones of 5 to 10 mm it carried it too
 * far: the filling came out 3 to 10 % short, and below that the run blew up. An intake of 10 mm, one
 * segment shorter than this, still fills 3 % short there.
 */
const INTAKE_SEGMENT_MIN = 0.0135;
const EXHAUST_SEGMENT_MIN = 0.02;
/** Segments of a runner `length` long, m: `most` unless they would be shorter than `shortest`. */
const segmentsOf = (length: number, most: number, shortest: number) => Math.min(most, Math.max(1, Math.floor(length / shortest + 1e-9)));
/** Whether a runner of this engine is too short for all its segments. */
export function shortRunners(e: EngineConfig): boolean {
  const inL = e.intake.runnerLength ?? 0, exL = e.exhaust.runnerLength ?? 0;
  return (inL > 0 && segmentsOf(inL, INTAKE_SEGMENTS, INTAKE_SEGMENT_MIN) < INTAKE_SEGMENTS)
    || (exL > 0 && segmentsOf(exL, EXHAUST_SEGMENTS, EXHAUST_SEGMENT_MIN) < EXHAUST_SEGMENTS);
}
/** Passes to settle a valve's flow with the pressure of the gas arriving at it: two leave it within 0.1 %. */
const VALVE_PASSES = 2;
/** Reynolds number where 0.0199 Re^0.8 comes down to the laminar 3.66 in a pipe. */
const LAMINAR_PIPE = Math.pow(3.66 / 0.0199, 1.25);
const PIPE_FRICTION = 0.02; // Darcy friction factor
/** Intake runner leaving the plenum through a bellmouth; flow back into the plenum expands. */
const INTAKE_RUNNER_ENTRY = { forward: 0.1, reverse: 1 };
/** Exhaust runner discharging into the collector (merge, partly expanding); reverse is an entry. */
const EXHAUST_RUNNER_EXIT = { forward: 0.6, reverse: 0.5 };
/** Air box volume per unit of displacement, and the filter's pressure drop at rated flow (Pa). */
const AIRBOX_VOLUME_RATIO = 4;
const AIR_FILTER_DROP = 2500;
const AIRBOX_RATED_PISTON_SPEED = 20;
/** Exhaust wall temperatures, K: ports and manifold (part water-cooled), and downpipe. */
const EXHAUST_RUNNER_WALL_T = 600;
const EXHAUST_PIPE_WALL_T = 700;
/**
 * Two banks (V or boxer): each bank's runners end in its own collector, a share of the exhaust
 * volume, and the two downpipes (tailpipe diameter) join the rest of it in a Y this far away, m.
 */
const BANK_COLLECTOR_SHARE = 0.25;
const BANK_PIPE_LENGTH = 0.4;
/**
 * Multiplier on Dittus-Boelter for the exhaust walls. Lumped walls and lumped flow make the
 * raw correlation too strong; 0.6 loses ~9 % of the fuel energy before the catalyst and gives
 * ~830 °C at 3000 rpm and ~910 °C at 5000 rpm full load on a 2 L, as on real engines.
 */
const EXHAUST_HEAT_BOOST = 0.6;
/**
 * Intake ports: the length of port in the head, per valve (m), and its wall temperature (K; the
 * coolant's 90-105 degC plus the metal's gradient, the valve itself being hotter). The charge
 * picks up heat there with Zapf's correlation for flow into the cylinder, Nu = 0.214 Re^0.68
 * (1 - 0.765 lift/diameter), on the valve diameter (Zapf, MTZ 1969; as used in cycle codes).
 */
const INTAKE_PORT_LENGTH = 0.1;
const INTAKE_PORT_WALL_T = 400;
/** O2 mass fraction of fresh air. */
const AIR_O2_MASS_FRACTION = 0.2329;

/** Combustion bookkeeping of one cylinder for the current cycle (discrete state). */
interface CylinderCycle {
  ivc?: { p: number; T: number; V: number; mass: number; masses: Float64Array; U: number; residual: number };
  spark?: { start: number; duration: number; nFuel: number; nu: Float64Array; burnedInstantly: boolean };
  knockIntegral: number;
  knockOnset?: number;
  knockEndGas?: number;
  spark0?: { p: number; T: number };
  /** Pollutant formation in this cylinder's burned gas, from spark to exhaust opening. */
  emis?: {
    /** Mole fractions of the fully burned charge and its total moles. */
    x: Float64Array;
    n: number;
    /** Unburned fuel left by the reaction (too rich, or incomplete burn), mol. */
    fuelLeft: number;
    nNO: number;
    /** CO mole fraction frozen as the burned gas cooled through FREEZE_T. */
    xCO?: number;
    TbMax: number;
    xCOAtMax: number;
  };
  /** Diesel injection and combustion of this cycle. */
  diesel?: DieselCycle;
  /** Diesel: fuel moles this cylinder burned last cycle (normalises the burned-fraction trace). */
  dieselBurnedPrev?: number;
  /** O2 trapped at the last intake closing, mol (sizes the direct injection). */
  o2AtIvc?: number;
  /**
   * CO2 mass fraction of this cylinder's burned gas, taken at exhaust opening after a cycle
   * that burned: the reference for the residual fraction at the next intake closing.
   */
  burnedCO2?: number;
  pMax: number;
  pMaxAngle: number;
  /**
   * Combustion of the previous charge, kept when the intake closes: with an intake that
   * closes before BDC (Miller) that happens inside the recorded cycle, after the burn.
   */
  last?: { spark?: CylinderCycle['spark']; knockIntegral: number; knockOnset?: number; knockEndGas?: number };
}

/** Diesel injection and combustion state of one cylinder for the current cycle. */
interface DieselCycle {
  /** Injection window (local crank angles), rail pressure (Pa), fuel flow (kg/s), spray velocity (m/s), fuel to inject and injected so far (kg). */
  soi: number;
  eoi: number;
  rail: number;
  rate: number;
  velocity: number;
  mFuel: number;
  injected: number;
  /** Ignition-delay integral, ignition angle and the delay in degrees. */
  delayIntegral: number;
  ignition?: number;
  /** Fuel moles burned in the premixed spike (what was injected before ignition). */
  nPremixed: number;
  premixedDuration: number;
  /** Turbulent kinetic energy of the spray (J) and the resulting mixing frequency (1/s). */
  energy: number;
  mix: number;
  /** Charge state at ignition (for the isentropic unburned-gas temperature). */
  ignitionState?: { p: number; T: number };
  /** Per mole of fuel at the stoichiometric flame: reactant and product moles. */
  flame?: { reactants: Float64Array; products: Float64Array; x: Float64Array; Tad: number };
  /** Fuel moles burned so far, and the burn accumulator at the last step. */
  burned: number;
  accLast: number;
  /** Thermal NO: moles in the hot flame zone, NO there and NO that left it (frozen). */
  hot: number;
  hotNO: number;
  frozenNO: number;
  /** Soot mass, kg, and its peak. */
  soot: number;
  /** Steepest pressure rise, Pa/deg, and the pressure at the last step. */
  maxRise: number;
  pLast: number;
  /** Cumulative burn of cylinder 1 by angle (for CA10/50/90). */
  profile?: { angle: number[]; burned: number[] };
  done: boolean;
}

export interface DieselResult {
  /** Start and end of injection, deg (negative = before TDC). */
  injectionStart: number;
  injectionEnd: number;
  /** Ignition angle (undefined when the charge never ignites) and the ignition delay. */
  ignitionAngle?: number;
  ignitionDelay: number;
  ignitionDelayMs: number;
  /** Share of the fuel burned in the premixed spike. */
  premixedFraction: number;
  /** Steepest pressure rise, Pa/deg. */
  maxPressureRise: number;
  /** Fuel injected per cylinder per cycle, kg. */
  fuelPerStroke: number;
  /** Rail pressure at this speed and fuel, Pa. */
  railPressure: number;
  /** Peak adiabatic temperature of the stoichiometric flame, K. */
  flameTemperature: number;
  /**
   * Lambda in the cylinder: the oxygen trapped at intake closing over the fuel injected
   * (Infinity without fuel). Richer than the overall one when boost air blows through to the
   * exhaust (the EGR valve open with the intake above the exhaust), which the air-flow meter
   * counts as air the engine took in.
   */
  trappedLambda: number;
}

/** Integration steps tried in order (deg); each divides 1 deg so the trace stays on whole degrees. */
const STEP_CHOICES = [0.5, 0.25, 0.2, 0.125, 0.1, 0.05];
/** Longest step in time, s: 0.5 deg diverged at 83 us (1000 rpm) on turbocharged petrol engines. */
const MAX_STEP_TIME = 60e-6;
/**
 * The runners set a limit of their own: the highest frequency of a row of segments `dx` long is
 * 2a/dx, and the fourth-order Runge-Kutta stays stable up to a step of 2*sqrt(2) over it. Fastest
 * waves to allow for, m/s: in the intake, the burned gas blown back at the overlap (about 1000 K);
 * in the exhaust, the blowdown (about 1900 K).
 */
const PIPE_STABILITY = Math.SQRT2;
/**
 * And for accuracy: how far a wave may travel in a step, in segments. Up to here the filling is
 * within 0.25 % of that of a 0.1 deg step (all presets, 1000 to 9000 rpm, two pedals; one point in 174 at
 * 1 %); at 0.6 to 1.1 it was 2 % off on average and up to 6 (the turbo engines below 1500 rpm, the
 * racing ones below 5000).
 */
const PIPE_ACCURACY = 0.4;
const INTAKE_WAVE_SPEED = 650;
const EXHAUST_WAVE_SPEED = 850;

/** Longest step in time for this engine, s, with waves crossing `travel` segments in one. */
function maxStepTime(e: EngineConfig, travel: number, intakeSegments: number, exhaustSegments: number): number {
  const inL = e.intake.runnerLength ?? 0, exL = e.exhaust.runnerLength ?? 0;
  let t = MAX_STEP_TIME;
  if (inL > 0) t = Math.min(t, (travel * inL) / intakeSegments / INTAKE_WAVE_SPEED);
  if (exL > 0) t = Math.min(t, (travel * exL) / exhaustSegments / EXHAUST_WAVE_SPEED);
  return t;
}

/** Integration step (deg) at `omega` deg/s. */
function stepFor(omega: number, longest: number): number {
  return STEP_CHOICES.find((h) => h / omega <= longest) ?? STEP_CHOICES[STEP_CHOICES.length - 1];
}
/** Knock control's search and the quick step count a point as settled at this many times the tolerance. */
const LOOSE_TOLERANCE = 5;
/**
 * EGR loop, integral action once a cycle with the gain scheduled on the valve's own response:
 * the flow through it goes with its opening, so the rate per unit of opening is about
 * rate/opening, from 0.1 near level pressures to 2 and more against a deep intake vacuum.
 * Each cycle takes out this share of the error through that slope (at least `minSlope`,
 * when nothing or reverse flow goes through yet): a fixed gain was either slow at the one
 * end or oscillated at the other.
 *
 * Nothing drives the gas when the intake is above the exhaust (boost over the back pressure):
 * an open valve then lets boost air through to the exhaust, which the air-flow meter counts as
 * air the engine took in. A net flow backwards over a cycle shuts the valve, and it stays shut
 * until the mean exhaust pressure is `reopen` times the intake's.
 *
 * A diesel's intake throttle makes that difference when the turbo does not (every diesel with
 * cooled EGR since Euro 4 has one): with the valve wide open and the rate still short, or the
 * valve shut for want of pressure, it closes, its area falling as e^-u with u up by
 * `throttle` per unit of rate missing each cycle (less while it hunts), to `throttleMax` at
 * most (3 % of the area);
 * with the rate over the target it opens again before the valve closes. With the valve shut it
 * is only worth it if the intake can come down enough to open it before the air runs out at the
 * smoke limit; if not, the throttle lets go, and starts again only with `start` of the target
 * to spare. That is a diesel without variable geometry; one with it has EGR_VANES.
 */
const EGR_CONTROL = { share: 0.5, minSlope: 0.1, reopen: 1.03, throttle: 4, throttleMax: 3.5, start: 0.25 };

/** The turbine actuator's position fully open, vanes and then wastegate: a cap there caps nothing. */
const VGT_FULLY_OPEN = 2;

/**
 * The EGR loop of a diesel with variable geometry: the valve, then the vanes, then the intake
 * throttle, let go in the reverse order. The vanes are what holds the exhaust above the intake in
 * such engines: over the part load of a BMW N57 (US EPA test data package, 2018, 207 steady points)
 * the exhaust manifold is 0.2 to 0.35 bar above the intake's, with EGR up to 20 bar of BMEP, the
 * vanes 65 to 90 % closed and the intake throttle open. Closing them raises the boost too, so the
 * loop may take it over what the pedal asks for, up to `margin`, and never over the full-pedal
 * map, the most the ECU asks of the turbo at that speed (a calibrated map can leave it more room than the pedal does: see boostAsked); the throttle comes in when that is spent, and only to spend the extra boost.
 *
 * The numbers are the loop's own, no engine's (the margin is about that pressure difference): from
 * trying it on the DW10 at 1500 to 3050 rpm and 0.35 to 0.85 pedal, for the EGR it gets and for it to settle.
 */
const EGR_VANES = {
  /** Boost over the pedal's, Pa: none for a target of `marginFrom` or less, all of it `marginOver` above that. */
  margin: 0.3e5,
  marginFrom: 0.03,
  marginOver: 0.05,
  /** With less than this to gain, Pa, the vanes and the throttle are left to the boost. */
  worthwhile: 1e3,
  /**
   * Share of the error the valve takes out each cycle (EGR_CONTROL.share is the other engines'): the
   * boost control moves the vanes meanwhile, and at 0.25 and 0.5 the two chased each other (1750 rpm,
   * 0.56 pedal), the slower the more. Under 1, since the spare air answers the valve more than the rate does.
   */
  valve: 0.75,
  /** The valve is kept this far open while the loop tries. */
  crack: EGR_CRACK,
  /** Valve opening from which the vanes help, and under which they and the throttle let go. */
  wide: 0.95,
  ample: 0.8,
  /** EGR rate missing from which they help, and the target under which it is counted against this one. */
  short: 0.01,
  leastTarget: 0.1,
  /** Spare air at the smoke limit (relative) under which the vanes close more slowly. */
  spare: 0.1,
  /** Pressure over which the vanes slow down before the ceiling and the throttle before the boost target, Pa. */
  band: 1e4,
  /** Vanes, per cycle: the most they close; what they open when let go; and what they open per Pa of boost over the ceiling, up to `close`. */
  close: 0.1,
  open: 0.03,
  openPerPa: 1e-5,
  /** The cap is taken away once the boost control holds the vanes this much under it. */
  clear: 0.1,
  /** Vanes with nothing left to close. */
  shut: 0.02,
  /** Throttle (the u of EGR_CONTROL): most it moves in a cycle after the extra boost, and what it opens in one. */
  throttle: 0.5,
  throttleOpen: 0.1,
  /** Extra boost with which there is none left to spend in the throttle, Pa. */
  level: 3e3,
  /** Cycles in a row with everything spent and less than this share of the target before it gives up. */
  patience: 15,
  little: 0.5,
  /** Share of the margin it gives back each cycle then, and how far the EGR target or the boost asked for (Pa) has to move for it to try again. */
  giveUp: 0.1,
  retry: 0.02,
  retryBoost: 1e4,
};

/** What the EGR loop of a diesel with variable geometry holds between cycles (see EGR_VANES). */
interface EgrVanes {
  /** The most the boost control may open the vanes (0 closed, 1 open, up to 2 the wastegate too). */
  cap: number;
  /** Share of the boost margin it still uses: 1 trying, 0 given up. */
  hope: number;
  /** The EGR target and the boost asked for, Pa, it is trying, or gave up, at. */
  asked: number;
  boost: number;
  /** Cycles in a row with everything spent and little EGR for it. */
  spent: number;
}
const idleEgrVanes = (): EgrVanes => ({ cap: VGT_FULLY_OPEN, hope: 1, asked: 0, boost: 0, spent: 0 });

/** Cycles `run` allows by default before giving up on a steady state (as the Rust core). */
/** A run still settling steadily may go on past its cycle limit, up to this many times it. */
export const EXTEND_FACTOR = 4;
/** "Steadily": its worst settling criterion shrank below this share over the last 10 cycles. */
export const EXTEND_DECAY = 0.98;

export function defaultMaxCycles(e: EngineConfig): number {
  const knockSearch = !!e.ecu?.enabled && !FUELS[e.fuel.id]?.compressionIgnition && !!e.ecu.knockControl;
  return e.turbo?.enabled ? (knockSearch ? 300 : 200) : knockSearch ? 120 : 40;
}

export interface SimulationOptions {
  /**
   * Integration step, deg. Must divide 1. Default: 0.5, shorter at low rpm (see maxStepTime): long
   * enough to be quick but stable while a run settles, and accurate from there to the end (`refine`).
   */
  step?: number;
  /**
   * End a run on the accurate step (default). Cycles as they come (`step`) go on the stable one, so
   * a run that only settles where they start leaves it out, not to begin with a jump.
   */
  refine?: boolean;
  /** How far a wave may travel in an accurate step, in runner segments (default PIPE_ACCURACY). */
  waveTravel?: number;
  /** Segments in each intake runner (default INTAKE_SEGMENTS). A warm start needs the same number. */
  intakeSegments?: number;
  /**
   * Share of the turbo rotor's inertia to run with (default 1). For steady points only: a light rotor
   * gets to its speed in fewer cycles, and where it settles is the balance of the turbine's work and
   * the compressor's, which the inertia is not part of (it only sets how the speed ripples in a cycle).
   * It can tip which of two steady states an engine at low speed ends in, and too light a rotor
   * makes the boost control hunt.
   */
  rotorInertia?: number;
  maxCycles?: number;
  minCycles?: number;
  tolerance?: number;
  /** Record a 1-deg trace of cylinder 1 for the final cycle. */
  trace?: boolean;
  /** Gas state (from `stateSnapshot`) of a nearby operating point, to converge faster. */
  warmStart?: WarmStart;
  /** Cycle-by-cycle run (pedal steps, accelerations): knock control acts like a real one. */
  transient?: boolean;
  /** Rust core only: adaptive step (Dormand-Prince 5(4)) with this relative tolerance. */
  adaptive?: number;
  /** Rust core only: largest adaptive step, deg (default 3). */
  maxStep?: number;
  /** Called after every cycle of `run` with the cycles so far (live progress of a slow point). */
  onCycle?: (log: SettleLog) => void;
}

/**
 * How a point settled, cycle by cycle (`run` only): what the convergence test watches,
 * so a point that is slow or never settles can say why.
 */
export interface SettleLog {
  /** Net indicated mean effective pressure, Pa. */
  imep: number[];
  /** Air taken in per cycle, kg. */
  air: number[];
  /** Turbo shaft speed, rpm, and wastegate (or vane) actuator opening, 0..1. */
  turboSpeed?: number[];
  wastegate?: number[];
  /** Knock control's spark retard, deg. */
  knockRetard?: number[];
}

/** Share of the target boost the pedal asks for (0 in the first half of a petrol engine's pedal; a diesel's, by its own curve). */
export function boostDemand(e: EngineConfig): number {
  const pedal = e.operating.throttle;
  if (FUELS[e.fuel.id].compressionIgnition) return lookup1D(DIESEL_BOOST_BY_PEDAL, pedal);
  return Math.min(Math.max((pedal - TURBO_DATA.pedalSplit) / (1 - TURBO_DATA.pedalSplit), 0), 1);
}

/** How far a diesel's pedal is into its last stretch, where it asks for all the engine can give, 0..1. */
function dieselFullPedal(pedal: number): number {
  return Math.min(Math.max((pedal - DIESEL_DATA.fullPedalFrom) / (DIESEL_DATA.fullPedalTo - DIESEL_DATA.fullPedalFrom), 0), 1);
}

export interface WarmStart {
  /** The volumes the state is of, in order (see `layout`): only an engine with the same ones starts from it. */
  layout: string;
  gas: number[];
  temperatures: number[];
  /** Turbocharger state: compressor pressure ratio and wastegate opening. */
  turbo?: { omega: number; actuator: number; integral: number; flow: number };
  /** ECU: knock retard, measured charge and what the EGR loop holds, so a nearby point starts from them. */
  ecu?: { retard: number; charge?: number; egrValve?: number; egrThrottle?: number; egrVanes?: EgrVanes };
  /** Wall temperature, K (where the heat balance sets it). */
  wallT?: number;
}

export interface CycleTrace {
  theta: number[];
  volume: number[];
  pressure: number[];
  temperature: number[];
  /** Combustion progress of this cycle's charge (Wiebe mass fraction burned, 0 before the spark). */
  burned: number[];
  /** Share of the gas in the cylinder that is combustion products (residuals, EGR, this cycle's burn). */
  burnedGas: number[];
  liftIntake: number[];
  liftExhaust: number[];
  flowIntake: number[];
  flowExhaust: number[];
  heatLoss: number[];
  intakePressure: number[];
  exhaustPressure: number[];
  tailpipeFlow: number[];
  /** Pressure in the runner next to the intake / exhaust valve (or the plenum without runners). */
  intakePortPressure: number[];
  exhaustPortPressure: number[];
  /** Sum of all exhaust-valve mass flows (sound source). */
  exhaustValveFlowTotal: number[];
}

export interface TrappedState {
  masses: number[];
  U: number;
  T: number;
  p: number;
  V: number;
  theta: number;
}

export interface PollutantSet {
  co: number;
  hc: number;
  nox: number;
  /** Particulate matter (soot), modelled for diesel only. */
  pm?: number;
}

export interface Emissions {
  /** Specific emissions, g/kWh of brake work (Infinity when there is none). */
  engineOut: PollutantSet;
  tailpipe: PollutantSet;
  /** Engine-out concentrations in the exhaust, ppm by volume (HC as C1). */
  ppm: PollutantSet;
  co2: number;
  /** Grams per cycle (the specific figures above have no meaning at idle or overrun). */
  grams: { engineOut: PollutantSet; tailpipe: PollutantSet };
  catalyst?: { conversion: PollutantSet; lightOff: number };
  /** Selective catalytic reduction of NOx (diesel, with urea): conversion share. */
  scr?: { conversion: number };
  /** Mean pressure drops over the cycle, Pa. */
  pressureDrop: { catalyst: number; filter: number };
  lambda: number;
}

export interface TurboResult {
  /** Shaft speed, rpm. */
  speed: number;
  /** Compressor tip speed, m/s. */
  tipSpeed: number;
  /** Boost (compressor outlet, gauge) and the boost the controller aims for, Pa. */
  boost: number;
  target: number;
  /** Wastegate opening and vane opening (variable geometry only), 0..1. */
  wastegate: number;
  vanes?: number;
  compressorEfficiency: number;
  /** Flow coefficient m/(rho1 U D^2) relative to the choke value (1 = choked). */
  chokeShare: number;
  /** Pressure at the compressor inlet, Pa: ambient, or less behind an air restrictor. */
  inletPressure: number;
  /** Air temperature after the compressor and after the intercooler, K. */
  compressorOutletT: number;
  chargeT: number;
  /** Mean power of the turbine to the shaft (bearing friction taken off) and of the compressor, W. */
  turbinePower: number;
  compressorPower: number;
  /** Mean exhaust manifold pressure above ambient (what the pistons push against), Pa. */
  exhaustBackpressure: number;
}

export interface CycleResult {
  rpm: number;
  throttle: number;
  cycles: number;
  converged: boolean;
  /** Cycle by cycle, how the point settled (`run` only). */
  settling?: SettleLog;
  displacement: number;
  imepGross: number;
  imepNet: number;
  pmep: number;
  fmep: number;
  bmep: number;
  torque: number;
  power: number;
  airPerCycle: number;
  fuelPerCycle: number;
  volumetricEfficiency: number;
  trappedMass: number;
  trappedFuel: number;
  residualFraction: number;
  indicatedEfficiency: number;
  brakeEfficiency: number;
  bsfc: number;
  pMax: number;
  pMaxAngle: number;
  burnDuration: number;
  ca10: number;
  ca50: number;
  ca90: number;
  /** Mass fraction burned when the exhaust valve opens (below ~0.9 the burn is too slow). */
  burnedAtExhaustOpen: number;
  meanPistonSpeed: number;
  sparkAngle: number;
  knock: { occurs: boolean; onsetAngle?: number; endGasFraction?: number; integral: number };
  /** What the ECU commanded for this point (when it is enabled). */
  /** What the ECU decided, and where its EGR loop left the valve (share of the configured opening). */
  /** egrThrottle: how far a diesel's intake throttle is closed for EGR, as the share of its area taken away. */
  ecu?: EcuCommand & { knockSettled: boolean; fuelCut: boolean; egrValve?: number; egrThrottle?: number };
  meanIntakePressure: number;
  meanExhaustTemperature: number;
  /** Mean gas temperature in the intake manifold (after the throttle and any intercooler), K. */
  meanIntakeTemperature: number;
  /** Hottest mean cylinder gas over the cycle, and hottest burned gas behind the flame (spark engines; 0 otherwise), K. */
  peakGasTemperature: number;
  peakBurnedTemperature: number;
  /** Mean temperature of the cylinder walls in this cycle, K. */
  wallTemperature: number;
  emissions: Emissions;
  /** Recirculated exhaust as a fraction of fresh air plus recirculated gas (by mass). */
  egrRate: number;
  turbo?: TurboResult;
  diesel?: DieselResult;
  energy: {
    fuel: number;
    brake: number;
    friction: number;
    pumping: number;
    wallHeat: number;
    /** Heat removed by the EGR cooler. */
    coolerHeat: number;
    /** Heat lost through the exhaust pipe walls (part of the exhaust share). */
    exhaustPipeHeat: number;
    exhaust: number;
    /** (H_in - H_out - W - Q) / fuel energy: first-law closure of the converged cycle. */
    closureError: number;
    massClosureError: number;
  };
  lhv: number;
  trapped: TrappedState;
  trace?: CycleTrace;
}

export function heatTransferModel(e: EngineConfig): HeatTransferModel {
  return e.heatTransfer.model === 'woschni' ? woschni(e.heatTransfer.multiplier) : adiabatic;
}

/**
 * Local crank angle where a cylinder takes new cam phaser positions: mid-expansion, both
 * valves shut, so no valve event is skipped or met twice when the cams move.
 */
const CAM_LATCH_ANGLE = 90;

/** How far past its spark angle a cylinder still fires late when the spark moves earlier, deg. */
const LATE_SPARK_WINDOW = 45;

/** The same for a diesel's start of injection, deg. */
const LATE_INJECTION_WINDOW = 45;

function crossed(a: number, b: number, target: number): boolean {
  // Is target + 720 k inside (a, b] for some integer k?
  const k = Math.ceil((a - target) / 720);
  const t = target + 720 * k;
  return t > a - 1e-9 && t <= b + 1e-9 && !(Math.abs(t - a) < 1e-9);
}

export class EngineSimulator {
  readonly gas: GasModel;
  readonly geom: CylinderGeometry;
  readonly intakeValve: Valve;
  readonly exhaustValve: Valve;
  readonly offsets: number[];
  readonly nodes: Node[] = [];
  readonly connections: Connection[] = [];
  readonly heat: HeatTransferModel;
  omega: number; // deg/s
  /** Wall temperature, K: fixed, or from the heat balance after each cycle (see WALL_DATA). */
  private wallT: number;
  private meanWallArea: number;
  meanPistonSpeed: number;
  h: number;
  /** The simulator's own copy: the ECU and transients change its operating point and settings. */
  readonly config: EngineConfig;
  readonly nSlots: number;
  readonly cylNodes: number[] = [];
  readonly intakeNode: number;
  readonly exhaustNode: number;
  readonly throttleConn: number;
  /** Where fresh charge enters the gas network (air filter): the mass and energy balances are taken here. */
  readonly inletConn: number;
  readonly tailpipeConn: number;
  /** Connections of the aftertreatment elements, and their crank-angle-summed pressure drops. */
  private readonly porousConn: { catalyst?: number; filter?: number } = {};
  private dpSum = { catalyst: 0, filter: 0 };
  /** Crank-angle sums of exhaust plenum temperature and intake plenum pressure, for cycle means. */
  private meanSum = { exhaustT: 0, intakeP: 0, exhaustP: 0, intakeT: 0 };
  /** Hottest mean cylinder gas and burned zone this cycle, K. */
  private gasPeak = 0;
  private burnedPeak = 0;
  /** Pollutants leaving the cylinders this cycle, mol: NO, CO; and total burned-gas moles. */
  private emisSum = { no: 0, co: 0, gas: 0, fuelLeft: 0, soot: 0 };
  /** Diesel state of cylinder 1's last finished cycle (for the results). */
  private dieselLast?: DieselCycle;
  readonly egrConn: number = -1;
  /** Volume between an air restrictor and the compressor (-1: none); kept last of the slots. */
  private readonly restrictorNode: number = -1;
  readonly intakePortNode: number[] = [];
  readonly exhaustPortNode: number[] = [];
  readonly nInertial: number;
  readonly intakeConn: number[] = [];
  readonly exhaustConn: number[] = [];
  readonly y: Float64Array;
  readonly cyc: CylinderCycle[];
  theta = -180;

  private readonly accBase: number;
  private readonly cylAccBase: number;
  private readonly nodeHeatAcc: number;
  /** Accumulators of the fuel injected into the cylinders this cycle: mass, enthalpy. */
  private readonly injAcc: number;
  private readonly injection: InjectionType;
  /** Compression ignition (diesel): fuel injected near TDC, burned by autoignition and mixing. */
  readonly diesel: boolean;
  /** Equivalence ratio the engine runs at (diesel: set by the pedal). */
  phi: number;
  /** Peak stoichiometric flame temperature seen this cycle (diesel), K. */
  private flamePeak = 0;
  /**
   * Turbocharger state, updated between cycles: compressor pressure ratio, boost control
   * actuator, the boost asked for and the resulting temperatures. The actuator is one
   * number: with variable geometry 0..1 opens the vanes and 1..2 the wastegate; with a
   * fixed turbine 0..1 is the wastegate.
   */
  private readonly turboState?: {
    vgt: boolean; targetP: number; nozzleArea: number; wastegateArea: number;
    /** Rotor inertia (kg m^2), bearing friction coefficient (W s^2), wheel tip radii (m). */
    J: number; kb: number; rc: number; rt: number;
    /** Shaft speed (rad/s), boost controller output and its integral part. */
    omega: number; actuator: number; integral: number;
    /** Compressor tip speed (m/s), compressor outlet and intercooler outlet temperatures. */
    U: number; T2: number; T3: number;
    /** Compressor mass flow, smoothed (kg/s), and the efficiency it gives. */
    flow: number; eta: number;
    /** Work the compressor puts into each kg of air at its speed and flow, J/kg. */
    work: number;
    /** The compressor's kind and size, and the pressure at its inlet (Pa: ambient, or behind a restrictor). */
    comp: CompressorData; p1: number;
    /** Turbine and compressor energy accumulated this cycle, at the last step. */
    eT: number; eC: number;
  };
  /** Accumulators of the turbine work and the compressor work this cycle. */
  private readonly turbineAcc: number;
  private readonly compressorAcc: number;
  private readonly inletNode: number;
  /** Accumulator of the heat lost through the exhaust pipe walls this cycle. */
  private readonly exhaustHeatAcc: number;
  /** Direct injection: fuel per cylinder per cycle, kg, set from the previous cycle's air. */
  private directFuel?: number;
  /** Diesel: fuel per cycle the pedal asks for (all cylinders), kg; none while the fuel is cut. */
  private dieselRequest = 0;
  /** The same through a fuel cut: what the first cycle after it is metered from. */
  private pedalRequest = 0;
  /**
   * Diesel: what full pedal asks for is set by the engine as configured (its boost and smoke
   * limit), not by the ECU's maps: like a real ECU's driver's-wish map, the pedal asks for a
   * quantity of fuel, and the smoke limiter (and the boost) only cap what it gets. Otherwise a
   * leaner smoke limit at full pedal would take fuel away at every pedal. The boost goes with it:
   * see `boostAsked`.
   */
  private pedalBoost = 0;
  private pedalFuelPerAir = 0;
  /** Fuel mass per kg of fresh air at the configured equivalence ratio. */
  private fuelPerAir: number;
  /** Throttle opening area, m^2 (follows the pedal). */
  private throttleA = 0;
  /** ECU state: knock control, the charge it measured last cycle and its last command. */
  private ecu?: { knock: KnockControl; charge?: number; last?: EcuCommand };
  /** Rev limiter: no fuel this cycle. */
  fuelCut = false;
  /**
   * Torque intervention (an ECU with its maps on): spark retarded this far from the map's
   * advance, degrees, and the diesel fuel quantity scaled by this. What a gearbox asks the
   * engine for while it changes gear.
   */
  sparkRetard = 0;
  fuelScale = 1;
  private readonly inertialBase: number;
  // per-node scratch (filled by evaluate)
  private readonly T: Float64Array;
  private readonly p: Float64Array;
  private readonly R: Float64Array;
  private readonly gamma: Float64Array;
  private readonly hm: Float64Array;
  private readonly mass: Float64Array;
  /** Density and speed of sound. */
  private readonly rho: Float64Array;
  private readonly sound: Float64Array;
  /** The temperature a volume's whole energy gives, a runner segment's kinetic share included: where the next solve starts. */
  private readonly Ttotal: Float64Array;
  /** Angle at which the arrays above hold the state `y` (NaN: they hold another one). */
  private nodesAt = NaN;
  /** Volume, its rate and the valves of each cylinder at the angle `geoAt`. */
  private readonly geo: { V: number; dV: number; liftIn: number; liftEx: number; areaIn: number; areaEx: number }[];
  private geoAt = NaN;
  /** Bore, m, to the -0.2, for the wall heat. */
  private readonly borePower: number;
  private readonly flows: Float64Array;
  /** Momentum flux of the gas in each runner segment, N. */
  private readonly momentum: Float64Array;
  private readonly qRate: Float64Array;
  private readonly mix: MixtureState = { T: 0, moles: 0, mass: 0, cp: 0, H: 0 };
  private readonly moved = new Float64Array(SLOT);

  private readonly intakeSegments: number;
  private readonly exhaustSegments: number;
  /**
   * What volumes the engine has besides the fixed ones, in the order they are added: cylinders,
   * segments per intake and exhaust runner, then 1 or 0 for catalyst, filter, turbine outlet, EGR
   * cooler, bank collectors and restrictor. Each of those adds a volume, so a count alone could
   * take one for another.
   */
  private readonly layout: string;

  constructor(config: EngineConfig, readonly options: SimulationOptions = {}) {
    this.config = cloneConfig(config);
    const e = this.config;
    this.intakeSegments = segmentsOf(e.intake.runnerLength ?? 0, options.intakeSegments ?? INTAKE_SEGMENTS, INTAKE_SEGMENT_MIN);
    this.exhaustSegments = segmentsOf(e.exhaust.runnerLength ?? 0, EXHAUST_SEGMENTS, EXHAUST_SEGMENT_MIN);
    const fuel = FUELS[e.fuel.id];
    this.gas = new GasModel(fuel);
    this.geom = new CylinderGeometry(e.cylinders.bore, e.cylinders.stroke, e.cylinders.rodLength, e.cylinders.compressionRatio);
    this.borePower = Math.pow(e.cylinders.bore, -0.2);
    this.geo = Array.from({ length: e.cylinders.count }, () => ({ V: 0, dV: 0, liftIn: 0, liftEx: 0, areaIn: 0, areaEx: 0 }));
    this.intakeValve = new Valve(e.intakeValve, 'intake');
    this.exhaustValve = new Valve(e.exhaustValve, 'exhaust');
    this.offsets = firingOffsets(e);
    this.heat = heatTransferModel(e);
    this.omega = e.operating.rpm * 6;
    this.meanPistonSpeed = (2 * e.cylinders.stroke * e.operating.rpm) / 60;
    this.wallT = e.heatTransfer.wallTemperature;
    this.meanWallArea = this.geom.meanWallArea();
    // The integrator is explicit: at low rpm a 0.5 deg step lasts long enough for the
    // smallest volumes (turbocharged ones, short runners) to go unstable, so it is capped in time.
    this.h = options.step ?? stepFor(this.omega, maxStepTime(e, PIPE_STABILITY, this.intakeSegments, this.exhaustSegments));

    const amb = e.ambient;
    this.diesel = !!fuel.compressionIgnition;
    this.injection = this.diesel ? 'direct' : e.fuel.injection ?? 'vapour';
    // Diesel: equivalenceRatio is the smoke limit; the pedal asks for fuel (see meterDirectFuel).
    this.phi = e.fuel.equivalenceRatio;
    const premixed = this.gas.freshCharge(this.phi);
    const air = this.gas.freshCharge(0);
    // What comes in through the throttle: air only with direct injection.
    const fresh = this.injection === 'direct' ? air : premixed;
    // Port injection: the air gives up part of the evaporation heat before it reaches the cylinder.
    this.fuelPerAir = ((this.phi * air[I_O2]) / this.gas.molarMass[I_O2] / this.gas.stoichO2()) * this.gas.molarMass[I_FUEL];
    this.pedalFuelPerAir = this.fuelPerAir;
    this.pedalBoost = e.turbo?.enabled ? e.turbo.boost : 0;
    const inletT = this.injection === 'port' ? this.cooledTemperature(fresh, amb.temperature, (e.fuel.airShare ?? PORT_AIR_SHARE) * fresh[I_FUEL] * fuel.latentHeat) : amb.temperature;
    let slot = 0;
    const add = (n: Omit<Node, 'slot'>) => {
      this.nodes.push({ ...n, slot: n.kind === 'reservoir' ? -1 : slot++ });
      return this.nodes.length - 1;
    };
    const inlet = add({ kind: 'reservoir', name: 'inlet', fixed: { p: amb.pressure, T: inletT, Y: fresh } });
    this.inletNode = inlet;
    const outlet = add({ kind: 'reservoir', name: 'outlet', fixed: { p: amb.pressure, T: amb.temperature, Y: air } });
    this.intakeNode = add({ kind: 'plenum', name: 'intake', volume: e.intake.plenumVolume });
    // Air box and filter ahead of the throttle, sized like production intakes: about 2.5 kPa
    // of pressure drop at the air flow of a mean piston speed of 20 m/s.
    const vdTotal = this.geom.displaced * e.cylinders.count;
    const ratedFlow = (vdTotal * AIRBOX_RATED_PISTON_SPEED) / (4 * e.cylinders.stroke);
    const filterA = ratedFlow / Math.sqrt((2 * (e.intake.filterDrop ?? AIR_FILTER_DROP)) / 1.18);
    const airbox = add({ kind: 'plenum', name: 'airbox', volume: AIRBOX_VOLUME_RATIO * vdTotal });
    const banked = hasBanks(e);
    const bankOf = cylinderBanks(e);
    const bankV = banked ? BANK_COLLECTOR_SHARE * e.exhaust.plenumVolume : 0;
    const mainV = e.exhaust.plenumVolume - 2 * bankV;
    this.exhaustNode = add({ kind: 'plenum', name: 'exhaust', volume: mainV });
    for (let c = 0; c < e.cylinders.count; c++) this.cylNodes.push(add({ kind: 'cylinder', name: `cyl${c + 1}`, cylinder: c }));

    // Runners: small volumes in a row joined by inertial links.
    const inL = e.intake.runnerLength ?? 0, inD = e.intake.runnerDiameter ?? 0.04, nIn = this.intakeSegments;
    const exL = e.exhaust.runnerLength ?? 0, exD = e.exhaust.runnerDiameter ?? 0.035, nEx = this.exhaustSegments;
    const inSegs: number[][] = [], exSegs: number[][] = [];
    for (let c = 0; c < e.cylinders.count; c++) {
      const si: number[] = [], se: number[] = [];
      if (inL > 0) for (let k = 0; k < nIn; k++) si.push(add({ kind: 'plenum', name: `intake-runner`, volume: (Math.PI / 4) * inD * inD * (inL / nIn) }));
      if (exL > 0) for (let k = 0; k < nEx; k++) se.push(add({ kind: 'plenum', name: `exhaust-runner`, volume: (Math.PI / 4) * exD * exD * (exL / nEx) }));
      inSegs.push(si);
      exSegs.push(se);
    }
    const egr = e.egr;
    const egrOn = !!egr && egr.opening > 0;
    // Aftertreatment: exhaust plenum -> catalyst -> filter -> tailpipe. Each substrate holds
    // gas in its open channels, modelled as a volume behind a porous element.
    const at = e.aftertreatment;
    const vd = this.geom.displaced * e.cylinders.count;
    const catV = at?.catalyst ? CATALYST_VOLUME_RATIO * vd : 0;
    const filterV = at?.filter ? FILTER_VOLUME_RATIO * vd : 0;
    const catNode = catV ? add({ kind: 'plenum', name: 'catalyst', volume: 0.8 * catV }) : -1;
    const filterNode = filterV ? add({ kind: 'plenum', name: 'filter', volume: 0.5 * filterV }) : -1;
    const turboOn = !!e.turbo?.enabled;
    const turboOutNode = turboOn ? add({ kind: 'plenum', name: 'turbine-out', volume: 0.5 * vd }) : -1;
    if (turboOn) {
      const vgt = !!e.turbo!.variableGeometry;
      const D = e.turbo!.compressorDiameter;
      const comp = compressorOf(e.turbo!);
      this.turboState = {
        vgt, targetP: amb.pressure + this.boostAsked(e.turbo!.boost), nozzleArea: 0, wastegateArea: 0,
        J: TURBO_DATA.inertia45 * (D / 0.045) ** 5 * (options.rotorInertia ?? 1), kb: comp.bearing * TURBO_DATA.bearingLoss45 * (D / 0.045) ** 2, rc: D / 2, rt: (TURBO_DATA.turbineWheelRatio * D) / 2,
        omega: 0, actuator: 0, integral: 0, U: 0, T2: amb.temperature, T3: amb.temperature, eT: 0, eC: 0, flow: 0, eta: comp.efficiency, work: 0, comp, p1: amb.pressure,
      };
    }
    const cooler = egrOn ? add({ kind: 'plenum', name: 'egr-cooler', volume: 3e-4, heat: { ua: egr!.cooled ? 40 : 0, T: 363 } }) : -1;
    const collectors = banked ? [0, 1].map(() => add({ kind: 'plenum', name: 'exhaust-bank', volume: bankV })) : [];
    const collectorOf = (c: number) => (banked ? collectors[bankOf[c]] : this.exhaustNode);
    // Air restrictor: ambient -> throat -> the duct ahead of the compressor, which draws from it.
    // Outside the engine as the compressor sees it: its slot is the last, left out of the totals.
    const restrictor = turboOn ? e.turbo!.restrictor ?? 0 : 0;
    let ambientNode = -1;
    if (restrictor > 0) {
      ambientNode = add({ kind: 'reservoir', name: 'ambient', fixed: { p: amb.pressure, T: amb.temperature, Y: air } });
      this.restrictorNode = add({ kind: 'plenum', name: 'restrictor', volume: RESTRICTOR_VOLUME_RATIO * this.geom.displaced * e.cylinders.count });
    }
    this.layout = [e.cylinders.count, inL > 0 ? nIn : 0, exL > 0 ? nEx : 0, ...[catV > 0, filterV > 0, turboOn, egrOn, banked, restrictor > 0].map(Number)].join(' ');
    this.nSlots = slot;

    let nInertial = 0;
    const pipe = (name: string, a: number, b: number, D: number, dx: number, minorLoss?: { forward: number; reverse: number }) =>
      this.connections.push({ name, a, b, area: () => 0, inertia: { index: nInertial++, area: (Math.PI / 4) * D * D, dx, diameter: D, minorLoss } }) - 1;

    this.throttleA = 0.85 * throttleArea(e.intake.throttleDiameter, this.throttlePlate(), this.geom.displaced * e.cylinders.count);
    const tailA = 0.9 * (Math.PI / 4) * e.exhaust.tailpipeDiameter ** 2;
    if (this.diesel) {
      // Diesel fuel request at full pedal: what a full cylinder at full boost could burn at the
      // smoke limit. The pedal scales it (diesel torque follows fuel); the smoke limiter then
      // caps it to the air actually measured.
      this.updateDieselRequest();
    }
    this.inletConn = this.connections.push({ name: 'air-filter', a: inlet, b: airbox, area: () => filterA }) - 1;
    this.throttleConn = this.connections.push({ name: 'throttle', a: airbox, b: this.intakeNode, area: () => this.throttleA * Math.exp(-this.egrThrottle) }) - 1;
    for (let c = 0; c < e.cylinders.count; c++) {
      // intake: plenum -> seg0 -> ... -> segN-1 -> valve -> cylinder
      let up = this.intakeNode;
      inSegs[c].forEach((s, k) => {
        pipe(`ir${c + 1}.${k}`, up, s, inD, k === 0 ? inL / nIn / 2 : inL / nIn, k === 0 ? INTAKE_RUNNER_ENTRY : undefined);
        up = s;
      });
      this.intakePortNode.push(up);
      if (inSegs[c].length) this.nodes[up].port = { cyl: c };
      this.intakeConn.push(
        this.connections.push({ name: `iv${c + 1}`, a: up, b: this.cylNodes[c], area: () => this.geo[c].areaIn }) - 1,
      );
      // exhaust: cylinder -> valve -> seg0 -> ... -> segN-1 -> plenum
      const first = exSegs[c].length ? exSegs[c][0] : collectorOf(c);
      this.exhaustPortNode.push(first);
      this.exhaustConn.push(
        this.connections.push({ name: `ev${c + 1}`, a: this.cylNodes[c], b: first, area: () => this.geo[c].areaEx }) - 1,
      );
      exSegs[c].forEach((s, k) => {
        const next = k + 1 < exSegs[c].length ? exSegs[c][k + 1] : collectorOf(c);
        pipe(`er${c + 1}.${k}`, s, next, exD, k + 1 < exSegs[c].length ? exL / nEx : exL / nEx / 2, k + 1 < exSegs[c].length ? undefined : EXHAUST_RUNNER_EXIT);
      });
    }
    for (const s of [...inSegs, ...exSegs].flat()) {
      const left = this.connections.findIndex((cn) => cn.b === s), right = this.connections.findIndex((cn) => cn.a === s);
      const l = this.connections[left].inertia, r = this.connections[right].inertia;
      const own = (l ?? r)!;
      this.nodes[s].pipe = { links: [(l ?? own).index, (r ?? own).index], ends: [left, right], area: own.area, length: this.nodes[s].volume! / own.area };
    }
    // Exhaust pipe walls: each runner segment uses the link leaving it; the plenum (collector
    // and downpipe, as a pipe of tailpipe diameter) uses the first link downstream.
    for (let c = 0; c < e.cylinders.count; c++) {
      exSegs[c].forEach((s) => {
        const link = this.connections.findIndex((cn) => cn.a === s && !!cn.inertia);
        this.nodes[s].wall = { area: Math.PI * exD * (exL / nEx), D: exD, Tw: EXHAUST_RUNNER_WALL_T, link, boost: EXHAUST_HEAT_BOOST };
      });
    }
    const downD = e.exhaust.tailpipeDiameter;
    for (const b of collectors) {
      const link = pipe('downpipe', b, this.exhaustNode, downD, BANK_PIPE_LENGTH);
      this.nodes[b].wall = { area: (4 * bankV) / downD + Math.PI * downD * BANK_PIPE_LENGTH, D: downD, Tw: EXHAUST_PIPE_WALL_T, link, boost: EXHAUST_HEAT_BOOST };
    }
    const exhaustWall: NonNullable<Node['wall']> = { area: (4 * mainV) / downD, D: downD, Tw: EXHAUST_PIPE_WALL_T, link: this.connections.length, boost: EXHAUST_HEAT_BOOST };
    this.nodes[this.exhaustNode].wall = exhaustWall;
    let tailFrom = this.exhaustNode;
    if (turboOutNode >= 0) {
      const tb = e.turbo!;
      const ts = this.turboState!;
      ts.nozzleArea = (Math.PI / 4) * tb.turbineDiameter ** 2;
      ts.wastegateArea = TURBO_DATA.wastegateRatio * ts.nozzleArea;
      this.connections.push({ name: 'turbine', a: tailFrom, b: turboOutNode, area: () => this.vaneOpening() * ts.nozzleArea, turbine: true });
      exhaustWall.link2 = this.connections.push({ name: 'wastegate', a: tailFrom, b: turboOutNode, area: () => this.wastegateOpening() * ts.wastegateArea }) - 1;
      tailFrom = turboOutNode;
    }
    if (catNode >= 0) {
      this.porousConn.catalyst = this.connections.push({ name: 'catalyst', a: tailFrom, b: catNode, area: () => 0, porous: catalystLaw(catV) }) - 1;
      tailFrom = catNode;
    }
    if (filterNode >= 0) {
      this.porousConn.filter = this.connections.push({ name: 'filter', a: tailFrom, b: filterNode, area: () => 0, porous: filterLaw(filterV, at!.sootLoad) }) - 1;
      tailFrom = filterNode;
    }
    this.tailpipeConn = this.connections.push({ name: 'tailpipe', a: tailFrom, b: outlet, area: () => tailA }) - 1;
    if (this.restrictorNode >= 0) {
      const throat = RESTRICTOR_CD * (Math.PI / 4) * restrictor * restrictor;
      this.connections.push({ name: 'restrictor', a: ambientNode, b: this.restrictorNode, area: () => throat, venturi: 1 - RESTRICTOR_LOSS });
    }
    if (egrOn) {
      const full = (Math.PI / 4) * egr!.diameter ** 2;
      const valveA = 0.8 * full * egr!.opening;
      this.egrConn = this.connections.push({ name: 'egr', a: this.exhaustNode, b: cooler, area: () => valveA * this.egrShare }) - 1;
      this.connections.push({ name: 'egr-out', a: cooler, b: this.intakeNode, area: () => 0.8 * full });
    }
    this.nInertial = nInertial;

    this.inertialBase = this.nSlots * SLOT;
    this.accBase = this.inertialBase + nInertial;
    this.cylAccBase = this.accBase + this.connections.length * CONN_ACC;
    this.nodeHeatAcc = this.cylAccBase + e.cylinders.count * CYL_ACC;
    this.injAcc = this.nodeHeatAcc + 1;
    this.exhaustHeatAcc = this.injAcc + 2;
    this.turbineAcc = this.exhaustHeatAcc + 1;
    this.compressorAcc = this.turbineAcc + 1;
    this.y = new Float64Array(this.compressorAcc + 1);
    const nn = this.nodes.length;
    this.T = new Float64Array(nn);
    this.p = new Float64Array(nn);
    this.R = new Float64Array(nn);
    this.gamma = new Float64Array(nn);
    this.hm = new Float64Array(nn);
    this.mass = new Float64Array(nn);
    this.rho = new Float64Array(nn);
    this.sound = new Float64Array(nn);
    this.Ttotal = new Float64Array(nn);
    this.flows = new Float64Array(this.connections.length);
    this.momentum = new Float64Array(this.nodes.length);
    this.qRate = new Float64Array(e.cylinders.count);
    this.cyc = Array.from({ length: e.cylinders.count }, () => this.freshCycleState());
    this.camIn = new Array(e.cylinders.count).fill(0);
    this.camEx = new Array(e.cylinders.count).fill(0);

    // Initial state: intake side full of fresh charge at ambient, exhaust side hot air.
    for (const [i, n] of this.nodes.entries()) {
      if (n.kind === 'reservoir') continue;
      const V = n.kind === 'cylinder' ? this.geom.volume(-180 - this.offsets[n.cylinder!]) : n.volume!;
      const hot = n.name === 'exhaust' || n.name === 'exhaust-bank' || n.name === 'exhaust-runner' || n.name === 'egr-cooler' || n.name === 'turbine-out';
      const Y = hot || n.name === 'restrictor' ? air : fresh;
      // The air box, ahead of the throttle, holds air as it comes in; the rest starts a little warm.
      const T = hot ? 700 : n.name === 'airbox' ? inletT : n.name === 'restrictor' ? amb.temperature : amb.temperature + 20;
      this.fillNode(i, Y, amb.pressure, T, V);
    }
    // A state of an engine with other volumes says nothing of this one: not its gas, nor what its ECU held.
    const ws = options.warmStart?.layout === this.layout ? options.warmStart : undefined;
    if (ws) {
      this.y.set(ws.gas);
      this.T.set(ws.temperatures);
      if (ws.turbo && this.turboState) Object.assign(this.turboState, ws.turbo);
      if (Number.isFinite(ws.wallT) && e.heatTransfer.conductance) this.wallT = ws.wallT!;
    }
    if (e.ecu?.enabled) {
      this.ecu = { knock: new KnockControl(options.transient ? 'transient' : 'steady', ws?.ecu?.retard ?? 0) };
      if (ws?.ecu?.charge !== undefined) this.ecu.charge = ws.ecu.charge;
      // A steady run opens a valve its warm start left shut and lets the loop shut it again: the loop
      // reopens one only with a clear pressure drop, so near full load without a turbo the point
      // would depend on the one before it.
      if (ws?.ecu?.egrValve !== undefined && (ws.ecu.egrValve > 0 || options.transient)) this.egrShare = ws.ecu.egrValve;
      if (ws?.ecu?.egrThrottle !== undefined) this.egrThrottle = ws.ecu.egrThrottle;
      if (this.diesel && this.turboState?.vgt) {
        this.egrVanes = idleEgrVanes();
        const held = ws?.ecu?.egrVanes;
        if (held) {
          this.egrVanes.cap = held.cap;
          // As with the shut valve: a steady run tries again where the one before it gave up.
          if (options.transient) this.egrVanes = { ...held };
        }
      }
      // The first cycle already runs on the ECU's settings (boost target and cams included).
      this.applyEcu();
      this.camIn.fill(this.camInCmd);
      this.camEx.fill(this.camExCmd);
    }
    // Without a warm start and with the throttle part-shut, the intake side starts at the
    // pressure where the throttle passes what the engine draws, not at ambient: from ambient
    // the first cycles run near full load, and with a turbo that kick spins the rotor far
    // above where it settles, to coast down for hundreds of cycles. Same steady state.
    if (!ws && !this.diesel && this.throttlePlate() < 1) {
      const pIm = this.initialIntakePressure();
      for (const [i, n] of this.nodes.entries()) {
        if (n.name !== 'intake' && n.name !== 'intake-runner' && n.kind !== 'cylinder') continue;
        const V = n.kind === 'cylinder' ? this.geom.volume(-180 - this.offsets[n.cylinder!]) : n.volume!;
        this.fillNode(i, fresh, pIm, amb.temperature + 20, V);
      }
    }
    if (this.turboState) {
      // Without a warm start the rotor starts at the speed that gives the boost asked for,
      // like a dyno run that begins with the turbo spooled; from there it settles by itself.
      const ts = this.turboState;
      if (!ws?.turbo) {
        const k = 0.4 / 1.4;
        const pr = ts.targetP / amb.pressure;
        const work = (1005 * amb.temperature * (Math.pow(pr, k) - 1)) / ts.comp.efficiency;
        ts.omega = Math.max(Math.sqrt(work / (ts.comp.slip - ts.comp.backsweep * ts.comp.bestFlow)), TURBO_DATA.startTipSpeed) / ts.rc;
      }
      this.applyBoost();
    }
    this.Ttotal.set(this.T);
  }

  /**
   * Intake pressure where the throttle flow (from ambient) matches what the cylinders draw
   * at a volumetric efficiency of 0.9: a starting guess, by bisection.
   */
  private initialIntakePressure(): number {
    const e = this.config;
    const p0 = e.ambient.pressure, T = e.ambient.temperature + 20;
    const draw = (0.9 * this.geom.displaced * e.cylinders.count * e.operating.rpm) / (120 * 287 * T);
    let lo = 0.02 * p0, hi = p0;
    for (let k = 0; k < 40; k++) {
      const mid = 0.5 * (lo + hi);
      if (orificeMassFlow(this.throttleA, p0, e.ambient.temperature, 287, 1.4, mid) > draw * mid) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  /** Throttle plate opening for the pedal position: with a turbo the plate is fully open by mid-pedal. */
  private throttlePlate(): number {
    const pedal = this.config.operating.throttle;
    if (FUELS[this.config.fuel.id].compressionIgnition) return 1;
    return this.config.turbo?.enabled ? Math.min(1, pedal / TURBO_DATA.pedalSplit) : pedal;
  }

  private boostDemand(): number {
    return boostDemand(this.config);
  }

  /**
   * Boost the pedal asks for, Pa gauge, where the full-pedal target is `full`. A diesel's part pedal
   * asks for no more than its share of the engine's own boost: its fuel does not go up with a map
   * that asks for more (see `pedalBoost`), so the extra air would only cost pumping. The rest comes
   * in with the full-load fuel, in the pedal's last stretch.
   */
  private boostAsked(full: number): number {
    const own = this.pedalBoost;
    if (!this.diesel || full <= own) return full * this.boostDemand();
    const last = dieselFullPedal(this.config.operating.throttle);
    return (full * last + own * (1 - last)) * this.boostDemand();
  }

  /** Share of the turbine nozzle the vanes leave open (1 without variable geometry). */
  private vaneOpening(): number {
    const ts = this.turboState!;
    if (!ts.vgt) return 1;
    return TURBO_DATA.minVaneOpening + (1 - TURBO_DATA.minVaneOpening) * Math.min(ts.actuator, 1);
  }

  /** Turbine peak efficiency and blade speed ratio of best efficiency, by vane position. */
  private turbineMap(): [number, number] {
    const ts = this.turboState!;
    if (!ts.vgt) return [TURBO_DATA.turbinePeakEfficiency, TURBO_DATA.optimumBladeSpeedRatio];
    const x = Math.min(Math.max(ts.actuator, 0), 1);
    const d = x - TURBO_DATA.vgtBestPosition;
    return [
      TURBO_DATA.turbinePeakEfficiency * (1 - (d < 0 ? TURBO_DATA.vgtEfficiencyFallClosed : TURBO_DATA.vgtEfficiencyFallOpen) * d * d),
      TURBO_DATA.vgtBsrClosed + TURBO_DATA.vgtBsrSlope * Math.min(x, TURBO_DATA.vgtBestPosition),
    ];
  }

  /** Wastegate opening, 0..1. */
  private wastegateOpening(): number {
    const ts = this.turboState!;
    return Math.min(Math.max(ts.vgt ? ts.actuator - 1 : ts.actuator, 0), 1);
  }

  /** Sets the inlet (intercooler outlet) state from the shaft speed. */
  private applyBoost() {
    const ts = this.turboState!;
    const e = this.config;
    const k = 0.4 / 1.4;
    // Behind an air restrictor the compressor works from the duct's pressure and temperature.
    const r = this.restrictorNode;
    const behind = r >= 0 && this.p[r] > 0;
    ts.p1 = behind ? this.p[r] : e.ambient.pressure;
    const T1 = behind ? this.T[r] : e.ambient.temperature;
    ts.U = ts.omega * ts.rc;
    const rho1 = ts.p1 / (287 * T1);
    const phi = ts.U > 1 ? ts.flow / (rho1 * ts.U * (2 * ts.rc) ** 2) : 0;
    const best = ts.comp.bestFlow, choke = ts.comp.chokeFlow;
    // The work coefficient falls along the speed line (backswept blades) as far as the line
    // goes: past choke the line drops through the efficiency alone.
    const work = (ts.comp.slip - ts.comp.backsweep * Math.min(phi, choke * (1 + COMPRESSOR_CHOKE_FALL))) * ts.U * ts.U;
    ts.work = work;
    ts.T2 = T1 + work / 1005;
    // The intercooler cools towards the outside air.
    const Ta = e.ambient.temperature;
    ts.T3 = e.turbo!.intercooler ? ts.T2 - TURBO_DATA.intercoolerEffectiveness * (ts.T2 - Ta) : ts.T2;
    const f = this.nodes[this.inletNode].fixed!;
    const peak = ts.comp.efficiency;
    // The measured speed lines end, on the high-flow side, where the efficiency falls to
    // COMPRESSOR_LINE_END; past that they drop near vertically (choke).
    let eta: number;
    if (phi <= best) {
      const x = (best - phi) / best;
      eta = peak * Math.max(1 - COMPRESSOR_LOW_FLOW_FALL * x * x, 0.05);
    } else if (phi <= choke) {
      const x = (phi - best) / (choke - best);
      eta = peak - (peak - COMPRESSOR_LINE_END) * x * x;
    } else {
      eta = Math.max(COMPRESSOR_LINE_END * (1 - (phi / choke - 1) / COMPRESSOR_CHOKE_FALL), peak * 0.05);
    }
    ts.eta = eta;
    f.p = ts.p1 * Math.pow(1 + (ts.eta * work) / (1005 * T1), 1 / k);
    f.T = this.injection === 'port' ? this.cooledTemperature(f.Y, ts.T3, (this.config.fuel.airShare ?? PORT_AIR_SHARE) * f.Y[I_FUEL] * this.gas.fuel.latentHeat) : ts.T3;
  }

  /**
   * Turbocharger shaft after each integration step: the turbine work of the step speeds it
   * up, the compressor work and the bearing friction slow it down (kinetic energy balance
   * of the rotor). Then the
   * boost controller moves the wastegate or the vanes, and the new speed sets the boost. A diesel's
   * EGR loop may hold the vanes more closed than the boost needs: the more closed of the two wins.
   */
  private turboStep(dt: number) {
    const ts = this.turboState!;
    const y = this.y;
    const dT = y[this.turbineAcc] - ts.eT, dC = y[this.compressorAcc] - ts.eC;
    ts.eT = y[this.turbineAcc]; ts.eC = y[this.compressorAcc];
    // Air flow through the compressor, smoothed over ~50 ms: the intercooler and charge pipes
    // even out the intake pulses the wheel sees.
    if (ts.U > 1) ts.flow += (dC / (ts.work * dt) - ts.flow) * Math.min(dt / 0.05, 1);
    const energy = 0.5 * ts.J * ts.omega * ts.omega + dT - dC - ts.kb * ts.omega * ts.omega * dt;
    ts.omega = Math.sqrt((2 * Math.max(energy, 0)) / ts.J);
    const f = this.nodes[this.inletNode].fixed!;
    const top = ts.vgt ? 2 : 1;
    if (ts.targetP <= this.config.ambient.pressure + TURBO_DATA.openLoopBelow) {
      // No boost (or next to none) asked for: the ECU does not regulate, it opens the turbine
      // bypass, vanes and then wastegate, as fast as the actuator travels. A PI on a target the
      // open turbo already passes would creep to the same place over tens of seconds.
      ts.actuator = Math.min(ts.actuator + (top * dt) / TURBO_DATA.actuatorStroke, top);
      ts.integral = ts.actuator;
    } else {
      const err = (f.p - ts.targetP) / ts.targetP;
      ts.integral = Math.min(Math.max(ts.integral + (err * dt) / TURBO_DATA.controlTime, 0), top);
      ts.actuator = Math.min(Math.max(ts.integral + TURBO_DATA.controlGain * err, 0), top);
    }
    const cap = this.egrVanes?.cap;
    if (cap !== undefined && ts.actuator > cap) {
      ts.actuator = cap;
      // The integral stays with it, not to wind up against the boost it cannot take off.
      ts.integral = Math.min(ts.integral, cap);
    }
    this.applyBoost();
  }

  /** Temperature after removing `dh` J/kg from a mixture at T0 (Newton on h(T)). */
  private cooledTemperature(Y: Float64Array, T0: number, dh: number): number {
    const g = this.gas;
    const target = g.enthalpy(Y, T0) - dh;
    let T = T0;
    for (let k = 0; k < 20; k++) {
      const f = g.enthalpy(Y, T) - target;
      T -= f / g.heatCapacityP(Y, T);
      if (Math.abs(f) < 1e-6) break;
    }
    return T;
  }

  /**
   * Direct injection: liquid fuel enters the cylinder with the enthalpy of the vapour at
   * fuel temperature minus the latent heat, so evaporating it cools the charge. The
   * amount follows the fresh air metered in the previous cycle, like an ECU reading its
   * air-flow meter (it converges with the cycle); the first cycle guesses from the O2
   * in the cylinder, since residual gas also carries some O2.
   */
  private injectDirect(c: number, o: number) {
    if (this.fuelCut) return;
    const g = this.gas;
    const e = this.config;
    const cyc = this.cyc[c];
    let mFuel = this.directFuel;
    if (mFuel === undefined) {
      let nO2 = cyc.o2AtIvc;
      if (nO2 === undefined) {
      // First cycle: scale what is in the cylinder now to the volume at intake closing.
      const now = this.nodeVolume(this.cylNodes[c], this.theta);
        nO2 = (this.y[o + I_O2] / g.molarMass[I_O2]) * (this.geom.volume(this.ivcAngle(c)) / Math.max(now, 1e-9));
      }
      mFuel = ((this.phi * nO2) / g.stoichO2()) * g.molarMass[I_FUEL];
    }
    this.addLiquidFuel(o, mFuel);
  }

  /** Fuel mass this cylinder gets this cycle (diesel: before injection starts). */
  private directFuelFor(c: number, o: number): number {
    if (this.fuelCut) return 0;
    if (this.directFuel !== undefined) return this.directFuel;
    const g = this.gas;
    const nO2 = this.cyc[c].o2AtIvc ?? this.y[o + I_O2] / g.molarMass[I_O2];
    const smoke = ((this.phi * nO2) / g.stoichO2()) * g.molarMass[I_FUEL];
    return Math.min(smoke, this.dieselRequest / this.cylNodes.length);
  }

  /** Liquid fuel into a cylinder: enthalpy of the vapour at fuel temperature minus the latent heat. */
  private addLiquidFuel(o: number, mFuel: number) {
    const g = this.gas;
    const unit = new Float64Array(NS);
    unit[I_FUEL] = 1;
    const hLiquid = g.enthalpy(unit, FUEL_TEMPERATURE) - g.fuel.latentHeat;
    this.nodesAt = NaN;
    this.y[o + I_FUEL] += mFuel;
    this.y[o + NS] += mFuel * hLiquid;
    this.y[this.injAcc] += mFuel;
    this.y[this.injAcc + 1] += mFuel * hLiquid;
  }

  /** Snapshot of the gas state, usable as `warmStart` for another operating point. */
  stateSnapshot(): WarmStart {
    return {
      layout: this.layout,
      gas: Array.from(this.y.subarray(0, this.accBase)),
      temperatures: Array.from(this.T),
      turbo: this.turboState ? { omega: this.turboState.omega, actuator: this.turboState.actuator, integral: this.turboState.integral, flow: this.turboState.flow } : undefined,
      ecu: this.ecu ? {
        retard: this.ecu.knock.retard, charge: this.ecu.charge, egrValve: this.egrShare, egrThrottle: this.egrThrottle,
        egrVanes: this.egrVanes && { ...this.egrVanes },
      } : undefined,
      wallT: this.config.heatTransfer.conductance ? this.wallT : undefined,
    };
  }

  /**
   * The wall temperature after a cycle that gave the walls `q` (all cylinders, J; less what the
   * intake ports, part of the same head, gave back to the charge): see WALL_DATA. `settle` goes
   * straight to the balance, a transient follows with the metal's heat capacity. Returns the change, K.
   */
  private updateWall(q: number, settle: boolean): number {
    const u = this.config.heatTransfer.conductance;
    if (!u) return 0;
    const seconds = 120 / this.config.operating.rpm;
    const flux = q / this.cylNodes.length / seconds / this.meanWallArea;
    const change = (WALL_DATA.coolant + flux / u - this.wallT) * (settle ? 1 : 1 - Math.exp((-seconds * u) / WALL_DATA.capacity));
    this.wallT += change;
    return change;
  }

  /**
   * From here on, cycles as they come (`step`) after `run` has settled the engine: knock
   * control acts like a real one, from the retard it holds. The same simulator goes on, so
   * every cylinder carries on from where it is in its cycle (one built from a warm start
   * would have the cylinders already past intake closing or the spark miss their first burn).
   */
  beginTransient() {
    if (this.ecu) this.ecu.knock = new KnockControl('transient', this.ecu.knock.retard);
  }

  /**
   * Change engine speed and pedal between cycles (transients). Everything that follows
   * from them is updated: time step, throttle area, boost target, diesel fuel request.
   */
  setOperating(rpm: number, pedal: number) {
    const e = this.config;
    e.operating.rpm = rpm;
    e.operating.throttle = pedal;
    this.omega = rpm * 6;
    this.meanPistonSpeed = (2 * e.cylinders.stroke * rpm) / 60;
    if (!this.options.step) this.h = stepFor(this.omega, maxStepTime(e, PIPE_STABILITY, this.intakeSegments, this.exhaustSegments));
    this.throttleA = 0.85 * throttleArea(e.intake.throttleDiameter, this.throttlePlate(), this.geom.displaced * e.cylinders.count);
    if (this.turboState) this.turboState.targetP = e.ambient.pressure + this.boostAsked(e.turbo!.boost);
    if (this.diesel) this.updateDieselRequest();
  }

  /** Diesel fuel per cycle the pedal asks for (all cylinders): see `pedalBoost`. */
  private updateDieselRequest() {
    const e = this.config;
    const amb = e.ambient;
    const rhoRef = (amb.pressure + this.pedalBoost) / (287 * (amb.temperature + 20));
    const vdTotal = this.geom.displaced * e.cylinders.count;
    const p = e.operating.throttle;
    const wish = Math.max(p, DIESEL_DATA.idleShare) * (1 + dieselFullPedal(p) * (DIESEL_DATA.fullPedalFuel - 1));
    this.pedalRequest = wish * rhoRef * vdTotal * this.pedalFuelPerAir * this.fuelScale;
    this.dieselRequest = this.fuelCut ? 0 : this.pedalRequest;
  }

  /**
   * New mixture target (petrol) or smoke limit (diesel). With fuel mixed upstream (port or
   * vapour) the intake gets the new mixture; it reaches the cylinders through the intake.
   */
  private setMixture(phi: number) {
    const g = this.gas;
    this.phi = phi;
    const air = g.freshCharge(0);
    this.fuelPerAir = ((phi * air[I_O2]) / g.molarMass[I_O2] / g.stoichO2()) * g.molarMass[I_FUEL];
    if (this.injection !== 'direct') {
      const f = this.nodes[this.inletNode].fixed!;
      const fresh = g.freshCharge(this.fuelCut ? 0 : phi);
      f.Y.set(fresh);
      if (!this.turboState) {
        const amb = this.config.ambient;
        f.T = this.injection === 'port' ? this.cooledTemperature(fresh, amb.temperature, (this.config.fuel.airShare ?? PORT_AIR_SHARE) * fresh[I_FUEL] * g.fuel.latentHeat) : amb.temperature;
      }
    }
  }

  /** The ECU's decisions for the coming cycle. */
  private applyEcu() {
    const e = this.config;
    if (!this.ecu || !e.ecu?.enabled) {
      if (this.fuelCut !== this.lastFuelCut) this.setMixture(this.phi);
      this.lastFuelCut = this.fuelCut;
      return;
    }
    const amb = e.ambient;
    const guess = 0.9 * (this.turboState ? this.turboState.targetP / amb.pressure : 1) * Math.min(1, this.throttlePlate() * 3);
    const cmd = ecuCommand(e, e.ecu, e.operating.rpm, e.operating.throttle, this.ecu.charge ?? guess, this.ecu.knock.retard);
    if (cmd.spark !== undefined && this.sparkRetard !== 0) cmd.spark -= this.sparkRetard;
    this.ecu.last = cmd;
    if (cmd.spark !== undefined) e.combustion.sparkAdvance = cmd.spark;
    // EGR: a target of none shuts the valve; otherwise the valve stays where the loop has it. With
    // no map there is no loop: what a warm start's loop held is let go.
    if (cmd.egr === undefined) { this.egrShare = 1; this.egrThrottle = 0; }
    else if (cmd.egr <= 0) { this.egrShare = 0; this.egrThrottle = 0; }
    if (this.egrVanes && !(cmd.egr! > 0)) this.egrVanes = idleEgrVanes();
    if (cmd.camIntake !== undefined) this.camInCmd = cmd.camIntake;
    if (cmd.camExhaust !== undefined) this.camExCmd = cmd.camExhaust;
    if (cmd.injectionStart !== undefined) e.diesel = { ...(e.diesel ?? DEFAULT_DIESEL_INJECTION), injectionStart: cmd.injectionStart };
    if (cmd.boost !== undefined && this.turboState) {
      e.turbo!.boost = cmd.boost;
      this.turboState.targetP = amb.pressure + this.boostAsked(cmd.boost);
    }
    this.setMixture(cmd.phi);
    this.lastFuelCut = this.fuelCut;
    if (this.diesel) this.updateDieselRequest();
  }
  private lastFuelCut = false;
  /** EGR valve opening, share of the configured one: the ECU's loop moves it (1 without an EGR map). */
  private egrShare = 1;
  /** How far the ECU has closed a diesel's intake throttle for EGR: the area is e^-this of the open one. */
  private egrThrottle = 0;
  private egrThrottleGain = EGR_CONTROL.throttle;
  private egrThrottleLast = 0;
  /** A diesel with variable geometry and the ECU on: what its EGR loop does with the vanes. */
  private egrVanes?: EgrVanes;
  /** Cam phasers (deg of crank): intake advance and exhaust retard from the cam card, per cylinder, and as the ECU asks. */
  private camIn: number[] = [];
  private camEx: number[] = [];
  private camInCmd = 0;
  private camExCmd = 0;

  /**
   * What the ECU measures after a cycle: the air it took in, the EGR rate, and whether it
   * knocked. The EGR loop moves the valve towards the rate the map asks for, as production
   * ECUs do (on the air-flow meter against the charge they expect); a valve opening from a
   * map alone lets the rate swing with the pressure across it (the exhaust against the boost).
   * The rate is negative when the boost blows back through the valve.
   */
  private observeEcu(air: number, egrMass: number, listenForKnock: boolean) {
    if (!this.ecu) return;
    const target = this.ecu.last?.egr;
    if (target !== undefined && target > 0) {
      const rate = egrMass / Math.max(air + Math.max(egrMass, 0), 1e-12);
      // A diesel's driver comes first: EGR takes no more air than the fuel asked for leaves
      // spare at the smoke limit (as production ECUs do with an air-mass target), so the error
      // the valve works on is the smaller of the rate missing and that spare air (negative
      // when the limiter is already cutting fuel).
      const spare = this.diesel ? (air * this.fuelPerAir) / Math.max(this.dieselRequest, 1e-12) - 1 : Infinity;
      if (this.egrVanes) this.egrByVanes(this.egrVanes, target, rate, spare);
      else this.egrByThrottle(target, rate, spare);
    }
    const e = this.config;
    const rhoAir = e.ambient.pressure / ((R_UNIVERSAL * this.gas.moles(this.gas.freshCharge(0))) * e.ambient.temperature);
    this.ecu.charge = air / (rhoAir * this.geom.displaced * e.cylinders.count);
    if (!listenForKnock || this.diesel || !e.ecu?.knockControl) return;
    this.ecu.knock.update(this.knockedLastCycle());
  }

  /** The EGR loop of every engine but the diesels with variable geometry (see EGR_CONTROL): the valve, and a diesel's intake throttle. */
  private egrByThrottle(target: number, rate: number, spare: number) {
    const err = Math.min(target - rate, spare);
    if (this.egrShare > 0 && rate <= 0) {
      // The boost blows back through the valve: shut, and throttle the intake.
      this.egrShare = 0;
      this.throttleToOpenEgr(target, spare);
    } else if (this.egrShare > 0 || this.exhaustPushesEgr()) {
      if (this.egrThrottle > 0 && err < 0) {
        // Too much with the intake throttled: the throttle lets go first.
        this.moveEgrThrottle(err);
      } else {
        if (this.egrShare >= 1 && err > 0) this.moveEgrThrottle(err);
        this.moveEgrValve(err, rate, EGR_CONTROL.share, 0);
      }
    } else {
      // Valve shut and nothing to push the gas: throttle until there is.
      this.throttleToOpenEgr(target, spare);
    }
  }

  /** Whether the exhaust sits far enough above the intake to open a shut EGR valve. */
  private exhaustPushesEgr(): boolean {
    return this.meanSum.exhaustP >= EGR_CONTROL.reopen * this.meanSum.intakeP;
  }

  /** Moves the EGR valve to take out `gain` of the error, through its own response (see EGR_CONTROL). */
  private moveEgrValve(err: number, rate: number, gain: number, least: number) {
    const slope = Math.max(this.egrShare > 0 ? rate / this.egrShare : 0, EGR_CONTROL.minSlope);
    this.egrShare = Math.min(Math.max(this.egrShare + (gain * err) / slope, least), 1);
  }

  /** Closes a diesel's intake throttle by the rate missing `x` (opens it if negative). */
  private moveEgrThrottle(x: number) {
    if (!this.diesel) return;
    // Each change of direction halves the step, each step the same way grows it back: near
    // shut the air goes with the throttle's area, and a fixed step hunted around the target.
    this.egrThrottleGain = x * this.egrThrottleLast < 0 ? Math.max(this.egrThrottleGain / 2, EGR_CONTROL.throttle / 32) : Math.min(this.egrThrottleGain * 1.25, EGR_CONTROL.throttle);
    this.egrThrottleLast = x;
    this.egrThrottle = Math.min(Math.max(this.egrThrottle + this.egrThrottleGain * x, 0), EGR_CONTROL.throttleMax);
  }

  /**
   * With the valve shut, throttles the intake until the exhaust can push the gas, if it ever can: the
   * intake pressure comes down with the air, which may fall by the spare share at most. Where that is
   * not enough the throttle lets go, or it would strangle the engine at its smoke limit for no EGR.
   */
  private throttleToOpenEgr(target: number, spare: number) {
    const room = ((1 + spare) * this.meanSum.exhaustP) / (EGR_CONTROL.reopen * this.meanSum.intakeP) - 1;
    const enough = this.egrThrottle > 0 ? 0 : EGR_CONTROL.start * target;
    this.moveEgrThrottle(room > enough ? Math.min(target, room) : -1);
  }

  /** The EGR loop of a diesel with variable geometry, once a cycle (see EGR_VANES). */
  private egrByVanes(v: EgrVanes, target: number, rate: number, spare: number) {
    const ts = this.turboState!, K = EGR_VANES;
    if (Math.abs(target - v.asked) > K.retry || Math.abs(ts.targetP - v.boost) > K.retryBoost) { v.hope = 1; v.spent = 0; v.asked = target; v.boost = ts.targetP; }
    const margin = K.margin * Math.min(Math.max((target - K.marginFrom) / K.marginOver, 0), 1) * v.hope;
    // The turbo's boost is the full-pedal map's at this speed (see applyEcu).
    const ceiling = Math.min(ts.targetP + margin, this.config.ambient.pressure + this.config.turbo!.boost);
    const trying = ceiling - ts.targetP > K.worthwhile;
    const boost = this.nodes[this.inletNode].fixed!.p;
    const extra = this.meanSum.intakeP / 720 - ts.targetP;
    const room = Math.min(Math.max((ceiling - boost) / K.band, 0), 1);
    const missing = target - rate;
    const effort = missing / Math.max(target, K.leastTarget);
    const wide = this.egrShare >= K.wide;

    let opens = boost > ceiling ? Math.min((boost - ceiling) * K.openPerPa, K.close) : 0;
    let throttle = this.egrThrottle;
    if (trying && wide && missing > K.short && spare > 0) {
      if (boost < ceiling) v.cap = Math.max(Math.min(v.cap, ts.actuator, 1) - K.close * Math.min(effort, spare / K.spare, 1) * room, 0);
      if (this.vanesSpent(v, room)) throttle = Math.min(throttle + K.throttle * Math.min(effort, Math.max(extra / K.band, 0), 1), EGR_CONTROL.throttleMax);
    } else if (!trying || this.egrShare < K.ample || spare < 0) {
      // The throttle lets go first; with nothing to try for, both at once.
      if (!trying || throttle <= 0) opens += K.open;
      throttle = Math.max(throttle - K.throttleOpen, 0);
    }
    // The manifold never goes under the boost the pedal asks for.
    if (extra < 0) throttle = Math.max(throttle - K.throttle * Math.min(-extra / K.band, 1), 0);
    this.egrThrottle = throttle;
    if (opens > 0) v.cap = v.cap > ts.actuator + K.clear ? VGT_FULLY_OPEN : Math.min(v.cap + opens, VGT_FULLY_OPEN);

    // Everything spent for little: the air, or the valve, the vanes and the extra boost.
    const nothingLeft = this.vanesSpent(v, room) && (spare <= 0 || (wide && extra < K.level));
    v.spent = trying && nothingLeft && rate < K.little * target ? v.spent + 1 : 0;
    if (v.spent >= K.patience) { v.asked = target; v.boost = ts.targetP; }
    if (v.hope < 1 || v.spent >= K.patience) { v.hope = Math.max(v.hope - K.giveUp, 0); v.spent = 0; }

    if (!trying && this.egrShare > 0 && rate <= 0) this.egrShare = 0; // the boost blows back through the valve
    else if (trying || this.egrShare > 0 || this.exhaustPushesEgr()) this.moveEgrValve(Math.min(missing, spare), rate, K.valve, trying ? K.crack : 0);
  }

  /** Whether the vanes have no more to give the EGR: shut, or the boost most of the way to its ceiling (`room`, 0..1, left). */
  private vanesSpent(v: EgrVanes, room: number): boolean {
    return room < 0.5 || v.cap < EGR_VANES.shut;
  }

  /** How far the vanes' part of the EGR loop is from rest, as a settling error: its cap moving, or it making up its mind to give up. */
  private egrVanesError(capBefore: number): number {
    const v = this.egrVanes;
    if (!v) return 0;
    const deciding = v.spent > 0 || (v.hope > 0 && v.hope < 1);
    return Math.max(Math.abs(v.cap - capBefore), deciding ? 1 : 0) * 0.1;
  }

  /** The knock sensor: did any cylinder knock in the cycle just run? */
  private knockedLastCycle(): boolean {
    return this.cyc.some((c) => (c.spark || !c.last ? c.knockOnset : c.last.knockOnset) !== undefined);
  }

  private freshCycleState(): CylinderCycle {
    return { knockIntegral: 0, pMax: 0, pMaxAngle: 0 };
  }

  private fillNode(i: number, Y: Float64Array, p: number, T: number, V: number) {
    const o = this.nodes[i].slot * SLOT;
    const Rm = (R_UNIVERSAL * this.gas.moles(Y)) / this.gas.mass(Y);
    const m = (p * V) / (Rm * T);
    for (let k = 0; k < NS; k++) this.y[o + k] = Y[k] * m;
    this.y[o + NS] = this.gas.internalEnergy(this.y, T, o);
    this.T[i] = T;
  }

  nodeVolume(i: number, theta: number): number {
    const n = this.nodes[i];
    return n.kind === 'cylinder' ? this.geom.volume(theta - this.offsets[n.cylinder!]) : n.volume!;
  }

  /** What the crank angle alone sets, once per angle: two RK4 stages and the end of the step share it. */
  private updateGeometry(theta: number) {
    if (theta === this.geoAt) return;
    this.geoAt = theta;
    for (let c = 0; c < this.geo.length; c++) {
      const at = this.geo[c], local = theta - this.offsets[c];
      this.geom.volumeAndRate(local, at);
      at.liftIn = this.intakeValve.lift(local + this.camIn[c]);
      at.liftEx = this.exhaustValve.lift(local - this.camEx[c]);
      at.areaIn = this.intakeValve.areaAtLift(at.liftIn);
      at.areaEx = this.exhaustValve.areaAtLift(at.liftEx);
    }
  }

  /** Fill per-node thermodynamic scratch arrays from a state vector. */
  private evaluateNodes(y: Float64Array, theta: number) {
    this.updateGeometry(theta);
    // The end of a step left them ready for the next one, unless an event changed the state.
    if (y === this.y && Math.abs(theta - this.nodesAt) < 1e-9) return;
    this.nodesAt = y === this.y ? theta : NaN;
    const g = this.gas;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      if (n.kind === 'reservoir') {
        const f = n.fixed!;
        const Y = f.Y;
        this.T[i] = f.T;
        this.p[i] = f.p;
        this.R[i] = (R_UNIVERSAL * g.moles(Y)) / g.mass(Y);
        const cp = g.heatCapacityP(Y, f.T) / g.mass(Y);
        this.gamma[i] = cp / (cp - this.R[i]);
        this.hm[i] = g.enthalpy(Y, f.T) / g.mass(Y);
        this.mass[i] = 1;
        continue;
      }
      const o = n.slot * SLOT;
      const m = g.mass(y, o);
      if (!(m > 1e-12)) {
        // Empty volume: keep finite properties so flows into it stay well defined.
        this.mass[i] = 1e-12;
        this.p[i] = 1;
        this.R[i] = 287;
        this.gamma[i] = 1.4;
        this.hm[i] = 0;
        continue;
      }
      const st = this.mix;
      g.stateFromEnergy(y, o, y[o + NS], this.Ttotal[i], st);
      const T = st.T;
      const V = n.kind === 'cylinder' ? this.geo[n.cylinder!].V : n.volume!;
      this.Ttotal[i] = T;
      this.T[i] = T;
      this.mass[i] = m;
      this.p[i] = (st.moles * R_UNIVERSAL * T) / V;
      this.R[i] = (st.moles * R_UNIVERSAL) / m;
      const cp = st.cp / m;
      this.gamma[i] = cp / (cp - this.R[i]);
      this.hm[i] = st.H / m;
      const cell = this.nodes[i].pipe;
      if (cell) {
        // The energy of a pipe segment is internal and kinetic. T above took it all for
        // internal: down to the gas's own temperature, and to the total enthalpy it carries.
        const g1 = this.gamma[i], r1 = this.R[i];
        const flow = 0.5 * (y[this.inertialBase + cell.links[0]] + y[this.inertialBase + cell.links[1]]);
        const u = (flow * cell.length) / m;
        const sonic2 = (g1 * r1 * T) / (1 + 0.5 * g1 * (g1 - 1));
        const ke = 0.5 * Math.min(u * u, sonic2);
        this.T[i] = T - (ke * (g1 - 1)) / r1;
        this.p[i] = (st.moles * R_UNIVERSAL * this.T[i]) / V;
        this.hm[i] -= (g1 - 1) * ke;
      }
    }
    for (let i = 0; i < this.nodes.length; i++) {
      const RT = this.R[i] * this.T[i];
      this.rho[i] = this.p[i] / RT;
      this.sound[i] = Math.sqrt(this.gamma[i] * RT);
    }
  }

  /**
   * Flow out of a runner segment through the valve at its end, kg/s, from the flow `link`
   * towards the valve at its other end. The gas gets there with the segment's total pressure,
   * from the mean of both flows: a few passes settle the valve's own.
   */
  private valveFlow(i: number, link: number, area: number, cyl: number): number {
    const cell = this.nodes[i].pipe!;
    const g = this.gamma[i], r = this.R[i], T = this.T[i], p = this.p[i];
    const full = this.rho[i] * cell.area * this.sound[i];
    let own = link;
    for (let k = 0; k < VALVE_PASSES; k++) {
      const mach = Math.min(Math.max((0.5 * (link + own)) / full, 0), 1);
      const s = 1 + 0.5 * (g - 1) * mach * mach;
      const total = p * Math.pow(s, g / (g - 1));
      own = total >= this.p[cyl] ? orificeMassFlow(area, total, T * s, r, g, this.p[cyl]) : -orificeMassFlow(area, this.p[cyl], this.T[cyl], this.R[cyl], this.gamma[cyl], total);
    }
    return own;
  }

  /** Intake closing and exhaust opening of cylinder c (local deg), its cam phasers included. */
  private ivcAngle(c: number): number {
    return this.intakeValve.closeAngle - this.camIn[c];
  }
  private evoAngle(c: number): number {
    return this.exhaustValve.openAngle + this.camEx[c];
  }

  private phaseOf(c: number, theta: number): 'exchange' | 'compression' | 'combustion' {
    const local = theta - this.offsets[c];
    if (this.geo[c].liftIn > 0 || this.geo[c].liftEx > 0) return 'exchange';
    if (this.diesel) return this.cyc[c].diesel?.ignition !== undefined ? 'combustion' : 'compression';
    const s = this.cyc[c].spark;
    return s && wrapCycle(local) >= s.start ? 'combustion' : 'compression';
  }

  /** dy/dtheta (per degree). */
  derivative(theta: number, y: Float64Array, dy: Float64Array) {
    dy.fill(0);
    this.evaluateNodes(y, theta);
    const g = this.gas;
    const dtdth = 1 / this.omega;

    // Runner segments: the flow through the valve at the end of a pipe, then the momentum they carry.
    for (let i = 0; i < this.nodes.length; i++) {
      const cell = this.nodes[i].pipe;
      if (!cell) continue;
      let left = y[this.inertialBase + cell.links[0]];
      let right = y[this.inertialBase + cell.links[1]];
      const l = this.connections[cell.ends[0]], r = this.connections[cell.ends[1]];
      if (!l.inertia) {
        const A = l.area(theta);
        left = A > 0 ? -this.valveFlow(i, -right, A, l.a) : 0;
        this.flows[cell.ends[0]] = left;
      }
      if (!r.inertia) {
        const A = r.area(theta);
        right = A > 0 ? this.valveFlow(i, left, A, r.b) : 0;
        this.flows[cell.ends[1]] = right;
      }
      const full = this.rho[i] * cell.area;
      const u = Math.min(Math.abs(0.5 * (left + right)) / full, this.sound[i]);
      this.momentum[i] = full * u * u;
    }

    // Flows
    for (let j = 0; j < this.connections.length; j++) {
      const c = this.connections[j];
      let mdot = 0;
      const { a, b } = c;
      if (c.inertia) {
        // Momentum of the gas column: d(mdot)/dt = A/dx (pa - pb) - wall friction, plus what the
        // gas brings in at one end less what it takes out at the other.
        const pi = c.inertia;
        const si = this.inertialBase + pi.index;
        const state = y[si];
        const donor = state >= 0 ? a : b;
        const rho = this.rho[donor], sound = this.sound[donor];
        // A gas column cannot carry more than the sonic mass flux of the gas feeding it.
        // This also makes the flow vanish as the donor volume empties.
        const cap = rho * sound * pi.area;
        mdot = Math.abs(state) > cap ? Math.sign(state) * cap : state;
        const u = mdot / Math.max(rho * pi.area, 1e-12);
        const K = pi.minorLoss ? (u >= 0 ? pi.minorLoss.forward : pi.minorLoss.reverse) : 0;
        const friction = (PIPE_FRICTION * (pi.dx / pi.diameter) + K) * 0.5 * rho * u * Math.abs(u);
        let accel = (pi.area / pi.dx) * (this.p[a] - this.p[b] - friction);
        // Gas at rest in a volume: its pressure is the total one, half the momentum flux
        // above the static one of the pipe's mouth.
        const mouth = 0.5 * (rho * pi.area) * u * u;
        const from = this.nodes[a].pipe ? this.momentum[a] : mouth;
        const to = this.nodes[b].pipe ? this.momentum[b] : mouth;
        accel += (from - to) / pi.dx;
        if (mdot !== state) accel -= ((state - mdot) * sound) / pi.dx; // relax the excess within one acoustic transit
        dy[si] = accel * dtdth;
      } else if (c.porous) {
        const dp = this.p[a] - this.p[b];
        const donor = dp >= 0 ? a : b;
        mdot = Math.sign(dp) * porousMassFlow(c.porous, Math.abs(dp), this.rho[donor], this.T[donor]);
      } else if (this.nodes[a].pipe || this.nodes[b].pipe) {
        mdot = this.flows[j];
      } else {
        const A = c.area(theta);
        if (A > 0) {
          if (c.venturi !== undefined && this.p[a] >= this.p[b]) {
            // The throat pressure, from what the diffuser recovers on the way to b.
            const pThroat = Math.max((this.p[b] - c.venturi * this.p[a]) / (1 - c.venturi), 0);
            mdot = orificeMassFlow(A, this.p[a], this.T[a], this.R[a], this.gamma[a], pThroat);
          } else if (this.p[a] >= this.p[b]) mdot = orificeMassFlow(A, this.p[a], this.T[a], this.R[a], this.gamma[a], this.p[b]);
          else mdot = -orificeMassFlow(A, this.p[b], this.T[b], this.R[b], this.gamma[b], this.p[a]);
        }
      }
      this.flows[j] = mdot;
      if (mdot === 0) continue;
      const up = mdot > 0 ? c.a : c.b;
      const upNode = this.nodes[up];
      const hUp = this.hm[up];
      // Turbine: the gas leaves with less enthalpy, the difference is shaft work.
      let wTurbine = 0;
      if (c.turbine && mdot > 0) {
        const g1 = this.gamma[a];
        const cp = (g1 * this.R[a]) / (g1 - 1);
        const ratio = Math.min(this.p[b] / this.p[a], 1);
        const dhIs = cp * this.T[a] * (1 - Math.pow(ratio, (g1 - 1) / g1));
        if (dhIs > 0) {
          const ts = this.turboState!;
          const [peak, best] = this.turbineMap();
          const bsr = (ts.omega * ts.rt) / Math.sqrt(2 * dhIs) / best;
          wTurbine = peak * Math.max(bsr * (2 - bsr), 0) * dhIs;
          dy[this.turbineAcc] += mdot * wTurbine * dtdth;
        }
      }
      // Compressor: the air drawn from the inlet took slip*U^2 per kg from the shaft (the air
      // only: fuel mixed upstream rides along in the inlet but is not counted as compressed).
      if (j === this.inletConn && this.turboState && mdot > 0) {
        const fuelShare = upNode.kind === 'reservoir' ? upNode.fixed!.Y[I_FUEL] : y[upNode.slot * SLOT + I_FUEL] / this.mass[up];
        dy[this.compressorAcc] += mdot * (1 - fuelShare) * this.turboState.work * dtdth;
      }
      // What it takes from the side upstream, per degree, reaches the other (less the turbine's work).
      const f = mdot * dtdth;
      const moved = this.moved;
      if (upNode.kind === 'reservoir') {
        const Y = upNode.fixed!.Y;
        for (let k = 0; k < NS; k++) moved[k] = Y[k] * f;
      } else {
        const perMass = f / this.mass[up], from = upNode.slot * SLOT;
        for (let k = 0; k < NS; k++) moved[k] = y[from + k] * perMass;
      }
      moved[NS] = hUp * f;
      const acc = this.accBase + j * CONN_ACC;
      dy[acc] += f;
      dy[acc + 1] += moved[NS];
      dy[acc + 2] += moved[I_FUEL];
      const na = this.nodes[a], nb = this.nodes[b];
      if (na.kind !== 'reservoir') {
        const o = na.slot * SLOT;
        for (let k = 0; k < SLOT; k++) dy[o + k] -= moved[k];
      }
      if (nb.kind !== 'reservoir') {
        const o = nb.slot * SLOT;
        for (let k = 0; k < SLOT; k++) dy[o + k] += moved[k];
        dy[o + NS] -= wTurbine * f;
      }
      // Behind a restrictor the compressor draws the air it delivers from the duct ahead of it.
      if (j === this.inletConn && this.restrictorNode >= 0) {
        const r = this.restrictorNode;
        const o = this.nodes[r].slot * SLOT;
        for (let k = 0; k < NS; k++) dy[o + k] -= (mdot * y[o + k]) / this.mass[r] * dtdth;
        dy[o + NS] -= mdot * this.hm[r] * dtdth;
      }
    }

    // Heat exchangers on plenums (EGR cooler)
    for (let i = 0; i < this.nodes.length; i++) {
      const hx = this.nodes[i].heat;
      if (!hx || hx.ua <= 0) continue;
      const q = hx.ua * (this.T[i] - hx.T);
      dy[this.nodes[i].slot * SLOT + NS] -= q * dtdth;
      dy[this.nodeHeatAcc] += q * dtdth;
    }

    // Exhaust pipe walls
    for (let i = 0; i < this.nodes.length; i++) {
      const w = this.nodes[i].wall;
      if (!w || w.link < 0) continue;
      const T = this.T[i];
      const mu = viscosity(T);
      const flow = w.link2 !== undefined ? Math.abs(this.flows[w.link]) + Math.abs(this.flows[w.link2]) : Math.abs(this.flows[w.link]);
      const Re = (4 * flow) / (Math.PI * w.D * mu);
      // Nusselt number, 0.0199 Re^0.8 (Pr ~ 0.7) or the laminar 3.66, by the conductivity of hot air, W/(m K),
      // 0.0263 (T/300)^0.8: one power for both where the flow is turbulent.
      const NuK = 0.0263 * (Re > LAMINAR_PIPE ? 0.0199 * Math.pow(Re * (T / 300), 0.8) : 3.66 * Math.pow(T / 300, 0.8));
      const q = (w.boost * NuK) / w.D * w.area * (T - w.Tw);
      dy[this.nodes[i].slot * SLOT + NS] -= q * dtdth;
      dy[this.exhaustHeatAcc] += q * dtdth;
    }

    // Intake ports: heat from the head to the charge passing through (taken off the cylinder's wall heat).
    for (let c = 0; c < this.intakePortNode.length; c++) {
      const i = this.intakePortNode[c];
      if (!this.nodes[i].port || this.config.heatTransfer.model !== 'woschni') continue;
      const v = this.config.intakeValve;
      const T = this.T[i];
      const Re = (4 * Math.abs(this.flows[this.intakeConn[c]])) / v.count / (Math.PI * v.diameter * viscosity(T));
      const lift = this.geo[c].liftIn;
      const Nu = Math.max(0.214 * Re ** 0.68 * (1 - (0.765 * lift) / v.diameter), 3.66);
      const k = 0.0263 * (T / 300) ** 0.8;
      const q = ((Nu * k) / v.diameter) * (v.count * Math.PI * v.diameter * INTAKE_PORT_LENGTH) * (T - INTAKE_PORT_WALL_T);
      dy[this.nodes[i].slot * SLOT + NS] -= q * dtdth;
      dy[this.cylAccBase + c * CYL_ACC + ACC_Q] += q * dtdth;
    }

    // Cylinders: work, wall heat, combustion
    const e = this.config;
    for (let c = 0; c < this.cylNodes.length; c++) {
      const i = this.cylNodes[c];
      const o = this.nodes[i].slot * SLOT;
      const local = theta - this.offsets[c];
      const { V, dV } = this.geo[c];
      const cyc = this.cyc[c];
      const phase = this.phaseOf(c, theta);
      const q = this.heat.heatLoss({
        borePower: this.borePower,
        meanPistonSpeed: this.meanPistonSpeed,
        p: this.p[i],
        T: this.T[i],
        wallArea: this.geom.wallArea(V),
        wallTemperature: this.wallT,
        phase,
        displaced: this.geom.displaced,
        ivc: cyc.ivc,
        motoredPressure: cyc.ivc && phase === 'combustion' ? cyc.ivc.p * Math.pow(cyc.ivc.V / V, 1.33) : undefined,
      });
      this.qRate[c] = q;
      dy[o + NS] += -this.p[i] * dV - q * dtdth;
      const ca = this.cylAccBase + c * CYL_ACC;
      const w = wrapCycle(local + 1e-7);
      dy[ca + (w < 180 ? ACC_W_GROSS : ACC_W_PUMP)] += this.p[i] * dV;
      dy[ca + ACC_Q] += q * dtdth;

      const dc = cyc.diesel;
      if (dc && dc.ignition !== undefined && !dc.done && y[o + I_FUEL] > 0) {
        const rate = this.dieselBurnRate(dc, y, o, wrapCycle(local));
        if (rate > 0) {
          const nu = this.leanReaction;
          for (let k = 0; k < NS; k++) dy[o + k] += nu[k] * g.molarMass[k] * rate;
          dy[ca + ACC_BURN] += rate;
        }
      }
      const s = cyc.spark;
      if (s && !s.burnedInstantly && y[o + I_FUEL] > 0) {
        const rate = s.nFuel * e.combustion.efficiency * wiebeRate(wrapCycle(local), s.start, s.duration, e.combustion.wiebeA, e.combustion.wiebeM);
        if (rate > 0) {
          for (let k = 0; k < NS; k++) dy[o + k] += s.nu[k] * g.molarMass[k] * rate;
          dy[ca + ACC_BURN] += rate;
        }
      }
    }
  }

  /** Complete combustion of one mole of fuel with plenty of O2 (the diesel flame is limited by O2 in the rate). */
  private get leanReaction(): Float64Array {
    return (this._leanReaction ??= this.gas.reactionPerMoleFuel(Infinity));
  }
  private _leanReaction?: Float64Array;

  /**
   * Diesel heat release, mol of fuel per degree: the premixed spike (Wiebe over a fixed
   * time from ignition) plus mixing-controlled burning of the rest of the fuel present,
   * at the spray's mixing frequency and never faster than the O2 left allows.
   */
  private dieselBurnRate(d: DieselCycle, y: Float64Array, o: number, lw: number): number {
    const g = this.gas;
    const eff = this.config.combustion.efficiency;
    const { a, m } = DIESEL_DATA.premixedWiebe;
    const premixed = d.nPremixed * eff;
    const ratePre = premixed * wiebeRate(lw, d.ignition!, d.premixedDuration, a, m);
    const premixedLeft = premixed * (1 - wiebe(lw, d.ignition!, d.premixedDuration, a, m));
    const nFuel = y[o + I_FUEL] / g.molarMass[I_FUEL];
    // Fuel that never burns (combustion efficiency) stays aside as unburned hydrocarbons.
    const unburnable = (1 - eff) * (d.injected / g.molarMass[I_FUEL]);
    const avail = Math.max(nFuel - premixedLeft - unburnable, 0);
    const o2Left = Math.max(y[o + I_O2] / g.molarMass[I_O2] / g.stoichO2() - premixedLeft, 0);
    // The flame burns the O2 the spray drags in: gas already burned (late in the burn, at
    // low lambda, or recirculated) brings less, so the burn slows down.
    const yO2 = y[o + I_O2] / g.mass(y, o);
    const rateMix = (d.mix / this.omega) * Math.min(avail, o2Left) * Math.min(yO2 / AIR_O2_MASS_FRACTION, 1);
    return ratePre + rateMix;
  }

  // RK4 work buffers
  private k1?: Float64Array; private k2?: Float64Array; private k3?: Float64Array; private k4?: Float64Array; private yt?: Float64Array;

  private rk4(theta: number, h: number) {
    const n = this.y.length;
    if (!this.k1) {
      this.k1 = new Float64Array(n); this.k2 = new Float64Array(n); this.k3 = new Float64Array(n); this.k4 = new Float64Array(n); this.yt = new Float64Array(n);
    }
    const { y } = this;
    const k1 = this.k1!, k2 = this.k2!, k3 = this.k3!, k4 = this.k4!, yt = this.yt!;
    this.derivative(theta, y, k1);
    for (let i = 0; i < n; i++) yt[i] = y[i] + 0.5 * h * k1[i];
    this.derivative(theta + 0.5 * h, yt, k2);
    for (let i = 0; i < n; i++) yt[i] = y[i] + 0.5 * h * k2[i];
    this.derivative(theta + 0.5 * h, yt, k3);
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * k3[i];
    this.derivative(theta + h, yt, k4);
    for (let i = 0; i < n; i++) y[i] += (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    // Species masses can undershoot slightly when a volume nearly empties of one species.
    for (let s = 0; s < this.nSlots; s++) for (let k = 0; k < NS; k++) if (y[s * SLOT + k] < 0) y[s * SLOT + k] = 0;
  }

  /** Current state of a node computed from the live state vector. */
  nodeState(i: number) {
    this.evaluateNodes(this.y, this.theta);
    return { p: this.p[i], T: this.T[i], mass: this.mass[i], R: this.R[i], gamma: this.gamma[i] };
  }

  private handleEvents(c: number, a: number, b: number) {
    const e = this.config;
    const off = this.offsets[c];
    const la = a - off, lb = b - off;
    const cyc = this.cyc[c];
    const i = this.cylNodes[c];
    const o = this.nodes[i].slot * SLOT;
    const g = this.gas;

    if (this.injection === 'direct' && !this.diesel && crossed(la, lb, DIRECT_INJECTION_ANGLE)) this.injectDirect(c, o);
    // Cam phasers: each cylinder takes the ECU's cam positions mid-expansion, both valves shut.
    if (crossed(la, lb, CAM_LATCH_ANGLE)) {
      this.camIn[c] = this.camInCmd;
      this.camEx[c] = this.camExCmd;
      this.geoAt = NaN;
    }
    if (crossed(la, lb, this.evoAngle(c))) {
      const yCO2 = this.y[o + I_CO2] / this.mass[i];
      const before = cyc.ivc ? cyc.ivc.masses[I_CO2] / cyc.ivc.mass : 0;
      // Only a charge that burned sets the reference (a misfire or fuel cut keeps the last one).
      // The reference is the CO2 of the charge burned out: all its carbon (CO, unburned fuel)
      // as CO2, since a late spark may leave the burn unfinished when the exhaust opens.
      if (yCO2 > 1.05 * before + 1e-4) {
        const mm = this.gas.molarMass;
        const carbon = (this.y[o + I_FUEL] * this.gas.fuel.c) / mm[I_FUEL] + this.y[o + I_CO2] / mm[I_CO2] + this.y[o + I_CO] / mm[I_CO];
        cyc.burnedCO2 = (carbon * mm[I_CO2]) / this.mass[i];
      }
    }
    if (crossed(la, lb, this.ivcAngle(c))) {
      const V = this.geom.volume(lb);
      const masses = this.y.slice(o, o + NS);
      cyc.o2AtIvc = masses[I_O2] / g.molarMass[I_O2];
      // Residual: the share of the trapped charge that is burned gas, its CO2 against that of
      // the cylinder's own burned gas. Until the cylinder has burned once, the exhaust plenum's.
      // (Not the plenum's always: tailpipe backflow dilutes it with air, which read as residual.)
      const exh = this.nodes[this.exhaustNode].slot * SLOT;
      const yCO2exh = cyc.burnedCO2 ?? this.y[exh + I_CO2] / this.mass[this.exhaustNode];
      // The cylinder's burned gas counted like the reference: its carbon as CO2 (a rich charge
      // leaves part of it as CO).
      const mmR = this.gas.molarMass;
      const yCO2cyl = (masses[I_CO2] + (masses[I_CO] * mmR[I_CO2]) / mmR[I_CO]) / this.mass[i];
      cyc.ivc = {
        p: this.p[i], T: this.T[i], V, mass: this.mass[i], masses, U: this.y[o + NS],
        residual: yCO2exh > 0 ? Math.min(yCO2cyl / yCO2exh, 1) : 0,
      };
      cyc.last = { spark: cyc.spark, knockIntegral: cyc.knockIntegral, knockOnset: cyc.knockOnset, knockEndGas: cyc.knockEndGas };
      cyc.knockIntegral = 0;
      cyc.knockOnset = undefined;
      cyc.knockEndGas = undefined;
      cyc.spark = undefined;
      if (cyc.diesel) cyc.dieselBurnedPrev = cyc.diesel.burned;
      cyc.diesel = undefined;
    }
    if (this.diesel) {
      this.dieselEvents(c, a, b, o, i);
      if (this.p[i] > cyc.pMax) {
        cyc.pMax = this.p[i];
        cyc.pMaxAngle = wrapCycle(lb);
      }
      return;
    }
    const sparkAngle = e.combustion.model === 'instant' ? 0 : -e.combustion.sparkAdvance;
    // Fuel cut: nothing is lit. With fuel mixed upstream the intake still holds mixture for
    // a few cycles (the model carries it from the throttle); a real port injector would stop
    // at the valve, so the cut acts at once, like a spark cut.
    // A spark moved earlier between cycles can land behind a cylinder already past it (a
    // four-cylinder has one at firing TDC as the cycle starts): it fires at once, late.
    const lateBy = wrapCycle(la) - sparkAngle;
    const late = lateBy > 1e-9 && lateBy < LATE_SPARK_WINDOW;
    if (cyc.ivc && !cyc.spark && !this.fuelCut && (crossed(la, lb, sparkAngle) || late)) {
      const fireAt = late ? wrapCycle(la) : sparkAngle;
      const nFuel = this.y[o + I_FUEL] / g.molarMass[I_FUEL];
      const nO2 = this.y[o + I_O2] / g.molarMass[I_O2];
      const burnable = nFuel * e.combustion.efficiency;
      const nu = g.reactionPerMoleFuel(burnable > 0 ? nO2 / burnable : Infinity);
      const phi = nO2 > 0 ? (nFuel * g.stoichO2()) / nO2 : 1;
      const duration = burnDuration(e.combustion.burnDuration, g.fuel, e.operating.rpm, phi, this.T[i], this.p[i], cyc.ivc.residual);
      cyc.spark0 = { p: this.p[i], T: this.T[i] };
      const nb = new Float64Array(NS);
      for (let k = 0; k < NS; k++) nb[k] = Math.max(this.y[o + k] / g.molarMass[k] + nu[k] * burnable, 0);
      const x = moleFractions(nb);
      let n = 0;
      for (let k = 0; k < NS; k++) n += nb[k];
      cyc.emis = { x, n, fuelLeft: nb[I_FUEL], nNO: 0, TbMax: 0, xCOAtMax: x[I_CO] };
      if (e.combustion.model === 'instant') {
        this.nodesAt = NaN;
        for (let k = 0; k < NS; k++) this.y[o + k] = Math.max(this.y[o + k] + nu[k] * g.molarMass[k] * burnable, 0);
        this.y[this.cylAccBase + c * CYL_ACC + ACC_BURN] += burnable;
        cyc.spark = { start: 0, duration: 1e-6, nFuel, nu, burnedInstantly: true };
      } else {
        cyc.spark = { start: fireAt, duration, nFuel, nu, burnedInstantly: false };
      }
    }
    // Knock: Livengood-Wu integral on the end gas, compressed isentropically after spark.
    if (cyc.ivc && cyc.knockOnset === undefined && e.combustion.model === 'wiebe') {
      const lw = wrapCycle(lb);
      if (lw > -180 && lw < 180) {
        const s = cyc.spark;
        const xb = s ? wiebe(lw, s.start, s.duration, e.combustion.wiebeA, e.combustion.wiebeM) : 0;
        if (xb < 0.95) {
          const Tu = s && cyc.spark0 ? cyc.spark0.T * Math.pow(this.p[i] / cyc.spark0.p, 0.25) : this.T[i];
          const tau = autoignitionDelay(e.fuel.octane, this.p[i], Tu) * (e.knock?.delayMultiplier ?? 1);
          cyc.knockIntegral += (b - a) / this.omega / tau;
          if (cyc.knockIntegral >= 1 && s) {
            cyc.knockOnset = lw;
            cyc.knockEndGas = 1 - xb;
          }
        }
      }
    }
    if (cyc.emis && cyc.spark) this.trackPollutants(c, i, a, b, lb);
    if (this.p[i] > cyc.pMax) {
      cyc.pMax = this.p[i];
      cyc.pMaxAngle = wrapCycle(lb);
    }
  }

  /**
   * Diesel events of cylinder c over one step [a, b]: the injection (fuel added as it
   * leaves the nozzle), the ignition-delay integral, the spray turbulence that sets the
   * mixing rate, and the pollutants (thermal NO in the flame zone, soot), until the
   * exhaust valve opens.
   */
  private dieselEvents(c: number, a: number, b: number, o: number, i: number) {
    const e = this.config;
    const g = this.gas;
    const D = DIESEL_DATA;
    const off = this.offsets[c];
    const la = a - off, lb = b - off;
    const cyc = this.cyc[c];
    const inj = e.diesel ?? DEFAULT_DIESEL_INJECTION;
    // A start moved earlier between cycles can land behind a cylinder that has not injected yet (a
    // four-cylinder has one at firing TDC as the cycle starts): it injects at once, late, and still
    // before the start it was waiting for. The new start may also be right where the cylinder is, which
    // `crossed` leaves to the step that ended there: a start that has not moved injected in that one.
    const start = -inj.injectionStart;
    const lateBy = wrapCycle(la) - start;
    const late = lateBy > -1e-9 && lateBy < LATE_INJECTION_WINDOW;
    if (cyc.ivc && !cyc.diesel && (crossed(la, lb, start) || late)) {
      const soi = late ? wrapCycle(la) : start;
      const mFuel = this.directFuelFor(c, o);
      const rhoF = g.fuel.liquidDensity ?? 830;
      const rail = railPressureAt(inj.railPressure, e.operating.rpm, mFuel / this.geom.displaced);
      const dp = Math.max(rail - this.p[i], 1e5);
      const velocity = Math.sqrt((2 * dp) / rhoF);
      const rate = D.nozzleCd * D.nozzleAreaPerVolume * this.geom.displaced * rhoF * velocity;
      cyc.diesel = {
        soi, eoi: soi + (mFuel / rate) * this.omega, rail, rate, velocity, mFuel, injected: 0, delayIntegral: 0, nPremixed: 0,
        premixedDuration: D.premixedDuration * this.omega, energy: 0, mix: 0, burned: 0, accLast: this.y[this.cylAccBase + c * CYL_ACC + ACC_BURN],
        hot: 0, hotNO: 0, frozenNO: 0, soot: 0, maxRise: 0, pLast: this.p[i], done: false,
        profile: c === 0 ? { angle: [], burned: [] } : undefined,
      };
    }
    const d = cyc.diesel;
    if (!d || d.done) return;
    const lw = wrapCycle(lb);
    const lwA = lw - (b - a);
    const dt = (b - a) / this.omega;
    // Injection over this step.
    const from = Math.max(lwA, d.soi), to = Math.min(lw, d.eoi);
    let mStep = 0;
    if (to > from) {
      mStep = Math.min(d.rate * ((to - from) / this.omega), d.mFuel - d.injected);
      if (mStep > 0) {
        this.addLiquidFuel(o, mStep);
        d.injected += mStep;
      }
    }
    // Spray turbulence: fed by the jet's kinetic energy, spread over the fuel and the air it
    // entrains, dissipated at the eddy turnover rate. Mixing frequency = velocity / chamber size.
    const V = this.nodeVolume(i, b);
    const size = Math.cbrt(V);
    const mixMass = d.injected * (1 + D.sprayLambda * g.stoichAfr());
    const k = mixMass > 0 ? d.energy / mixMass : 0;
    // The swirl of the charge (driven by the intake ports, so it scales with rpm) adds to the spray's own turbulence.
    const swirl = D.swirlRatio * 2 * Math.PI * (e.operating.rpm / 60) * (this.geom.bore / 4);
    const turnover = Math.sqrt(k + swirl * swirl) / size;
    d.energy = Math.max(d.energy + D.turbulenceShare * 0.5 * mStep * d.velocity ** 2 - D.dissipation * turnover * d.energy * dt, 0);
    d.mix = D.mixing * turnover;
    const p = this.p[i], T = this.T[i];
    if (d.ignition === undefined) {
      d.pLast = p;
      if (d.injected > 0) {
        const cetane = e.fuel.cetane ?? g.fuel.defaultCetane ?? 50;
        d.delayIntegral += (b - a) / ignitionDelayDegrees(cetane, p, T, this.meanPistonSpeed);
        if (d.delayIntegral >= 1) {
          d.ignition = lw;
          // Watson's premixed share: only part of the fuel injected during the delay has mixed
          // enough to burn at once; long delays and lean overall mixtures premix more.
          // Watson's phi is the cycle's overall equivalence ratio: this cycle's fuel on the
          // trapped oxygen (not the smoke limit, the richest the ECU allows).
          const tauMs = ((lw - d.soi) / this.omega) * 1000;
          const nO2 = this.y[o + I_O2] / g.molarMass[I_O2];
          const phiCycle = nO2 > 0 ? ((d.mFuel / g.molarMass[I_FUEL]) * g.stoichO2()) / nO2 : 1;
          const beta = 1 - (0.926 * Math.pow(Math.max(phiCycle, 0.05), 0.37)) / Math.pow(Math.max(tauMs, 0.05), 0.26);
          d.nPremixed = (Math.min(Math.max(beta, 0), 1) * d.injected) / g.molarMass[I_FUEL];
          d.ignitionState = { p, T };
          d.flame = this.stoichiometricFlame(cyc);
        }
      }
      // No ignition well into the expansion stroke: the fuel goes out unburned.
      if (d.ignition === undefined && lw > 90) this.closeDiesel(c, d, o);
      return;
    }
    const ca = this.cylAccBase + c * CYL_ACC + ACC_BURN;
    let acc = this.y[ca];
    if (acc < d.accLast) d.accLast = 0; // accumulators were reset at the start of a cycle
    const dn = acc - d.accLast;
    d.accLast = acc;
    d.burned += dn;
    if (d.profile) {
      d.profile.angle.push(lw);
      d.profile.burned.push(d.burned);
    }
    d.maxRise = Math.max(d.maxRise, (p - d.pLast) / (b - a));
    d.pLast = p;
    // Thermal NO in the flame: products of the burned fuel at the stoichiometric adiabatic
    // flame temperature, mixing away into the cooler gas as fast as the spray mixes.
    const f = d.flame!;
    const s0 = d.ignitionState!;
    const Tu = Math.min(s0.T * Math.pow(p / s0.p, 0.26), T);
    const Tf = this.flameTemperature(f, Tu, p);
    this.flamePeak = Math.max(this.flamePeak, Tf);
    const keep = flameKeep(dt, d.mix);
    d.frozenNO += d.hotNO * (1 - keep);
    d.hotNO *= keep;
    d.hot = d.hot * keep + dn * sum(f.products);
    if (d.hot > 0) {
      const diss = co2Dissociation(f.x, Tf, p);
      const Vhot = (d.hot * R_UNIVERSAL * Tf) / p;
      const rate = zeldovichRate(Tf, p, f.x[I_O2] + diss, f.x[I_N2], d.hotNO / d.hot);
      d.hotNO = Math.max(d.hotNO + rate * Vhot * dt, 0);
    }
    // Soot (Hiroyasu): forms from fuel vapour in the hot rich spray, burns in the O2 of the bulk gas.
    const bar = p / 1e5;
    const xO2 = (this.y[o + I_O2] / g.molarMass[I_O2]) / Math.max(g.moles(this.y, o), 1e-12);
    const fuelVapour = this.y[o + I_FUEL];
    const form = D.sootFormation * fuelVapour * Math.sqrt(bar) * Math.exp(-D.sootFormationEnergy / (R_UNIVERSAL * Tf));
    const oxid = D.sootOxidation * d.soot * xO2 * Math.pow(bar, 1.8) * Math.exp(-D.sootOxidationEnergy / (R_UNIVERSAL * T));
    d.soot = Math.max(d.soot + (form - oxid) * dt, 0);
    if (crossed(la, lb, this.evoAngle(c))) this.closeDiesel(c, d, o);
  }

  /** Exhaust opens (or the charge never lit): what formed leaves with the gas. */
  private closeDiesel(c: number, d: DieselCycle, o: number) {
    const g = this.gas;
    d.done = true;
    this.emisSum.no += d.frozenNO + d.hotNO;
    this.emisSum.fuelLeft += this.y[o + I_FUEL] / g.molarMass[I_FUEL];
    this.emisSum.gas += g.moles(this.y, o);
    this.emisSum.soot += d.soot;
    if (c === 0) this.dieselLast = d;
  }

  /** Reactants and products of the stoichiometric flame, per mole of fuel, with this cycle's charge (EGR and residuals included). */
  private stoichiometricFlame(cyc: CylinderCycle): NonNullable<DieselCycle['flame']> {
    const g = this.gas;
    const charge = new Float64Array(NS);
    const m = cyc.ivc!.masses;
    for (let k = 0; k < NS; k++) charge[k] = k === I_FUEL ? 0 : m[k] / g.molarMass[k];
    const perFuel = g.stoichO2() / Math.max(charge[I_O2], 1e-12);
    const reactants = new Float64Array(NS);
    for (let k = 0; k < NS; k++) reactants[k] = charge[k] * perFuel;
    reactants[I_FUEL] = 1;
    const nu = this.leanReaction;
    const products = new Float64Array(NS);
    for (let k = 0; k < NS; k++) products[k] = Math.max(reactants[k] + nu[k], 0);
    return { reactants, products, x: moleFractions(products), Tad: 0 };
  }

  /** Adiabatic temperature of the stoichiometric flame with reactants at Tu, less what dissociation absorbs. */
  private flameTemperature(f: NonNullable<DieselCycle['flame']>, Tu: number, p: number): number {
    const g = this.gas;
    const hR = (n: Float64Array, T: number) => {
      let h = 0;
      for (let k = 0; k < NS; k++) if (n[k] > 0) h += n[k] * g.species[k].hR(T);
      return h;
    };
    const cpR = (n: Float64Array, T: number) => {
      let c = 0;
      for (let k = 0; k < NS; k++) if (n[k] > 0) c += n[k] * g.species[k].cpR(T);
      return c;
    };
    const target = hR(f.reactants, Tu);
    let T = f.Tad > 0 ? f.Tad : 2600;
    for (let it = 0; it < 30; it++) {
      const dT = (hR(f.products, T) - target) / cpR(f.products, T);
      T -= dT;
      if (Math.abs(dT) < 0.05) break;
    }
    f.Tad = T;
    return dissociatedTemperature(f.x, T, p);
  }

  /**
   * Thermal NO and frozen CO in the burned gas of cylinder c over one step. The burned
   * temperature is split out of the single-zone mean: T = xb Tb + (1 - xb) Tu.
   */
  private trackPollutants(c: number, i: number, a: number, b: number, lb: number) {
    const e = this.config;
    const cyc = this.cyc[c];
    const em = cyc.emis!;
    const s = cyc.spark!;
    const lw = wrapCycle(lb);
    const evo = wrapCycle(this.evoAngle(c));
    if (crossed(a - this.offsets[c], lb, this.evoAngle(c))) {
      // Exhaust opens: what has formed leaves with the gas.
      this.emisSum.no += em.nNO;
      this.emisSum.co += (em.xCO ?? em.xCOAtMax) * em.n;
      this.emisSum.gas += em.n;
      this.emisSum.fuelLeft += em.fuelLeft;
      cyc.emis = undefined;
      return;
    }
    if (lw <= s.start || lw >= evo) return;
    const xb = s.burnedInstantly ? 1 : wiebe(lw, s.start, s.duration, e.combustion.wiebeA, e.combustion.wiebeM);
    if (xb < 0.1) return;
    const p = this.p[i], Tm = this.T[i];
    const Tu = cyc.spark0 ? Math.min(cyc.spark0.T * Math.pow(p / cyc.spark0.p, 0.25), Tm) : Tm;
    const Tb = dissociatedTemperature(em.x, Math.min(Math.max((Tm - (1 - xb) * Tu) / xb, Tm), 3400), p);
    const d = co2Dissociation(em.x, Tb, p);
    if (Tb > this.burnedPeak) this.burnedPeak = Tb;
    if (Tb > em.TbMax) {
      em.TbMax = Tb;
      // Fallback if the burned gas never gets as hot as FREEZE_T: CO at its hottest state.
      em.xCOAtMax = em.x[I_CO] + 2 * co2Dissociation(em.x, Math.min(Tb, FREEZE_T), p);
    }
    // CO freezes as the burned gas cools through FREEZE_T on expansion.
    if (em.xCO === undefined && em.TbMax >= FREEZE_T && Tb < FREEZE_T) em.xCO = em.x[I_CO] + 2 * co2Dissociation(em.x, FREEZE_T, p);
    const V = this.nodeVolume(i, b);
    const Vb = V * xb * (Tb / Tm);
    const nb = xb * em.n;
    const rate = zeldovichRate(Tb, p, em.x[I_O2] + d, em.x[I_N2], em.nNO / Math.max(nb, 1e-12));
    em.nNO = Math.max(em.nNO + (rate * Vb * (b - a)) / this.omega, 0);
  }

  /** Integrate one full 720-degree cycle starting at the current angle. */
  runCycle(record: boolean): { trace?: CycleTrace; snapshot: Float64Array } {
    // The mixture, the boost or the cams may have changed since the last cycle.
    this.nodesAt = NaN;
    this.geoAt = NaN;
    // reset accumulators and remember what the volumes store, for exact balances
    this.y.fill(0, this.accBase);
    this.stored0 = this.storedTotals(this.y);
    for (const c of this.cyc) { c.pMax = 0; c.pMaxAngle = 0; }
    this.dpSum = { catalyst: 0, filter: 0 };
    if (this.turboState) { this.turboState.eT = 0; this.turboState.eC = 0; }
    const dt = this.h / (6 * this.config.operating.rpm);
    this.meanSum = { exhaustT: 0, intakeP: 0, exhaustP: 0, intakeT: 0 };
    this.emisSum = { no: 0, co: 0, gas: 0, fuelLeft: 0, soot: 0 };
    this.flamePeak = 0;
    this.gasPeak = 0;
    this.burnedPeak = 0;
    const trace: CycleTrace | undefined = record
      ? { theta: [], volume: [], pressure: [], temperature: [], burned: [], burnedGas: [], liftIntake: [], liftExhaust: [], flowIntake: [], flowExhaust: [], heatLoss: [], intakePressure: [], exhaustPressure: [], tailpipeFlow: [], intakePortPressure: [], exhaustPortPressure: [], exhaustValveFlowTotal: [] }
      : undefined;
    const steps = Math.round(720 / this.h);
    const every = Math.max(1, Math.round(1 / this.h));
    const start = this.theta;
    for (let s = 0; s < steps; s++) {
      const a = start + s * this.h;
      if (trace && s % every === 0) this.sample(trace, a);
      this.rk4(a, this.h);
      if (this.turboState) this.turboStep(dt);
      const b = a + this.h;
      this.evaluateNodes(this.y, b);
      for (let c = 0; c < this.cylNodes.length; c++) this.handleEvents(c, a, b);
      this.meanSum.exhaustT += this.T[this.exhaustNode] * this.h;
      this.meanSum.intakeP += this.p[this.intakeNode] * this.h;
      this.meanSum.exhaustP += this.p[this.exhaustNode] * this.h;
      this.meanSum.intakeT += this.T[this.intakeNode] * this.h;
      for (const n of this.cylNodes) if (this.T[n] > this.gasPeak) this.gasPeak = this.T[n];
      for (const k of ['catalyst', 'filter'] as const) {
        const j = this.porousConn[k];
        if (j !== undefined) {
          const cn = this.connections[j];
          this.dpSum[k] += (this.p[cn.a] - this.p[cn.b]) * this.h;
        }
      }
      this.theta = b;
    }
    return { trace, snapshot: this.y.slice() };
  }

  private sample(t: CycleTrace, theta: number) {
    const e = this.config;
    this.evaluateNodes(this.y, theta);
    const tmp = new Float64Array(this.y.length);
    this.derivative(theta, this.y, tmp); // fills flows and qRate
    const i = this.cylNodes[0];
    const local = theta - this.offsets[0];
    const s = this.cyc[0].spark;
    const lw = wrapCycle(local);
    let xb = 0;
    const dc = this.cyc[0].diesel;
    if (this.diesel) {
      const total = this.cyc[0].dieselBurnedPrev;
      if (dc && total && dc.ignition !== undefined && lw >= dc.ignition) xb = Math.min(dc.burned / total, 1);
    } else if (s && lw >= s.start) {
      xb = s.burnedInstantly ? 1 : wiebe(lw, s.start, s.duration, e.combustion.wiebeA, e.combustion.wiebeM);
    }
    t.theta.push(lw);
    t.volume.push(this.geom.volume(local));
    t.pressure.push(this.p[i]);
    t.temperature.push(this.T[i]);
    t.burned.push(xb);
    // Burned-gas share, as the residual: the cylinder's carbon as CO2 against its own charge
    // burned out (the exhaust plenum's until it has burned once).
    const exh = this.nodes[this.exhaustNode].slot * SLOT;
    const yCO2exh = this.cyc[0].burnedCO2 ?? this.y[exh + I_CO2] / this.mass[this.exhaustNode];
    const oc = this.nodes[i].slot * SLOT, mmT = this.gas.molarMass;
    const yCO2cyl = (this.y[oc + I_CO2] + (this.y[oc + I_CO] * mmT[I_CO2]) / mmT[I_CO]) / this.mass[i];
    t.burnedGas.push(yCO2exh > 0 ? Math.min(Math.max(yCO2cyl / yCO2exh, 0), 1) : 0);
    t.liftIntake.push(this.intakeValve.lift(local + this.camIn[0]));
    t.liftExhaust.push(this.exhaustValve.lift(local - this.camEx[0]));
    t.flowIntake.push(this.flows[this.intakeConn[0]]);
    t.flowExhaust.push(this.flows[this.exhaustConn[0]]);
    t.heatLoss.push(this.qRate[0]);
    t.intakePressure.push(this.p[this.intakeNode]);
    t.exhaustPressure.push(this.p[this.exhaustNode]);
    t.tailpipeFlow.push(this.flows[this.tailpipeConn]);
    t.intakePortPressure.push(this.p[this.intakePortNode[0]]);
    t.exhaustPortPressure.push(this.p[this.exhaustPortNode[0]]);
    t.exhaustValveFlowTotal.push(this.exhaustConn.reduce((s, j) => s + this.flows[j], 0));
  }

  /** Run cycles until the cycle-to-cycle change is below tolerance; return the converged cycle. */
  run(): CycleResult {
    this.beginRun();
    this.advanceRun(Infinity);
    return this.finishRun();
  }

  /** The run going on (`beginRun` … `finishRun`), so it can go a few cycles at a time. */
  private runState?: {
    n: number;
    prev?: { imep: number; air: number };
    converged: boolean;
    done: boolean;
    maxCycles: number;
    minCycles: number;
    tol: number;
    knockSearch: boolean;
    /** The accurate step, while the run still settles on a longer one. */
    fine?: number;
    log: SettleLog;
    /** Per cycle, the furthest any settling criterion is from its tolerance (NaN when not measured). */
    worst: number[];
  };

  /** Start a run that goes forward with `advanceRun` (the caller can stop in between). */
  beginRun(): void {
    const opt = this.options;
    // Knock control's search needs room to settle a few times.
    const knockSearch = !!this.ecu && !this.diesel && !!this.config.ecu?.knockControl;
    const log: SettleLog = { imep: [], air: [] };
    if (this.turboState) { log.turboSpeed = []; log.wastegate = []; }
    if (knockSearch) log.knockRetard = [];
    if (!opt.step) this.h = stepFor(this.omega, maxStepTime(this.config, PIPE_STABILITY, this.intakeSegments, this.exhaustSegments));
    const fine = stepFor(this.omega, maxStepTime(this.config, opt.waveTravel ?? PIPE_ACCURACY, this.intakeSegments, this.exhaustSegments));
    this.runState = {
      n: 1,
      converged: false,
      done: false,
      maxCycles: opt.maxCycles ?? defaultMaxCycles(this.config),
      minCycles: opt.minCycles ?? 4,
      tol: opt.tolerance ?? 1e-3,
      knockSearch,
      fine: !opt.step && !opt.adaptive && (opt.refine ?? true) && fine < this.h ? fine : undefined,
      log,
      worst: [],
    };
  }

  /**
   * Past its cycle limit a run goes on while it is still settling steadily (a slow wash-out,
   * a rotor coasting): the criterion furthest from its tolerance has been shrinking over the
   * last 10 cycles, at a pace that brings it within tolerance before EXTEND_FACTOR times the
   * limit. One that oscillates, has stalled or would take longer stops at the limit.
   */
  private stillSettling(st: { n: number; maxCycles: number; worst: number[] }): boolean {
    // Cycles where the knock search started over carry no measure (NaN): step over them.
    const w = st.worst;
    let a = w.length - 1;
    while (a >= 0 && Number.isNaN(w[a]) && a > w.length - 4) a--;
    let b = a - 10;
    while (b >= 0 && Number.isNaN(w[b]) && b > a - 20) b--;
    if (a < 0 || b < 0 || Number.isNaN(w[a]) || Number.isNaN(w[b])) return false;
    // The pace per cycle, and the cycles it would still take at that pace.
    const perCycle = Math.log(w[a] / w[b]) / (a - b);
    if (!(perCycle < Math.log(EXTEND_DECAY) / 10)) return false;
    const needed = Math.log(Math.max(w[a], 1)) / -perCycle;
    return st.n + needed <= EXTEND_FACTOR * st.maxCycles;
  }

  /** Up to `cycles` more cycles of the run; true once it has settled or used all its cycles. */
  advanceRun(cycles: number): boolean {
    const st = this.runState!;
    const opt = this.options;
    const log = st.log;
    for (let k = 0; k < cycles && !st.done; k++) {
      if (st.n > st.maxCycles && !this.stillSettling(st)) { st.done = true; break; }
      const n = st.n;
      const omegaBefore = this.turboState?.omega ?? 0, actBefore = this.turboState?.actuator ?? 0, egrBefore = this.egrShare, throttleBefore = this.egrThrottle, capBefore = this.egrVanes?.cap ?? 0;
      this.applyEcu();
      const last = this.runCycle(false);
      const summary = this.summarize(last.snapshot);
      this.observeEcu(summary.air, summary.egrMass, false);
      const fuelError = this.meterDirectFuel(summary.air, summary.fuelIn, last.snapshot[this.injAcc]);
      // The walls settle to a kelvin at the default tolerance.
      const wallError = Math.abs(this.updateWall(summary.q, true)) * 1e-3;
      log.imep.push(summary.imepNet);
      log.air.push(summary.air);
      if (this.turboState) {
        log.turboSpeed!.push((this.turboState.omega * 60) / (2 * Math.PI));
        log.wastegate!.push(this.turboState.actuator);
      }
      if (st.knockSearch) log.knockRetard!.push(this.ecu!.knock.retard);
      opt.onCycle?.(log);
      // With a turbo, steady state also needs the rotor to stop speeding up or slowing down.
      const ts = this.turboState;
      // And the EGR loop to stop moving the valve, the throttle and the vanes.
      const turboError = Math.max(ts ? Math.max(Math.abs(ts.omega - omegaBefore) / ts.omega / 0.3, Math.abs(ts.actuator - actBefore) * 0.1) : 0, Math.abs(this.egrShare - egrBefore) * 0.1, Math.abs(this.egrThrottle - throttleBefore) * 0.1, this.egrVanesError(capBefore));
      // Knock control acts on the settled engine, like a calibration engineer homing in on
      // the knock limit: listen, move the spark, let it settle again, listen again. While
      // searching, "settled" is looser, as on the quick step; the final point is held to the full tolerance.
      const kc = this.ecu && !this.diesel && this.config.ecu?.knockControl ? this.ecu.knock : undefined;
      const searching = !!kc && !kc.settled;
      const t = searching || st.fine !== undefined ? LOOSE_TOLERANCE * st.tol : st.tol;
      const prev = st.prev;
      st.n++;
      if (!prev) { st.worst.push(NaN); st.prev = { imep: summary.imepNet, air: summary.air }; continue; }
      const dI = Math.abs(summary.imepNet - prev.imep) / Math.max(Math.abs(summary.imepNet), 1e4);
      const dA = Math.abs(summary.air - prev.air) / Math.max(summary.air, 1e-9);
      const dM = Math.abs((summary.massIn - summary.massOut) / Math.max(summary.massIn, 1e-12));
      // A mixture still washing through the intake (or burned gas through the exhaust)
      // moves the trapped charge by less than the tolerance per cycle but by much more in
      // all: the fuel balance sees it whole. Against the fuel let in, or a tenth of what
      // the air would burn (fuel cut, light diesel load).
      const fuelRef = Math.max(summary.fuelIn, (0.1 * summary.air) / this.gas.stoichAfr(), 1e-12);
      const dF = Math.abs(summary.dFuel) / fuelRef;
      // Same for heat: a big volume still warming or cooling drifts the point slowly. Against
      // the heat of the same fuel.
      const dH = Math.abs(summary.dE) / (fuelRef * this.gas.heatingValue(this.injection !== 'vapour'));
      st.worst.push(Math.max(fuelError, turboError, wallError, dI, dA, dM / 3, dF / 3, dH / 3) / st.tol);
      if (n >= st.minCycles && fuelError < t && turboError < t && wallError < t) {
        if (dI < t && dA < t && dM < 3 * t && dF < 3 * t && dH < 3 * t) {
          if (searching) {
            kc!.update(this.knockedLastCycle());
            st.prev = undefined;
            continue;
          }
          // Settled to the full tolerance it knocks again: one more step of retard.
          if (kc && this.knockedLastCycle() && kc.retard < KNOCK.maxRetard) {
            kc.update(true);
            st.prev = undefined;
            continue;
          }
          // Settled on the quick step: on to the accurate one, with as many cycles again to settle.
          if (st.fine !== undefined) {
            this.h = st.fine;
            st.fine = undefined;
            st.maxCycles += n;
            st.minCycles += n;
            kc?.refine();
            st.prev = undefined;
            continue;
          }
          st.n = n;
          st.converged = true;
          st.done = true;
          break;
        }
      }
      st.prev = { imep: summary.imepNet, air: summary.air };
    }
    if (st.n > st.maxCycles && !this.stillSettling(st)) st.done = true;
    return st.done;
  }

  /** Cycles the run has gone through so far. */
  get runCycles(): number {
    return this.runState ? this.runState.log.imep.length : 0;
  }

  /** End the run (settled or not): one more cycle, recorded, and its result. */
  finishRun(): CycleResult {
    const st = this.runState!;
    this.runState = undefined;
    this.applyEcu();
    const last = this.runCycle(this.options.trace ?? true);
    const summary = this.summarize(last.snapshot);
    return { ...this.buildResult(summary, last.trace, st.n + 1, st.converged), settling: st.log };
  }

  /**
   * One cycle as it comes, without waiting for a steady state: for transients such as a
   * pedal step, where each cycle differs from the last (the turbo is still spooling).
   */
  step(trace = false): CycleResult {
    this.applyEcu();
    const last = this.runCycle(trace);
    const summary = this.summarize(last.snapshot);
    this.observeEcu(summary.air, summary.egrMass, true);
    this.meterDirectFuel(summary.air, summary.fuelIn, last.snapshot[this.injAcc]);
    const result = this.buildResult(summary, last.trace, 1, false);
    this.updateWall(summary.q, false);
    return result;
  }

  /**
   * Direct injection metering, like an ECU: the air-flow meter sets the base quantity and
   * the oxygen sensor trims it. The trim matters when reverse flow carries injected fuel
   * back out through the throttle, so the engine keeps less than it injected. A fuel cut
   * acts on the injectors (see directFuelFor): the quantity for the next cycle goes on
   * following the pedal, or a diesel would go one more cycle without fuel after it.
   * Returns the relative error between the fuel the engine kept and the target.
   */
  private meterDirectFuel(air: number, fuelIn: number, injected: number): number {
    if (this.injection !== 'direct') return 0;
    const target = this.diesel ? Math.min(this.dieselRequest, air * this.fuelPerAir) : air * this.fuelPerAir;
    const kept = injected > 0 ? Math.min(Math.max(fuelIn / injected, 0.5), 1) : 1;
    const next = this.diesel ? Math.min(this.pedalRequest, air * this.fuelPerAir) : target;
    this.directFuel = next / kept / this.config.cylinders.count;
    return Math.abs(fuelIn - target) / Math.max(target, 1e-12);
  }

  private stored0 = { mass: 0, energy: 0, carbon: 0 };

  /** Total mass and internal energy held in all gas volumes. */
  private storedTotals(y: Float64Array) {
    let mass = 0, energy = 0, carbon = 0;
    const mm = this.gas.molarMass, cFuel = this.gas.fuel.c;
    // The restrictor's duct (the last slot) is outside the engine, as the air before the compressor.
    const slots = this.restrictorNode >= 0 ? this.nSlots - 1 : this.nSlots;
    for (let s = 0; s < slots; s++) {
      for (let k = 0; k < NS; k++) mass += y[s * SLOT + k];
      energy += y[s * SLOT + NS];
      // Carbon atoms held as fuel, CO2 and CO, mol: what is left of the fuel let in.
      carbon += (y[s * SLOT + I_FUEL] * cFuel) / mm[I_FUEL] + y[s * SLOT + I_CO2] / mm[I_CO2] + y[s * SLOT + I_CO] / mm[I_CO];
    }
    return { mass, energy, carbon };
  }

  private summarize(y: Float64Array) {
    const nc = this.cylNodes.length;
    let wGross = 0, wPump = 0, q = 0;
    for (let c = 0; c < nc; c++) {
      const ca = this.cylAccBase + c * CYL_ACC;
      wGross += y[ca + ACC_W_GROSS];
      wPump += y[ca + ACC_W_PUMP];
      q += y[ca + ACC_Q];
    }
    const thr = this.accBase + this.inletConn * CONN_ACC;
    const tail = this.accBase + this.tailpipeConn * CONN_ACC;
    // Throttle flow plus fuel injected straight into the cylinders.
    const thrMass = y[thr], thrFuel = y[thr + 2];
    const massIn = thrMass + y[this.injAcc], hIn = y[thr + 1] + y[this.injAcc + 1], fuelIn = thrFuel + y[this.injAcc];
    const massOut = y[tail], hOut = y[tail + 1];
    const egrMass = this.egrConn >= 0 ? y[this.accBase + this.egrConn * CONN_ACC] : 0;
    const qCooler = y[this.nodeHeatAcc];
    const qPipe = y[this.exhaustHeatAcc];
    const wTurbine = y[this.turbineAcc];
    const stored = this.storedTotals(y);
    const dE = stored.energy - this.stored0.energy, dM = stored.mass - this.stored0.mass;
    // Fuel (as fuel mass) that piled up in, or washed out of, the volumes over the cycle.
    const dFuel = ((stored.carbon - this.stored0.carbon) * this.gas.molarMass[I_FUEL]) / this.gas.fuel.c;
    const vd = this.geom.displaced * nc;
    return { wGross, wPump, q, massIn, hIn, fuelIn, massOut, hOut, egrMass, qCooler, qPipe, wTurbine, dE, dM, dFuel, air: thrMass - thrFuel, imepNet: (wGross + wPump) / vd };
  }

  private emissionsResult(s: ReturnType<EngineSimulator['summarize']>, brake: number, residual: number, exhaustT: number): Emissions {
    const e = this.config;
    const g = this.gas;
    const lambda = this.diesel ? s.air / Math.max(s.fuelIn * g.stoichAfr(), 1e-12) : 1 / this.phi;
    const em = this.emisSum;
    const fuelMoles = s.fuelIn / g.molarMass[I_FUEL];
    // Diesel: the fuel that does not burn (combustion efficiency, late mixing) leaves half
    // as partly oxidised CO and half as hydrocarbons; the flame itself is lean, so no
    // equilibrium CO and no extra quench HC from lean mixtures.
    const coMoles = this.diesel ? 0.5 * em.fuelLeft * g.fuel.c : em.co;
    // Grams per cycle of each pollutant leaving the cylinders.
    const nox = em.no * M_NO2 * 1e3;
    const co = coMoles * M_CO * 1e3;
    const hcMoles = this.diesel ? 0.5 * em.fuelLeft * g.fuel.c : fuelMoles * g.fuel.c * hcExtraFraction(lambda, residual) + em.fuelLeft * g.fuel.c;
    const hc = hcMoles * M_HC1 * 1e3;
    const co2 = (fuelMoles * g.fuel.c - coMoles - hcMoles) * 44.0095e-3 * 1e3;
    const kWh = brake / 3.6e6;
    const specific = (grams: number) => (kWh > 0 ? grams / kWh : Infinity);
    const engineOut: PollutantSet = { co: specific(co), hc: specific(hc), nox: specific(nox), pm: this.diesel ? specific(em.soot * 1e3) : undefined };
    const at = e.aftertreatment;
    const catalyst = at?.catalyst ? (() => {
      const w = twcWindow(lambda), lit = lightOff(exhaustT);
      return { conversion: { co: w.co * lit, hc: w.hc * lit, nox: w.nox * lit }, lightOff: lit };
    })() : undefined;
    const conv = catalyst?.conversion ?? { co: 0, hc: 0, nox: 0 };
    // SCR: urea reduces NOx over a lean exhaust once the catalyst is warm.
    const scr = at?.scr ? { conversion: DIESEL_DATA.scrConversion / (1 + Math.exp(-(exhaustT - DIESEL_DATA.scrLightOff) / 20)) } : undefined;
    const noxLeft = (1 - conv.nox) * (1 - (scr?.conversion ?? 0));
    const pmLeft = at?.filter ? 1 - DIESEL_DATA.filterEfficiency : 1;
    const gas = Math.max(em.gas, 1e-12);
    return {
      engineOut,
      tailpipe: {
        co: engineOut.co * (1 - conv.co), hc: engineOut.hc * (1 - conv.hc), nox: engineOut.nox * noxLeft,
        pm: engineOut.pm === undefined ? undefined : engineOut.pm * pmLeft,
      },
      ppm: { co: (coMoles / gas) * 1e6, hc: (hcMoles / gas) * 1e6, nox: (em.no / gas) * 1e6 },
      co2: specific(co2),
      grams: {
        engineOut: { co, hc, nox, pm: this.diesel ? em.soot * 1e3 : undefined },
        tailpipe: { co: co * (1 - conv.co), hc: hc * (1 - conv.hc), nox: nox * noxLeft, pm: this.diesel ? em.soot * 1e3 * pmLeft : undefined },
      },
      catalyst,
      scr,
      pressureDrop: { catalyst: this.dpSum.catalyst / 720, filter: this.dpSum.filter / 720 },
      lambda,
    };
  }

  /**
   * Burn angles of cylinder 1 from its recorded heat release: start = ignition, duration
   * from ignition to 95 % burned (the slow diffusion tail makes 100 % meaningless).
   */
  private dieselBurn() {
    const d = this.dieselLast;
    const empty = { start: 0, duration: 0, ca10: 0, ca50: 0, ca90: 0, atExhaustOpen: 0 };
    if (!d || d.ignition === undefined || !d.profile || !d.profile.burned.length) return empty;
    const { angle, burned } = d.profile;
    const total = (d.injected / this.gas.molarMass[I_FUEL]) * this.config.combustion.efficiency;
    const at = (f: number) => {
      const target = f * total;
      for (let k = 0; k < burned.length; k++) {
        if (burned[k] >= target) {
          const b0 = k ? burned[k - 1] : 0, a0 = k ? angle[k - 1] : d.ignition!;
          return a0 + ((angle[k] - a0) * (target - b0)) / Math.max(burned[k] - b0, 1e-30);
        }
      }
      return angle[angle.length - 1];
    };
    const ca95 = at(0.95);
    return {
      start: d.ignition, duration: ca95 - d.ignition, ca10: at(0.1), ca50: at(0.5), ca90: at(0.9),
      atExhaustOpen: total > 0 ? Math.min(burned[burned.length - 1] / total, 1) : 0,
    };
  }

  /** Oxygen trapped in cylinder 1 at intake closing over what this fuel would burn. */
  private trappedLambda(fuel: number): number {
    const o2 = this.cyc[0].o2AtIvc;
    if (!(fuel > 0) || o2 === undefined) return Infinity;
    return o2 / ((fuel / this.gas.molarMass[I_FUEL]) * this.gas.stoichO2());
  }

  private dieselResult(): DieselResult | undefined {
    if (!this.diesel) return undefined;
    const d = this.dieselLast;
    if (!d) return undefined;
    const delay = d.ignition !== undefined ? d.ignition - d.soi : NaN;
    return {
      injectionStart: d.soi,
      injectionEnd: d.soi + ((d.injected / d.rate) * this.omega),
      ignitionAngle: d.ignition,
      ignitionDelay: delay,
      ignitionDelayMs: (delay / this.omega) * 1000,
      premixedFraction: d.injected > 0 ? (d.nPremixed * this.gas.molarMass[I_FUEL]) / d.injected : 0,
      maxPressureRise: d.maxRise,
      fuelPerStroke: d.injected,
      railPressure: d.rail,
      flameTemperature: this.flamePeak,
      trappedLambda: this.trappedLambda(d.injected),
    };
  }

  private turboResult(turbineWork: number, compressorWork: number): TurboResult | undefined {
    const ts = this.turboState;
    if (!ts) return undefined;
    const amb = this.config.ambient;
    const perSecond = this.config.operating.rpm / 120;
    const rho1 = ts.p1 / (287 * amb.temperature);
    const phi = ts.flow / (rho1 * ts.U * (2 * ts.rc) ** 2);
    return {
      speed: (ts.omega * 30) / Math.PI,
      tipSpeed: ts.U,
      boost: this.nodes[this.inletNode].fixed!.p - amb.pressure,
      target: ts.targetP - amb.pressure,
      wastegate: this.wastegateOpening(),
      vanes: ts.vgt ? this.vaneOpening() : undefined,
      compressorEfficiency: ts.eta,
      chokeShare: phi / ts.comp.chokeFlow,
      inletPressure: ts.p1,
      compressorOutletT: ts.T2,
      chargeT: ts.T3,
      turbinePower: turbineWork * perSecond - ts.kb * ts.omega * ts.omega,
      compressorPower: compressorWork * perSecond,
      exhaustBackpressure: this.meanSum.exhaustP / 720 - amb.pressure,
    };
  }

  private buildResult(s: ReturnType<EngineSimulator['summarize']>, trace: CycleTrace | undefined, cycles: number, converged: boolean): CycleResult {
    const e = this.config;
    const nc = this.cylNodes.length;
    const vd = this.geom.displaced * nc;
    const lhv = this.gas.heatingValue(this.injection !== 'vapour');
    const imepGross = s.wGross / vd;
    const pmep = s.wPump / vd;
    const imepNet = imepGross + pmep;
    const pMax = Math.max(...this.cyc.map((c) => c.pMax));
    const fmep = chenFlynnFmep(e.friction, pMax, this.meanPistonSpeed);
    const bmep = imepNet - fmep;
    const torque = (bmep * vd) / (4 * Math.PI);
    const power = (torque * e.operating.rpm * 2 * Math.PI) / 60;
    const fuelEnergy = s.fuelIn * lhv;
    const wNet = s.wGross + s.wPump;
    const brake = bmep * vd;
    const friction = fmep * vd;
    const rhoAir = e.ambient.pressure / (((R_UNIVERSAL * this.gas.moles(this.gas.freshCharge(0))) / 1) * e.ambient.temperature);
    const cyc0 = this.cyc[0];
    const ivc = cyc0.ivc!;
    // The charge that burned in this cycle: if the intake already closed again (before BDC,
    // Miller), its combustion was set aside at that moment.
    const burnedThisCycle = cyc0.spark || !cyc0.last ? { spark: cyc0.spark, knockIntegral: cyc0.knockIntegral, knockOnset: cyc0.knockOnset, knockEndGas: cyc0.knockEndGas } : cyc0.last;
    const sp = burnedThisCycle.spark;
    const a = e.combustion.wiebeA, m = e.combustion.wiebeM;
    const dur = sp && !sp.burnedInstantly ? sp.duration : 0;
    const start = sp ? sp.start : 0;
    const exhaustMeanT = this.meanSum.exhaustT / 720;
    const intakeMean = this.meanSum.intakeP / 720;
    const emissions = this.emissionsResult(s, brake, ivc.residual, exhaustMeanT);
    const burn = this.diesel ? this.dieselBurn() : {
      start, duration: dur,
      ca10: start + (dur ? wiebeAngle(0.1, dur, a, m) : 0),
      ca50: start + (dur ? wiebeAngle(0.5, dur, a, m) : 0),
      ca90: start + (dur ? wiebeAngle(0.9, dur, a, m) : 0),
      atExhaustOpen: !sp ? 0 : sp.burnedInstantly ? 1 : wiebe(wrapCycle(this.evoAngle(0)), start, dur, a, m),
    };
    return {
      rpm: e.operating.rpm,
      throttle: e.operating.throttle,
      cycles,
      converged,
      displacement: vd,
      imepGross,
      imepNet,
      pmep,
      fmep,
      bmep,
      torque,
      power,
      airPerCycle: s.air,
      fuelPerCycle: s.fuelIn,
      volumetricEfficiency: s.air / (rhoAir * vd),
      trappedMass: ivc.mass,
      trappedFuel: ivc.masses[I_FUEL],
      residualFraction: ivc.residual,
      indicatedEfficiency: fuelEnergy > 0 ? wNet / fuelEnergy : 0,
      brakeEfficiency: fuelEnergy > 0 ? brake / fuelEnergy : 0,
      bsfc: brake > 0 ? (s.fuelIn / brake) * 3.6e9 : Infinity,
      pMax: cyc0.pMax,
      pMaxAngle: cyc0.pMaxAngle,
      burnDuration: burn.duration,
      ca10: burn.ca10,
      ca50: burn.ca50,
      ca90: burn.ca90,
      burnedAtExhaustOpen: burn.atExhaustOpen,
      meanPistonSpeed: this.meanPistonSpeed,
      sparkAngle: this.diesel ? burn.start : e.combustion.model === 'instant' ? 0 : -e.combustion.sparkAdvance,
      knock: { occurs: burnedThisCycle.knockOnset !== undefined, onsetAngle: burnedThisCycle.knockOnset, endGasFraction: burnedThisCycle.knockEndGas, integral: burnedThisCycle.knockIntegral },
      ecu: this.ecu?.last ? { ...this.ecu.last, knockSettled: this.ecu.knock.settled, fuelCut: this.fuelCut, ...(this.ecu.last.egr !== undefined ? { egrValve: this.egrShare, egrThrottle: 1 - Math.exp(-this.egrThrottle) } : {}) } : undefined,
      meanIntakePressure: intakeMean,
      meanExhaustTemperature: exhaustMeanT,
      meanIntakeTemperature: this.meanSum.intakeT / 720,
      peakGasTemperature: this.gasPeak,
      peakBurnedTemperature: this.burnedPeak,
      wallTemperature: this.wallT,
      emissions,
      egrRate: s.egrMass > 0 ? s.egrMass / (s.air + s.egrMass) : 0,
      turbo: this.turboResult(s.wTurbine, this.y[this.compressorAcc]),
      diesel: this.dieselResult(),
      energy: {
        fuel: fuelEnergy,
        brake,
        friction,
        pumping: -s.wPump,
        wallHeat: s.q,
        coolerHeat: s.qCooler,
        exhaustPipeHeat: s.qPipe,
        exhaust: fuelEnergy - wNet - s.q - s.qCooler,
        // Exact balances over the recorded cycle (storage change included): they test the numerics.
        closureError: fuelEnergy > 0 ? (s.hIn - s.hOut - wNet - s.q - s.qCooler - s.qPipe - s.wTurbine - s.dE) / fuelEnergy : 0,
        massClosureError: s.massIn > 0 ? (s.massIn - s.massOut - s.dM) / s.massIn : 0,
      },
      lhv,
      trapped: { masses: Array.from(ivc.masses), U: ivc.U, T: ivc.T, p: ivc.p, V: ivc.V, theta: wrapCycle(this.ivcAngle(0)) },
      trace,
    };
  }
}

function sum(a: ArrayLike<number>): number {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += a[k];
  return s;
}

export function simulate(config: EngineConfig, options?: SimulationOptions): CycleResult {
  return new EngineSimulator(config, options).run();
}
