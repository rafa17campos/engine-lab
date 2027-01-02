/**
 * The fast model's engine: steady-state maps learned from the full model, plus the one
 * dynamic that matters on the road, turbo lag.
 *
 * Learning ("calibration") runs the full model at a grid of engine speed × pedal with the
 * ECU in charge (spark, mixture, boost, knock control as in any other run), plus the
 * overrun (fuel cut) at each speed and a pedal step at a few speeds for the turbo. The
 * road simulation then looks everything up: torque, fuel, air, exhaust temperature and
 * tailpipe pollutants. This is the quasi-static approach of vehicle-level tools (fuel
 * maps); it is exact at the grid points and interpolated between them, and it loses what
 * a map cannot hold: wave effects cycle by cycle, knock as it happens, intake filling.
 */
import { cloneConfig, EngineConfig, rangeEnd } from './config';
import { FUELS } from './thermo/fuels';
import { createSimulator } from './backend';
import { pedalStep, runPoint, soundState } from './analysis';
import { CycleResult, shortRunners, WarmStart } from './simulator';

export interface MapPoint {
  /** Brake torque, N·m. */
  torque: number;
  /** Fuel and air, kg/s. */
  fuel: number;
  air: number;
  /** Mean exhaust temperature, K; boost (gauge, Pa); λ. */
  exhaustT: number;
  boost: number;
  lambda: number;
  /** Tailpipe pollutants, g/s. */
  co: number;
  hc: number;
  nox: number;
  pm: number;
  converged: boolean;
}

export interface TurboLag {
  rpm: number;
  /** Pedal whose steady torque the engine gives at once after a step to full pedal. */
  immediate: number;
  /** Time constant of the rest, s. */
  tau: number;
}

export interface EngineMap {
  key: string;
  rpms: number[];
  pedals: number[];
  /** points[i][j]: at rpms[i], pedals[j]. */
  points: MapPoint[][];
  /** Brake torque with the fuel cut (overrun), N·m, at each rpm: engine braking. */
  motoring: number[];
  turbo: TurboLag[];
  computeSeconds: number;
}

/** The map depends on the whole engine but not on where it is running. */
/**
 * Version of the physics the maps are learned with: bump it with any change to the
 * simulator that moves its results, so maps kept in browsers or shipped in public/maps
 * stop matching and get learned again instead of being used silently.
 * 2: turbo bearing friction, starting state of the air box and intake.
 * 3: the Rust core starts a part-pedal engine on the ECU's first mixture, as the TypeScript does.
 * 4: EGR map in the ECU (shut at full pedal), diesel premixed share with the cycle's own
 *    mixture, collector heat with the wastegate flow, late spark instead of a lost one.
 * 5: convergence also on the fuel and heat balances; the diesel pedal asks for fuel and the
 *    smoke map only caps it; DW10 with EGR.
 * 6: residual gas against the cylinder's own burned gas; turbo open loop at next to no boost
 *    and a low starting rotor speed; settling goes on past the limit while still steady.
 * 7: turbo steps go on from the settled engine (no cylinder misses its first burn).
 * 8: residual gas counts the CO of a rich charge's carbon; the compressor works on the air only.
 * 9: a row at the idle speed (850 rpm, more on engines revving past 9400) below the ten; the routes idled at the first row's speed.
 * 10: the variable-geometry turbine's efficiency by vane position; the ECU holds an EGR rate
 *     (map of targets, a loop on the valve) instead of setting the valve's opening.
 * 11: the EGR loop shuts the valve when the boost blows back through it; the variable-geometry
 *     turbine loses less efficiency with the vanes closed (75 % of the peak, was 64 %).
 * 12 (turbo engines only): the compressor's measured work coefficient (the rotor turns at its
 *    real speed) and surge line. Engines without a turbo keep 11: nothing they run changed.
 * 13 (turbo engines only): three kinds of compressor from measured maps (road VGT, road petrol,
 *    racing) with their own islands, choke and bearings, the trim, an air restrictor; the
 *    DW10's stock boost tapers at high rpm.
 * 14 (turbo engines only): the compressor keeps 58 % efficiency at the end of its measured
 *    speed lines (it fell to nothing there) and chokes just past them.
 * 15 (turbo engines only): the compressor's work coefficient falls along each speed line, as
 *    measured (it was one value per kind): the wheel spins faster at high flow. Efficiency
 *    falls to nothing within 20 % past the lines' ends (was 5 %); the wide road map's island
 *    and choke re-read from its speed lines; a turbo with no kind set gets the wide road map.
 * 16 (diesel engines only): the spray mixes half as fast again (DIESEL_DATA.mixing 3, was 2):
 *    the burn's tail was too long, most of all at high rpm.
 * 17 (every engine): the head warms the charge in the intake ports (Zapf's correlation), a point
 *    or two of filling; the compressor loses efficiency faster towards low flow (GT1749V speed
 *    lines); a diesel's ECU closes the intake throttle to make its EGR flow, as far as the air
 *    the fuel asked for leaves to spare.
 * 18 (petrol engines only): petrol is the JEC reference fuel (43.2 MJ/kg, 86.4 % carbon,
 *    stoichiometric at 14.5), not iso-octane (44.3 MJ/kg, 15.0). Diesels keep 17.
 * 19 (diesel engines only): in the Hardenberg-Hase ignition delay the pressure term multiplies
 *    the temperature term in the exponent, as Heywood's eq. 10.37 is quoted (it was added, as
 *    other texts print it, which made the delay about twice as long). Petrol engines without
 *    a turbo keep 18.
 * 20 (every engine): the gas in the runners brings its momentum and its kinetic energy along,
 *    and the valves see its total pressure. Up to a fifth more filling in the middle of the
 *    racing engines' range, a few % at most in the road ones.
 * 21 (every engine): the walls' temperature comes from a heat balance with the coolant instead
 *    of a fixed 450-480 K: cooler at low rpm, hotter at high rpm. The knock limit moves a few
 *    degrees, full load up to 3 %. Intake runners of 8 segments instead of 4.
 *    Steady points end on a step short enough for the waves in the runners: up to 6 % more
 *    filling below 2000 rpm, 10 % in the racing engines at 3000.
 * 22 (diesel engines only): in the ignition delay the pressure term adds to the temperature term
 *    again (19 had made them multiply): the independent sources print it so, and it is what measured
 *    delays bear out (see ignitionDelayDegrees). The delay is about twice as long, so the fuel
 *    lights later and more of it burns at once. The rail pressure follows engine speed and the
 *    fuel injected (RAIL_SHARE): it was its maximum everywhere, so at low speed and at part load the
 *    fuel now goes in and mixes more slowly. Petrol engines keep 21.
 * 23 (diesel engines only): the flame's hot products mix away as fast as the spray mixes, not in a
 *    constant time (DIESEL_DATA.flameMixing): that moves only the NOx. The pedal asks for the boost by a
 *    curve measured on a real diesel (DIESEL_BOOST_BY_PEDAL), more of it at half pedal. With variable
 *    geometry the EGR loop closes the vanes before the intake throttle, which now lets go where it
 *    cannot make the EGR flow: it could stay shut at the smoke limit for none. Petrol engines keep 21.
 * 24 (diesel engines only): a boost map over the engine's own boost (turbo.boost) counts only in the
 *    pedal's last stretch, with the full-load fuel; it raised the boost at every pedal. Nothing moves in
 *    an engine whose map does not go over it, as the presets come. Petrol engines keep 21.
 * 25 (only engines with an intake runner under 108 mm or an exhaust one under 80): these have fewer
 *    segments, each long enough for the shortest step (INTAKE_SEGMENT_MIN). With a short intake they filled
 *    3 to 10 % short at 800 to 1200 rpm, and with one of 20 mm the run blew up at 800. No preset has one.
 * Not counted: a diesel cylinder no longer misses its injection when the start moves from after to
 *    before TDC between cycles. Of what a map holds, only a turbo step whose injection map crosses
 *    TDC from one pedal to the other saw it, in its first cycle: in the DW10 with its stage 1
 *    calibration, at one of the three speeds, the time constant went from 0.501 to 0.498 s and the
 *    torque before the turbo from 205 to 208 N·m. The presets as they come do not cross it.
 */
/**
 * The last version that changed diesels, petrol engines with a turbo, engines without one, and any with a
 * very short runner: what their maps are found by.
 */
const MAP_PHYSICS_DIESEL = 24;
const MAP_PHYSICS_PETROL_TURBO = 21;
const MAP_PHYSICS_NO_TURBO = 21;
const MAP_PHYSICS_SHORT_RUNNER = 25;
export const MAP_PHYSICS = Math.max(MAP_PHYSICS_DIESEL, MAP_PHYSICS_PETROL_TURBO, MAP_PHYSICS_NO_TURBO, MAP_PHYSICS_SHORT_RUNNER);

/** Physics version an engine's maps depend on (see MAP_PHYSICS). */
export function physicsVersion(e: EngineConfig): number {
  if (shortRunners(e)) return MAP_PHYSICS_SHORT_RUNNER;
  if (FUELS[e.fuel.id]?.compressionIgnition) return MAP_PHYSICS_DIESEL;
  return e.turbo?.enabled ? MAP_PHYSICS_PETROL_TURBO : MAP_PHYSICS_NO_TURBO;
}

export function mapKey(e: EngineConfig): string {
  const c = cloneConfig(e);
  c.operating = { rpm: 0, throttle: 0 };
  return `v${physicsVersion(e)}:${JSON.stringify(c)}`;
}

/** Lowest pedal: the throttle stop (the plate never closes completely). */
export const MAP_PEDALS = [0.005, 0.08, 0.16, 0.25, 0.35, 0.5, 0.62, 0.75, 0.88, 1];

/** Idle speed, rpm: the road tests' idle controller holds it, and the map has a row at it. */
export const IDLE_RPM = 850;

/**
 * Ten speeds from 15 % of the rev limit (at least 900) to the limit. With the ECU off the range goes
 * on (`rangeEnd`), and so do the rows, as far apart or 500 rpm: the ones below stay where they were.
 */
function baseRpms(e: EngineConfig): number[] {
  const end = rangeEnd(e), top = Math.min(e.ecu?.revLimit ?? end, end);
  const low = Math.max(900, Math.round((0.15 * top) / 100) * 100);
  const n = 10;
  const rows = Array.from({ length: n }, (_, i) => Math.round((low + ((top - low) * i) / (n - 1)) / 50) * 50);
  const more = Math.ceil((end - top) / Math.max((top - low) / (n - 1), 500));
  for (let i = 1; i <= more; i++) {
    const rpm = Math.round((top + ((end - top) * i) / more) / 50) * 50;
    if (rpm > rows[rows.length - 1]) rows.push(rpm);
  }
  // With a very low limit the ten are closer than the 50 rpm they are rounded to, and with the ECU off
  // some can be below the idle.
  const idle = idleRpm(e);
  return rows.filter((rpm, i) => rpm > idle && rpm !== rows[i - 1]);
}

/**
 * An engine's idle speed, rpm: IDLE_RPM, or 9 % of the rev limit on engines that rev
 * higher (a 15 000 rpm bike idles at about 1300; at 850 it no longer settles).
 */
export function idleRpm(e: EngineConfig): number {
  const top = rangeEnd(e);
  return Math.max(IDLE_RPM, Math.round((0.09 * top) / 50) * 50);
}

/** The map's rows: the idle speed, then those up to the rev limit, or past it with the ECU off. */
export function mapRpms(e: EngineConfig): number[] {
  return [idleRpm(e), ...baseRpms(e)];
}

/**
 * Whether a map with this engine's key has its rows. Maps of engines with the ECU off used to end
 * at the switched-off rev limit, under the same key: those kept in browsers have to be learned again.
 */
export function mapFits(e: EngineConfig, m: EngineMap): boolean {
  return JSON.stringify(m.rpms) === JSON.stringify(mapRpms(e));
}

function toPoint(r: CycleResult): MapPoint {
  const perSecond = r.rpm / 120;
  const g = r.emissions.grams.tailpipe;
  return {
    torque: r.torque, fuel: r.fuelPerCycle * perSecond, air: r.airPerCycle * perSecond,
    exhaustT: r.meanExhaustTemperature, boost: r.turbo?.boost ?? 0, lambda: r.emissions.lambda,
    co: g.co * perSecond, hc: g.hc * perSecond, nox: g.nox * perSecond, pm: (g.pm ?? 0) * perSecond,
    converged: r.converged,
  };
}

/**
 * Part of one engine speed of the map, pedal by pedal (each point starts from the last),
 * and, if asked, the overrun at that speed.
 */
export function mapRow(e: EngineConfig, rpm: number, pedals: number[] = MAP_PEDALS, overrun = true, onPoint?: (pedal: number | 'overrun') => void): { points: MapPoint[]; motoring?: number } {
  const points: MapPoint[] = [];
  let warm: WarmStart | undefined;
  let first: WarmStart | undefined;
  for (const p of pedals) {
    const c = cloneConfig(e);
    c.operating = { rpm, throttle: p };
    const { result, state } = runPoint(c, { trace: false, warmStart: warm });
    points.push(toPoint(result));
    warm = soundState(result, state);
    first ??= warm;
    onPoint?.(p);
  }
  if (!overrun) return { points };
  const c = cloneConfig(e);
  c.operating = { rpm, throttle: pedals[0] };
  const sim = createSimulator(c, { trace: false, warmStart: first });
  sim.fuelCut = true;
  try {
    const motoring = sim.run().torque;
    onPoint?.('overrun');
    return { points, motoring };
  } finally {
    sim.free?.();
  }
}

/** The learning split into jobs that a pool of workers can share: rows in two halves, plus the turbo steps. */
export type MapJob = { kind: 'row'; rpm: number; pedals: number[]; overrun: boolean } | { kind: 'lag'; rpm: number };

export function mapJobs(e: EngineConfig): MapJob[] {
  const half = Math.ceil(MAP_PEDALS.length / 2);
  const low: MapJob[] = [], lag: MapJob[] = [], high: MapJob[] = [];
  if (e.turbo?.enabled) for (const rpm of lagRpms(e)) lag.push({ kind: 'lag', rpm });
  for (const rpm of mapRpms(e)) {
    low.push({ kind: 'row', rpm, pedals: MAP_PEDALS.slice(0, half), overrun: true });
    high.push({ kind: 'row', rpm, pedals: MAP_PEDALS.slice(half), overrun: false });
  }
  // Longest first, so the pool does not end waiting on one slow job: the light-load
  // halves (the nearly closed throttle takes the most cycles to settle), slowest rpm first.
  return [...low, ...lag, ...high];
}

/**
 * Rough cost of each piece of work, for progress and time left: measured on the presets,
 * the nearly closed throttle takes about four times a typical point (more at low rpm),
 * the next one twice, the overrun run and the other points about the same, and a turbo
 * step about five.
 */
export function pointWeight(p: number | 'overrun'): number {
  if (p === 'overrun') return 1;
  return p <= MAP_PEDALS[0] ? 4 : p <= MAP_PEDALS[1] ? 2 : 1;
}

export function jobWeight(job: MapJob): number {
  if (job.kind === 'lag') return 5;
  return job.pedals.reduce((a, p) => a + pointWeight(p), 0) + (job.overrun ? pointWeight('overrun') : 0);
}

export type LagStep = { t0: number; t1: number; tf: number; tau: number };
export type MapJobResult = { kind: 'row'; rpm: number; pedals: number[]; points: MapPoint[]; motoring?: number } | { kind: 'lag'; rpm: number; step: LagStep };

/** Run one job; onWork reports the weight done so far within it (see jobWeight). */
export function runMapJob(e: EngineConfig, job: MapJob, onWork?: (done: number) => void): MapJobResult {
  if (job.kind === 'lag') return { kind: 'lag', rpm: job.rpm, step: turboLag(e, job.rpm) };
  let done = 0;
  const onPoint = onWork && ((p: number | 'overrun') => onWork((done += pointWeight(p))));
  return { kind: 'row', rpm: job.rpm, pedals: job.pedals, ...mapRow(e, job.rpm, job.pedals, job.overrun, onPoint) };
}

/** Put the jobs' results together into the map. */
export function assembleMap(e: EngineConfig, results: MapJobResult[], computeSeconds: number): EngineMap {
  const rpms = mapRpms(e);
  const points: MapPoint[][] = rpms.map(() => new Array(MAP_PEDALS.length));
  const motoring = rpms.map(() => 0);
  for (const r of results) {
    if (r.kind !== 'row') continue;
    const i = rpms.indexOf(r.rpm);
    r.pedals.forEach((p, k) => { points[i][MAP_PEDALS.indexOf(p)] = r.points[k]; });
    if (r.motoring !== undefined) motoring[i] = r.motoring;
  }
  const map: EngineMap = { key: mapKey(e), rpms, pedals: MAP_PEDALS, points, motoring, turbo: [], computeSeconds };
  map.turbo = results.flatMap((r) => (r.kind === 'lag' ? [lagFromStep(map, r.rpm, r.step)] : [])).sort((a, b) => a.rpm - b.rpm);
  return map;
}

/** Time for the intake to fill after the throttle opens, s. */
const LAG_FILL_TIME = 0.15;

/** Turbo lag at one speed, from a step from 20 % pedal to full in the full model. */
export function turboLag(e: EngineConfig, rpm: number): LagStep {
  const c = cloneConfig(e);
  c.operating.rpm = rpm;
  const pts = pedalStep(c, 0.2, 3);
  // What the engine gives once the intake has filled (a few cycles) is the immediate part;
  // the rest waits for the turbo.
  const k1 = Math.max(1, pts.findIndex((p) => p.time >= LAG_FILL_TIME));
  const t0 = pts[0].torque, t1 = pts[k1].torque, tf = pts[pts.length - 1].torque;
  const goal = t1 + 0.632 * (tf - t1);
  let tau = 0;
  for (let i = k1; i < pts.length; i++) {
    if ((tf >= t1 && pts[i].torque >= goal) || (tf < t1 && pts[i].torque <= goal)) {
      const a = pts[i - 1], b = pts[i];
      const f = b.torque !== a.torque ? (goal - a.torque) / (b.torque - a.torque) : 1;
      tau = Math.max(a.time + f * (b.time - a.time) - pts[k1].time, 0.02);
      break;
    }
  }
  return { t0, t1, tf, tau: tau || pts[pts.length - 1].time };
}

/** Speeds at which the turbo lag is measured. */
export function lagRpms(e: EngineConfig): number[] {
  const r = baseRpms(e);
  // The second, the fourth and the seventh of ten, or as far along where a very low limit leaves fewer.
  const last = Math.min(r.length, 10) - 1;
  return [...new Set([1, 3, 6].map((i) => r[Math.round((i * last) / 9)]))];
}

// ---------------------------------------------------------------- lookup

function bracket(xs: number[], x: number): [number, number, number] {
  if (x <= xs[0]) return [0, 0, 0];
  const n = xs.length - 1;
  if (x >= xs[n]) return [n, n, 0];
  let i = 0;
  while (xs[i + 1] < x) i++;
  return [i, i + 1, (x - xs[i]) / (xs[i + 1] - xs[i])];
}

const KEYS = ['torque', 'fuel', 'air', 'exhaustT', 'boost', 'lambda', 'co', 'hc', 'nox', 'pm'] as const;

/** Bilinear interpolation in rpm × pedal (held at the edges). */
export function lookup(m: EngineMap, rpm: number, pedal: number): MapPoint {
  const [i0, i1, fr] = bracket(m.rpms, rpm);
  const [j0, j1, fp] = bracket(m.pedals, pedal);
  const out = { converged: true } as MapPoint;
  for (const k of KEYS) {
    const a = m.points[i0][j0][k] + (m.points[i0][j1][k] - m.points[i0][j0][k]) * fp;
    const b = m.points[i1][j0][k] + (m.points[i1][j1][k] - m.points[i1][j0][k]) * fp;
    out[k] = a + (b - a) * fr;
  }
  return out;
}

export function motoringTorque(m: EngineMap, rpm: number): number {
  const [i0, i1, f] = bracket(m.rpms, rpm);
  return m.motoring[i0] + (m.motoring[i1] - m.motoring[i0]) * f;
}

export function torqueAt(m: EngineMap, rpm: number, pedal: number): number {
  return lookup(m, rpm, pedal).torque;
}

/**
 * The lowest pedal (up to pMax) that gives a torque at this speed, or pMax if even that
 * falls short. Walks the pedal grid, so a map that is not monotonic still gives the first
 * crossing.
 */
export function pedalFor(m: EngineMap, rpm: number, torque: number, pMax = 1): number {
  const ps = m.pedals;
  let prevP = ps[0];
  let prevT = torqueAt(m, rpm, prevP);
  if (torque <= prevT) return prevP;
  for (let j = 1; j < ps.length; j++) {
    const p = Math.min(ps[j], pMax);
    const t = torqueAt(m, rpm, p);
    if (t >= torque) return prevP + ((p - prevP) * (torque - prevT)) / (t - prevT);
    if (p >= pMax) return pMax;
    prevP = p;
    prevT = t;
  }
  return pMax;
}

/** Pedal the turbo can give at once at this speed (1 for an engine without turbo). */
export function immediatePedal(m: EngineMap, rpm: number): { pedal: number; tau: number } {
  if (!m.turbo.length) return { pedal: 1, tau: 0 };
  const lag = m.turbo;
  if (rpm <= lag[0].rpm) return { pedal: lag[0].immediate, tau: lag[0].tau };
  const n = lag.length - 1;
  if (rpm >= lag[n].rpm) return { pedal: lag[n].immediate, tau: lag[n].tau };
  let i = 0;
  while (lag[i + 1].rpm < rpm) i++;
  const f = (rpm - lag[i].rpm) / (lag[i + 1].rpm - lag[i].rpm);
  return { pedal: lag[i].immediate + (lag[i + 1].immediate - lag[i].immediate) * f, tau: lag[i].tau + (lag[i + 1].tau - lag[i].tau) * f };
}

/** Turn a measured pedal step into the immediate pedal at that speed, on the finished map. */
export function lagFromStep(m: EngineMap, rpm: number, step: LagStep): TurboLag {
  const share = step.tf > step.t0 ? Math.min(Math.max((step.t1 - step.t0) / (step.tf - step.t0), 0), 1) : 1;
  const target = torqueAt(m, rpm, 0.2) + share * (torqueAt(m, rpm, 1) - torqueAt(m, rpm, 0.2));
  return { rpm, immediate: Math.max(pedalFor(m, rpm, target), 0.2), tau: step.tau };
}
