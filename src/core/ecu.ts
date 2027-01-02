/**
 * Engine control unit: calibration maps looked up every cycle from what the ECU can
 * measure (engine speed, pedal, the air the previous cycle took in), plus knock control.
 *
 * Maps (all editable):
 * - spark: advance, deg BTDC, over rpm × charge (petrol).
 * - lambda: air-fuel ratio target over rpm × charge (petrol).
 * - boost: full-pedal boost target, Pa gauge, over rpm (turbo). The pedal asks for a share of it
 *   (boostDemand in simulator.ts); a diesel's part pedal, for a share of the engine's own boost at most
 *   (boostAsked there), so a map that asks for more only counts near the floor; and its EGR loop may ask for a little more to make its EGR flow.
 * - injection: start of injection, deg BTDC, over rpm × pedal (diesel).
 * - enrich: full-pedal lambda over rpm (petrol): replaces the lambda map as the pedal
 *   nears the floor, the way real ECUs enrich on throttle position (power enrichment).
 * - egr: EGR rate target (share of the charge that is recirculated exhaust), over rpm ×
 *   pedal; the ECU's loop moves the valve (config egr.opening fully open), and in a diesel the
 *   vanes and the intake throttle, to hold it, and a target of none shuts it. None at idle and at full pedal, as production ECUs do.
 * - smoke: richest lambda the smoke limiter allows, over rpm (diesel).
 *
 * "Charge" is the fresh air trapped per cycle relative to filling the displacement at
 * ambient density (the volumetric efficiency): about 1 at full throttle without turbo,
 * up to 2 or more with boost. It is the load signal a real ECU computes from its
 * air-flow meter or manifold pressure sensor.
 */
import { DEFAULT_DIESEL_INJECTION, EngineConfig, RAIL_SHARE } from './config';
import { burnDuration, wiebeAngle } from './models/combustion';
import { FUELS } from './thermo/fuels';
import { Valve } from './valves';

export interface Map1D {
  x: number[];
  z: number[];
}

/** z[j][i] is the value at x[i], y[j]. */
export interface Map2D {
  x: number[];
  y: number[];
  z: number[][];
}

export interface EcuConfig {
  enabled: boolean;
  spark?: Map2D;
  lambda?: Map2D;
  /** Full-pedal lambda by rpm (petrol); absent: the lambda map holds at full pedal too. */
  enrich?: Map1D;
  /** EGR rate target by rpm × pedal (the valve follows it); absent: the valve at the configured opening. */
  egr?: Map2D;
  /** Cam phasers (engine with vvt), crank deg from the cam card by rpm × pedal: intake advance, exhaust retard. */
  camIntake?: Map2D;
  camExhaust?: Map2D;
  boost?: Map1D;
  injection?: Map2D;
  smoke?: Map1D;
  /** Closed-loop knock control: retards the spark when the knock sensor hears knock. */
  knockControl: boolean;
  /** Rev limiter, rpm: fuel is cut above it (transients and the dyno range). */
  revLimit: number;
}

/** What the ECU decides for one cycle. */
export interface EcuCommand {
  /** Spark advance, deg BTDC, after knock retard (petrol). */
  spark?: number;
  /** Spark advance the map asks for, deg BTDC (petrol). */
  sparkMap?: number;
  knockRetard: number;
  /** Equivalence ratio (1/lambda): mixture target (petrol) or smoke limit (diesel). */
  phi: number;
  /** Full-pedal boost target, Pa gauge (turbo). */
  boost?: number;
  /** Start of injection, deg BTDC (diesel). */
  injectionStart?: number;
  /** EGR rate target, share of the charge. */
  egr?: number;
  /** Cam phasers: intake advance and exhaust retard, crank deg. */
  camIntake?: number;
  camExhaust?: number;
  /** Charge (load) the lookups used. */
  charge: number;
}

function clampIndex(axis: number[], v: number): [number, number, number] {
  const n = axis.length;
  if (n === 1 || v <= axis[0]) return [0, 0, 0];
  if (v >= axis[n - 1]) return [n - 1, n - 1, 0];
  let i = 0;
  while (i < n - 2 && axis[i + 1] <= v) i++;
  return [i, i + 1, (v - axis[i]) / (axis[i + 1] - axis[i])];
}

/** Linear interpolation, held flat beyond the axis ends (as ECUs do). */
export function lookup1D(m: Map1D, x: number): number {
  const [i, j, f] = clampIndex(m.x, x);
  return m.z[i] + (m.z[j] - m.z[i]) * f;
}

export function lookup2D(m: Map2D, x: number, y: number): number {
  const [i0, i1, fx] = clampIndex(m.x, x);
  const [j0, j1, fy] = clampIndex(m.y, y);
  const a = m.z[j0][i0] + (m.z[j0][i1] - m.z[j0][i0]) * fx;
  const b = m.z[j1][i0] + (m.z[j1][i1] - m.z[j1][i0]) * fx;
  return a + (b - a) * fy;
}

/**
 * Lowest rail pressure held, Pa, or the maximum if that is lower. An assumption: the share of a low
 * maximum would leave the fuel at about the cylinder's own pressure (17 % of 300 bar is 51), and the
 * lowest the N57's bench shows is 305 bar.
 */
const RAIL_FLOOR = 250e5;

/**
 * Rail pressure the ECU holds, Pa, from the highest one the system gives (diesel), at a speed and
 * for the fuel of one injection, kg per stroke per m³ of displacement (as the table's mg per litre).
 */
export function railPressureAt(max: number, rpm: number, fuel: number): number {
  return Math.max(max * lookup2D(RAIL_SHARE, rpm, fuel * 1000), Math.min(max, RAIL_FLOOR));
}

/**
 * The ECU with its maps cut to one engine speed, by the same interpolation the lookups start with:
 * all that a run at that speed can read of them. Two ECUs alike here run the engine alike.
 */
export function ecuAtSpeed(ecu: EcuConfig, rpm: number): object {
  const row = (x: number[], z: number[]) => lookup1D({ x, z }, rpm);
  const cut = (m: unknown) => {
    if (typeof m !== 'object' || m === null) return m;
    if ('y' in m) return { y: (m as Map2D).y, z: (m as Map2D).z.map((z) => row((m as Map2D).x, z)) };
    return row((m as Map1D).x, (m as Map1D).z);
  };
  return Object.fromEntries(Object.entries(ecu).map(([name, value]) => [name, cut(value)]));
}

/** A cam phaser map on an rpm axis, the cam at its cam-card position everywhere. */
export function flatCamMap(x: number[]): Map2D {
  const y = [0, 0.25, 0.5, 0.75, 1];
  return { x: [...x], y, z: y.map(() => x.map(() => 0)) };
}

/**
 * Valve overlap at full load of a turbocharged direct-injection engine by rpm, crank deg between
 * 1 mm of lift on each side, the intake opening at TDC. At low speed the boost is above the
 * exhaust pressure, so with both valves open it blows the burned gas out (scavenging): a cooler
 * charge, less knock and more gas for the turbine. The fuel is metered for all the air, so the
 * exhaust stays at λ 1, the charge burns a little rich and the consumption goes up.
 * Measured by the US EPA on a 1.5 turbo with both phasers (Honda L15B7, 2016): Stuhldreher et al.,
 * Benchmarking a 2016 Honda Civic 1.5-Liter L15B7 Turbocharged Engine..., SAE 2018-01-0319,
 * figs. A.5, A.6 and A.9, read at the highest loads. From 3000 rpm there is none.
 */
const SCAVENGING_OVERLAP: Map1D = { x: [1000, 1500, 2000, 2500, 3000], z: [0, 30, 22, 8, 0] };
const EVENT_LIFT = 1e-3;

/** Full-pedal cam positions by rpm that give that overlap, as far as the phasers go; parked where there is none. */
export function scavengingCams(e: EngineConfig, x: number[]): { intake: number[]; exhaust: number[] } {
  const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, 0), max));
  // Parked events at 1 mm, crank deg after gas-exchange TDC.
  const opens = new Valve(e.intakeValve, 'intake').rampTo(EVENT_LIFT) - e.intakeValve.open;
  const closes = e.exhaustValve.close - new Valve(e.exhaustValve, 'exhaust').rampTo(EVENT_LIFT);
  const advance = clamp(opens, e.vvt!.intake);
  const overlap = x.map((rpm) => lookup1D(SCAVENGING_OVERLAP, rpm));
  return {
    intake: overlap.map((o) => (o > 0 ? advance : 0)),
    exhaust: overlap.map((o) => (o > 0 ? clamp(opens - advance + o - closes, e.vvt!.exhaust) : 0)),
  };
}

/**
 * How a diesel's EGR rate falls with speed, as a share of the low-speed one: a BMW N57 at 2.3 bar of
 * BMEP, from 35 % at 1000 rpm to 26 at 2000, 13 at 2500, 8 at 3000, 5 at 3500 and none from 4250 (US
 * EPA test data package, 2018, scripts/data/n57-epa-steady.json). The rate was not measured: it is
 * estimated from the air flow, as what the air falls short of filling the cylinders as it does with
 * the EGR valve shut at that speed, good to a few points of EGR. Above 2000 rpm it falls much alike
 * from 2.3 to 11 bar; below, the rate at 9-11 bar rises with speed instead of falling. One engine, for
 * the US market of 2015 (it has a NOx trap and SCR as well).
 */
const DIESEL_EGR_SPEED: Map1D = {
  x: [1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750, 4000, 4250],
  z: [1, 1, 0.91, 0.91, 0.75, 0.55, 0.39, 0.3, 0.22, 0.14, 0.14, 0.08, 0.03, 0],
};

/**
 * The default EGR map on an rpm axis, rate targets by pedal: none at idle and at full pedal.
 * Diesel (high-pressure EGR, NOx): at low speed 35 % at light load, 20 % at half, 5 % at 80 % pedal,
 * and less as the speed rises (DIESEL_EGR_SPEED), in whole points.
 * Petrol (cooled EGR, against pumping and knock): 10-15 % at part load, at any speed. Typical of
 * production engines (DieselNet, EGR systems; Toyota and Mazda cooled-EGR petrol engines).
 */
export const EGR_MAP_PEDALS = [0, 0.1, 0.5, 0.8, 1];
export function defaultEgrMap(x: number[], diesel: boolean): Map2D {
  const rates = diesel ? [0, 0.35, 0.2, 0.05, 0] : [0, 0.1, 0.15, 0.1, 0];
  const at = (rate: number, rpm: number) => (diesel ? Math.round(100 * rate * lookup1D(DIESEL_EGR_SPEED, rpm)) / 100 : rate);
  return { x: [...x], y: [...EGR_MAP_PEDALS], z: rates.map((r) => x.map((rpm) => at(r, rpm))) };
}

/** Highest EGR rate target the ECU takes. */
export const EGR_MAX_RATE = 0.6;

/** The lowest and the highest value a cell of each map takes, as it is stored. */
export const MAP_RANGE = {
  spark: [-30, 60], lambda: [0.6, 2.5], enrich: [0.6, 2.5], boost: [0, 4e5], injection: [-20, 40],
  smoke: [1, 3], egr: [0, EGR_MAX_RATE], camIntake: [0, 70], camExhaust: [0, 70],
} satisfies Partial<Record<keyof EcuConfig, [number, number]>>;
export type EcuMapId = keyof typeof MAP_RANGE;
/** A map's value, or the nearest that it takes. */
export const inMapRange = (id: EcuMapId, v: number) => Math.min(Math.max(v, MAP_RANGE[id][0]), MAP_RANGE[id][1]);

/** Pedal range over which the full-pedal enrichment blends in. */
export const ENRICH_PEDAL = { from: 0.85, to: 0.95 };

/** The ECU's lookups for one cycle (knock retard comes from KnockControl). */
export function ecuCommand(e: EngineConfig, ecu: EcuConfig, rpm: number, pedal: number, charge: number, knockRetard: number): EcuCommand {
  const diesel = !!FUELS[e.fuel.id].compressionIgnition;
  const cmd: EcuCommand = { knockRetard: 0, phi: e.fuel.equivalenceRatio, charge };
  if (diesel) {
    if (ecu.injection) cmd.injectionStart = lookup2D(ecu.injection, rpm, pedal);
    if (ecu.smoke) cmd.phi = 1 / Math.max(lookup1D(ecu.smoke, rpm), 0.5);
  } else {
    let lambda = ecu.lambda ? lookup2D(ecu.lambda, rpm, charge) : 1 / e.fuel.equivalenceRatio;
    if (ecu.enrich && pedal > ENRICH_PEDAL.from) {
      const f = Math.min((pedal - ENRICH_PEDAL.from) / (ENRICH_PEDAL.to - ENRICH_PEDAL.from), 1);
      lambda += (lookup1D(ecu.enrich, rpm) - lambda) * f;
    }
    if (ecu.lambda || ecu.enrich) cmd.phi = 1 / Math.max(lambda, 0.5);
    if (ecu.spark) {
      cmd.sparkMap = lookup2D(ecu.spark, rpm, charge);
      cmd.knockRetard = ecu.knockControl ? knockRetard : 0;
      cmd.spark = cmd.sparkMap - cmd.knockRetard;
    }
  }
  if (e.turbo?.enabled && ecu.boost) cmd.boost = Math.max(lookup1D(ecu.boost, rpm), 0);
  if (e.egr && e.egr.opening > 0 && ecu.egr) cmd.egr = Math.min(Math.max(lookup2D(ecu.egr, rpm, pedal), 0), EGR_MAX_RATE);
  if (e.vvt && e.vvt.intake > 0 && ecu.camIntake) cmd.camIntake = Math.min(Math.max(lookup2D(ecu.camIntake, rpm, pedal), 0), e.vvt.intake);
  if (e.vvt && e.vvt.exhaust > 0 && ecu.camExhaust) cmd.camExhaust = Math.min(Math.max(lookup2D(ecu.camExhaust, rpm, pedal), 0), e.vvt.exhaust);
  return cmd;
}

/** Charge from which the lambda map's rows are those of full pedal; below it, part load. */
export const FULL_LOAD_CHARGE = 0.8;

/**
 * The mixtures a petrol engine is asked for, lambda, as `ecuCommand` reads them: the ECU's maps when it
 * is on (`mapped`; `partMapped`, those at part load), the fuel's setting where it is off or has no map.
 * `part` at part load, `all` at any load.
 */
export function askedLambdas(e: EngineConfig): { part: number[]; all: number[]; mapped: boolean; partMapped: boolean } {
  const ecu = e.ecu?.enabled ? e.ecu : undefined, m = ecu?.lambda;
  const rows = m?.z ?? [[1 / e.fuel.equivalenceRatio]];
  const part = m ? rows.filter((_, j) => m.y[j] < FULL_LOAD_CHARGE) : rows;
  return { part: (part.length ? part : rows.slice(0, 1)).flat(), all: [...rows.flat(), ...(ecu?.enrich?.z ?? [])], mapped: !!(m || ecu?.enrich), partMapped: !!m };
}

/**
 * Knock control. In a transient it works like a real one: a fixed retard on every knock
 * event, crept back a little each clean cycle. For a steady operating point it homes in
 * on the knock limit by halving its step each time it changes direction, so the point
 * settles just on the safe side of knock instead of see-sawing.
 */
export class KnockControl {
  retard = 0;
  private step = KNOCK.steadyStep;
  private dir = 0;
  settled = false;

  constructor(readonly mode: 'steady' | 'transient', retard = 0) {
    // Starting from a nearby point's retard: the limit is probably close, search finer.
    this.retard = retard;
    if (retard > 0) this.step = KNOCK.steadyStep / 2;
  }

  /** Search again around the retard found, finely: the engine changed a little. */
  refine() {
    this.settled = false;
    this.step = KNOCK.minStep;
    this.dir = 0;
  }

  update(knocked: boolean) {
    if (this.mode === 'transient') {
      this.retard = knocked ? Math.min(this.retard + KNOCK.transientRetard, KNOCK.maxRetard) : Math.max(this.retard - KNOCK.transientRecover, 0);
      return;
    }
    if (this.settled) {
      // Knock after settling (the gas was still warming up): nudge on, finely.
      if (!knocked) return;
      this.settled = false;
      this.step = KNOCK.minStep;
      this.dir = 1;
      this.retard = Math.min(this.retard + this.step, KNOCK.maxRetard);
      return;
    }
    if (knocked) {
      // Nothing more to give: the engine knocks even at full retard (diagnostics say so).
      if (this.retard >= KNOCK.maxRetard) { this.settled = true; return; }
      if (this.dir < 0) this.step = Math.max(this.step / 2, KNOCK.minStep);
      this.dir = 1;
      this.retard = Math.min(this.retard + this.step, KNOCK.maxRetard);
      return;
    }
    // A clean cycle: done if there is nothing to give back, or the step is already fine.
    if (this.retard <= 0) { this.settled = true; return; }
    if (this.dir > 0) this.step = Math.max(this.step / 2, KNOCK.minStep);
    if (this.dir > 0 && this.step <= KNOCK.minStep) { this.settled = true; return; }
    this.dir = -1;
    this.retard = Math.max(this.retard - this.step, 0);
  }
}

export const KNOCK = {
  steadyStep: 4,
  minStep: 1,
  maxRetard: 30,
  transientRetard: 2,
  transientRecover: 0.15,
};

// ---------------------------------------------------------------- default calibration

/** Rpm axis from idle to the rev limit, about a dozen points. */
function rpmAxis(revLimit: number): number[] {
  const step = revLimit > 10000 ? 1000 : 500;
  const out = [800];
  for (let v = 1000; v < revLimit; v += step) out.push(v);
  out.push(revLimit);
  return out;
}

function chargeAxis(turbo: boolean, boost: number, ambient: number): number[] {
  const top = turbo ? Math.ceil((1 + boost / ambient) * 1.1 * 5) / 5 : 1.2;
  const out = [0.2, 0.4, 0.6, 0.8, 1.0];
  for (let v = 1.2; v <= top + 1e-9; v += turbo ? 0.2 : 0.2) out.push(Math.round(v * 10) / 10);
  return out;
}

/**
 * Spark advance for best torque (MBT), estimated from the model's own burn: the advance
 * that puts 50 % burned at 9 deg after TDC. Pressure and temperature at the spark are
 * estimated from the charge by compressing it polytropically. Knock control then
 * retards it wherever the engine knocks, as in a real calibration.
 */
export function mbtSpark(e: EngineConfig, rpm: number, charge: number): number {
  const fuel = FUELS[e.fuel.id];
  const T_ivc = 340;
  const residual = Math.min(Math.max(0.13 - 0.08 * charge, 0.04), 0.13);
  const p_ivc = Math.max(charge, 0.1) * e.ambient.pressure * (T_ivc / e.ambient.temperature) * 0.95;
  const r = 0.75 * e.cylinders.compressionRatio;
  const p = p_ivc * Math.pow(r, 1.32);
  const Tu = T_ivc * Math.pow(r, 0.32);
  const duration = burnDuration(e.combustion.burnDuration, fuel, rpm, e.fuel.equivalenceRatio, Tu, p, residual);
  const to50 = wiebeAngle(0.5, duration, e.combustion.wiebeA, e.combustion.wiebeM);
  return Math.round(Math.min(Math.max(to50 - 9, -10), 55) * 2) / 2;
}

export interface EcuDefaults {
  revLimit?: number;
  /** Full-pedal boost by rpm, Pa gauge; default: the configured boost everywhere. */
  boost?: Map1D;
  /** Lambda by rpm × charge; default: the configured lambda everywhere. */
  lambda?: Map2D;
}

/** How far open the EGR valve of a diesel with variable geometry is kept while its loop tries, so that there is a flow to measure. */
export const EGR_CRACK = 0.02;

/** The pedals of the default injection map, and how much later than its full-pedal rule it injects at each, crank deg. */
export const INJECTION_MAP_PEDALS = [0, 0.25, 0.5, 0.75, 1];
const PART_LOAD_LATER = [0, 4, 4, 2, 0];

/**
 * The default start of injection of a diesel (deg BTDC) on an rpm axis, `start` being the one at 2000 rpm
 * and full pedal. The ignition delay is roughly constant in time, so in crank degrees it grows with
 * rpm: the injection moves earlier with speed (about 3 deg per 1000 rpm), and a little later at low
 * pedal, where there is less fuel to burn. At part load it is `later` still, against the NOx, as road
 * diesels do: the N57 has half its fuel burned 13 to 24 deg after TDC between 5 and 15 bar of BMEP from
 * 1750 to 2750 rpm (US EPA test data package, 2018); with these 4 deg the DW10 has it at 10 to 13.
 * Not with the pedal up: a burn that late there gave half as much soot again, and nothing measured asks for it.
 */
export function defaultInjectionMap(x: number[], start: number, later: number[] = PART_LOAD_LATER): Map2D {
  const rule = (p: number, rpm: number) => Math.round((start + 3 * ((rpm - 2000) / 1000) - 2 * (1 - p)) * 2) / 2;
  return { x: [...x], y: [...INJECTION_MAP_PEDALS], z: INJECTION_MAP_PEDALS.map((p, j) => x.map((rpm) => rule(p, rpm) - later[j])) };
}

/** A starting calibration for an engine: MBT spark with knock control, its own lambda and boost. */
export function defaultEcu(e: EngineConfig, d: EcuDefaults = {}): EcuConfig {
  const diesel = !!FUELS[e.fuel.id].compressionIgnition;
  const turbo = !!e.turbo?.enabled;
  const revLimit = d.revLimit ?? 7000;
  const x = rpmAxis(revLimit);
  const ecu: EcuConfig = { enabled: true, knockControl: true, revLimit };
  if (turbo) ecu.boost = d.boost ?? { x: [...x], z: x.map(() => e.turbo!.boost) };
  // EGR: none at idle (combustion is already unsteady there) and falling from 80 % pedal to
  // none at full, where every bit of air makes torque.
  if (e.egr && e.egr.opening > 0) ecu.egr = defaultEgrMap(x, diesel);
  // Cams: parked at the cam card, but for the full-pedal scavenging of a turbocharged direct-injection
  // engine at low speed. Finding where else they pay is the calibration's job.
  if (e.vvt?.intake) ecu.camIntake = flatCamMap(x);
  if (e.vvt?.exhaust) ecu.camExhaust = flatCamMap(x);
  if (turbo && !diesel && e.fuel.injection === 'direct' && ecu.camIntake && ecu.camExhaust) {
    const full = scavengingCams(e, x);
    ecu.camIntake.z[ecu.camIntake.y.length - 1] = full.intake;
    ecu.camExhaust.z[ecu.camExhaust.y.length - 1] = full.exhaust;
  }
  if (diesel) {
    ecu.injection = defaultInjectionMap(x, e.diesel?.injectionStart ?? DEFAULT_DIESEL_INJECTION.injectionStart);
    ecu.smoke = { x: [...x], z: x.map(() => Math.round((1 / e.fuel.equivalenceRatio) * 100) / 100) };
  } else {
    const y = chargeAxis(turbo, e.turbo?.boost ?? 0, e.ambient.pressure);
    ecu.spark = { x: [...x], y, z: y.map((c) => x.map((r) => mbtSpark(e, r, c))) };
    ecu.lambda = d.lambda ?? { x: [...x], y: [...y], z: y.map(() => x.map(() => Math.round((1 / e.fuel.equivalenceRatio) * 100) / 100)) };
  }
  return ecu;
}

/** The maps that only make sense for one kind of fuel (first, the one it cannot do without). */
const PETROL_MAPS = ['spark', 'lambda', 'enrich'], DIESEL_MAPS = ['injection', 'smoke'];
/** Those that change with the fuel: the EGR rates are another for each. */
const FUEL_MAPS = [...PETROL_MAPS, ...DIESEL_MAPS, 'egr'] as (keyof EcuConfig)[];

/**
 * The ECU of an engine whose fuel has just been changed to `e.fuel`: the maps of that fuel and none of
 * the other's, with the rest (on or off, rev limit, boost, cams) as it is now. The maps come from `kept`,
 * the ECU the engine had with this fuel before, in its order of fields too: maps and calibrations are
 * found by the config's JSON. Without one, or if it had no such maps, from `now` if it has them (earlier
 * versions left them there on switching); if not, they start as in `defaultEcu`.
 */
export function ecuForFuel(e: EngineConfig, now: EcuConfig, kept?: EcuConfig): EcuConfig {
  const [own, others] = FUELS[e.fuel.id].compressionIgnition ? [DIESEL_MAPS, PETROL_MAPS] : [PETROL_MAPS, DIESEL_MAPS];
  const maps = [kept, now].find((x) => x?.[own[0] as keyof EcuConfig]) ?? defaultEcu(e, { revLimit: now.revLimit });
  const out: Partial<Record<keyof EcuConfig, unknown>> = {};
  for (const k of [...Object.keys(maps === kept ? kept : now), ...Object.keys(now), ...FUEL_MAPS] as (keyof EcuConfig)[]) {
    const v = (FUEL_MAPS.includes(k) ? maps : now)[k];
    if (v !== undefined && !others.includes(k)) out[k] = v;
  }
  return out as unknown as EcuConfig;
}

/** A saved engine running on another fuel than its preset: without the preset's maps for its own. */
export function dropFuelMaps(ecu: EcuConfig, saved: EcuConfig): void {
  for (const k of FUEL_MAPS) if (!saved[k]) delete ecu[k];
}
