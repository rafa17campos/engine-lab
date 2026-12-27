/**
 * A car driven along a route with the fast engine model (engineMap.ts): a driver follows
 * the target speed with the pedal and the brake, picks the gear, and the car's dynamics
 * and the engine's fuel, air and pollutants are integrated over time.
 *
 *   m_eff dv/dt = F_engine + F_brake − m g (C_rr cos θ + sin θ) − ½ ρ C_d A v²
 *
 * The driver: feed-forward of the target acceleration plus a proportional correction on
 * the speed error, turned into an engine torque through the gear and into a pedal through
 * the map. The gearbox, among the gears that keep the engine above a lugging limit, below
 * the shift limit and with torque in reserve, picks by one of three strategies:
 *  - driver: the highest such gear (the rule of thumb most drivers and the WLTP gear-shift
 *    rules converge on);
 *  - eco: the one that burns the least fuel for the power asked for right now, from the
 *    learned map (what a gearbox controller with the engine's fuel map can do);
 *  - sport: the highest that still keeps the engine above a sporty speed (power in hand), and
 *    the harder the pedal is pressed the later it shifts up, up to just short of the rev
 *    limit flat out (what the sport programs of automatic gearboxes do). On a road (not a
 *    fixed speed trace) the sport driver also drives harder: flat out up to each limit and
 *    braking later, so the car takes less time and the engine is taken to its limit.
 * Pulling away, the clutch slips with the engine held at a launch speed. At a standstill
 * the engine idles in neutral.
 */
import { EngineConfig, rangeEnd } from './config';
import { EngineMap, immediatePedal, lookup, motoringTorque, pedalFor, torqueAt } from './engineMap';
import { Route, routeLength } from './routes';
import { DRIVE, Vehicle } from './drive';
import { FUELS } from './thermo/fuels';

export interface RoadSample {
  t: number;
  /** Distance, m; speed and target speed, m/s; altitude, m; gradient (rise over run). */
  x: number;
  v: number;
  target: number;
  altitude: number;
  grade: number;
  /** 1-based gear, 0 in neutral. */
  gear: number;
  clutch: 'engaged' | 'slipping' | 'neutral';
  rpm: number;
  pedal: number;
  torque: number;
  /** Engine power and the power going into the brakes, W. */
  power: number;
  brakePower: number;
  fuelCut: boolean;
  /** Fuel flow, g/s, and fuel used so far, g. */
  fuelRate: number;
  fuel: number;
  boost: number;
  /** Tailpipe NOx, g/s. */
  nox: number;
  /** The engine is giving all it can and the car is still short of the target. */
  short: boolean;
}

export type ShiftStrategy = 'driver' | 'eco' | 'sport';
export const SHIFT_STRATEGIES: ShiftStrategy[] = ['driver', 'eco', 'sport'];

export interface RoadPhaseResult {
  name: string;
  distance: number;
  time: number;
  fuel: number;
  litresPer100km: number;
}

export interface RoadResult {
  samples: RoadSample[];
  distance: number;
  time: number;
  /** Fuel, kg and litres; consumption, l/100 km; CO2, g/km. */
  fuelKg: number;
  litres: number;
  litresPer100km: number;
  co2PerKm: number;
  /** Tailpipe pollutants, mg/km. */
  pollutants: { co: number; hc: number; nox: number; pm: number };
  /** Energy into the brakes and the work the engine did, J. */
  brakeEnergy: number;
  engineWork: number;
  /** Seconds spent more than 2 km/h under the target, and the largest shortfall, m/s. */
  timeShort: number;
  maxShort: number;
  phases: RoadPhaseResult[];
  /** The time route ran to its end, or the car reached the end of the road. */
  completed: boolean;
  /** Gear changes, and the mean engine speed while moving in gear, rpm. */
  shifts: number;
  meanRpm: number;
  /** Highest engine speed reached with the clutch engaged. */
  maxRpm: number;
  /** Every time step (dt, s): engine speed, pedal and overrun fuel cut, for the sound. */
  trace: { dt: number; rpm: Float32Array; pedal: Float32Array; cut: Uint8Array };
}

export const ROAD = {
  dt: 0.1,
  /** Driver's speed correction, 1/s. */
  kp: 1.2,
  /** Rotating wheels and driveline, as extra mass. */
  rotatingMass: 0.04,
  /** Braking and acceleration the driver plans with on a road, m/s². */
  planBrake: 2.0,
  planAccel: 1.5,
  /** The sport driver on a road: more than most cars can do (so flat out), and harder braking. */
  sportAccel: 6.0,
  sportBrake: 4.0,
  /** On a circuit, the share of the tyres' grip used in corners and under braking: an
   *  ordinary driver's comfortable 0.4 g against a driver on the limit (with a margin). */
  calmGrip: 0.4,
  limitGrip: 0.95,
  /** Gearbox: minimum time between shifts, s; torque reserve kept when choosing a gear. */
  shiftDelay: 1.5,
  reserve: 0.85,
  /** Highest rpm the driver holds before shifting up, as a share of the rev limit. */
  shiftShare: 0.88,
  /** Sport strategy: keeps the engine above this share of the rev limit while pulling. */
  sportShare: 0.55,
  /** Sport strategy: shift-up point flat out, as a share of the rev limit; it rises from
   *  shiftShare to this as the pedal goes from sportPedal[0] to sportPedal[1]. */
  sportTop: 0.97,
  sportPedal: [0.6, 0.9] as [number, number],
  /** Seconds between recorded samples. */
  every: 1,
};

/** Standard atmosphere: pressure, Pa, and air density, kg/m³, at an altitude, m. */
export function atmosphere(h: number): { p: number; rho: number } {
  const T = 288.15 - 0.0065 * h;
  const p = 101325 * Math.pow(1 - 2.25577e-5 * h, 5.25588);
  return { p, rho: p / (287.05 * T) };
}

/** A road's speed plan over distance: the limits, reached at planned acceleration and braking. */
function speedPlan(limit: number[], dx: number, accel = ROAD.planAccel, brake: number | ((v: number) => number) = ROAD.planBrake): number[] {
  const n = limit.length;
  const v = limit.slice();
  const decel = typeof brake === 'number' ? () => brake : brake;
  for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * accel * dx));
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * decel(v[i + 1]) * dx));
  // Move off from rest: a standing start needs a little target speed to begin.
  v[0] = Math.max(v[0], Math.min(1, v[1] ?? 1));
  return v;
}

function interp(arr: number[], dx: number, x: number): number {
  const f = x / dx;
  const i = Math.floor(f);
  if (i <= 0) return arr[0];
  if (i >= arr.length - 1) return arr[arr.length - 1];
  return arr[i] + (arr[i + 1] - arr[i]) * (f - i);
}

export function simulateRoad(e: EngineConfig, map: EngineMap, vehicle: Vehicle, route: Route, strategy: ShiftStrategy = 'driver'): RoadResult {
  const fuelSpec = FUELS[e.fuel.id];
  const density = fuelSpec.liquidDensity ?? 745;
  const co2PerKgFuel = (44.0095 * fuelSpec.c) / (12.011 * fuelSpec.c + 1.008 * fuelSpec.h + 15.999 * (fuelSpec.o ?? 0));
  const turbo = !!e.turbo?.enabled;
  const pCal = e.ambient.pressure;
  const revLimit = rangeEnd(e);
  // The driver goes by the red line, which stays where it was with the ECU off: only the limiter goes.
  const redLine = Math.min(e.ecu?.revLimit ?? revLimit, revLimit);
  const idle = Math.max(DRIVE.idleRpm, map.rpms[0]);
  const idlePedal = pedalFor(map, idle, 0);
  const idlePoint = lookup(map, idle, idlePedal);
  const launch = idle + 300;
  const lugging = Math.max(idle * 1.25, launch);
  const shiftRpm = ROAD.shiftShare * redLine;
  const sportRpm = ROAD.sportShare * redLine;
  const v = vehicle;
  const G = v.gears;
  const r = v.wheelRadius;
  const eta = v.drivelineEfficiency;
  const g = DRIVE.gravity;
  const length = routeLength(route);
  // The normal driver's plan; the sport driver's own is what it aims at, while falling short
  // only counts against the normal plan (flat out it is always a little short of its own).
  let normalPlan: number[] = [];
  let plan: number[] = [];
  if (route.kind === 'distance') {
    if (route.radius) {
      // A circuit: the corner speeds and the braking come from the tyres' grip, with the
      // downforce adding to it as the speed rises: m v²/R = s μ (m g + ½ ρ C_L A v²).
      const mu = vehicle.grip ?? 1;
      const cla = vehicle.downforceArea ?? 0;
      const rho = atmosphere(route.altitude[0]).rho;
      const corner = (R: number, share: number) => {
        if (!Number.isFinite(R)) return Infinity;
        const den = 1 - (share * mu * rho * cla * R) / (2 * vehicle.mass);
        return den <= 0 ? Infinity : Math.sqrt((share * mu * DRIVE.gravity * R) / den);
      };
      const brakeAt = (share: number) => (s: number) => share * mu * (DRIVE.gravity + (0.5 * rho * cla * s * s) / vehicle.mass);
      const limits = (share: number) => route.limit.map((l, i) => Math.min(l, corner(route.radius![i], share)));
      normalPlan = speedPlan(limits(ROAD.calmGrip), route.dx, ROAD.planAccel, brakeAt(ROAD.calmGrip));
      // Flat out: as hard as the driven wheels can push.
      plan = strategy === 'sport' ? speedPlan(limits(ROAD.limitGrip), route.dx, (vehicle.traction ?? 0.6) * DRIVE.gravity, brakeAt(ROAD.limitGrip)) : normalPlan;
    } else {
      normalPlan = speedPlan(route.limit, route.dx);
      plan = strategy === 'sport' ? speedPlan(route.limit, route.dx, ROAD.sportAccel, ROAD.sportBrake) : normalPlan;
    }
  }

  const samples: RoadSample[] = [];
  let t = 0, x = 0, speed = 0, gear = 0, lastShift = -10, spool = 0;
  let fuelKg = 0, brakeEnergy = 0, engineWork = 0, timeShort = 0, maxShort = 0;
  let shifts = 0, rpmTime = 0, rpmSum = 0, maxRpm = 0;
  const trRpm: number[] = [], trPedal: number[] = [], trCut: number[] = [];
  const pol = { co: 0, hc: 0, nox: 0, pm: 0 };
  const phaseAcc = route.phases.map(() => ({ distance: 0, time: 0, fuel: 0 }));
  let nextSample = 0;
  let completed = false;
  const tEnd = route.kind === 'time' ? route.speeds.length - 1 : Infinity;
  // A road that cannot be finished (too steep for the car) stops after this long.
  const tMax = 4 * 3600;

  const target = (tt: number, xx: number): { vr: number; ar: number; alt: number; grade: number } => {
    if (route.kind === 'time') {
      const i = Math.min(Math.floor(tt), route.speeds.length - 2);
      const f = tt - i;
      const vr = route.speeds[i] + (route.speeds[i + 1] - route.speeds[i]) * f;
      return { vr, ar: route.speeds[i + 1] - route.speeds[i], alt: route.altitude, grade: 0 };
    }
    const dx = route.dx;
    const vr = interp(plan, dx, xx);
    const vAhead = interp(plan, dx, xx + dx);
    const ar = (vAhead * vAhead - vr * vr) / (2 * dx);
    const alt = interp(route.altitude, dx, xx);
    const grade = (interp(route.altitude, dx, xx + dx / 2) - interp(route.altitude, dx, xx - dx / 2)) / dx;
    return { vr, ar, alt, grade };
  };

  const dt = ROAD.dt;
  while (t < tMax) {
    if (route.kind === 'distance' && x >= length - 1 && (route.open || speed < 0.3)) { completed = true; break; }
    if (route.kind === 'time' && t >= tEnd - 1e-6) { completed = true; break; }
    const { vr, ar, alt, grade } = target(t, x);
    const atm = atmosphere(alt);
    // An engine without turbo makes power in proportion to the air pressure; a turbo
    // engine's boost control makes up for it (within its limits, not modelled here).
    const sigma = turbo ? 1 : atm.p / pCal;
    const theta = Math.atan(grade);
    const mEffBase = v.mass * (1 + ROAD.rotatingMass);
    const resist = (s: number) => v.mass * g * Math.sin(theta) + (s > 0.05 ? v.mass * g * v.rollingResistance * Math.cos(theta) : 0) + 0.5 * atm.rho * v.dragArea * s * s;

    let clutch: RoadSample['clutch'];
    let rpm: number;
    let pedal = 0, torque = 0, fuelCut = false, brakeForce = 0, short = false;
    let point = idlePoint;
    const stopped = vr < 0.1 && speed < 0.3;
    if (stopped) {
      // Standing: neutral, engine at idle, brakes hold the car.
      clutch = 'neutral';
      gear = 0;
      rpm = idle;
      speed = 0;
      pedal = idlePedal;
    } else {
      // Gear: keep the current one unless it no longer works or a better one has been due long enough.
      const rpmIn = (k: number) => (speed * G[k] / r) * 30 / Math.PI;
      const forceNeed = mEffBase * (ar + ROAD.kp * (vr - speed)) + resist(speed);
      const torqueNeed = (k: number) => (forceNeed >= 0 ? (forceNeed * r) / (G[k] * eta) : (forceNeed * r * eta) / G[k]);
      if (gear === 0) gear = 1;
      // Sport: how hard the pedal is pressed in the current gear sets how far it revs before shifting up.
      let ceiling = shiftRpm;
      if (strategy === 'sport' && forceNeed > 0) {
        const n = Math.max(rpmIn(gear - 1), launch);
        const press = torqueNeed(gear - 1) / Math.max(sigmaTorque(map, n, 1, sigma), 1e-9);
        const [p0, p1] = ROAD.sportPedal;
        const f = Math.min(1, Math.max(0, (press - p0) / (p1 - p0)));
        ceiling = (ROAD.shiftShare + (ROAD.sportTop - ROAD.shiftShare) * f) * redLine;
      }
      const works = (k: number) => {
        const n = rpmIn(k);
        return n >= lugging && n <= ceiling && torqueNeed(k) <= ROAD.reserve * sigmaTorque(map, n, 1, sigma);
      };
      let best = 0;
      if (strategy === 'eco' && forceNeed > 0) {
        // The least fuel for the torque asked for, over the gears that work.
        let least = Infinity;
        for (let k = 0; k < G.length; k++) {
          if (!works(k)) continue;
          const n = rpmIn(k);
          const fuel = lookup(map, n, pedalForSigma(map, n, torqueNeed(k), 1, sigma)).fuel;
          if (fuel < least) { least = fuel; best = k + 1; }
        }
      } else if (strategy === 'sport' && forceNeed > 0) {
        for (let k = G.length - 1; k >= 0; k--) if (works(k) && rpmIn(k) >= sportRpm) { best = k + 1; break; }
      }
      if (!best) for (let k = G.length - 1; k >= 0; k--) if (works(k)) { best = k + 1; break; }
      if (!best) {
        // Nothing comfortable: the gear with the most pull that does not over-rev, else (faster
        // than any gear can go below the limit) the top one, the least over the limit.
        // Only the sport driver takes it to the cut; the others still change up at their usual point.
        let most = -Infinity;
        for (const top of strategy === 'sport' ? [revLimit] : [shiftRpm, revLimit]) {
          for (let k = 0; k < G.length; k++) {
            const n = rpmIn(k);
            // A gear already on the cut has no more pull to give.
            if (n >= top * 0.99) continue;
            const f = (sigmaTorque(map, Math.max(n, launch), 1, sigma) * G[k] * eta) / r;
            if (f > most) { most = f; best = k + 1; }
          }
          if (best) break;
        }
        best ||= G.length;
      }
      const current = gear - 1;
      const currentBad = rpmIn(current) > revLimit || rpmIn(current) < launch || (forceNeed > 0 && !works(current) && t - lastShift > 0.5);
      if (best !== gear && (currentBad || t - lastShift >= ROAD.shiftDelay)) {
        if (gear > 0) shifts++;
        gear = best;
        lastShift = t;
      }
      const k = gear - 1;
      const wheelRpm = rpmIn(k);
      if (wheelRpm < launch) {
        clutch = 'slipping';
        rpm = launch;
      } else {
        clutch = 'engaged';
        rpm = wheelRpm;
        rpmSum += rpm * dt;
        maxRpm = Math.max(maxRpm, rpm);
        rpmTime += dt;
      }
      // The engine's mass seen at the wheels, while it is coupled.
      const mEff = mEffBase + (clutch === 'engaged' ? v.engineInertia * (G[k] / r) ** 2 * eta : 0);
      // The rev limiter: in gear, no faster than the engine's limit allows (it holds the car
      // there; above it, the overrun cut and the brakes bring it back).
      const vLimit = ((revLimit * Math.PI) / 30) * r / G[k];
      const fLimit = clutch === 'engaged' ? (mEff * (vLimit - speed)) / dt + resist(speed) : Infinity;
      const fNeed = Math.min(mEff * (ar + ROAD.kp * (vr - speed)) + resist(speed), fLimit);
      const tNeed = fNeed >= 0 ? (fNeed * r) / (G[k] * eta) : (fNeed * r * eta) / G[k];
      const lag = immediatePedal(map, rpm);
      const pMax = Math.min(1, Math.max(lag.pedal, spool));
      let demand = 0;
      const tIdle = sigmaTorque(map, rpm, map.pedals[0], sigma);
      const tMotor = motoringTorque(map, rpm);
      let trickle = 1;
      if (tNeed <= tMotor && clutch === 'engaged' && rpm > idle + 300) {
        // Off the pedal at speed: overrun fuel cut, the engine brakes; the brakes do the rest.
        fuelCut = true;
        pedal = 0;
        torque = tMotor;
      } else if (tNeed > tMotor && tNeed < tIdle && clutch === 'engaged') {
        // Less braking than the overrun cut, less pull than the map's lightest pedal: the driver
        // just touches the pedal. At fixed speed torque goes with fuel (the Willans line), so the
        // fuel, and with it the emissions, is the share of the lightest pedal's that gives it.
        trickle = (tNeed - tMotor) / (tIdle - tMotor);
        pedal = map.pedals[0] * trickle;
        torque = tNeed;
      } else if (tNeed < tIdle) {
        pedal = map.pedals[0];
        torque = tIdle;
      } else {
        // The driver presses for the torque needed; the turbo lets only part of it through yet.
        demand = pedalForSigma(map, rpm, tNeed, 1, sigma);
        pedal = Math.min(demand, pMax);
        torque = sigmaTorque(map, rpm, pedal, sigma);
        short = pedal >= pMax - 1e-6 && torque < tNeed - 1e-6;
      }
      if (!fuelCut && trickle < 1) {
        const p0 = lookup(map, rpm, map.pedals[0]);
        point = { ...p0, torque, fuel: p0.fuel * trickle, air: p0.air * trickle, co: p0.co * trickle, hc: p0.hc * trickle, nox: p0.nox * trickle, pm: p0.pm * trickle };
      } else if (!fuelCut) point = lookup(map, rpm, pedal);
      const fEngine = torque >= 0 ? (torque * G[k] * eta) / r : (torque * G[k]) / (r * eta);
      if (fNeed < fEngine && pedal <= map.pedals[0]) brakeForce = fNeed - fEngine;
      // Turbo spool: follows the pedal pressed (not the part the turbo lets through yet), with the measured lag.
      if (lag.tau > 0) spool += ((Math.max(demand, pedal) - spool) * dt) / lag.tau;
      const a = (fEngine + brakeForce - resist(speed)) / mEff;
      speed = Math.max(speed + a * dt, 0);
    }

    const fuelRate = fuelCut ? 0 : point.fuel * (stopped ? 1 : sigma);
    const scale = fuelCut ? 0 : (stopped ? 1 : sigma);
    const omega = (rpm * Math.PI) / 30;
    const power = stopped ? 0 : torque * omega;
    const brakePower = -brakeForce * speed;
    const vRef = route.kind === 'time' || plan === normalPlan ? vr : interp(normalPlan, route.dx, x);
    // A circuit has no pace to keep up with: as fast as the car goes is the point.
    const paced = route.kind === 'time' || !route.open;
    if (plan !== normalPlan || !paced) short &&= paced && vRef - speed > 2 / 3.6;
    if (paced && !stopped && vRef - speed > 2 / 3.6) timeShort += dt;
    if (paced && !stopped) maxShort = Math.max(maxShort, vRef - speed);

    if (t >= nextSample - 1e-9) {
      samples.push({
        t, x, v: speed, target: vr, altitude: alt, grade, gear, clutch, rpm, pedal, torque, power, brakePower, fuelCut,
        fuelRate: fuelRate * 1000, fuel: fuelKg * 1000, boost: fuelCut ? 0 : point.boost, nox: point.nox * scale, short,
      });
      nextSample += ROAD.every;
    }
    trRpm.push(rpm);
    trPedal.push(pedal);
    trCut.push(fuelCut ? 1 : 0);
    const dxStep = speed * dt;
    const pi = route.phases.findIndex((p) => (route.kind === 'time' ? t >= p.from && t < p.to + 1 : x >= p.from && x < p.to));
    if (pi >= 0) { phaseAcc[pi].distance += dxStep; phaseAcc[pi].time += dt; phaseAcc[pi].fuel += fuelRate * dt; }
    fuelKg += fuelRate * dt;
    pol.co += point.co * scale * dt;
    pol.hc += point.hc * scale * dt;
    pol.nox += point.nox * scale * dt;
    pol.pm += point.pm * scale * dt;
    brakeEnergy += brakePower * dt;
    if (power > 0) engineWork += power * dt;
    x += dxStep;
    t += dt;
  }

  const km = x / 1000;
  const litres = fuelKg / density * 1000;
  return {
    samples,
    distance: x,
    time: t,
    fuelKg,
    litres,
    litresPer100km: km > 0 ? (litres / km) * 100 : 0,
    co2PerKm: km > 0 ? (fuelKg * co2PerKgFuel * 1000) / km : 0,
    pollutants: { co: (pol.co * 1000) / km, hc: (pol.hc * 1000) / km, nox: (pol.nox * 1000) / km, pm: (pol.pm * 1000) / km },
    brakeEnergy,
    engineWork,
    timeShort,
    maxShort,
    phases: route.phases.map((p, i) => ({
      name: p.name, distance: phaseAcc[i].distance, time: phaseAcc[i].time, fuel: phaseAcc[i].fuel,
      litresPer100km: phaseAcc[i].distance > 0 ? ((phaseAcc[i].fuel / density) * 1000) / (phaseAcc[i].distance / 1000) * 100 : 0,
    })),
    completed,
    shifts,
    meanRpm: rpmTime > 0 ? rpmSum / rpmTime : 0,
    maxRpm,
    trace: { dt, rpm: Float32Array.from(trRpm), pedal: Float32Array.from(trPedal), cut: Uint8Array.from(trCut) },
  };
}

/** Torque with the altitude correction: only the part above the engine's own losses scales. */
function sigmaTorque(m: EngineMap, rpm: number, pedal: number, sigma: number): number {
  const t = torqueAt(m, rpm, pedal);
  if (sigma === 1) return t;
  const loss = motoringTorque(m, rpm);
  return loss + (t - loss) * sigma;
}

function pedalForSigma(m: EngineMap, rpm: number, torque: number, pMax: number, sigma: number): number {
  if (sigma === 1) return pedalFor(m, rpm, torque, pMax);
  const loss = motoringTorque(m, rpm);
  return pedalFor(m, rpm, loss + (torque - loss) / sigma, pMax);
}
