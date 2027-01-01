import { cloneConfig, EngineConfig } from './config';
import { usefulLift } from './valves';
import { diagnoseGeometry, diagnoseRange, Diagnostic, MIXTURE, RangeFinding, Severity, unseen } from './diagnostics';
import { askedLambdas, FULL_LOAD_CHARGE } from './ecu';
import { FUELS } from './thermo/fuels';
import { CycleResult } from './simulator';

/**
 * The repair assistant: from what the diagnosis finds, concrete changes a tuner would try
 * (a remedy), each tried on the simulator over the full-pedal range, and the one that leaves
 * the engine best kept. A change is only proposed if the simulation says it helps.
 */

/** One change to try, with the values its explanation quotes. */
export interface Candidate {
  remedy: string;
  config: EngineConfig;
  values: Record<string, number>;
}

/** The state of an engine: its problems and what it gives. */
export interface Assessment {
  geometry: Diagnostic[];
  findings: RangeFinding[];
  /** Lower is better: problems weighted by how bad and how widespread, see `assess`. */
  score: number;
  /** Highest full-pedal power over the range, W. */
  peakPower: number;
  peakTorque: number;
  /**
   * Speeds where a diesel did not settle, rpm: what is said of it there is of its last cycle, which can be
   * missing injections. None on petrol, where a point can settle slowly for harmless reasons.
   */
  unsettled: number[];
}

const WEIGHT: Record<Severity, number> = { impossible: 1000, stall: 300, damage: 100, warning: 10, info: 0 };
/** Weights when only what would stop or break the engine counts (the notes are left as they are). */
export const SERIOUS: Record<Severity, number> = { ...WEIGHT, warning: 0 };
type Weights = Record<Severity, number>;
/** Findings no change to the engine can address (they are about the simulation, not the engine). */
const NOT_ENGINE = new Set(['notConverged']);
/** Each % of peak power lost costs as much as this many points of problems: a warning at one speed is 10. */
const POWER_COST = 2;

const isDiesel = (e: EngineConfig) => !!FUELS[e.fuel.id]?.compressionIgnition;
/** What the search works on: nothing about how the simulation settled, which no change here is meant for. */
const problemFindings = (a: { findings: RangeFinding[] }, weights: Weights) => a.findings.filter((f) => weights[f.severity] > 0 && !NOT_ENGINE.has(f.id) && !f.id.startsWith('settle.'));

/** How the engine stands, from the full-pedal points of the diagnosis. */
export function assess(e: EngineConfig, points: { rpm: number; result: CycleResult }[], reference?: Assessment, weights: Weights = WEIGHT): Assessment {
  const findings = diagnoseRange(e, points);
  const geometry = unseen(diagnoseGeometry(e), findings);
  let score = 0;
  // A geometry problem is there at every speed; some cells of a map, only where it uses them.
  for (const d of geometry) score += weights[d.severity] * (d.inMap ? 1 : points.length);
  for (const f of findings) {
    if (NOT_ENGINE.has(f.id) || f.id.startsWith('settle.')) continue;
    for (const rpm of f.rpms) score += weights[f.severityAt[rpm] ?? f.severity];
  }
  const ok = points.filter((p) => Number.isFinite(p.result.power));
  const peakPower = Math.max(0, ...ok.map((p) => p.result.power));
  const peakTorque = Math.max(0, ...ok.map((p) => p.result.torque));
  if (reference && reference.peakPower > 0) score += POWER_COST * Math.max(0, (100 * (reference.peakPower - peakPower)) / reference.peakPower);
  const unsettled = isDiesel(e) ? points.filter((p) => !p.result.converged).map((p) => p.rpm) : [];
  return { geometry, findings, score, peakPower, peakTorque, unsettled };
}

/** Whether anything is left that the assistant should try to fix. */
export function hasProblems(a: Assessment, weights: Weights = WEIGHT): boolean {
  return a.geometry.some((d) => weights[d.severity] > 0) || problemFindings(a, weights).length > 0;
}

/**
 * Whether a finding is of the engine, not of how the simulation settled. What was still moving is of the
 * engine when it would break it: a turbo running away.
 */
export const ofEngine = (f: RangeFinding): boolean => !NOT_ENGINE.has(f.id) && (!f.id.startsWith('settle.') || f.severity === 'damage');
/** The problems and notes left. There can be some with `hasProblems` false: those the search has no change for. */
export const problemsLeft = (a: Assessment): Diagnostic[] => [...a.geometry.filter((d) => WEIGHT[d.severity] > 0), ...a.findings.filter((f) => WEIGHT[f.severity] > 0 && ofEngine(f))];

// ---- remedies -------------------------------------------------------------------------------

type Remedy = {
  /** Problems (finding or geometry ids) it addresses. */
  for: string[];
  /** The changed engine, or null if it does not apply (no turbo, already at the limit...). */
  apply: (e: EngineConfig) => { config: EngineConfig; values: Record<string, number> } | null;
};

const edit = (e: EngineConfig, f: (c: EngineConfig) => Record<string, number> | null) => {
  const c = cloneConfig(e);
  const values = f(c);
  return values ? { config: c, values } : null;
};

/** Boost target: the ECU's map if it has one (it overrides the turbo's own target), and the turbo's. */
function scaleBoost(c: EngineConfig, k: number) {
  c.turbo!.boost *= k;
  const m = c.ecu?.enabled ? c.ecu.boost : undefined;
  if (m) m.z = m.z.map((v) => v * k);
}
const boostBar = (c: EngineConfig) => (c.ecu?.enabled && c.ecu.boost ? Math.max(...c.ecu.boost.z) : c.turbo!.boost) / 1e5;
const turbo = (e: EngineConfig) => !!e.turbo?.enabled;

/** Full-pedal mixture: the ECU's full-pedal map, else the top of its lambda map, else the fuel setting. */
function fullPedalLambda(e: EngineConfig): number {
  const ecu = e.ecu?.enabled ? e.ecu : undefined;
  if (ecu?.enrich) return Math.min(...ecu.enrich.z);
  if (ecu?.lambda) return Math.min(...ecu.lambda.z[ecu.lambda.z.length - 1]);
  return 1 / e.fuel.equivalenceRatio;
}
function setFullPedalLambda(c: EngineConfig, lambda: number) {
  const ecu = c.ecu?.enabled ? c.ecu : undefined;
  if (ecu?.enrich) ecu.enrich.z = ecu.enrich.z.map((v) => Math.min(v, lambda));
  else if (ecu?.lambda) {
    // The rows of high charge, where full pedal sits.
    const m = ecu.lambda;
    m.z = m.z.map((row, j) => (m.y[j] >= FULL_LOAD_CHARGE ? row.map((v) => Math.min(v, lambda)) : row));
  } else c.fuel.equivalenceRatio = Math.max(c.fuel.equivalenceRatio, 1 / lambda);
}

/**
 * Brings the mixtures with a note on them, wherever the engine takes its own from, to λ 1, or to 0.85 at full load
 * when too rich. The rest stay as they are. The value that moves the most, or null if none does.
 */
function setStoichiometric(c: EngineConfig): { from: number; to: number } | null {
  const ecu = c.ecu?.enabled ? c.ecu : undefined, m = ecu?.lambda, { mapped } = askedLambdas(c);
  let most: { from: number; to: number } | null = null;
  const moved = (from: number, to: number) => {
    if (Math.abs(to - from) > (most ? Math.abs(most.to - most.from) : 1e-9)) most = { from, to };
    return to;
  };
  // Rich for the catalyst is a note to act on only from the setting, as in `diagnoseGeometry`.
  const [rich, lean] = c.aftertreatment?.catalyst ? [mapped ? MIXTURE.veryRich : MIXTURE.catalyst[0], MIXTURE.catalyst[1]] : [MIXTURE.veryRich, MIXTURE.lean];
  const part = (v: number) => (v < rich || v > lean ? moved(v, 1) : v);
  const full = (v: number) => (v < MIXTURE.veryRich ? moved(v, 0.85) : v > MIXTURE.lean ? moved(v, 1) : v);
  if (m) m.z = m.z.map((row, j) => row.map(m.y[j] < FULL_LOAD_CHARGE ? part : full));
  else c.fuel.equivalenceRatio = 1 / part(1 / c.fuel.equivalenceRatio);
  if (ecu?.enrich) ecu.enrich.z = ecu.enrich.z.map(full);
  return most;
}

/** Valve sizes that fit the bore, as diagnoseGeometry measures it. */
function valveFit(e: EngineConfig): number {
  const iv = e.intakeValve, ev = e.exhaustValve, B = e.cylinders.bore;
  if (iv.count === 1 && ev.count === 1) return (iv.diameter + ev.diameter) / B;
  if (iv.count === 2 && ev.count === 2) return Math.max(2 * iv.diameter, 2 * ev.diameter, iv.diameter + ev.diameter) / B;
  return Math.sqrt((iv.count * iv.diameter ** 2 + ev.count * ev.diameter ** 2) / (0.6 * B * B)) * 0.92;
}

const OCTANES = [91, 95, 98, 100];

const REMEDIES: Record<string, Remedy> = {
  // Knock: less compression, better fuel, cooler or less charge, richer (fuel cools the charge).
  lowerCompression: {
    for: ['knockLimit', 'knock', 'pressure', 'pressureHigh'],
    apply: (e) => {
      const min = isDiesel(e) ? 14 : 8;
      const cr = e.cylinders.compressionRatio;
      if (cr - 1 < min) return null;
      return edit(e, (c) => { c.cylinders.compressionRatio = cr - 1; return { from: cr, to: cr - 1 }; });
    },
  },
  betterFuel: {
    for: ['knockLimit', 'knock'],
    apply: (e) => {
      if (isDiesel(e)) return null;
      const next = OCTANES.find((o) => o > e.fuel.octane);
      if (!next) return null;
      return edit(e, (c) => { c.fuel.octane = next; return { from: e.fuel.octane, to: next }; });
    },
  },
  intercooler: {
    for: ['knockLimit', 'knock', 'compressorHot', 'exhaustHot'],
    apply: (e) => (turbo(e) && !e.turbo!.intercooler ? edit(e, (c) => { c.turbo!.intercooler = true; return {}; }) : null),
  },
  lessBoost: {
    for: ['knockLimit', 'knock', 'pressure', 'pressureHigh', 'bmepExtreme', 'bmepHigh', 'turboOverspeed', 'exhaustHot', 'compressorChoke', 'compressorHot', 'compressorSurge'],
    apply: (e) => {
      if (!turbo(e) || boostBar(e) < 0.2) return null;
      return edit(e, (c) => { const from = boostBar(c); scaleBoost(c, 0.85); return { from, to: boostBar(c) }; });
    },
  },
  richer: {
    for: ['exhaustHot', 'knockLimit', 'knock'],
    apply: (e) => {
      if (isDiesel(e)) return null;
      const from = fullPedalLambda(e);
      const to = Math.round((from - 0.06) * 100) / 100;
      if (to < 0.8) return null;
      return edit(e, (c) => { setFullPedalLambda(c, to); return { from, to }; });
    },
  },
  // Without knock control, or without the spark map it works on, nothing pulls the spark back: less advance is the remedy.
  lessAdvance: {
    for: ['knock', 'pressure', 'pressureHigh'],
    apply: (e) => {
      if (isDiesel(e)) return null;
      const ecu = e.ecu?.enabled ? e.ecu : undefined;
      if (ecu?.knockControl && ecu.spark) return null;
      return edit(e, (c) => {
        const m = c.ecu?.enabled ? c.ecu.spark : undefined;
        if (m) m.z = m.z.map((row) => row.map((v) => v - 4));
        else c.combustion.sparkAdvance -= 4;
        return { deg: 4 };
      });
    },
  },
  // Diesel: a later injection lowers the peak pressure and the combustion noise.
  laterInjection: {
    for: ['pressure', 'pressureHigh', 'harshCombustion', 'bmepExtreme'],
    apply: (e) => {
      if (!isDiesel(e)) return null;
      return edit(e, (c) => {
        const m = c.ecu?.enabled ? c.ecu.injection : undefined;
        if (m) m.z = m.z.map((row) => row.map((v) => v - 2));
        else if (c.diesel) c.diesel.injectionStart -= 2;
        return { deg: 2 };
      });
    },
  },
  dieselCompression: {
    for: ['noIgnition', 'dieselLowCr'],
    apply: (e) => {
      if (!isDiesel(e) || e.cylinders.compressionRatio >= 16) return null;
      return edit(e, (c) => { const from = c.cylinders.compressionRatio; c.cylinders.compressionRatio = 16; return { from, to: 16 }; });
    },
  },
  leanerSmokeLimit: {
    for: ['smoke'],
    apply: (e) => {
      if (!isDiesel(e)) return null;
      return edit(e, (c) => {
        const m = c.ecu?.enabled ? c.ecu.smoke : undefined;
        if (m) m.z = m.z.map((v) => Math.max(v, 1.25));
        else c.fuel.equivalenceRatio = Math.min(c.fuel.equivalenceRatio, 1 / 1.25);
        return { lambda: 1.25 };
      });
    },
  },
  // Turbo sizing.
  biggerCompressor: {
    for: ['turboOverspeed', 'compressorChoke', 'compressorHot'],
    apply: (e) => (turbo(e) ? edit(e, (c) => { const from = c.turbo!.compressorDiameter; c.turbo!.compressorDiameter *= 1.1; return { from: from * 1000, to: c.turbo!.compressorDiameter * 1000 }; }) : null),
  },
  // A smaller wheel passes the same air at a higher flow coefficient: further from surge.
  smallerCompressor: {
    for: ['compressorSurge'],
    apply: (e) => (turbo(e) ? edit(e, (c) => { const from = c.turbo!.compressorDiameter; c.turbo!.compressorDiameter *= 0.92; return { from: from * 1000, to: c.turbo!.compressorDiameter * 1000 }; }) : null),
  },
  smallerTurbine: {
    for: ['boostShort'],
    apply: (e) => (turbo(e) ? edit(e, (c) => { const from = c.turbo!.turbineDiameter; c.turbo!.turbineDiameter *= 0.9; return { from: from * 1000, to: c.turbo!.turbineDiameter * 1000 }; }) : null),
  },
  // Too fast: the rev limit where the pistons average 20 m/s.
  lowerRevLimit: {
    for: ['pistonSpeed', 'pistonSpeedHigh'],
    apply: (e) => {
      if (!e.ecu?.enabled) return null;
      const to = Math.floor((20 * 60) / (2 * e.cylinders.stroke) / 100) * 100;
      if (to >= e.ecu.revLimit) return null;
      return edit(e, (c) => { const from = c.ecu!.revLimit; c.ecu!.revLimit = to; return { from, to }; });
    },
  },
  // Exhaust left in the cylinder: less valve overlap, less EGR.
  lessOverlap: {
    for: ['tooDiluted', 'diluted', 'misfire', 'slowBurn'],
    apply: (e) => {
      const iv = e.intakeValve.open, ev = e.exhaustValve.close;
      if (iv + ev <= 10) return null;
      return edit(e, (c) => {
        c.intakeValve.open = Math.max(0, iv - 10);
        c.exhaustValve.close = Math.max(0, ev - 10);
        return { from: iv + ev, to: c.intakeValve.open + c.exhaustValve.close };
      });
    },
  },
  lessEgr: {
    for: ['tooDiluted', 'diluted', 'misfire', 'slowBurn'],
    apply: (e) => {
      const m = e.ecu?.enabled ? e.ecu.egr : undefined;
      const open = e.egr?.opening ?? 0;
      if (!(m && m.z.some((r) => r.some((v) => v > 0))) && open <= 0) return null;
      return edit(e, (c) => {
        if (m) c.ecu!.egr!.z = m.z.map((row) => row.map((v) => v / 2));
        else c.egr!.opening = open / 2;
        return {};
      });
    },
  },
  stoichiometric: {
    for: ['veryLean', 'lean', 'veryRich', 'catalystRich', 'catalystLean'],
    apply: (e) => (isDiesel(e) ? null : edit(e, setStoichiometric)),
  },
  // Geometry that cannot be built.
  smallerValves: {
    for: ['valvesDontFit', 'valvesTight'],
    apply: (e) => {
      const fit = valveFit(e);
      if (fit <= 0.88) return null;
      return edit(e, (c) => {
        const k = 0.88 / fit;
        for (const v of [c.intakeValve, c.exhaustValve]) { v.diameter *= k; v.maxLift = Math.min(v.maxLift, usefulLift(v).keep * v.diameter); }
        return { from: fit * 100, to: 88 };
      });
    },
  },
  longerRod: {
    for: ['rodTooShort', 'rodShort'],
    apply: (e) => {
      const crank = e.cylinders.stroke / 2;
      const to = 3.2 * crank;
      if (e.cylinders.rodLength >= to) return null;
      return edit(e, (c) => { const from = c.cylinders.rodLength; c.cylinders.rodLength = to; return { from: from * 1000, to: to * 1000 }; });
    },
  },
  lowerLift: {
    for: ['intakeLiftHigh', 'exhaustLiftHigh'],
    apply: (e) => {
      const high = [e.intakeValve, e.exhaustValve].some((v) => v.maxLift > usefulLift(v).warn * v.diameter);
      if (!high) return null;
      return edit(e, (c) => { for (const v of [c.intakeValve, c.exhaustValve]) v.maxLift = Math.min(v.maxLift, usefulLift(v).keep * v.diameter); return {}; });
    },
  },
};

/** The changes worth trying on an engine in this state. */
export function candidates(e: EngineConfig, a: Assessment, weights: Weights = WEIGHT): Candidate[] {
  const ids = new Set([...a.geometry.filter((d) => weights[d.severity] > 0).map((d) => d.id), ...problemFindings(a, weights).map((f) => f.id)]);
  const out: Candidate[] = [];
  for (const [remedy, r] of Object.entries(REMEDIES)) {
    if (!r.for.some((id) => ids.has(id))) continue;
    const x = r.apply(e);
    if (x) out.push({ remedy, ...x });
  }
  return out;
}

/** The problems a remedy was tried for that the engine has. */
export function remedyTargets(remedy: string, a: Assessment): string[] {
  const ids = [...a.geometry.filter((d) => WEIGHT[d.severity] > 0).map((d) => d.id), ...a.findings.map((f) => f.id)];
  return REMEDIES[remedy].for.filter((id) => ids.includes(id));
}

/** One accepted change, with the engine before and after it. */
export interface RepairStep {
  remedy: string;
  values: Record<string, number>;
  /** The problems it was tried for. */
  targets: string[];
  before: Assessment;
  after: Assessment;
  config: EngineConfig;
  /** The other changes tried at this step, with how they did (lower score is better). */
  tried: { remedy: string; score: number }[];
}

export type Points = { rpm: number; result: CycleResult }[];

/**
 * Greedy repair: at each step, every remedy for the problems present is simulated over the
 * full-pedal range, and the best one is kept if it leaves the engine better than it was.
 * `evaluate` simulates engines (in parallel where it can) at their diagnosis speeds.
 */
export async function repair(
  e: EngineConfig,
  evaluate: (configs: EngineConfig[]) => Promise<Points[]>,
  onStep: (step: RepairStep) => void,
  maxSteps = 6,
  start?: Points,
  /** Only what would stop or break the engine: the notes stay (a new design keeps the usual ones). */
  seriousOnly = false,
): Promise<{ steps: RepairStep[]; final: Assessment; config: EngineConfig; stuck: boolean }> {
  const w = seriousOnly ? SERIOUS : WEIGHT;
  let config = e;
  let current = assess(config, start ?? (await evaluate([config]))[0], undefined, w);
  const original = current;
  const steps: RepairStep[] = [];
  for (let n = 0; n < maxSteps && hasProblems(current, w); n++) {
    const tries = candidates(config, current, w);
    if (!tries.length) return { steps, final: current, config, stuck: true };
    const results = await evaluate(tries.map((c) => c.config));
    // Power lost counts against the engine as it came, not the last step: every score has it in, the current one too.
    // The last cycle of a diesel that does not settle can show more power than it has: those that settle at
    // every speed go first, and one that does not is taken only if none of them improves the engine.
    const scored = tries.map((c, i) => ({ c, a: assess(c.config, results[i], original, w) }));
    const settles = (a: Assessment) => Number(!a.unsettled.length);
    scored.sort((x, y) => settles(y.a) - settles(x.a) || x.a.score - y.a.score);
    const best = scored.find((s) => s.a.score < current.score - 1e-9);
    if (!best) return { steps, final: current, config, stuck: true };
    const step: RepairStep = {
      remedy: best.c.remedy, values: best.c.values, targets: remedyTargets(best.c.remedy, current),
      before: current, after: best.a, config: best.c.config,
      tried: [best, ...scored.filter((s) => s !== best)].map((s) => ({ remedy: s.c.remedy, score: s.a.score })),
    };
    steps.push(step);
    onStep(step);
    config = best.c.config;
    current = best.a;
  }
  return { steps, final: current, config, stuck: hasProblems(current, w) };
}

/**
 * The same changes again on another copy of the engine (the one the user edits, without the
 * conditions the app adds for the run): each remedy is a rule, not a fixed value.
 */
export function replay(e: EngineConfig, remedies: string[]): EngineConfig {
  let c = e;
  for (const id of remedies) c = REMEDIES[id]?.apply(c)?.config ?? c;
  return c;
}
