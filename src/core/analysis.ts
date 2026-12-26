import { cloneConfig, EngineConfig } from './config';
import { boostDemand, CycleResult, SimulationOptions, WarmStart } from './simulator';
import { createSimulator, runsQuick } from './backend';
import { ecuAtSpeed } from './ecu';

type PointRun = { result: CycleResult; state: WarmStart };

/** The runs of the `sharingRuns` going on, by what they ran. */
let shared: Map<string, PointRun> | undefined;

/**
 * Do `work` without running the same point twice: the same engine, ECU maps at its speed, options
 * and starting state give the same result (goals calibrated one after the other try mostly the
 * same candidates). For work done in one go: what it ran is kept until it ends.
 */
export function sharingRuns<T>(work: () => T): T {
  const outer = shared;
  shared ??= new Map();
  try {
    return work();
  } finally {
    shared = outer;
  }
}

/** Simulate one operating point, optionally starting from a nearby converged state. */
export function runPoint(e: EngineConfig, opts: SimulationOptions = {}): PointRun {
  const key = shared && !opts.onCycle && JSON.stringify([e.ecu ? { ...e, ecu: ecuAtSpeed(e.ecu, e.operating.rpm) } : e, opts, runsQuick()]);
  const known = key && shared!.get(key);
  if (known) return known;
  const sim = createSimulator(e, opts);
  try {
    const result = sim.run();
    const run = { result, state: sim.stateSnapshot() };
    if (key) shared!.set(key, run);
    return run;
  } finally {
    sim.free?.();
  }
}

/** For a spark sweep the spark is set by hand: the ECU keeps the rest (mixture, boost). */
function fixedSpark(e: EngineConfig): EngineConfig {
  const c = cloneConfig(e);
  if (c.ecu) c.ecu = { ...c.ecu, spark: undefined, knockControl: false };
  return c;
}

/** The state of a point, unless it blew up (its torque can still be a number: the friction). */
export function soundState(r: CycleResult, state: WarmStart): WarmStart | undefined {
  return Number.isFinite(r.torque) && state.gas.every(Number.isFinite) ? state : undefined;
}

/** A point that blew up or did not settle would hand its broken state to the next one. */
function usable(r: CycleResult, state: WarmStart): WarmStart | undefined {
  return r.converged ? soundState(r, state) : undefined;
}

/** Below this share of the boost asked for, a turbo has not spooled. */
const SPOOLED = 0.85;

/**
 * The state a settled point hands on to the next one. A turbo that has not spooled hands on its gas
 * but not its rotor, which starts at its target as in a run from cold: a turbo engine at low speed
 * can settle spooled or not, and one that failed to spool must not hold back the next.
 */
export function handOn(r: CycleResult, state: WarmStart): WarmStart | undefined {
  const s = usable(r, state);
  return s && r.turbo && r.turbo.target > 0 && r.turbo.boost < SPOOLED * r.turbo.target ? { ...s, turbo: undefined } : s;
}

/**
 * The state for `e` to start from, out of what `before` handed on. Where the pedal asked for no boost
 * the rotor idles: a point that asks for some starts it at its target instead, or it can pass for
 * settled while the boost still creeps up (4 % of torque short with the quick mode's tolerance).
 */
export function startFrom(e: EngineConfig, before: EngineConfig, state: WarmStart | undefined): WarmStart | undefined {
  return state && boostDemand(before) === 0 && boostDemand(e) > 0 ? { ...state, turbo: undefined } : state;
}

/**
 * Full-load (or fixed-throttle) dyno sweep over engine speed. `trace` keeps each point's
 * final-cycle trace (the sound of a pull needs the exhaust pulses). `from`: per speed, the state to
 * start from (an earlier sweep's) instead of the point before.
 */
export function dynoSweep(e: EngineConfig, rpms: number[], onPoint?: (r: CycleResult, i: number, next?: WarmStart) => void, trace = false, from: (WarmStart | undefined)[] = []): CycleResult[] {
  const out: CycleResult[] = [];
  let warm: WarmStart | undefined;
  rpms.forEach((rpm, i) => {
    const c = cloneConfig(e);
    c.operating.rpm = rpm;
    const { result, state } = runPoint(c, { trace, warmStart: from[i] ?? warm });
    warm = handOn(result, state);
    out.push(result);
    onPoint?.(result, i, warm);
  });
  return out;
}

export interface SparkPoint {
  advance: number;
  result: CycleResult;
}

/**
 * Spark sweep at the current operating point: finds MBT (maximum brake torque
 * timing) and the most advanced timing that does not knock.
 */
/**
 * Spark sweep over a grid, then `limitRefinements` bisection steps on the knock limit. Each point
 * starts from the state the one before settled in, or all of them from `from`.
 */
export function sparkSweep(e: EngineConfig, advances: number[], onPoint?: (p: SparkPoint) => void, limitRefinements = 4, from?: WarmStart) {
  const points: SparkPoint[] = [];
  let warm = from;
  for (const advance of advances) {
    const c = fixedSpark(e);
    c.combustion.sparkAdvance = advance;
    const { result, state } = runPoint(c, { trace: false, warmStart: warm });
    warm = from ?? handOn(result, state);
    const p = { advance, result };
    points.push(p);
    onPoint?.(p);
  }
  const mbt = points.reduce((best, p) => (p.result.torque > best.result.torque ? p : best), points[0]);
  const safe = points.filter((p) => !p.result.knock.occurs);
  let knockLimit = safe.length ? safe.reduce((a, b) => (b.advance > a.advance ? b : a)) : undefined;
  // Refine the knock limit between the last safe and the first knocking advance.
  const firstKnock = knockLimit && points.filter((p) => p.result.knock.occurs && p.advance > knockLimit!.advance).sort((a, b) => a.advance - b.advance)[0];
  if (knockLimit && firstKnock) {
    let lo = knockLimit, hi = firstKnock.advance;
    for (let k = 0; k < limitRefinements; k++) {
      const advance = (lo.advance + hi) / 2;
      const c = fixedSpark(e);
      c.combustion.sparkAdvance = advance;
      const { result, state } = runPoint(c, { trace: false, warmStart: warm });
      warm = from ?? handOn(result, state);
      const p = { advance, result };
      points.push(p);
      if (result.knock.occurs) hi = advance;
      else lo = p;
    }
    knockLimit = lo;
    points.sort((a, b) => a.advance - b.advance);
  }
  return { points, mbt, knockLimit };
}

export interface StepPoint {
  /** Seconds since the pedal went down. */
  time: number;
  torque: number;
  /** Boost achieved and asked for (gauge, Pa), turbo shaft speed (rpm). */
  boost: number;
  target: number;
  turboSpeed: number;
}

/**
 * Pedal step at constant engine speed, as on a dyno that holds the rpm: steady at `from`
 * pedal, then floored. Each cycle is simulated as it comes, so the turbo spools up with
 * its own inertia (turbo lag). Stops after `seconds`, or earlier once boost has settled.
 */
export function pedalStep(e: EngineConfig, from: number, seconds: number, onPoint?: (p: StepPoint) => void): StepPoint[] {
  const before = cloneConfig(e);
  before.operating.throttle = from;
  const toPoint = (r: CycleResult, time: number): StepPoint => ({
    time, torque: r.torque, boost: r.turbo?.boost ?? 0, target: r.turbo?.target ?? 0, turboSpeed: r.turbo?.speed ?? 0,
  });
  // One simulator throughout: settled at the first pedal, then floored, each cylinder
  // carrying on where it is in its cycle.
  const sim = createSimulator(before, { trace: false, refine: false });
  try {
    const points = [toPoint(sim.run(), 0)];
    onPoint?.(points[0]);
    sim.beginTransient();
    sim.setOperating(before.operating.rpm, 1);
    const cycleTime = 120 / before.operating.rpm;
    let settled = 0;
    for (let time = cycleTime; time <= seconds + 1e-9; time += cycleTime) {
      const p = toPoint(sim.step(), time);
      points.push(p);
      onPoint?.(p);
      // Settled: boost within 2 % of where it was a cycle ago, for 0.3 s.
      const prev = points[points.length - 2];
      settled = Math.abs(p.boost - prev.boost) < 0.002 * (p.target + 1e5) && time > 0.3 ? settled + cycleTime : 0;
      if (settled > 0.3) break;
    }
    return points;
  } finally {
    sim.free?.();
  }
}
