/**
 * Performance figures from the learned map in a few milliseconds: 0–100 km/h, the standing
 * 400 m, 80–120 km/h in each of the top gears, top speed and the steepest climb in each gear.
 *
 * Full pedal along the way, with the map's full-load torque and its turbo lag (the torque the
 * engine gives at once after the step, the rest coming with a time constant):
 *
 *   (m (1 + rotating) + J_e (G / r)² η) dv/dt = T(n, p) G η / r − m g C_rr − ½ ρ C_d A v²
 *
 * Pulling away the clutch slips with the engine held at the launch speed (where it pulls
 * hardest, low in the range); changes up at the best points (as in the road test) with the
 * drive cut and the pedal lifted for the change time. The tyres pass at most the vehicle's
 * traction share of its weight (wheelspin; for a motorcycle, the wheelie). The steepest climb
 * in a gear is the one its best steady pull can hold:
 *
 *   sin θ + C_rr cos θ = (min(F, k m g cos θ) − ½ ρ C_d A v²) / (m g)
 */
import { EngineConfig, rangeEnd } from './config';
import { DRIVE, shiftPlanFrom, Vehicle } from './drive';
import { EngineMap, immediatePedal, pedalFor, torqueAt } from './engineMap';
import { ROAD } from './roadSim';

export interface PerformanceSheet {
  /** s, or undefined if not reached within a minute. */
  zeroTo100?: number;
  /** Standing 400 m: time, s, and speed at the line, m/s. */
  quarter?: { time: number; speed: number };
  /** 80 → 120 km/h without changing gear (1-based gear), s; undefined when the gear cannot do it. */
  elasticity: { gear: number; time?: number }[];
  topSpeed: { speed: number; gear: number; rpm: number; by: 'power' | 'revs' };
  /** Steepest steady climb in each gear, %, at the speed it is held, m/s. */
  gradeability: { gear: number; percent: number; speed: number }[];
  /** Change-up points, rpm; launch speed, rpm; change time, s. */
  shiftRpm: number[];
  launchRpm: number;
  shiftTime: number;
}

export const PERFORMANCE = {
  dt: 0.005,
  /** Change time (pedal lifted, drive cut), s: a quick manual change. */
  shiftTime: 0.3,
  /** Give up after this long, s. */
  maxTime: 60,
  /** Traction share when the vehicle gives none. */
  traction: 0.6,
};

/** Engine speed to pull away at, rpm: where the engine pulls hardest, low in the range. */
export function launchSpeed(map: EngineMap, idle: number, revLimit: number): number {
  let best = idle + 500;
  for (let n = idle + 500; n <= Math.min(0.6 * revLimit, 4500); n += 50) if (torqueAt(map, n, 1) > torqueAt(map, best, 1)) best = n;
  return best;
}

export function performanceSheet(e: EngineConfig, map: EngineMap, v: Vehicle): PerformanceSheet {
  const G = v.gears, r = v.wheelRadius, eta = v.drivelineEfficiency, g = DRIVE.gravity;
  const rho = e.ambient.pressure / (287 * e.ambient.temperature);
  const revLimit = rangeEnd(e);
  const idle = Math.max(DRIVE.idleRpm, map.rpms[0]);
  const lugging = idle * 1.25;
  const fullLoad = map.rpms.map((rpm, i) => ({ rpm, torque: map.points[i][map.pedals.length - 1].torque }));
  const shiftRpm = shiftPlanFrom(e, v, fullLoad).up;
  const full = (n: number) => (n >= revLimit ? 0 : torqueAt(map, n, 1));
  const resist = (u: number) => v.mass * g * v.rollingResistance + 0.5 * rho * v.dragArea * u * u;
  const rpmAt = (u: number, k: number) => ((u * G[k]) / r) * 30 / Math.PI;
  const launchRpm = launchSpeed(map, idle, revLimit);
  const dt = PERFORMANCE.dt;
  const grip = (v.traction ?? PERFORMANCE.traction) * v.mass * g;

  /**
   * Full pedal from a speed in a gear until `stop` says so; changes up unless told not to. From a
   * standstill the clutch slips until the wheels catch up with the engine; on the move it is locked,
   * and the engine turns at the speed the gear gives, however low.
   */
  const run = (u0: number, gear0: number, spool0: number, stop: (t: number, u: number, x: number) => boolean, changeUp: boolean) => {
    let t = 0, u = u0, x = 0, k = gear0, spool = spool0, gap = 0, locked = u0 > 0;
    while (t < PERFORMANCE.maxTime) {
      if (stop(t, u, x)) return { t, u };
      let force = 0;
      let mEff = v.mass * (1 + ROAD.rotatingMass);
      if (gap > 0) {
        // Changing gear: drive cut, pedal lifted, the turbo winds down.
        gap -= dt;
        const lag = immediatePedal(map, rpmAt(u, k));
        if (lag.tau > 0) spool += ((0 - spool) * dt) / lag.tau;
      } else {
        if (changeUp && k < G.length - 1 && rpmAt(u, k) >= shiftRpm[k]) { k++; gap = PERFORMANCE.shiftTime; continue; }
        const wheel = rpmAt(u, k);
        const slipping = !locked && wheel < launchRpm;
        locked = !slipping;
        const n = slipping ? launchRpm : wheel;
        const lag = immediatePedal(map, n);
        const p = Math.min(1, Math.max(lag.pedal, spool));
        const torque = n >= revLimit ? 0 : torqueAt(map, n, p);
        if (lag.tau > 0) spool += ((1 - spool) * dt) / lag.tau; else spool = 1;
        force = Math.min((torque * G[k] * eta) / r, grip);
        if (!slipping) mEff += v.engineInertia * (G[k] / r) ** 2 * eta;
      }
      u = Math.max(u + ((force - resist(u)) / mEff) * dt, 0);
      x += u * dt;
      t += dt;
    }
    return undefined;
  };

  const kmh = (s: number) => s / 3.6;
  const zero = run(0, 0, 0, (_t, u) => u >= kmh(100), true);
  const quarter = run(0, 0, 0, (_t, _u, x) => x >= 400, true);

  // 80 → 120 in each of the top three gears, from a steady 80 (the turbo at the cruising pedal).
  const elasticity: PerformanceSheet['elasticity'] = [];
  for (let k = Math.max(0, G.length - 3); k < G.length; k++) {
    const n80 = rpmAt(kmh(80), k), n120 = rpmAt(kmh(120), k);
    if (n80 < lugging || n120 >= revLimit) { elasticity.push({ gear: k + 1 }); continue; }
    const cruise = pedalFor(map, n80, (resist(kmh(80)) * r) / (G[k] * eta));
    const res = run(kmh(80), k, cruise, (_t, u) => u >= kmh(120), false);
    elasticity.push({ gear: k + 1, time: res?.t });
  }

  // Top speed: in each gear, where the pull falls to the road load (or the limiter cuts in).
  let top: PerformanceSheet['topSpeed'] = { speed: 0, gear: 1, rpm: 0, by: 'power' };
  for (let k = 0; k < G.length; k++) {
    const uMax = (revLimit * Math.PI / 30) * r / G[k];
    let u = 0.5, by: 'power' | 'revs' = 'revs';
    for (; u < uMax; u += 0.05) {
      if ((full(rpmAt(u, k)) * G[k] * eta) / r < resist(u) && rpmAt(u, k) > lugging) { by = 'power'; break; }
    }
    u = Math.min(u, uMax);
    if (u > top.speed) top = { speed: u, gear: k + 1, rpm: rpmAt(u, k), by };
  }

  // Steepest climb each gear can hold, at its best speed: the engine's pull, or the grip
  // (which falls with cos θ), whichever is less. Bisection on θ: the margin falls as θ grows.
  const gradeability = G.map((gr, k) => {
    let best = { percent: -Infinity, speed: 0 };
    for (let n = Math.max(lugging, map.rpms[0]); n < revLimit; n += 50) {
      const u = (n * Math.PI / 30) * r / gr;
      const pull = (torqueAt(map, n, 1) * gr * eta) / r;
      const drag = 0.5 * rho * v.dragArea * u * u;
      const margin = (th: number) => Math.min(pull, grip * Math.cos(th)) - drag - v.mass * g * (Math.sin(th) + v.rollingResistance * Math.cos(th));
      let lo = -0.5, hi = Math.PI / 2 - 1e-3;
      if (margin(lo) < 0) continue;
      for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (margin(mid) >= 0) lo = mid; else hi = mid; }
      const percent = 100 * Math.tan(lo);
      if (percent > best.percent) best = { percent, speed: u };
    }
    return { gear: k + 1, ...best };
  });

  return {
    zeroTo100: zero?.t,
    quarter: quarter ? { time: quarter.t, speed: quarter.u } : undefined,
    elasticity,
    topSpeed: top,
    gradeability,
    shiftRpm,
    launchRpm,
    shiftTime: PERFORMANCE.shiftTime,
  };
}
