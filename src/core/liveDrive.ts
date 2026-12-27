/**
 * Driving in real time on the learned map: the engine as the routes know it (engineMap.ts) and
 * the car, the gearbox and the limiter as the road test has them (drive.ts), with a person on
 * the pedals. A pure function of the state, the pedals and a fixed small step: `stepLive`;
 * `advanceLive` runs as many steps as fit in the time that has passed, so the result does not
 * depend on how often the screen is drawn.
 *
 * Clutch in, engine and car are one body:
 *
 *   (m (1 + rotating) + J_e (G/r)² η) dv/dt = T(n, p) G η / r − F_road − F_brake
 *
 * With the clutch slipping, out, or the box in neutral they are two:
 *
 *   J_e dω/dt = T(n, p) − T_clutch,   m (1 + rotating) dv/dt = T_clutch G η / r − F_road − F_brake
 *
 * The losses go with the torque that crosses the driveline: × η towards the wheels, ÷ η when the
 * wheels drive the engine.
 *
 *  - Turbo: the pedal the turbo can hold up yet follows the pedal pressed with the measured time
 *    constant, never below the one the engine answers at once (what `immediate` and `tau` are).
 *  - Work comes out later than it goes in: the middle of the power stroke is one crank turn after
 *    the middle of the intake stroke, where the air and the fuel are decided; in a diesel, a quarter
 *    turn after the injection. So the torque follows the pedal, and the cuts, that much later.
 *  - Clutch: automatic. It opens when the engine would drop to near idle, so the engine does not
 *    stall. Pulling away it passes more torque the faster the engine turns, from nothing near idle
 *    to the full-pedal torque at the launch speed (a centrifugal clutch does the same), so the
 *    engine settles where the pedal asks: low with a light foot, at its launch speed flat out.
 *  - Gear changes: the box's own (GEARBOXES): drive open for the change time, then the clutch
 *    comes in slipping, or the dogs engage at once. Changing down the throttle blips.
 *  - A lower gear that would turn the engine past its limit is refused: braking the car through
 *    the clutch would drag the engine up whatever the limiter does, since cutting the fuel does
 *    not slow an engine the wheels are driving. Robotised and sequential boxes refuse it too.
 *  - Automatic box: the harder the pedal, the later it changes up, at full pedal at the best
 *    points of the road test; it changes down when the lower gear is well below its own point.
 *  - Without the ECU there is no rev limiter, as in the road test, and the change-up points go up
 *    to the piston speed that ends the range (topRpm). The map may end before: past its last speed
 *    the torque stays as it is there. The fuel is only cut at the end of all that, because nothing
 *    is known of the engine beyond; the full model goes on until it comes apart.
 *  - Tyres: the driven ones pass at most the vehicle's traction share of the load on them and the
 *    engine is held back to that (traction control: no wheelspin). Braking, all the grip.
 *  - Idle: below the lightest pedal of the map the torque goes with the fuel (the Willans line);
 *    the idle governor feeds what holds the idle speed and fades to a full cut above it. The routes
 *    do the same with the car moving, but standing still roadSim.ts charges the whole fuel of the
 *    lightest pedal, so it uses more there.
 *
 * What a map cannot hold is lost: the waves of each cycle, knock as it happens, the first cycles
 * after the pedal moves (intake filling, mixture and boost control), what is between its speeds.
 * scripts/live-check.ts measures how much against the full model.
 */
import { EngineConfig, topRpm } from './config';
import { FUELS } from './thermo/fuels';
import { clutchCapacity, DRIVE, GEARBOXES, roadForce, shiftPlanFrom, Vehicle } from './drive';
import { EngineMap, idleRpm, immediatePedal, lookup, MapPoint, motoringTorque, pedalFor, torqueAt } from './engineMap';
import { launchSpeed, PERFORMANCE } from './performance';
import { ROAD } from './roadSim';

/**
 * The steps and the strokes come from the model. The clutch's and the automatic box's numbers
 * (`bite` and the `auto` ones) are choices of how the car should feel to drive, not published
 * figures of any gearbox; they do not touch the engine.
 */
export const LIVE = {
  /** Fixed step, s: a Formula 1 engine alone gains some 140 rpm in one. */
  dt: 0.001,
  /** Most time made up at once, s: after a pause of the page the car does not jump ahead. */
  maxFrame: 0.25,
  /** The clutch opens (and, pulling away, starts to bite) this far above idle, rpm. */
  bite: 100,
  /** Automatic box: the pedal over which the change-up point goes from the lowest to the best one. */
  autoPedal: [0.15, 0.9] as [number, number],
  /** Lowest change up: the next gear turns at least this far above idle, and at this share of the limit. */
  autoAboveIdle: 600,
  autoShare: 0.22,
  /** Changes down when the lower gear would be below this share of its own change-up point. */
  autoDown: 0.75,
  /** Seconds a comfort change has to be due before it is made: a foot coming down passes through light pedal. */
  autoDwell: 0.4,
  /** Crank angle from deciding a charge to the middle of its power stroke, deg: spark ignition (from
   * the middle of the intake stroke) and diesel (from the injection, near the top of the stroke). */
  workDelay: { spark: 360, diesel: 90 },
};

export type LiveBox = 'manual' | 'dog';

/** An engine, its map and a vehicle, with what does not change while driving worked out. */
export interface LiveModel {
  engine: EngineConfig;
  map: EngineMap;
  vehicle: Vehicle;
  /** How gears change: driver's clutch, or racing dogs with a short cut. */
  box: LiveBox;
  shiftTime: number;
  /** Speed at which the fuel is cut, rpm: the limiter's or, without the ECU, the end of what is known. */
  revLimit: number;
  idle: number;
  /** Command that holds the idle speed with nothing to pull (below the map's first pedal: its share). */
  idleCommand: number;
  launchRpm: number;
  launchTorque: number;
  /** Best change-up point out of each gear at full pedal, rpm. */
  up: number[];
  clutch: number;
  /** LIVE.workDelay of this engine. */
  workDelay: number;
  rhoAir: number;
  /** Vehicle mass with its rotating parts, kg. */
  mass: number;
  traction: number;
  grip: number;
}

export interface LiveInput {
  /** 0 to 1. */
  pedal: number;
  brake: number;
}

/**
 * 'locked': engine and gearbox turn together. 'launch': the automatic clutch pulling away, or out
 * at a standstill. 'open': drive open during a change. 'engaging': the clutch coming in after one.
 */
export type LivePhase = 'locked' | 'launch' | 'open' | 'engaging' | 'neutral';

export interface LiveState {
  t: number;
  /** Time passed and not yet stepped, s. */
  rest: number;
  automatic: boolean;
  phase: LivePhase;
  /** Gear engaged and the one being changed to, 0-based. */
  gear: number;
  next: number;
  /** Time in the current phase, and since the last change, s. */
  phaseT: number;
  sinceShift: number;
  /** How long a comfort change has been due, s. */
  due: number;
  rpm: number;
  /** m/s and m. */
  speed: number;
  distance: number;
  /** Pedal the turbo can hold up at this moment. */
  spool: number;
  /** The work on its way through the strokes, as torque over the motoring one, N·m: decided, ..., coming out. */
  work: [number, number, number, number];
  limiting: boolean;
  /** Why there is no fuel now. */
  cut?: 'limiter' | 'overrun' | 'shift';
  /** Time without fuel so far, s: a limiter switches faster than the screen draws. */
  cutTime: number;
  /** The engine, or the clutch coming in, is held back to what the driven tyres pass. */
  tractionControl: boolean;
  /** Pedal the engine works at (idle and blips included, the turbo's lag taken off). */
  throttle: number;
  /** Brake torque of the engine, N·m. */
  torque: number;
  /** Acceleration, m/s². */
  accel: number;
  /** Fuel flow and fuel used, kg/s and kg. */
  fuelRate: number;
  fuel: number;
  /** Gauge pressure of the intake, Pa; exhaust gas temperature, K; air against full pedal's. */
  boost: number;
  exhaustT: number;
  airShare: number;
  /** The last change refused, to say so: the gear asked for (0-based) and when. */
  refused?: { gear: number; t: number };
  /** When the car last left a standstill and how long it took to 100 km/h, s. */
  startedAt?: number;
  to100?: number;
  /** Where the engine's work has gone so far, J. */
  energy: { engine: number; clutch: number; driveline: number; road: number; brake: number };
}

const RPM = 30 / Math.PI;

/** Racing cars change with dogs, the rest with a driver's clutch. */
export const defaultBox = (v: Vehicle): LiveBox => (v.downforceArea ? 'dog' : 'manual');

export function liveModel(e: EngineConfig, map: EngineMap, vehicle: Vehicle, options: { box?: LiveBox; shiftTime?: number; rotatingMass?: number; idle?: number } = {}): LiveModel {
  const box = options.box ?? defaultBox(vehicle);
  const end = map.rpms[map.rpms.length - 1];
  const revLimit = e.ecu?.enabled ? Math.min(e.ecu.revLimit, end) : Math.max(topRpm(e), end);
  const idle = options.idle ?? Math.max(idleRpm(e), map.rpms[0]);
  const lightest = torqueAt(map, idle, map.pedals[0]);
  const drag = motoringTorque(map, idle);
  const fullLoad = map.rpms.map((rpm, i) => ({ rpm, torque: map.points[i][map.pedals.length - 1].torque }));
  const launchRpm = launchSpeed(map, idle, e.ecu?.revLimit ?? end);
  return {
    engine: e, map, vehicle, box,
    shiftTime: options.shiftTime ?? GEARBOXES[box].times[0],
    revLimit, idle,
    idleCommand: lightest >= 0 ? (map.pedals[0] * -drag) / (lightest - drag) : pedalFor(map, idle, 0),
    launchRpm,
    launchTorque: Math.max(torqueAt(map, launchRpm, 1), 1),
    up: shiftPlanFrom(e, vehicle, fullLoad).up,
    clutch: clutchCapacity(e),
    workDelay: FUELS[e.fuel.id].compressionIgnition ? LIVE.workDelay.diesel : LIVE.workDelay.spark,
    rhoAir: e.ambient.pressure / (287 * e.ambient.temperature),
    mass: vehicle.mass * (1 + (options.rotatingMass ?? ROAD.rotatingMass)),
    traction: vehicle.traction ?? PERFORMANCE.traction,
    grip: vehicle.grip ?? 1,
  };
}

/** Engine speed for a road speed in a gear, rpm. */
export const rpmInGear = (m: LiveModel, speed: number, gear: number): number => ((speed * m.vehicle.gears[gear]) / m.vehicle.wheelRadius) * RPM;

/** The highest speed at which some gear still pulls as much as the road takes, m/s. */
export function topSpeed(m: LiveModel): number {
  const v = m.vehicle;
  const pulls = (u: number) => v.gears.some((G, k) => {
    const rpm = rpmInGear(m, u, k);
    return rpm <= m.revLimit && (torqueAt(m.map, rpm, 1) * G * v.drivelineEfficiency) / v.wheelRadius >= roadForce(v, u, m.rhoAir);
  });
  let u = ((m.revLimit / RPM) * v.wheelRadius) / Math.min(...v.gears);
  while (u > 0 && !pulls(u)) u -= 0.1;
  return Math.max(u, 0);
}

/** At a standstill in first, the engine idling; or already moving in a gear, settled at a pedal. */
export function startLive(m: LiveModel, at?: { gear: number; rpm: number; pedal: number } | { neutral: true; rpm: number; pedal: number }): LiveState {
  const moving = at && 'gear' in at;
  const rpm = at?.rpm ?? m.idle;
  const settled = enginePoint(m, rpm, at?.pedal ?? m.idleCommand);
  const work = settled.torque - motoringTorque(m.map, rpm);
  return {
    t: 0, rest: 0, automatic: true,
    phase: !at ? 'launch' : moving ? 'locked' : 'neutral',
    gear: moving ? at.gear : 0, next: moving ? at.gear : 0,
    phaseT: 0, sinceShift: 10, due: 0,
    rpm, speed: moving ? (rpm / RPM) * m.vehicle.wheelRadius / m.vehicle.gears[at.gear] : 0, distance: 0,
    spool: Math.max(at?.pedal ?? 0, immediatePedal(m.map, rpm).pedal),
    work: [work, work, work, work],
    limiting: false, cutTime: 0, tractionControl: false,
    throttle: at?.pedal ?? m.idleCommand, torque: 0, accel: 0, fuelRate: 0, fuel: 0,
    boost: Math.max(settled.boost, 0), exhaustT: settled.exhaustT, airShare: 0,
    energy: { engine: 0, clutch: 0, driveline: 0, road: 0, brake: 0 },
  };
}

/** The gear that suits a speed: the highest that keeps the engine clear of idle. */
export function gearFor(m: LiveModel, speed: number): number {
  for (let k = m.vehicle.gears.length - 1; k > 0; k--) if (rpmInGear(m, speed, k) >= m.idle + LIVE.autoAboveIdle) return k;
  return 0;
}

/** Ask for a gear change, neutral, or back into gear. Past the rev limit the lower gear is refused. */
export function askGear(m: LiveModel, s: LiveState, ask: 'up' | 'down' | 'neutral'): LiveState {
  if (ask === 'neutral') return s.phase === 'neutral' ? intoGear(m, s) : { ...s, phase: 'neutral', phaseT: 0, due: 0, tractionControl: false };
  if (s.phase === 'neutral') return intoGear(m, s);
  const to = (s.phase === 'open' ? s.next : s.gear) + (ask === 'up' ? 1 : -1);
  if (to < 0 || to >= m.vehicle.gears.length) return s;
  if (ask === 'down' && rpmInGear(m, s.speed, to) > m.revLimit) return { ...s, refused: { gear: to, t: s.t } };
  return change(s, to);
}

function intoGear(m: LiveModel, s: LiveState): LiveState {
  const gear = gearFor(m, s.speed);
  // As the end of a change down: the throttle brings the engine to the gear's speed first.
  return { ...s, gear, next: gear, phase: 'open', phaseT: 0, sinceShift: 0 };
}

const change = (s: LiveState, to: number): LiveState =>
  // Already with the drive open: only where it is going changes. Standing still there is nothing to wait for.
  s.phase === 'open' ? { ...s, next: to } : s.speed === 0 ? { ...s, gear: to, next: to } : { ...s, next: to, phase: 'open', phaseT: 0, sinceShift: 0, due: 0 };

/** Run the time that has passed (s) in fixed steps; what is left over waits for the next call. */
export function advanceLive(m: LiveModel, s: LiveState, input: LiveInput, elapsed: number): LiveState {
  let rest = s.rest + Math.min(Math.max(elapsed, 0), LIVE.maxFrame);
  let n = s;
  // Half a millionth of a step of slack, so that rounding does not drop one.
  while (rest >= LIVE.dt * (1 - 5e-7)) { n = stepLive(m, n, input); rest -= LIVE.dt; }
  return { ...n, rest: Math.max(rest, 0) };
}

/** Change-up point out of a gear with this pedal, rpm. */
export function autoUp(m: LiveModel, gear: number, pedal: number): number {
  const G = m.vehicle.gears;
  const [p0, p1] = LIVE.autoPedal;
  const f = Math.min(Math.max((pedal - p0) / (p1 - p0), 0), 1);
  const next = Math.max(m.idle + LIVE.autoAboveIdle, LIVE.autoShare * m.revLimit);
  const low = Math.min((next * G[gear]) / G[gear + 1], m.up[gear]);
  return low + (m.up[gear] - low) * f;
}

/** The automatic box's decision, with the clutch in: the gear it wants now, and whether it can wait. */
function autoGear(m: LiveModel, s: LiveState, pedal: number): { gear: number; now: boolean } {
  const k = s.gear;
  if (k < m.up.length) {
    const atLimit = s.rpm >= m.revLimit - DRIVE.limiterHysteresis;
    if (atLimit || (pedal >= DRIVE.upPedal && s.rpm >= m.up[k])) return { gear: k + 1, now: true };
    if (pedal >= DRIVE.upPedal && s.sinceShift >= ROAD.shiftDelay && s.rpm >= autoUp(m, k, pedal)) return { gear: k + 1, now: false };
  }
  const floored = pedal >= DRIVE.kickdownPedal;
  for (let j = 0; j < k; j++) {
    const n = rpmInGear(m, s.speed, j);
    if (floored ? n < m.up[j] - DRIVE.kickdownRoom : n < LIVE.autoDown * autoUp(m, j, pedal)) return { gear: j, now: floored };
  }
  if (k > 0 && s.rpm < m.idle + DRIVE.downAboveIdle) return { gear: k - 1, now: true };
  return { gear: k, now: false };
}

/** The engine at a speed and command: its map point, the command below the first pedal being its share. */
function enginePoint(m: LiveModel, rpm: number, command: number): MapPoint {
  const p0 = m.map.pedals[0];
  const p = lookup(m.map, rpm, command);
  if (command >= p0) return p;
  const share = command / p0;
  const drag = motoringTorque(m.map, rpm);
  return { ...p, torque: drag + (p.torque - drag) * share, fuel: p.fuel * share };
}

/** One fixed step. */
export function stepLive(m: LiveModel, before: LiveState, input: LiveInput, dt = LIVE.dt): LiveState {
  const { vehicle: v, map } = m;
  const G = v.gears, r = v.wheelRadius, eta = v.drivelineEfficiency, je = v.engineInertia;
  const box = GEARBOXES[m.box];
  const asked = Math.min(Math.max(input.pedal, 0), 1);
  let s: LiveState = before;

  // Which gear.
  if (s.phase === 'launch' && s.gear > 0 && (s.speed === 0 || (s.automatic && asked < DRIVE.upPedal))) {
    // Stopped, the box goes back to first; the automatic comes down with the car.
    const gear = s.automatic ? gearFor(m, s.speed) : 0;
    s = { ...s, gear, next: gear };
  } else if (s.phase === 'locked' && s.automatic) {
    const want = autoGear(m, s, asked);
    if (want.gear === s.gear) { if (s.due) s = { ...s, due: 0 }; }
    else if (want.now || s.due >= LIVE.autoDwell) s = change(s, want.gear);
    else s = { ...s, due: s.due + dt };
  }
  const n: LiveState = { ...s, energy: { ...s.energy }, t: s.t + dt, phaseT: s.phaseT + dt, sinceShift: s.sinceShift + dt };
  const omega = s.rpm / RPM;
  const g = G[s.gear] / r;
  // Seconds in each of the stages the work goes through (stages rather than a sharp delay: the
  // cylinders are at different strokes, and each gives its work over half a turn).
  const stage = m.workDelay / (6 * s.rpm) / s.work.length;

  // The throttle: the driver's, lifted while a driver's clutch is out, or the blip of a change down.
  let pedal = asked < DRIVE.overrunPedal ? 0 : asked;
  const goingUp = s.next > s.gear;
  const wanted = (s.speed * G[s.next]) / r;
  if (s.phase === 'open') {
    if (box.lift || !goingUp) pedal = 0;
    // The torque that brings the engine to the lower gear's speed in a few cycles (as in drive.ts),
    // beyond what the work already on its way will do.
    if (!goingUp && omega < wanted) {
      const need = je * (wanted - omega) - stage * s.work.reduce((a, w) => a + w, 0);
      pedal = pedalFor(map, s.rpm, (need * s.rpm) / (120 * DRIVE.blipCycles));
    }
  }
  // The governor reckons with the work on its way, or it would hunt.
  const motoring = motoringTorque(map, s.rpm);
  const coming = s.phase === 'locked' ? 0 : (stage * s.work.reduce((a, w) => a + w + motoring, 0) * RPM) / je;
  const over = s.rpm + coming - m.idle;
  const governor = over > 0 ? m.idleCommand * Math.max(1 - over / DRIVE.overrunResume, 0) : Math.min(m.idleCommand - DRIVE.idleKp * over, DRIVE.idleMax);
  const command = Math.max(pedal, governor);

  // Fuel cuts: the limiter with its hysteresis, the overrun, the racing box's.
  n.limiting = s.rpm >= m.revLimit || (s.limiting && s.rpm >= m.revLimit - DRIVE.limiterHysteresis);
  // A cut near idle would stall the engine: quickshifters leave it out there.
  n.cut = n.limiting ? 'limiter' : s.phase === 'open' && box.cut && goingUp && s.rpm > m.idle + DRIVE.overrunResume ? 'shift' : command === 0 ? 'overrun' : undefined;
  const demand = n.cut ? 0 : command;

  // Turbo: what it holds up already, and on its way to what the pedal asks for.
  const lag = immediatePedal(map, s.rpm);
  const held = lag.tau > 0 ? Math.max(s.spool, lag.pedal) : 1;
  n.spool = lag.tau > 0 ? held + (Math.max(demand, lag.pedal) - held) * (1 - Math.exp(-dt / lag.tau)) : 1;
  n.throttle = Math.min(demand, held);
  const point = enginePoint(m, s.rpm, n.throttle);
  const follow = dt / (dt + stage);
  let given = n.cut ? 0 : point.torque - motoring;
  n.work = [...s.work];
  for (let i = 0; i < n.work.length; i++) given = n.work[i] += (given - n.work[i]) * follow;
  let torque = motoring + given;

  // What the tyres pass: the driven ones forwards, all of them braking.
  const load = v.mass * DRIVE.gravity + 0.5 * m.rhoAir * (v.downforceArea ?? 0) * s.speed * s.speed;
  const push = m.traction * load;
  // An engine the wheels are driving brakes through the same tyres.
  const drag = s.phase === 'locked' && torque < 0 ? (-torque * g) / eta : 0;
  const brake = Math.min(Math.min(Math.max(input.brake, 0), 1) * m.grip * load, Math.max(m.grip * load - drag, 0));
  n.tractionControl = false;

  /** Move the car with a force at the driven wheels; it stops, it does not go backwards. */
  const move = (force: number): number => {
    let resist = roadForce(v, s.speed, m.rhoAir);
    let braking = brake;
    let speed = s.speed + ((force - resist - braking) / m.mass) * dt;
    if (speed < 0) {
      // Only what it takes to stop it: the brakes and the tyres hold, they do not push.
      const share = Math.max((force + (m.mass * s.speed) / dt) / (resist + braking), 0);
      resist *= share;
      braking *= share;
      speed = 0;
    }
    const mean = (s.speed + speed) / 2;
    n.energy.road += resist * mean * dt;
    n.energy.brake += braking * mean * dt;
    n.distance += mean * dt;
    n.speed = speed;
    return mean;
  };
  /** Both to one speed at once: momentum kept, the difference in energy lost in the clutch or the dogs. */
  const lock = (gear: number) => {
    const k = G[gear] / r;
    const jc = m.mass / (k * k);
    const we = n.rpm / RPM, wc = n.speed * k;
    const w = (je * we + jc * wc) / (je + jc);
    n.energy.clutch += 0.5 * (je * we * we + jc * wc * wc - (je + jc) * w * w);
    n.rpm = w * RPM;
    n.speed = w / k;
    n.gear = n.next = gear;
    n.phase = 'locked';
    n.phaseT = 0;
  };

  if (s.phase === 'locked') {
    const resist = roadForce(v, s.speed, m.rhoAir) + brake;
    // The torque crossing the driveline has this sign whichever way its losses go.
    const e = torque * m.mass + je * g * resist >= 0 ? eta : 1 / eta;
    const a = (torque * g * e - resist) / (m.mass + je * g * g * e);
    let force = m.mass * a + resist;
    if (force > push) {
      // Held back to what the tyres pass: less torque (a cut of the spark), the same air and fuel.
      force = push;
      torque = push / (g * eta) + (je * g * (push - resist)) / m.mass;
      n.tractionControl = true;
    }
    const mean = move(force);
    n.rpm = n.speed * g * RPM;
    n.energy.engine += torque * g * mean * dt;
    n.energy.driveline += torque * g * mean * dt - force * mean * dt - 0.5 * je * g * g * (n.speed * n.speed - s.speed * s.speed);
    if (n.rpm < m.idle + LIVE.bite) { n.phase = 'launch'; n.phaseT = 0; }
  } else {
    // Two bodies, and what the clutch passes between them.
    let passed = 0;
    const slip = omega - s.speed * g;
    const most = push / (g * eta);
    if (s.phase === 'launch') {
      const bite = m.idle + LIVE.bite;
      passed = Math.sign(slip) * m.launchTorque * Math.max((s.rpm - bite) / (m.launchRpm - bite), 0);
      if (passed > most) {
        // The tyres pass no more: hold the engine at the speed that asks for just that.
        passed = most;
        n.tractionControl = true;
        torque = Math.min(torque, most);
      }
    } else if (s.phase === 'engaging') {
      const grips = m.clutch * Math.min(n.phaseT / box.engage || 1, 1);
      passed = Math.sign(slip) * Math.min(grips, Math.max(most, 0));
      n.tractionControl = slip > 0 && grips > most;
    }
    const force = passed >= 0 ? passed * g * eta : (passed * g) / eta;
    const mean = move(force);
    const w = omega + ((torque - passed) / je) * dt;
    n.rpm = w * RPM;
    n.energy.engine += (torque * (omega + w) * dt) / 2;
    n.energy.clutch += passed * ((omega + w) / 2 - mean * g) * dt;
    n.energy.driveline += passed * g * mean * dt - force * mean * dt;
    const wheelRpm = n.speed * g * RPM;
    const met = slip === 0 || Math.sign(w - n.speed * g) !== Math.sign(slip);
    if (s.phase === 'open') {
      const waits = !goingUp && box.sync !== 'clutch';
      const there = waits ? n.rpm >= rpmInGear(m, n.speed, s.next) - DRIVE.blipSync || n.phaseT >= DRIVE.blipMax : n.phaseT >= m.shiftTime;
      if (there) {
        n.gear = s.next;
        n.phaseT = 0;
        if (rpmInGear(m, n.speed, s.next) < m.idle + LIVE.bite) n.phase = 'launch';
        else if (box.sync === 'dogs') lock(s.next);
        else n.phase = 'engaging';
      }
    } else if (s.phase !== 'neutral') {
      if (wheelRpm < m.idle + LIVE.bite) { if (s.phase === 'engaging') { n.phase = 'launch'; n.phaseT = 0; } } else if (met) lock(s.gear);
    }
  }

  n.accel = (n.speed - s.speed) / dt;
  if (n.cut) n.cutTime += dt;
  n.torque = torque;
  n.fuelRate = n.cut ? 0 : point.fuel;
  n.fuel += n.fuelRate * dt;
  // The boost settles with the turbo, not with the pedal.
  const boost = n.cut ? 0 : Math.max(lookup(map, s.rpm, command).boost, 0);
  n.boost = s.boost + (boost - s.boost) * (lag.tau > 0 ? 1 - Math.exp(-dt / lag.tau) : 1);
  n.exhaustT = point.exhaustT;
  const top = lookup(map, s.rpm, 1).air;
  n.airShare = top > 0 ? Math.min(Math.max(point.air / top, 0), 1.2) : 1;
  if (n.speed === 0) { n.startedAt = undefined; n.to100 = undefined; } else {
    if (n.startedAt === undefined && s.speed === 0) n.startedAt = s.t;
    if (n.startedAt !== undefined && n.to100 === undefined && n.speed >= 100 / 3.6) n.to100 = n.t - n.startedAt;
  }
  return n;
}

/** Kinetic energy of car and engine, J. */
export function kineticEnergy(m: LiveModel, s: LiveState): number {
  const w = s.rpm / RPM;
  return 0.5 * m.mass * s.speed * s.speed + 0.5 * m.vehicle.engineInertia * w * w;
}
