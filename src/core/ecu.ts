/**
 * Engine control unit: calibration maps looked up every cycle from what the ECU can
 * measure (engine speed, pedal, the air the previous cycle took in), plus knock control.
 *
 * Maps (all editable):
 * - spark: advance, deg BTDC, over rpm × charge (petrol).
 * - lambda: air-fuel ratio target over rpm × charge (petrol).
 * - boost: full-pedal boost target, Pa gauge, over rpm (turbo). The pedal scales it as before.
 * - injection: start of injection, deg BTDC, over rpm × pedal (diesel).
 * - pilotQuantity, pilotDwell: the pilot injection's fuel, mg, and the time between its end and the
 *   main injection's start, µs, over rpm × pedal (diesel with a pilot). A quantity of 0: none there.
 * - enrich: full-pedal lambda over rpm (petrol): replaces the lambda map as the pedal
 *   nears the floor, the way real ECUs enrich on throttle position (power enrichment).
 * - egr: EGR rate target (share of the charge that is recirculated exhaust), over rpm ×
 *   pedal; the ECU's loop moves the valve (config egr.opening fully open) to hold it, and
 *   a target of none shuts it. None at idle and at full pedal, as production ECUs do.
 * - smoke: richest lambda the smoke limiter allows, over rpm (diesel).
 *
 * "Charge" is the fresh air trapped per cycle relative to filling the displacement at
 * ambient density (the volumetric efficiency): about 1 at full throttle without turbo,
 * up to 2 or more with boost. It is the load signal a real ECU computes from its
 * air-flow meter or manifold pressure sensor.
 */
import { DEFAULT_DIESEL_INJECTION, EngineConfig, PilotInjection } from './config';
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
  /** Pilot injection by rpm × pedal (config diesel.pilot): quantity, mg, and dwell before the main one, µs; absent: the configured ones. */
  pilotQuantity?: Map2D;
  pilotDwell?: Map2D;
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
  /** Pilot injection: fuel, mg, and time from its end to the main one, µs (diesel with a pilot). */
  pilotQuantity?: number;
  pilotDwell?: number;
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
 * The default EGR map on an rpm axis, rate targets by pedal: none at idle and at full pedal.
 * Diesel (high-pressure EGR, NOx): 35 % at light load, 20 % at half, 5 % at 80 % pedal.
 * Petrol (cooled EGR, against pumping and knock): 10-15 % at part load. Typical of
 * production engines (DieselNet, EGR systems; Toyota and Mazda cooled-EGR petrol engines).
 */
export const EGR_MAP_PEDALS = [0, 0.1, 0.5, 0.8, 1];
export function defaultEgrMap(x: number[], diesel: boolean): Map2D {
  const rates = diesel ? [0, 0.35, 0.2, 0.05, 0] : [0, 0.1, 0.15, 0.1, 0];
  return { x: [...x], y: [...EGR_MAP_PEDALS], z: rates.map((r) => x.map(() => r)) };
}

/**
 * The default pilot injection maps on an rpm axis: the configured quantity and dwell, and no pilot in
 * the corner of high speed and high load, where it costs smoke (Toyota's patent US 7,337,767 says it
 * has to be stopped there for that reason). Where that corner starts is not published: here, past 0.6
 * of the product of engine speed (share of the rev limit) and pedal, about three quarters of rated
 * power. The dwell is the same time everywhere, like the ignition delay it goes with.
 */
export const PILOT_MAP_PEDALS = [0, 0.25, 0.5, 0.75, 1];
const PILOT_OUTPUT_END = 0.6;
export function defaultPilotMaps(pilot: PilotInjection, x: number[], revLimit: number): { pilotQuantity: Map2D; pilotDwell: Map2D } {
  const y = PILOT_MAP_PEDALS;
  return {
    pilotQuantity: { x: [...x], y: [...y], z: y.map((p) => x.map((r) => ((r / revLimit) * p <= PILOT_OUTPUT_END ? pilot.quantity : 0))) },
    pilotDwell: { x: [...x], y: [...y], z: y.map(() => x.map(() => pilot.dwell)) },
  };
}

/**
 * Gives a diesel a pilot injection, or takes it away. Its maps in the ECU go with it: the default ones
 * if it has none, and none without a pilot, so an engine that never had one and one that lost it are the same.
 */
export function setPilot(e: EngineConfig, pilot: PilotInjection | undefined) {
  const { pilot: _, ...diesel } = e.diesel ?? DEFAULT_DIESEL_INJECTION;
  e.diesel = pilot ? { ...diesel, pilot } : diesel;
  if (!e.ecu) return;
  const { pilotQuantity, pilotDwell, ...ecu } = e.ecu;
  e.ecu = ecu;
  if (!pilot || !ecu.injection) return;
  const maps = defaultPilotMaps(pilot, ecu.injection.x, ecu.revLimit);
  e.ecu = { ...ecu, pilotQuantity: pilotQuantity ?? maps.pilotQuantity, pilotDwell: pilotDwell ?? maps.pilotDwell };
}

/** Highest EGR rate target the ECU takes. */
export const EGR_MAX_RATE = 0.6;

/** Pedal range over which the full-pedal enrichment blends in. */
export const ENRICH_PEDAL = { from: 0.85, to: 0.95 };

/** The ECU's lookups for one cycle (knock retard comes from KnockControl). */
export function ecuCommand(e: EngineConfig, ecu: EcuConfig, rpm: number, pedal: number, charge: number, knockRetard: number): EcuCommand {
  const diesel = !!FUELS[e.fuel.id].compressionIgnition;
  const cmd: EcuCommand = { knockRetard: 0, phi: e.fuel.equivalenceRatio, charge };
  if (diesel) {
    if (ecu.injection) cmd.injectionStart = lookup2D(ecu.injection, rpm, pedal);
    if (e.diesel?.pilot && ecu.pilotQuantity) cmd.pilotQuantity = Math.max(lookup2D(ecu.pilotQuantity, rpm, pedal), 0);
    if (e.diesel?.pilot && ecu.pilotDwell) cmd.pilotDwell = Math.max(lookup2D(ecu.pilotDwell, rpm, pedal), 0);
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
    // Ignition delay is roughly constant in time, so in crank degrees it grows with rpm:
    // the injection moves earlier with speed (about 3 deg per 1000 rpm), and a little
    // later at low pedal, where there is less fuel to burn.
    const soi0 = e.diesel?.injectionStart ?? 6;
    const pedal = [0, 0.25, 0.5, 0.75, 1];
    ecu.injection = { x: [...x], y: pedal, z: pedal.map((p) => x.map((r) => Math.round((soi0 + 3 * ((r - 2000) / 1000) - 2 * (1 - p)) * 2) / 2)) };
    ecu.smoke = { x: [...x], z: x.map(() => Math.round((1 / e.fuel.equivalenceRatio) * 100) / 100) };
    if (e.diesel?.pilot) Object.assign(ecu, defaultPilotMaps(e.diesel.pilot, x, revLimit));
  } else {
    const y = chargeAxis(turbo, e.turbo?.boost ?? 0, e.ambient.pressure);
    ecu.spark = { x: [...x], y, z: y.map((c) => x.map((r) => mbtSpark(e, r, c))) };
    ecu.lambda = d.lambda ?? { x: [...x], y: [...y], z: y.map(() => x.map(() => Math.round((1 / e.fuel.equivalenceRatio) * 100) / 100)) };
  }
  return ecu;
}
