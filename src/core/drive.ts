/**
 * Transient test ("drive"): the engine runs cycle by cycle with its speed free, driven by
 * a pedal sequence against a load. The load is either a vehicle in a fixed gear or
 * nothing at all (revving in neutral, only the engine's own inertia).
 *
 * Each cycle the simulator gives the brake torque (friction included); the crankshaft
 * then speeds up or slows down over that cycle:
 *
 *   J_eq dω/dt = T_engine − T_load
 *   J_eq = J_engine + m (r_wheel / G)² / η          (the car's mass seen at the crank)
 *   T_load = (m g C_rr + ½ ρ C_d A v²) r_wheel / (G η),   v = ω r_wheel / G
 *
 * Cycle-averaged torque with one speed update per cycle is the natural resolution of a
 * cycle simulation: the rpm changes between cycles, not within one.
 *
 * The ECU does what a real one does in a transient besides its maps: idle speed control
 * (opens the throttle bypass when the engine drops towards stalling), fuel cut on the
 * overrun (pedal released at speed) and the rev limiter.
 *
 * Gear changes (optional): at a chosen rpm, or where the next gear pulls harder at the
 * wheels (the crossing of the full-load wheel-force curves, from a full-pedal sweep before
 * the run). A change is what a driver does: lift and clutch in for the shift time (engine
 * free, car coasting), then let the clutch in while back on the pedal: the clutch slips,
 * passing up to its capacity, until engine and gearbox turn together. While it slips the
 * engine and the car are two bodies:
 *
 *   J_engine dω_e/dt = T_engine − T_clutch
 *   J_car    dω_c/dt = T_clutch − T_load,   J_car = m (r_wheel / G)² / η,  ω_c = v G / r_wheel
 *
 * Gearbox types differ in what happens during the change, not only in how long it takes:
 *  - manual: the driver lifts and declutches, the clutch slips back in;
 *  - automated manual (single clutch, robot): the same, done by the box, slower and gentler;
 *  - dual clutch: no lift, no gap: the next gear's clutch takes over the engine torque and
 *    slips, pulling the engine down to the new speed while it keeps driving the wheels;
 *  - seamless (F1): the next gear engages before the last lets go: the speeds are forced
 *    together at once (momentum kept, the difference in kinetic energy lost);
 *  - racing sequential (dog box, flat shift): pedal held, ignition/fuel cut for a few tens of
 *    ms to unload the dogs, then the dogs engage at once like the seamless box;
 *
 * Two ECU helpers, each optional: torque intervention, the dual-clutch box's: while the
 * next clutch pulls the engine down after a change up, the spark is retarded (diesel: less
 * fuel), so the clutch has less engine torque to fight; the energy then goes out of the
 * exhaust, into the turbine. And the throttle blip changing down: the throttle opens until
 * the engine reaches the lower gear's speed, so the clutch (or the dogs) need not drag it up.
 *  - CVT: no gears: the ratio moves continuously to hold the engine at a chosen speed (power
 *    peak at full pedal, lower with less), with the belt's extra losses. With the learned map
 *    it can instead follow the line of least fuel: the pedal asks for power, and the ECU picks
 *    the speed that makes that power on the least fuel and the throttle that gives it there
 *    (torque-based control, as in hybrids and CVT cars). Engine and car stay
 *    tied through a ratio G(t) that changes, so with the engine inertia moved to the wheel:
 *
 *   (m + J_e G² η / r²) dv/dt = T_e G η / r − J_e (dG/dt) v G η / r² − F_road
 */
import { cloneConfig, EngineConfig } from './config';
import { CycleResult } from './simulator';
import { createSimulator } from './backend';
import { runPoint, soundState } from './analysis';
import { FUELS } from './thermo/fuels';
import { EngineMap, IDLE_RPM, lookup, pedalFor, torqueAt } from './engineMap';

export interface Vehicle {
  /** 'car': a vehicle in one gear, clutch engaged. 'neutral': the engine on its own. */
  mode: 'car' | 'neutral';
  /** Vehicle plus driver, kg. */
  mass: number;
  wheelRadius: number;
  /** Overall ratio of each gear (gearbox × final drive), engine turns per wheel turn. */
  gears: number[];
  gear: number;
  drivelineEfficiency: number;
  /** Drag coefficient × frontal area, m². */
  dragArea: number;
  rollingResistance: number;
  /** Crankshaft, flywheel and clutch, kg·m². */
  engineInertia: number;
  /**
   * Share of the weight the driven wheels can push with (grip on them × tyre friction 1.0):
   * the most force the tyres pass before spinning. Used by the performance figures.
   */
  traction?: number;
  /** Tyre friction coefficient, sideways and braking (about 1 for road tyres). */
  grip?: number;
  /** Lift coefficient × area, m², pushing down: more grip as the speed rises (racing cars). */
  downforceArea?: number;
}

export interface PedalPoint { t: number; pedal: number }

/** 'fixed': one gear all the way; the rest change gear (or ratio, the CVT) by themselves. */
export type Gearbox = 'fixed' | 'manual' | 'amt' | 'dct' | 'seamless' | 'dog' | 'cvt';
/** 'optimal': changes up where the next gear pulls harder. 'rpm': at a set speed. */
export type ShiftMode = 'optimal' | 'rpm';

/**
 * How each geared box changes: whether the pedal is lifted, whether the drive is cut (time
 * with no torque to the wheels: the change time), whether the fuel is cut meanwhile, and
 * how the speeds are brought together: a clutch slipping back in (over `engage` s), the next
 * gear's clutch taking over (over the change time), or at once (dogs). `times`: choices for
 * the change time, the first the default.
 */
export const GEARBOXES: Record<'manual' | 'amt' | 'dct' | 'seamless' | 'dog', { lift: boolean; gap: boolean; cut: boolean; sync: 'clutch' | 'handover' | 'dogs'; engage: number; times: number[] }> = {
  manual: { lift: true, gap: true, cut: false, sync: 'clutch', engage: 0.25, times: [0.3, 0.2, 0.6] },
  amt: { lift: true, gap: true, cut: false, sync: 'clutch', engage: 0.4, times: [0.7, 0.4, 1.0] },
  dct: { lift: false, gap: false, cut: false, sync: 'handover', engage: 0, times: [0.1, 0.05, 0.2] },
  seamless: { lift: false, gap: false, cut: false, sync: 'dogs', engage: 0, times: [0] },
  dog: { lift: false, gap: true, cut: true, sync: 'dogs', engage: 0, times: [0.05, 0.03, 0.08] },
};

export const CVT = {
  /** Belt or chain losses on top of the rest of the driveline. */
  efficiency: 0.95,
  /** The ratio can sweep its whole range in this time, s. */
  sweepTime: 1.5,
  /** Engine speed held with a light pedal, rpm above idle; at full pedal, the power peak. */
  lowAboveIdle: 650,
};

export interface ShiftSpec {
  box: Gearbox;
  mode: ShiftMode;
  /** Change-up speed for 'rpm'. */
  rpm: number;
  /** Change time (see GEARBOXES), s. */
  time: number;
  /** Torque intervention changing up (dual clutch, with an ECU). */
  torqueCut?: boolean;
  /** Throttle blip changing down (all but the seamless box, which changes at once). */
  blip?: boolean;
  /** CVT: hold the power peak (pedal = throttle), or follow the line of least fuel (needs the map). */
  cvtTarget?: 'power' | 'eco';
  map?: EngineMap;
  /** Full-pedal torque for 'optimal', when worked out beforehand (in parallel); else swept here. */
  fullLoad?: { rpm: number; torque: number }[];
}

export interface DriveSpec {
  vehicle: Vehicle;
  /** Gear changes (car only); none if absent. */
  shift?: ShiftSpec;
  /** Pedal over time, linear between points, held after the last. */
  pedal: PedalPoint[];
  duration: number;
  startRpm: number;
}

export interface DriveSample {
  /** Time at the start of the cycle, s, and its length. */
  t: number;
  dt: number;
  rpm: number;
  /** Vehicle speed, m/s (0 in neutral). */
  speed: number;
  /** Pedal the driver asks for, and the throttle the engine got (idle control adds to it). */
  pedal: number;
  throttle: number;
  torque: number;
  loadTorque: number;
  power: number;
  boost: number;
  target: number;
  turboSpeed: number;
  spark?: number;
  knockRetard: number;
  knock: boolean;
  fuelCut: boolean;
  /** Why the fuel was cut: rev limiter, overrun, or the racing box's cut while changing gear. */
  cut?: 'limiter' | 'overrun' | 'shift';
  charge: number;
  lambda: number;
  injectionStart?: number;
  airPerCycle: number;
  fuelPerCycle: number;
  /** 1-based gear (0 in neutral and with a CVT) and the clutch: locked, out (changing gear) or slipping. */
  gear: number;
  clutch: 'locked' | 'open' | 'slipping';
  /** Overall ratio engaged (0 in neutral), engine turns per wheel turn. */
  ratio: number;
  /** Energy lost in gear changes so far (clutch slip and dog engagement), J. */
  changeLoss: number;
  /** What the ECU did for a gear change this cycle: torque intervention or throttle blip. */
  assist?: 'cut' | 'blip';
}

export interface ShiftPlan {
  /** Change-up speed out of each gear (one fewer than the gears), rpm. */
  up: number[];
  /** Full-pedal torque the 'optimal' points come from. */
  fullLoad?: { rpm: number; torque: number }[];
  /** CVT: engine speed held at full pedal (the power peak), rpm. */
  powerRpm?: number;
}

/**
 * The line of least fuel: for each power, the engine speed (between lo and hi) that makes it
 * with the least fuel, from the learned map. The last point is the most power there is.
 */
export function ecoLine(m: EngineMap, lo: number, hi: number): { power: number; rpm: number }[] {
  const rpms: number[] = [];
  for (let n = lo; n <= hi; n += 50) rpms.push(n);
  let pMax = 0;
  for (const n of rpms) pMax = Math.max(pMax, (torqueAt(m, n, 1) * n * Math.PI) / 30);
  const levels = 24;
  const line: { power: number; rpm: number }[] = [];
  for (let i = 1; i <= levels; i++) {
    const power = (pMax * i) / levels;
    let best = hi, least = Infinity;
    for (const n of rpms) {
      const w = (n * Math.PI) / 30;
      const torque = power / w;
      if (torque > torqueAt(m, n, 1) * (1 + 1e-9)) continue;
      const fuel = lookup(m, n, pedalFor(m, n, torque)).fuel;
      if (fuel < least) { least = fuel; best = n; }
    }
    line.push({ power, rpm: best });
  }
  return line;
}

/** Whether a test needs the full-pedal curve: best change points, or the CVT's power peak. */
export function needsFullLoad(spec: DriveSpec): boolean {
  const sh = spec.shift;
  return spec.vehicle.mode === 'car' && !!sh && (sh.box === 'cvt' || (sh.box !== 'fixed' && sh.mode === 'optimal'));
}

export interface DriveResult {
  samples: DriveSample[];
  shiftPlan?: ShiftPlan;
  /** The engine fell below what it can run at. */
  stalled: boolean;
  /** Wall-clock time the computation took, s, and the part spent settling the starting point. */
  computeSeconds: number;
  setupSeconds: number;
}

export const DRIVE = {
  gravity: 9.81,
  /** Below this the engine has stalled. */
  stallRpm: 350,
  /** Idle speed target, rpm, and the idle controller's gains (throttle per rpm, per rpm·s). */
  idleRpm: IDLE_RPM,
  idleKp: 0.0002,
  idleKi: 0.0006,
  idleMax: 0.3,
  /** Overrun fuel cut: pedal below this, above idle by this much; resumes this close to idle. */
  overrunPedal: 0.01,
  overrunAbove: 700,
  overrunResume: 350,
  /** The limiter lets the fuel back in this far below the limit. */
  limiterHysteresis: 100,
  /** Highest speed the run goes on to if there is no limiter (the engine is coming apart). */
  runaway: 1.25,
  /** The clutch comes in over this time, s, up to this many times the engine's peak torque. */
  clutchEngage: 0.25,
  clutchCapacity: 1.4,
  /** Change down when the engine falls this far above idle (and the lower gear has room). */
  downAboveIdle: 450,
  /** No change up with the pedal below this (coasting), unless at the limiter. */
  upPedal: 0.05,
  /**
   * Kickdown, automatic boxes only (amt, dct, seamless): with the pedal at least this far down,
   * straight to the lowest gear whose speed stays this far under its own change-up point.
   */
  kickdownPedal: 0.9,
  kickdownRoom: 300,
  /** Points of the full-pedal sweep for the 'optimal' change points. */
  sweepPoints: 9,
  /** Torque intervention: spark retard, degrees (≈ −45 % torque at full load), or diesel fuel share. */
  cutRetard: 30,
  cutFuel: 0.5,
  /**
   * Throttle blip: opened for the torque that would bring the engine to the lower gear's
   * speed within the cycle, against a peak torque estimated like the clutch's. A dual clutch
   * or a dog box waits (drive open, at most blipMax s) until the engine is within blipSync rpm.
   */
  blipCycles: 3,
  blipMax: 0.4,
  blipSync: 50,
};

/** Throttle stop: the plate never closes completely. */
const MIN_THROTTLE = 0.005;

export function pedalAt(seq: PedalPoint[], t: number): number {
  if (!seq.length) return 0;
  if (t <= seq[0].t) return seq[0].pedal;
  for (let i = 0; i < seq.length - 1; i++) {
    const a = seq[i], b = seq[i + 1];
    if (t <= b.t) return b.t > a.t ? a.pedal + ((b.pedal - a.pedal) * (t - a.t)) / (b.t - a.t) : b.pedal;
  }
  return seq[seq.length - 1].pedal;
}

/** Wheel speed for an engine speed in a gear (the vehicle's own by default), m/s. */
export function roadSpeed(v: Vehicle, rpm: number, gear = v.gear): number {
  return v.mode === 'car' ? (rpm * Math.PI / 30) * v.wheelRadius / v.gears[gear] : 0;
}

/** Road load (rolling + air) at a car speed, N. */
function roadForce(v: Vehicle, u: number, rhoAir: number): number {
  return v.mass * DRIVE.gravity * v.rollingResistance + 0.5 * rhoAir * v.dragArea * u * u;
}

function loadTorque(v: Vehicle, rpm: number, rhoAir: number, gear = v.gear): number {
  if (v.mode !== 'car') return 0;
  return (roadForce(v, roadSpeed(v, rpm, gear), rhoAir) * v.wheelRadius) / (v.gears[gear] * v.drivelineEfficiency);
}

/** The car's mass seen at the crank in a gear, kg·m². */
function carInertia(v: Vehicle, gear: number): number {
  const k = v.wheelRadius / v.gears[gear];
  return (v.mass * k * k) / v.drivelineEfficiency;
}

/**
 * Engine torque as the car feels it, on the crank side of a driveline whose losses are counted
 * as load/η: driving, as it is; braking (the wheels turning the engine), the losses add to the
 * engine's drag, so it reaches the wheels as T/η there and T/η² on this side (as roadSim does).
 */
function torqueToCar(torque: number, eta: number): number {
  return torque >= 0 ? torque : torque / (eta * eta);
}

function inertia(v: Vehicle, gear = v.gear): number {
  if (v.mode !== 'car') return v.engineInertia;
  return v.engineInertia + carInertia(v, gear);
}

/** Top of the speed range: the rev limit, or a mean piston speed of 20 m/s without an ECU. */
function topRpm(e: EngineConfig): number {
  return e.ecu?.enabled ? e.ecu.revLimit : (20 * 60) / (2 * e.cylinders.stroke);
}

/** Speeds of the full-pedal sweep the 'optimal' change points come from. */
export function fullLoadRpms(e: EngineConfig): number[] {
  const top = topRpm(e);
  const lo = Math.max(DRIVE.idleRpm + 400, 0.2 * top);
  const n = DRIVE.sweepPoints;
  return Array.from({ length: n }, (_, i) => lo + ((top - lo) * i) / (n - 1));
}

/** Full-pedal torque at one speed (no warm start: the points can run in parallel). */
export function fullLoadTorque(e: EngineConfig, rpm: number, warmStart?: ReturnType<typeof runPoint>['state']): { torque: number; state?: ReturnType<typeof runPoint>['state'] } {
  const c = cloneConfig(e);
  c.operating = { rpm, throttle: 1 };
  const { result, state } = runPoint(c, { trace: false, warmStart });
  return Number.isFinite(result.torque) ? { torque: result.torque, state: soundState(result, state) } : { torque: 0 };
}

/**
 * Change-up points for the fastest acceleration, from the full-pedal torque. Out of each
 * gear at the last crossing of the wheel-force curves: the lowest speed from which the next
 * gear gives more force at the wheels, T(n) G_i ≤ T(n G_i+1 / G_i) G_i+1, all the way up to
 * the limiter. Humps lower down (tuned runners give racing engines a low-rpm hump and a dip
 * after it) are passed over: changing there would drop the engine into the dip. Where the
 * current gear stays ahead to the end, just short of the limiter.
 */
export function shiftPlanFrom(e: EngineConfig, v: Vehicle, fullLoad: { rpm: number; torque: number }[]): ShiftPlan {
  const torque = (rpm: number) => {
    if (rpm <= fullLoad[0].rpm) return fullLoad[0].torque;
    for (let i = 1; i < fullLoad.length; i++) {
      const a = fullLoad[i - 1], b = fullLoad[i];
      if (rpm <= b.rpm) return a.torque + ((b.torque - a.torque) * (rpm - a.rpm)) / (b.rpm - a.rpm);
    }
    return fullLoad[fullLoad.length - 1].torque;
  };
  const last = topRpm(e) - DRIVE.limiterHysteresis;
  const up = v.gears.slice(0, -1).map((g, i) => {
    const next = v.gears[i + 1];
    let shift = last;
    // Down from the limiter while the next gear stays ahead (and its speed is on the curve).
    for (let rpm = last; rpm >= fullLoad[0].rpm && (rpm * next) / g >= fullLoad[0].rpm; rpm -= 25) {
      if (torque(rpm) * g <= torque((rpm * next) / g) * next) shift = rpm;
      else break;
    }
    return shift;
  });
  let powerRpm = fullLoad[0].rpm;
  for (let rpm = fullLoad[0].rpm; rpm <= last; rpm += 25) if (torque(rpm) * rpm > torque(powerRpm) * powerRpm) powerRpm = rpm;
  return { up, fullLoad, powerRpm };
}

/** The sweep and the plan in one go, warm-started along the sweep (one thread). */
export function optimalShifts(e: EngineConfig, v: Vehicle): ShiftPlan {
  let warm: ReturnType<typeof runPoint>['state'] | undefined;
  const fullLoad = fullLoadRpms(e).map((rpm) => {
    const p = fullLoadTorque(e, rpm, warm);
    warm = p.state;
    return { rpm, torque: p.torque };
  });
  return shiftPlanFrom(e, v, fullLoad);
}

/** The clutch's capacity: a margin over a peak torque estimated from displacement. */
function clutchCapacity(e: EngineConfig): number {
  const vd = (Math.PI / 4) * e.cylinders.bore ** 2 * e.cylinders.stroke * e.cylinders.count;
  const charged = !!e.turbo?.enabled || !!FUELS[e.fuel.id].compressionIgnition;
  const bmep = charged ? 22e5 : 13e5;
  return (DRIVE.clutchCapacity * bmep * vd) / (4 * Math.PI);
}

/**
 * Run the test. `onCycle` gets each cycle's full result (with its trace when `trace` is
 * set: the sound needs the exhaust pulses) and the sample drawn from it; `onSetup` the
 * change-up points once worked out.
 */
export function drive(e: EngineConfig, spec: DriveSpec, onCycle?: (s: DriveSample, r: CycleResult) => void, trace = false, onSetup?: (plan?: ShiftPlan) => void): DriveResult {
  const t0 = performance.now();
  const v = spec.vehicle;
  const car = v.mode === 'car';
  const diesel = !!FUELS[e.fuel.id].compressionIgnition;
  const revLimit = e.ecu?.enabled ? e.ecu.revLimit : undefined;
  const rhoAir = e.ambient.pressure / (287 * e.ambient.temperature);
  const sh = car ? spec.shift : undefined;
  const cvt = sh?.box === 'cvt';
  const box = sh && sh.box !== 'fixed' && sh.box !== 'cvt' && v.gears.length > 1 ? GEARBOXES[sh.box] : undefined;
  const curve = () => (sh!.fullLoad ? shiftPlanFrom(e, v, sh!.fullLoad) : optimalShifts(e, v));
  const plan: ShiftPlan | undefined = cvt ? curve()
    : !box ? undefined
    : sh!.mode === 'optimal' ? curve()
    : { up: v.gears.slice(0, -1).map(() => Math.min(sh!.rpm, revLimit ?? Infinity)) };
  const capacity = clutchCapacity(e);
  const peakTorque = capacity / DRIVE.clutchCapacity;
  const blipOn = sh?.blip !== false;
  const automatic = sh?.box === 'amt' || sh?.box === 'dct' || sh?.box === 'seamless';

  // Start from the settled engine at the starting speed and first pedal.
  const start = cloneConfig(e);
  start.operating.rpm = spec.startRpm;
  start.operating.throttle = Math.max(pedalAt(spec.pedal, 0), MIN_THROTTLE);
  // The same simulator goes on into the run, each cylinder carrying on where it is in its cycle.
  const sim = createSimulator(start, { trace: false, refine: false });
  sim.run();
  sim.beginTransient();
  const setupSeconds = (performance.now() - t0) / 1000;
  onSetup?.(plan);

  const samples: DriveSample[] = [];
  let rpm = spec.startRpm;
  let gear = v.gear;
  let clutch: DriveSample['clutch'] = 'locked';
  let nextGear = gear;
  let phaseT = 0;
  // The change in progress: up or down, and the torque the engine gave as it began.
  let shiftUp = true;
  let handTorque = 0;
  let lastTorque = 0;
  const ecuOn = !!e.ecu?.enabled;
  // Car speed, m/s; while the clutch is locked it follows the engine.
  let speed = roadSpeed(v, rpm, gear);
  // CVT: ratio engaged, its range (the gear ratios' span) and efficiency.
  const gMax = v.gears[0], gMin = v.gears[v.gears.length - 1];
  let ratio = car ? v.gears[gear] : 0;
  const etaCvt = v.drivelineEfficiency * CVT.efficiency;
  const cvtLow = DRIVE.idleRpm + CVT.lowAboveIdle;
  const eco = cvt && sh!.cvtTarget === 'eco' && sh!.map ? { map: sh!.map, line: ecoLine(sh!.map, cvtLow, plan!.powerRpm!) } : undefined;
  const ecoPower = eco ? eco.line[eco.line.length - 1].power : 0;
  /** Engine speed on the line of least fuel for a power, W. */
  const ecoRpm = (power: number): number => {
    const line = eco!.line;
    if (power <= line[0].power) return line[0].rpm;
    for (let i = 1; i < line.length; i++) {
      if (power <= line[i].power) return line[i - 1].rpm + ((line[i].rpm - line[i - 1].rpm) * (power - line[i - 1].power)) / (line[i].power - line[i - 1].power);
    }
    return line[line.length - 1].rpm;
  };
  let loss = 0;
  let t = 0;
  let idleI = 0;
  let cut: DriveSample['cut'];
  let stalled = false;
  const je = v.engineInertia;
  /** Force engine and gearbox to one speed at once (dogs): momentum kept, energy lost. */
  const lockNow = (omegaE: number): number => {
    const jc = carInertia(v, gear);
    const omegaC = (speed * v.gears[gear]) / v.wheelRadius;
    const omega = (je * omegaE + jc * omegaC) / (je + jc);
    loss += 0.5 * je * omegaE * omegaE + 0.5 * jc * omegaC * omegaC - 0.5 * (je + jc) * omega * omega;
    clutch = 'locked';
    speed = roadSpeed(v, (omega * 30) / Math.PI, gear);
    return omega;
  };
  while (t < spec.duration) {
    const asked = pedalAt(spec.pedal, t);
    // Gear changes: decided with the clutch locked.
    if (box && clutch === 'locked') {
      const limiterNear = revLimit !== undefined && rpm >= revLimit - DRIVE.limiterHysteresis;
      if (gear < v.gears.length - 1 && rpm >= plan!.up[gear] && (asked >= DRIVE.upPedal || limiterNear)) {
        nextGear = gear + 1;
      } else if (gear > 0 && rpm < DRIVE.idleRpm + DRIVE.downAboveIdle && (rpm * v.gears[gear - 1]) / v.gears[gear] < plan!.up[gear - 1] - 300) {
        nextGear = gear - 1;
      } else if (automatic && asked >= DRIVE.kickdownPedal) {
        for (let k = 0; k < gear; k++) {
          if ((rpm * v.gears[k]) / v.gears[gear] < plan!.up[k] - DRIVE.kickdownRoom) { nextGear = k; break; }
        }
      }
      if (nextGear !== gear) {
        phaseT = 0;
        shiftUp = nextGear > gear;
        handTorque = Math.max(lastTorque, 0);
        // Changing down with a blip, a dual clutch frees the engine first and engages once it is up to speed.
        if (box.gap || (!shiftUp && blipOn && box.sync === 'handover')) clutch = 'open';
        else if (box.sync === 'handover') { gear = nextGear; clutch = 'slipping'; }
        else { gear = nextGear; rpm = (lockNow((rpm * Math.PI) / 30) * 30) / Math.PI; }
      }
    }
    // Lifted off while the drive is cut, unless the box changes with the pedal held. Changing
    // down, the throttle blips up to the lower gear's speed instead.
    let pedal = clutch === 'open' && box!.lift ? 0 : asked;
    const changing = !!box && clutch !== 'locked';
    const blipping = changing && !shiftUp && blipOn;
    if (blipping) {
      // Torque to reach the lower gear's speed this cycle, beyond what the engine will still give
      // with the throttle shut: the intake box keeps feeding it while it empties, about its
      // volume over the displacement in cycles. As a share of the peak.
      const fill = Math.max(1, e.intake.plenumVolume / ((Math.PI / 4) * e.cylinders.bore ** 2 * e.cylinders.stroke * e.cylinders.count));
      const need = (je * ((speed * v.gears[nextGear]) / v.wheelRadius - (rpm * Math.PI) / 30) * rpm) / (120 * DRIVE.blipCycles) - fill * Math.max(lastTorque, 0);
      pedal = Math.max(pedal, Math.min(Math.max(need / peakTorque, 0), 1));
    }
    // Torque intervention while the next clutch pulls the engine down.
    const cutting = changing && shiftUp && clutch === 'slipping' && box!.sync === 'handover' && sh!.torqueCut !== false && ecuOn;
    sim.sparkRetard = cutting && !diesel ? DRIVE.cutRetard : 0;
    sim.fuelScale = cutting && diesel ? DRIVE.cutFuel : 1;
    const dt = 120 / rpm;
    // Idle speed control: a PI loop that opens the throttle bypass below the idle speed.
    const idleErr = DRIVE.idleRpm - rpm;
    idleI = Math.min(Math.max(idleI + DRIVE.idleKi * idleErr * dt, 0), DRIVE.idleMax);
    const idle = Math.min(Math.max(DRIVE.idleKp * idleErr + idleI, 0), DRIVE.idleMax);
    // CVT on the line of least fuel: the pedal asks for power, the throttle gives it at this speed.
    const command = eco && pedal >= DRIVE.overrunPedal ? pedalFor(eco.map, rpm, (pedal * ecoPower) / ((rpm * Math.PI) / 30)) : pedal;
    const throttle = Math.min(Math.max(command, idle, MIN_THROTTLE), 1);
    // Fuel cut: limiter (with hysteresis), overrun, and the racing box's cut while the dogs swap.
    if (revLimit !== undefined && rpm >= revLimit) cut = 'limiter';
    else if (cut === 'limiter' && rpm < revLimit! - DRIVE.limiterHysteresis) cut = undefined;
    if (!cut && !blipping && pedal < DRIVE.overrunPedal && rpm > DRIVE.idleRpm + DRIVE.overrunAbove) cut = 'overrun';
    else if (cut === 'overrun' && (pedal >= DRIVE.overrunPedal || rpm < DRIVE.idleRpm + DRIVE.overrunResume)) cut = undefined;
    const shiftCut = clutch === 'open' && box!.cut && shiftUp;
    sim.fuelCut = !!cut || shiftCut;
    sim.setOperating(rpm, throttle);
    const r = sim.step(trace);
    const g = cvt ? ratio : v.gears[gear];
    const eta = cvt ? etaCvt : v.drivelineEfficiency;
    const load = car && clutch === 'locked' ? (roadForce(v, speed, rhoAir) * v.wheelRadius) / (g * eta) : 0;
    const s: DriveSample = {
      t, dt, rpm, speed: car ? speed : 0, pedal, throttle,
      torque: r.torque, loadTorque: load, power: r.power,
      boost: r.turbo?.boost ?? 0, target: r.turbo?.target ?? 0, turboSpeed: r.turbo?.speed ?? 0,
      spark: diesel ? undefined : r.ecu?.spark ?? r.sparkAngle,
      knockRetard: r.ecu?.knockRetard ?? 0,
      knock: r.knock.occurs,
      fuelCut: !!cut || shiftCut, cut: cut ?? (shiftCut ? 'shift' : undefined),
      charge: r.ecu?.charge ?? r.volumetricEfficiency,
      lambda: r.emissions.lambda,
      injectionStart: r.ecu?.injectionStart ?? r.diesel?.injectionStart,
      airPerCycle: r.airPerCycle,
      fuelPerCycle: r.fuelPerCycle,
      gear: car && !cvt ? gear + 1 : 0,
      clutch,
      ratio: car ? g : 0,
      changeLoss: loss,
      assist: cutting ? 'cut' : blipping ? 'blip' : undefined,
    };
    samples.push(s);
    onCycle?.(s, r);
    if (!Number.isFinite(r.torque)) break;
    lastTorque = r.torque;
    let omega = (rpm * Math.PI) / 30;
    if (cvt) {
      // The ratio moves (at most across its range in sweepTime) towards the one that puts the
      // engine at the speed the pedal asks for; engine and car move together through it.
      const target = eco ? ecoRpm(asked * ecoPower) : cvtLow + (plan!.powerRpm! - cvtLow) * Math.min(Math.max((asked - 0.1) / 0.8, 0), 1);
      const want = speed > 0.5 ? Math.min(Math.max(((target * Math.PI) / 30) * v.wheelRadius / speed, gMin), gMax) : gMax;
      const step = ((gMax - gMin) / CVT.sweepTime) * dt;
      const g2 = ratio + Math.min(Math.max(want - ratio, -step), step);
      const gDot = (g2 - ratio) / dt;
      const rw = v.wheelRadius;
      const drive = r.torque >= 0 ? r.torque * ratio * etaCvt / rw : r.torque * ratio / (etaCvt * rw);
      const accel = (drive - (je * gDot * speed * ratio * etaCvt) / (rw * rw) - roadForce(v, speed, rhoAir)) / (v.mass + (je * ratio * ratio * etaCvt) / (rw * rw));
      speed = Math.max(speed + accel * dt, 0.1);
      ratio = g2;
      omega = (ratio * speed) / rw;
    } else if (clutch === 'locked') {
      // The crankshaft and the car together over this cycle.
      omega += ((torqueToCar(r.torque, v.drivelineEfficiency) - load) / inertia(v, gear)) * dt;
      speed = roadSpeed(v, (omega * 30) / Math.PI, gear);
    } else if (clutch === 'open') {
      // No drive: engine on its own; the car coasts against the road.
      omega += (r.torque / je) * dt;
      speed = Math.max(speed - (roadForce(v, speed, rhoAir) / v.mass) * dt, 0);
      phaseT += dt;
      // Changing down with a blip, a dual clutch or the dogs wait for the engine to come up.
      const waits = !shiftUp && blipOn && box!.sync !== 'clutch';
      const wantRpm = (((speed * v.gears[nextGear]) / v.wheelRadius) * 30) / Math.PI;
      if (waits ? (omega * 30) / Math.PI >= wantRpm - DRIVE.blipSync || phaseT >= DRIVE.blipMax : phaseT >= sh!.time) {
        gear = nextGear;
        phaseT = 0;
        if (box!.sync === 'dogs') omega = lockNow(omega);
        else clutch = 'slipping';
      }
    } else {
      // A clutch slipping in the direction that brings the two speeds together; locks when
      // they meet. Coming back in after a manual change it builds up to its capacity over
      // its engage time; a dual-clutch box's next clutch starts from the torque the engine was
      // giving (taking over from the other one) and builds up over the change time.
      const omegaC = (speed * v.gears[gear]) / v.wheelRadius;
      const slip = omega - omegaC;
      const ramp = box!.sync === 'handover' ? Math.min((phaseT + dt) / Math.max(sh!.time, 1e-3), 1) : Math.min((phaseT + dt) / box!.engage, 1);
      const base = box!.sync === 'handover' ? Math.min(handTorque, capacity) : 0;
      const tc = Math.sign(slip) * (base + (capacity - base) * ramp);
      const jc = carInertia(v, gear);
      const tl = (roadForce(v, speed, rhoAir) * v.wheelRadius) / (v.gears[gear] * v.drivelineEfficiency);
      const omegaE2 = omega + ((r.torque - tc) / je) * dt;
      const omegaC2 = omegaC + ((torqueToCar(tc, v.drivelineEfficiency) - tl) / jc) * dt;
      phaseT += dt;
      if (Math.sign(omegaE2 - omegaC2) !== Math.sign(slip) || slip === 0) {
        // They met within the cycle: one speed, momentum kept; the slip up to there heats the clutch.
        const omegaL = (je * omegaE2 + jc * omegaC2) / (je + jc);
        const frac = slip !== 0 ? slip / (slip - (omegaE2 - omegaC2)) : 0;
        loss += Math.abs(tc) * Math.abs(slip) * 0.5 * frac * dt;
        omega = omegaL;
        clutch = 'locked';
        speed = roadSpeed(v, (omega * 30) / Math.PI, gear);
      } else {
        loss += Math.abs(tc) * 0.5 * Math.abs(slip + (omegaE2 - omegaC2)) * dt;
        omega = omegaE2;
        speed = Math.max((omegaC2 * v.wheelRadius) / v.gears[gear], 0);
      }
    }
    rpm = (omega * 30) / Math.PI;
    t += dt;
    if (rpm < DRIVE.stallRpm) { stalled = true; break; }
    if (rpm > (revLimit ?? 25000) * DRIVE.runaway) break;
  }
  sim.free?.();
  return { samples, shiftPlan: plan, stalled, computeSeconds: (performance.now() - t0) / 1000, setupSeconds };
}

// ---------------------------------------------------------------- vehicles

type VehicleKind = 'car' | 'diesel' | 'city' | 'moto' | 'f1' | 'f1v12';

const KINDS: Record<VehicleKind, Omit<Vehicle, 'mode' | 'gear'>> = {
  // Compact car, 6-speed: gearbox ratios × final drive 4.0.
  car: { mass: 1350, wheelRadius: 0.31, gears: [14.4, 8.0, 5.4, 4.0, 3.2, 2.6], drivelineEfficiency: 0.92, dragArea: 0.65, rollingResistance: 0.012, engineInertia: 0.15, traction: 0.6 },
  diesel: { mass: 1550, wheelRadius: 0.32, gears: [13.4, 7.2, 4.6, 3.3, 2.6, 2.1], drivelineEfficiency: 0.92, dragArea: 0.7, rollingResistance: 0.012, engineInertia: 0.25, traction: 0.6 },
  city: { mass: 950, wheelRadius: 0.28, gears: [14.0, 7.5, 5.2, 4.1, 3.3], drivelineEfficiency: 0.92, dragArea: 0.6, rollingResistance: 0.012, engineInertia: 0.08, traction: 0.6 },
  moto: { mass: 260, wheelRadius: 0.31, gears: [16.5, 12.3, 10.1, 8.8, 7.8, 7.0], drivelineEfficiency: 0.9, dragArea: 0.45, rollingResistance: 0.015, engineInertia: 0.03, traction: 0.9 },
  f1: { mass: 660, wheelRadius: 0.33, gears: [21.5, 16.5, 13.3, 11.2, 9.6, 8.3, 7.2], drivelineEfficiency: 0.94, dragArea: 1.3, rollingResistance: 0.015, engineInertia: 0.02, traction: 1.2, grip: 1.4, downforceArea: 4.0 },
  f1v12: { mass: 600, wheelRadius: 0.33, gears: [16.0, 12.3, 9.9, 8.3, 7.1, 6.2], drivelineEfficiency: 0.94, dragArea: 1.3, rollingResistance: 0.015, engineInertia: 0.03, traction: 1.2, grip: 1.4, downforceArea: 4.0 },
};

const PRESET_VEHICLE: Record<string, VehicleKind> = {
  yamaha_sr500: 'moto', honda_cbr600rr: 'moto', toyota_1kr: 'city', psa_dw10cted4: 'diesel',
  cosworth_ca2006: 'f1', cosworth_tj2005: 'f1', honda_ra121e: 'f1v12',
};

/** A plausible vehicle for an engine, in second gear. */
export function defaultVehicle(presetId: string): Vehicle {
  const k = KINDS[PRESET_VEHICLE[presetId] ?? 'car'];
  const v: Vehicle = { mode: 'car', gear: 1, ...JSON.parse(JSON.stringify(k)) };
  // The SR500 single: five speeds, lower gearing.
  if (presetId === 'yamaha_sr500') { v.gears = [11.9, 8.2, 6.4, 5.4, 4.75]; v.mass = 220; v.engineInertia = 0.06; }
  // The eTSI in the car its figures come from, Cupra León ST 1.5 eTSI 150 DSG (2023): 1441 kg
  // + driver, 225/40 R18. Drag area fitted to its 216 km/h top speed (it soaks up the losses the
  // model leaves out, so it reads above Cd 0.29 × 2.2 m²); with it the WLTP gives 5.93 l/100 km
  // against 6.1 published (no mild hybrid here), 0-100 in 9.4 s against 8.9, 215 km/h (the fit was at MAP_PHYSICS 8). Seven-speed DQ200: 1st-4th 3.765/2.273/1.531/1.133
  // on a 4.438 final drive, 5th-7th 0.974/0.777/0.653 on 3.227 (published DQ200 figures; the
  // exact ones of this car are not public).
  // The evo2 goes in the same car, to compare the two engines.
  if (presetId === 'vw_15etsi' || presetId === 'vw_15tsi_evo2') {
    Object.assign(v, { mass: 1516, wheelRadius: 0.315, dragArea: 0.74, rollingResistance: 0.011, gears: [16.71, 10.09, 6.79, 5.03, 3.14, 2.51, 2.11] });
  }
  return v;
}
