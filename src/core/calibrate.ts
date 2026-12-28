/**
 * ECU calibration by simulation, cell by cell, as a calibration engineer does it on the dyno:
 * at each engine speed and pedal, try values, keep the best one for the goal that stays
 * within the limits (no damage warning from the diagnosis, a margin on exhaust temperature,
 * peak pressure, mean effective pressure and knock).
 *
 * Petrol: spark (best torque, held a margin below the knock limit) and lambda (power: the
 * richness of best torque; economy: lambda 1 with a catalyst, the leanest that pays without
 * one). Turbo: the full-pedal boost by rpm (power: the most within the limits). Diesel: the
 * start of injection (best torque, which with the fuel fixed by the pedal is also the least
 * fuel per kWh) and the smoke limit (the richest without visible smoke).
 *
 * Goals, like a car's drive modes: economy (least fuel per kWh below full pedal, all the
 * power with it floored, as road cars), power (most torque at every pedal), and stage 1 (the
 * power goal with a remap's limits: the same hardware pushed to just short of the damage
 * thresholds). A diesel's fuel is set by the pedal, so its economy and power maps come out
 * nearly the same: diesels get power and stage 1 only.
 *
 * In quick mode only the cells below full pedal are searched on its options, and what they chose runs
 * in full. The boost and the full-pedal cells always run full: they work against the limits, where
 * being 1 % off picks a boost a step or two lower (up to 10 % of torque on the eTSI). For the same
 * reason a cell where a limit ruled out a better value is searched again in full, and so is the
 * spark where knock holds it back.
 *
 * Jobs are independent (a worker pool runs them): first the boost by rpm, then the cells
 * with that boost. `assembleEcu` turns the results into maps on the ECU's own axes.
 */
import { cloneConfig, compressorOf, DEFAULT_DIESEL_INJECTION, EngineConfig } from './config';
import { diagnoseResult, isNote, LOAD_WARN, surgeMargin } from './diagnostics';
import { ecuCommand, EcuConfig, lookup1D, lookup2D, Map2D } from './ecu';
import { runPoint, soundState, sparkSweep } from './analysis';
import { runsQuick, withQuick } from './backend';
import { FUELS } from './thermo/fuels';
import type { CycleResult, WarmStart } from './simulator';

/**
 * Version of the calibration's own rules (limits, margins, search), in a shipped calibration's
 * file name: bump it when they change, so calibrations made with the old ones are not served.
 * The engine's maps do not depend on them (those go by MAP_PHYSICS).
 * 2: stage 1 takes the compressor up to its maker's maximum speed (was 5 m/s under); a diesel's
 *    full-pedal cell starts from the injection start its boost was chosen with.
 * Leaving out the diesel candidates that do not settle (`settles`) needed no bump: it cannot change
 * a petrol calibration, and it came with the diesel's MAP_PHYSICS 22, which is in the name too.
 */
export const CALIBRATION_RULES = 2;

export type CalibrationGoal = 'economy' | 'power' | 'stage1';
export const CALIBRATION_GOALS: CalibrationGoal[] = ['economy', 'power', 'stage1'];

/** The goals offered for an engine (see the header: no economy map for a diesel). */
export function calibrationGoals(e: EngineConfig): CalibrationGoal[] {
  return isDieselConfig(e) ? ['power', 'stage1'] : CALIBRATION_GOALS;
}

export const CALIBRATION = {
  /** Degrees kept below the knock limit. */
  knockMargin: 2,
  /** Hottest exhaust allowed, K (the diagnosis warns above it). */
  exhaustMax: 980 + 273.15,
  /** Petrol mixture the boost is tried with: the rich full-load one that keeps the exhaust cool. */
  boostLambda: 0.9,
  /** Pedals the petrol cells are run at (the charge they give sets the map row). */
  petrolPedals: [0.06, 0.12, 0.2, 0.35, 0.5, 0.75, 1],
  /** Spark tried around the current map value, deg. */
  sparkOffsets: [-12, -8, -4, 0, 4, 8],
  /** Degrees the spark can go later, at full pedal, for a turbo that does not spool with the one chosen. */
  spoolRetards: 6,
  /** Lambda tried: rich for power, lean for economy without a catalyst. */
  lambdaRich: [1, 0.95, 0.9, 0.86, 0.82],
  lambdaLean: [1, 1.04, 1.08, 1.12, 1.16],
  /** Diesel start of injection tried around the current map value, deg. */
  injectionOffsets: [-6, -3, 0, 3, 6],
  /**
   * Diesel: each boost is tried with the injection this much later too, deg (the remapper's
   * trade: more air, a later start to hold the peak pressure), as a petrol boost is tried
   * with the spark knock control gives it.
   */
  boostRetards: [0, -2, -4, -6],
  /** Diesel smoke limit (richest lambda) tried. */
  smoke: [1.2, 1.25, 1.3, 1.4, 1.5, 1.6],
  /** Full-pedal boost tried, × the most the current map asks for. */
  boostFactors: [1.6, 1.4, 1.2, 1, 0.8, 0.6, 0.4],
  /**
   * Halvings between the boost chosen and the next one up when that one breaks a limit: the
   * steps above are coarse (0.2 bar on a 1 bar engine, up to 10 % of torque), two halvings
   * bring the boost within a quarter step of the limit.
   */
  boostRefine: 2,
  /** Cam phaser positions tried (intake advance, exhaust retard), deg, up to each phaser's range. */
  cams: [0, 15, 30, 45],
  /** EGR rate targets tried (the ECU's loop moves the valve to each, as far as it can). */
  egr: [0, 0.1, 0.2, 0.3],
  /** Smallest gain (share of torque or of fuel per kWh) that changes a value the map already has. */
  worthIt: 0.003,
  /**
   * While searching, a candidate keeps this far from the warning limits, as from knock: the
   * assembled maps blend neighbouring rows, so a cell picked right at a limit can end past it.
   * Share of the mean and peak pressure warnings and of the diesel smoke lambda; exhaust and
   * compressor tip, absolute.
   */
  loadMargin: 0.02,
  exhaustMargin: 15,
  tipMargin: 10,
  /** Share of flow kept to the right of the compressor's surge line. */
  surgeMargin: 0.05,
};

/** The candidate nearest the value the map has now. */
const nearest = <T extends { value: number }>(cands: T[], v: number) => cands.reduce((a, b) => (Math.abs(b.value - v) < Math.abs(a.value - v) ? b : a));

/**
 * The limits a goal keeps to. Stock: the diagnosis's warnings (what a maker leaves for
 * durability, emissions and bad fuel). Stage 1: a remap's, on the same hardware, just short
 * of the diagnosis's damage thresholds (peak pressure 205 / 140 bar, BMEP 32 / 30 bar), the
 * compressor up to the maximum speed its maker allows (stock keeps 20 m/s under it, about what
 * holding the boost in the thinner air of 600-750 m takes: an assumption, ECUs' reserves are
 * not published), with a little visible smoke allowed (λ 1.15). Exhaust temperature
 * and knock stay where they are: past them parts melt or crack at once.
 */
export interface Limits {
  /** Warnings that also count as out of bounds. */
  warnings: Set<string>;
  bmep: { petrol: number; diesel: number };
  pMax: { petrol: number; diesel: number };
  /** Richest diesel lambda, overall or in the cylinder. */
  smokeLambda: number;
  /** Compressor tip speed kept below the maximum its maker allows, m/s. */
  tipBelow: number;
}
// Knock retard is not a warning that counts: it is the ECU doing its job, and its cost shows in the torque.
export const STOCK_LIMITS: Limits = {
  warnings: new Set(['exhaustWarm', 'pressureHigh', 'bmepHigh', 'smoke']),
  bmep: LOAD_WARN.bmep, pMax: LOAD_WARN.pMax, smokeLambda: LOAD_WARN.smokeLambda, tipBelow: 20,
};
export const STAGE1_LIMITS: Limits = {
  warnings: new Set(['exhaustWarm']),
  bmep: { petrol: 29, diesel: 31 }, pMax: { petrol: 137, diesel: 200 }, smokeLambda: 1.15, tipBelow: 0,
};
export const limitsFor = (goal: CalibrationGoal): Limits => (goal === 'stage1' ? STAGE1_LIMITS : STOCK_LIMITS);
/**
 * What the operating point is, not what the calibration does: an engine on overrun (pedal
 * shut at speed) brakes and fills with residual gas whatever the maps say.
 */
const POINT_IDS = new Set(['negativeTorque', 'negativeTorqueDiesel', 'tooDiluted', 'diluted', 'catalystCold']);
/**
 * What the engine is, whatever its maps: piston speed (rpm and stroke only), the parts'
 * geometry, the compression ratio, the soot in the filter. Counting them would put every
 * candidate out of the limits and fall back to the safest instead of the goal.
 */
const HARDWARE_IDS = new Set(['pistonSpeed', 'pistonSpeedHigh', 'valvesDontFit', 'valvesTight', 'rodShort', 'rodTooShort', 'dieselLowCr', 'filterLoaded']);

/**
 * Within the limits: no damage, stall or impossibility, the margin warnings clear, and the
 * explicit caps. `margin`: as the search asks, keeping clear of the pressure, exhaust and tip
 * limits (CALIBRATION.loadMargin…); without it, the limits themselves (what is reported).
 */
export function withinLimits(e: EngineConfig, r: CycleResult, margin = false, limits: Limits = STOCK_LIMITS): boolean {
  if (!Number.isFinite(r.torque)) return false;
  // Stricter than the diagnosis on purpose: a cycle just past the knock limit (`knockAtEdge`) is out too.
  if (r.knock.occurs) return false;
  if (r.meanExhaustTemperature > CALIBRATION.exhaustMax - (margin ? CALIBRATION.exhaustMargin : 0)) return false;
  if (r.turbo && e.turbo && r.turbo.tipSpeed > compressorOf(e.turbo).maxTip - limits.tipBelow - (margin ? CALIBRATION.tipMargin : 0)) return false;
  if (margin && r.turbo && r.turbo.boost > 0.2e5 && (surgeMargin(e, r.turbo) ?? 1) < CALIBRATION.surgeMargin) return false;
  const kind = isDieselConfig(e) ? 'diesel' : 'petrol';
  const k = margin ? 1 - CALIBRATION.loadMargin : 1;
  if (r.bmep / 1e5 > limits.bmep[kind] * k || r.pMax / 1e5 > limits.pMax[kind] * k) return false;
  if (kind === 'diesel' && Math.min(r.emissions.lambda, r.diesel?.trappedLambda ?? Infinity) < limits.smokeLambda / k) return false;
  return !diagnoseResult(e, r).some((d) => !POINT_IDS.has(d.id) && !HARDWARE_IDS.has(d.id) && (!isNote(d.severity) || limits.warnings.has(d.id)));
}

export const isDieselConfig = (e: EngineConfig) => !!FUELS[e.fuel.id]?.compressionIgnition;

/** The rpm columns calibrated: the ECU's own axis. */
export function calibrationRpms(e: EngineConfig): number[] {
  const ecu = e.ecu!;
  return [...(ecu.spark?.x ?? ecu.injection?.x ?? ecu.boost?.x ?? [])];
}

/** The pedals of the cells: the diesel injection map's own rows; a spread for petrol (rows are charge). */
export function calibrationPedals(e: EngineConfig): number[] {
  return isDieselConfig(e) ? [...(e.ecu!.injection?.y ?? [0, 0.25, 0.5, 0.75, 1])] : CALIBRATION.petrolPedals;
}

/** Whether a cell is calibrated for power: all of them but economy's below full pedal. */
const forPower = (goal: CalibrationGoal, pedal: number) => goal !== 'economy' || pedal >= 0.999;

/** What the cell gave before and after, for the comparison. */
export interface CellOutcome {
  torque: number;
  bsfc: number;
  /** Within the limits, and settled if it has to (`settles`). */
  ok: boolean;
  /** It does not settle and had to: these are the figures of its last cycle, so the limits say nothing. */
  unsettled?: true;
}

const outcome = (e: EngineConfig, r: CycleResult, limits: Limits): CellOutcome => ({
  torque: r.torque, bsfc: r.bsfc, ...(settles(e, r) ? { ok: withinLimits(e, r, false, limits) } : { ok: false, unsettled: true }),
});

/** A run with the full model from cold, whatever the search runs on: what the values chosen really give. */
const inFull = (e: EngineConfig): CycleResult => withQuick(false, () => runPoint(e, { trace: false }).result);

function at(e: EngineConfig, rpm: number, pedal: number): EngineConfig {
  const c = cloneConfig(e);
  c.operating = { rpm, throttle: pedal };
  return c;
}

/** Runs a point, each candidate from the state the one before settled in, or all of them from `from`. */
function runner(from?: WarmStart) {
  let warm = from;
  return (c: EngineConfig): { r: CycleResult; state?: WarmStart } => {
    const { result, state } = runPoint(c, { trace: false, warmStart: warm });
    const settled = result.converged ? soundState(result, state) : undefined;
    warm = from ?? settled;
    return { r: result, state: settled };
  };
}

/**
 * Whether the value the map has now stays: nothing beats it by more than `CALIBRATION.worthIt`.
 * One that gives no work (engine braking: infinite fuel per kWh, so a score of -Infinity) never
 * stays: any that does give work beats it and, if none does, the first of the range is taken
 * (cams parked, EGR shut).
 */
export const holds = (now: number, best: number) => Number.isFinite(now) && best - now <= CALIBRATION.worthIt * Math.abs(now);

/**
 * Whether a candidate can be chosen by what it gave. A diesel that does not settle can be missing
 * injections: one cycle does not light and the next burns the fuel of both, and the last one counted
 * for more torque than any that runs well (the DW10 at 4500 rpm and no pedal, with 30 % EGR: 37 N·m
 * against 26). Petrol engines are not held to it: some points settle slowly without anything wrong
 * (the Formula 1 ones at low speed).
 */
const settles = (e: EngineConfig, r: CycleResult) => r.converged || !isDieselConfig(e);

/** Nothing tried says what it would really give: where the tries can miss the map's own value, that one is kept. */
const noneSettles = (cands: Cand<unknown>[]) => !cands.some((c) => settles(c.e, c.r));

/**
 * What a search keeps to. `onLimit`: called when a limit rules out a better candidate, and in a cell when
 * nothing tried settles. Only a quick search has it, to start again in full.
 */
export interface Search {
  limits: Limits;
  onLimit?: () => void;
}

/** `noneSettles` for the searches of a cell: in quick, the full model may still tell the tries apart. */
const cellNoneSettles = ({ onLimit }: Search, cands: Cand<unknown>[]) => {
  const none = noneSettles(cands);
  if (none) onLimit?.();
  return none;
};

/** Pick the candidate the goal wants among those within the limits; else the one closest to them (the safest). */
export type Cand<T> = { value: T; e: EngineConfig; r: CycleResult; state?: WarmStart };
/**
 * `current`: the candidate with the value the map has now. It stays unless another beats it
 * by more than `CALIBRATION.worthIt` (a change has to pay for itself, not be noise). A new
 * value has to keep the margin from the limits; the current one only the limits themselves:
 * an earlier step (the boost) already went up to the margin, and a run that lands a hair past
 * it must not hand the cell to a much worse value that clears it. The boost itself, which
 * sets how hard the cells work, keeps the margin for every value (`strict`).
 * What does not settle is left out first, the current value too. If nothing settles there is nothing to
 * choose by: the current value stays, or the safest is taken without one. That is no limit holding back a
 * better value, so it is not said here: a cell's search does, for its own reason (`cellNoneSettles`).
 */
export function pick<T>({ limits, onLimit }: Search, all: Cand<T>[], score: (c: Cand<T>) => number, safest: (a: T, b: T) => boolean, current?: Cand<T>, strict = false) {
  const cands = all.filter((c) => settles(c.e, c.r));
  if (!cands.length) return current ?? all.reduce((a, b) => (safest(b.value, a.value) ? b : a));
  const ok = cands.filter((c) => withinLimits(c.e, c.r, strict || c !== current, limits));
  if (!ok.length) {
    onLimit?.();
    return cands.reduce((a, b) => (safest(b.value, a.value) ? b : a));
  }
  const best = ok.reduce((a, b) => (score(b) > score(a) ? b : a));
  if (cands.some((c) => score(c) > score(best))) onLimit?.();
  if (current && ok.includes(current) && holds(score(current), score(best))) return current;
  return best;
}

// ------------------------------------------------------------------ boost (turbo)

export interface BoostResult {
  rpm: number;
  /** Full-pedal boost target chosen, Pa gauge. */
  boost: number;
  /** Diesel: the injection start that boost was chosen with (the map's or later), deg. */
  injection?: number;
  before: CellOutcome;
  after: CellOutcome;
}

/** Full-pedal boost at one speed, always with the full model. Knock control stays on, so each boost is tried with the spark it would get. */
export function calibrateBoost(e: EngineConfig, rpm: number, goal: CalibrationGoal): BoostResult {
  return withQuick(false, () => searchBoost(e, rpm, goal));
}

function searchBoost(e: EngineConfig, rpm: number, goal: CalibrationGoal): BoostResult {
  const limits = limitsFor(goal);
  const search: Search = { limits };
  const run = runner();
  const base = at(e, rpm, 1);
  const before = run(base).r;
  const current = lookup1D(e.ecu!.boost!, rpm);
  const top = Math.max(...e.ecu!.boost!.z, e.turbo!.boost, 0.3e5);
  // Every goal wants all the power at full pedal.
  const values = CALIBRATION.boostFactors.map((f) => f * top);
  const diesel = isDieselConfig(e);
  const soi0 = diesel ? (e.ecu!.injection ? lookup2D(e.ecu!.injection, rpm, 1) : (e.diesel?.injectionStart ?? 6)) : 0;
  const tryBoost = (b: number): Cand<number> => {
    const c = cloneConfig(base);
    c.ecu = { ...c.ecu!, boost: { x: [rpm], z: [b] } };
    // Petrol: with the rich full-load mixture the cell calibration will give it anyway, and the
    // spark knock control gives it. Diesel: with the injection start that pays best at this
    // boost, the map's or later (the latest that keeps within the limits if none does).
    if (!diesel) {
      const rich = richMixture(e, c);
      return { value: b, e: rich, ...run(rich) };
    }
    const tries = CALIBRATION.boostRetards.map((d) => {
      const t = cloneConfig(c);
      t.ecu = { ...t.ecu!, injection: undefined };
      t.diesel = { ...(t.diesel ?? DEFAULT_DIESEL_INJECTION), injectionStart: Math.round((soi0 + d) * 2) / 2 };
      return { value: d, e: t, ...run(t) };
    });
    const best = pick(search, tries, (t) => t.r.torque, (x, y) => x < y, undefined, true);
    return { value: b, e: best.e, r: best.r };
  };
  const cands = values.map(tryBoost);
  // The map's own boost and injection start, not the nearest tried.
  if (noneSettles(cands)) return { rpm, boost: current, ...(diesel ? { injection: soi0 } : {}), before: outcome(base, before, limits), after: outcome(base, before, limits) };
  let best = pick(search, cands, (c) => c.r.torque, (a, b) => a < b, nearest(cands, current), true);
  // Held back one step up, by a limit or because it does not settle: halve the gap to it, keeping what fits.
  const fits = (c: Cand<number>) => settles(c.e, c.r) && withinLimits(c.e, c.r, true, limits);
  const up = cands.filter((c) => c.value > best.value).sort((a, b) => a.value - b.value)[0];
  if (up && fits(best) && !fits(up)) {
    let lo = best, hi = up.value;
    for (let k = 0; k < CALIBRATION.boostRefine; k++) {
      const mid = tryBoost(Math.round((lo.value + hi) / 2 / 1000) * 1000);
      if (fits(mid)) lo = mid;
      else hi = mid.value;
    }
    if (lo !== best && lo.r.torque > best.r.torque) best = lo;
  }
  return { rpm, boost: best.value, ...(diesel ? { injection: best.e.diesel!.injectionStart } : {}), before: outcome(base, before, limits), after: outcome(best.e, best.r, limits) };
}

/** The engine on the rich full-load mixture its boost is tried with, instead of its maps'. */
function richMixture(e: EngineConfig, c0: EngineConfig): EngineConfig {
  const c = cloneConfig(c0);
  c.ecu = { ...c.ecu!, lambda: undefined, enrich: undefined };
  c.fuel.equivalenceRatio = 1 / Math.min(CALIBRATION.boostLambda, mapLambda(e, c0.operating.rpm, 1, 9));
  return c;
}

// ------------------------------------------------------------------ cells

export interface CellResult {
  rpm: number;
  pedal: number;
  /** Charge (load) the cell ran at, with the chosen values: its row in the petrol maps. */
  charge: number;
  spark?: number;
  lambda?: number;
  injection?: number;
  /** Full pedal only (diesel): smoke limit chosen. */
  smoke?: number;
  /** Cam phasers and EGR chosen (engines that have them). */
  camIntake?: number;
  camExhaust?: number;
  egr?: number;
  before: CellOutcome;
  after: CellOutcome;
}

/** One cell: rpm × pedal, with the ECU's other maps as they are (boost already calibrated). */
export function calibrateCell(e: EngineConfig, rpm: number, pedal: number, goal: CalibrationGoal): CellResult {
  const cell = isDieselConfig(e) ? dieselCell : petrolCell;
  const limits = limitsFor(goal);
  if (runsQuick() && pedal < 0.999) {
    try {
      const found = cell(e, rpm, pedal, goal, { limits, onLimit: () => { throw LIMIT_DECIDED; } });
      // In full, what it chose can pass a limit or, on a diesel, not settle.
      if (found.after.ok) return found;
    } catch (err) {
      if (err !== LIMIT_DECIDED) throw err;
    }
  }
  return withQuick(false, () => cell(e, rpm, pedal, goal, { limits }));
}

/** Ends a quick search where a limit decided, or nothing settled: what is left of it would be thrown away. */
const LIMIT_DECIDED = Symbol('limit decided');

/** Whether the boost is calibrated first; the cells' "before" is then run again on the engine as it came. */
export const hasBoostPhase = (e: EngineConfig) => !!(e.turbo?.enabled && e.ecu?.boost);

/** What the cell gave as it was. A quick search runs it in full, unless it is run again anyway. */
const outcomeBefore = (e: EngineConfig, start: EngineConfig, before: CycleResult, limits: Limits): CellOutcome =>
  outcome(start, runsQuick() && !hasBoostPhase(e) ? inFull(start) : before, limits);

/** Cam phaser positions and EGR opening of one cell. */
interface Breathing { camIntake?: number; camExhaust?: number; egr?: number }

/** The engine with these cams and EGR at this cell, whatever its maps say (one-cell maps). */
function withBreathing(c0: EngineConfig, rpm: number, pedal: number, b: Breathing): EngineConfig {
  const c = cloneConfig(c0);
  const one = (v: number): Map2D => ({ x: [rpm], y: [pedal], z: [[v]] });
  c.ecu = { ...c.ecu! };
  if (b.camIntake !== undefined) c.ecu.camIntake = one(b.camIntake);
  if (b.camExhaust !== undefined) c.ecu.camExhaust = one(b.camExhaust);
  if (b.egr !== undefined) c.ecu.egr = one(b.egr);
  return c;
}

/**
 * How the cell breathes, first (it moves the charge the other maps are looked up with): the
 * cams on a grid, then the EGR, each with the rest of the ECU as it is (knock control on, so
 * each try gets the spark it would). Power: best torque; economy: least fuel per kWh.
 */
function calibrateBreathing(e: EngineConfig, start: EngineConfig, before: CycleResult, rpm: number, pedal: number, power: boolean, search: Search, from?: WarmStart): { chosen: Breathing; base: EngineConfig; result: CycleResult; state?: WarmStart } {
  const { limits } = search;
  const now = ecuCommand(e, e.ecu!, rpm, pedal, before.ecu?.charge ?? 1, 0);
  const chosen: Breathing = {};
  let base = start;
  let result = before;
  let state = from;
  const score = (c: Cand<number>) => (power ? c.r.torque : -c.r.bsfc);
  if (now.camIntake !== undefined || now.camExhaust !== undefined) {
    const ins = now.camIntake !== undefined ? CALIBRATION.cams.filter((v) => v <= e.vvt!.intake) : [undefined];
    const exs = now.camExhaust !== undefined ? CALIBRATION.cams.filter((v) => v <= e.vvt!.exhaust) : [undefined];
    const combos = ins.flatMap((ci) => exs.map((ce) => ({ camIntake: ci, camExhaust: ce })));
    // And where the maps have them now, if that is off the grid (the overlap a turbo engine starts with).
    if (!combos.some((b) => b.camIntake === now.camIntake && b.camExhaust === now.camExhaust)) combos.push({ camIntake: now.camIntake, camExhaust: now.camExhaust });
    const run = runner(from);
    const cands = combos.map((b, k) => {
      const c = withBreathing(base, rpm, pedal, b);
      const cand = { value: k, e: c, ...run(c) };
      // A turbo floored: a position past the limits on the maps' mixture counts by what it gives on the rich
      // one its boost was chosen with, which cools the exhaust (the mixture is still to be chosen).
      const room = (x: Cand<number>) => (withinLimits(x.e, x.r, true, limits) ? 2 : withinLimits(x.e, x.r, false, limits) ? 1 : 0);
      if (!from || room(cand) === 2) return cand;
      const rich = richMixture(e, c);
      const again = { value: k, e: rich, ...run(rich) };
      return room(again) > room(cand) ? again : cand;
    });
    // The combination nearest the maps' current one stays unless another pays; the safest is the cams parked.
    const dist = (b: Breathing) => Math.abs((b.camIntake ?? 0) - (now.camIntake ?? 0)) + Math.abs((b.camExhaust ?? 0) - (now.camExhaust ?? 0));
    const current = cands.reduce((a, b) => (dist(combos[b.value]) < dist(combos[a.value]) ? b : a));
    cellNoneSettles(search, cands); // their own combination is among those tried: `pick` keeps it
    const best = pick(search, cands, score, (a, b) => a < b, current);
    Object.assign(chosen, combos[best.value]);
    base = best.e;
    result = best.r;
    state = best.state;
  }
  if (now.egr !== undefined) {
    const run = runner(from && state);
    const cands = CALIBRATION.egr.map((v) => {
      const c = withBreathing(base, rpm, pedal, { egr: v });
      return { value: v, e: c, ...run(c) };
    });
    if (cellNoneSettles(search, cands)) chosen.egr = now.egr; // the map's own, which the base runs with
    else {
      const best = pick(search, cands, score, (a, b) => a < b, nearest(cands, now.egr));
      chosen.egr = best.value;
      base = best.e;
      result = best.r;
      state = best.state;
    }
  }
  return { chosen, base, result, state };
}

/** Spark map and lambda map out of the ECU, these values fixed instead (knock control off: the margin does its job). */
function fixed(base: EngineConfig, spark: number, lambda: number): EngineConfig {
  const c = cloneConfig(base);
  c.ecu = { ...c.ecu!, spark: undefined, lambda: undefined, enrich: undefined, knockControl: false };
  c.combustion.sparkAdvance = spark;
  c.fuel.equivalenceRatio = 1 / lambda;
  return c;
}

function petrolCell(e: EngineConfig, rpm: number, pedal: number, goal: CalibrationGoal, search: Search): CellResult {
  const { limits } = search;
  const start = at(e, rpm, pedal);
  const first = runPoint(start, { trace: false });
  const before = first.result;
  // A turbo with the pedal floored: at low speed the engine can settle in two states, spooled or not, so
  // every try starts from the same one, the engine as it comes. From one another, or from a cold start on
  // a fixed spark, the search changed state on the way (the evo2 at 1500 rpm chose its cams at 270 N·m
  // and its spark at 141).
  const floored = pedal >= 0.999 && !!e.turbo?.enabled;
  const breathing = calibrateBreathing(e, start, before, rpm, pedal, forPower(goal, pedal), search, floored ? soundState(before, first.state) : undefined);
  const base = breathing.base;
  const from = floored ? breathing.state : undefined;
  const charge0 = breathing.result.ecu?.charge ?? 1;
  const ecu = e.ecu!;
  const lambda0 = mapLambda(e, rpm, pedal, charge0);
  const spark0 = ecu.spark ? lookup2D(ecu.spark, rpm, charge0) : e.combustion.sparkAdvance;
  // Mixed: power at full pedal only. Its mixture goes to the full-pedal enrichment map, so the
  // lambda map (by charge) keeps part load lean even where half pedal fills almost as much.
  const power = forPower(goal, pedal);
  const catalyst = !!e.aftertreatment?.catalyst;

  /** The spark for a mixture, and whether knock holds it back. */
  const sparkFor = (lambda: number): { spark: number; knocks: boolean } => {
    const c = fixed(base, spark0, lambda);
    const first = sparkSweep(c, CALIBRATION.sparkOffsets.map((d) => spark0 + d), undefined, 3, from);
    let { mbt, knockLimit } = first;
    const tried = [...first.points];
    const lo = spark0 + Math.min(...CALIBRATION.sparkOffsets);
    // Best torque at the end of the range: look a little further that way.
    const edge = mbt.advance >= spark0 + Math.max(...CALIBRATION.sparkOffsets) ? 1 : mbt.advance <= lo ? -1 : 0;
    if (edge && (!knockLimit || edge < 0 || knockLimit.advance >= mbt.advance)) {
      const more = sparkSweep(c, [4, 8, 12].map((d) => mbt.advance + edge * d), undefined, 3, from);
      tried.push(...more.points);
      if (more.mbt.result.torque > mbt.result.torque) mbt = more.mbt;
      if (more.knockLimit && (!knockLimit || more.knockLimit.advance > knockLimit.advance)) knockLimit = more.knockLimit;
    }
    // Knocks at every advance tried: go later until it stops.
    if (!knockLimit) {
      const later = sparkSweep(c, [4, 8, 12, 16, 20].map((d) => lo - d), undefined, 3, from);
      tried.push(...later.points);
      knockLimit = later.knockLimit;
      if (!knockLimit) return { spark: Math.round((lo - 20) * 2) / 2, knocks: true }; // still knocks: as late as tried, the limits will say so
    }
    // The margin is kept from a knock limit actually found (a knocking advance above it);
    // the most advanced point tried, with nothing knocking, is no limit at all.
    const limitFound = tried.some((p) => p.result.knock.occurs && p.advance > knockLimit!.advance);
    const limit = limitFound ? knockLimit.advance - CALIBRATION.knockMargin : Infinity;
    return { spark: Math.round(Math.min(mbt.advance, limit) * 2) / 2, knocks: limit < mbt.advance };
  };

  let { spark, knocks } = sparkFor(lambda0);
  const run = runner(from);
  const lambdas = power ? CALIBRATION.lambdaRich : catalyst ? [1, ...CALIBRATION.lambdaRich.slice(1)] : CALIBRATION.lambdaLean;
  const cands = lambdas.map((l) => {
    const c = fixed(base, spark, l);
    return { value: l, e: c, ...run(c) };
  });
  // Power: best torque. Economy with a catalyst: lambda 1 unless a limit (exhaust heat) needs it richer
  // (the leanest that fits).
  // Economy without one: least fuel per kWh. The safest when nothing fits: the richest (coolest).
  const score = (c: Cand<number>) => (power ? c.r.torque : catalyst ? c.value : -c.r.bsfc);
  const best = pick(search, cands, score, (a, b) => a < b, power || !catalyst ? nearest(cands, lambda0) : undefined);
  const lambda = best.value;
  // A different mixture moves the best spark: once more with it.
  const again = Math.abs(lambda - lambda0) > 0.04;
  if (again) ({ spark, knocks } = sparkFor(lambda));
  // Knock is a limit too: a degree off in quick is a degree less of spark.
  if (knocks && runsQuick()) ({ spark } = withQuick(false, () => sparkFor(again ? lambda : lambda0)));
  let finalE = fixed(base, spark, lambda);
  let after = inFull(finalE);
  // And it has to spool by itself: later, for the heat, until it does.
  for (let k = 0; from && after.torque < 0.9 * best.r.torque && k < CALIBRATION.spoolRetards; k++) {
    finalE = fixed(base, --spark, lambda);
    after = inFull(finalE);
  }
  return { rpm, pedal, charge: after.ecu?.charge ?? charge0, spark, lambda, ...breathing.chosen, before: outcomeBefore(e, start, before, limits), after: outcome(finalE, after, limits) };
}

function dieselCell(e: EngineConfig, rpm: number, pedal: number, goal: CalibrationGoal, search: Search): CellResult {
  const { limits } = search;
  const start = at(e, rpm, pedal);
  const before = runPoint(start, { trace: false }).result;
  const ecu = e.ecu!;
  const soi0 = ecu.injection ? lookup2D(ecu.injection, rpm, pedal) : (e.diesel?.injectionStart ?? 6);
  const withSoi = (c0: EngineConfig, soi: number) => {
    const c = cloneConfig(c0);
    c.ecu = { ...c.ecu!, injection: undefined };
    c.diesel = { ...(c.diesel ?? DEFAULT_DIESEL_INJECTION), injectionStart: soi };
    return c;
  };
  // Through the ECU map, not the configured smoke limit: that one also sets what the pedal asks for.
  const withSmoke = (c0: EngineConfig, lambda: number) => {
    const c = cloneConfig(c0);
    c.ecu = { ...c.ecu!, smoke: { x: [rpm], z: [lambda] } };
    return c;
  };
  const power = forPower(goal, pedal);
  const soiAt = (d: number, from = soi0) => Math.round((from + d) * 2) / 2;
  // With the fuel set by the pedal, the injection timing of best torque is also the one of least fuel per kWh.
  // `r`: what the engine gives with the start it has, which stays if none of those tried settles.
  const timing = (base: EngineConfig, from: number, r: CycleResult): Cand<number> => {
    const run = runner();
    const cands = CALIBRATION.injectionOffsets.map((d) => {
      const c = withSoi(base, soiAt(d, from));
      return { value: soiAt(d, from), e: c, ...run(c) };
    });
    return cellNoneSettles(search, cands) ? { value: from, e: withSoi(base, from), r } : pick(search, cands, (c) => c.r.torque, (a, b) => a < b, nearest(cands, from));
  };
  // Fuel and timing first, then the EGR with them (unlike petrol, the diesel maps go by pedal,
  // not by the charge the EGR moves). Taken the other way, the EGR was chosen on the map's
  // timing at the new boost: at 1500 rpm on the DW10 that burst the peak pressure (221 bar)
  // with the valve shut, and the only choice within the limits was opening it, which starved
  // the turbine: 252 N·m where 433 fit.
  let best: Cand<number>;
  let smoke: number | undefined;
  if (pedal >= 0.999) {
    // The smoke limit only bites at full pedal, and there it goes with the injection start: a
    // richer limit burns more fuel, a later start holds the peak pressure it brings. Searched
    // apart a richer limit looked out of bounds and the cell went lean (the DW10 at 2000 rpm
    // and 2.25 bar got 368 N·m where 435 fit).
    const run = runner();
    const smoke0 = ecu.smoke ? lookup1D(ecu.smoke, rpm) : 1 / e.fuel.equivalenceRatio;
    const cands = CALIBRATION.smoke.flatMap((l) => CALIBRATION.injectionOffsets.map((d) => {
      const c = withSoi(withSmoke(start, l), soiAt(d));
      return { value: { l, soi: soiAt(d) }, e: c, ...run(c) };
    }));
    const dist = (v: { l: number; soi: number }) => Math.abs(v.l - smoke0) + Math.abs(v.soi - soi0) / 100;
    const current = cands.reduce((a, b) => (dist(b.value) < dist(a.value) ? b : a));
    if (cellNoneSettles(search, cands)) {
      smoke = smoke0;
      best = { value: soi0, e: withSoi(start, soi0), r: before };
    } else {
      // Safest: the leanest limit, then the latest start.
      const chosen = pick(search, cands, (c) => (power ? c.r.torque : -c.r.bsfc), (a, b) => a.l > b.l || (a.l === b.l && a.soi < b.soi), current);
      smoke = chosen.value.l;
      best = { value: chosen.value.soi, e: chosen.e, r: chosen.r };
    }
  } else {
    best = timing(start, soi0, before);
  }
  const breathing = calibrateBreathing(e, best.e, best.r, rpm, pedal, power, search);
  // With the EGR chosen (it moves the charge), the timing once more around the one found.
  best = timing(breathing.base, best.value, breathing.result);
  const after = inFull(best.e);
  return { rpm, pedal, charge: after.ecu?.charge ?? 0, injection: best.value, smoke, ...breathing.chosen, before: outcomeBefore(e, start, before, limits), after: outcome(best.e, after, limits) };
}

/** The lambda the ECU's maps give (petrol): lambda map by charge, enrichment near full pedal. */
function mapLambda(e: EngineConfig, rpm: number, pedal: number, charge: number): number {
  return 1 / ecuCommand(e, e.ecu!, rpm, pedal, charge, 0).phi;
}

// ------------------------------------------------------------------ maps

const half = (v: number) => Math.round(v * 2) / 2;
const hundredth = (v: number) => Math.round(v * 100) / 100;

/** A value on the cells of one rpm column, interpolated in charge, held flat beyond them. */
function alongCharge(cells: CellResult[], charge: number, value: (c: CellResult) => number): number {
  const s = [...cells].sort((a, b) => a.charge - b.charge);
  if (charge <= s[0].charge) return value(s[0]);
  for (let i = 1; i < s.length; i++) {
    if (charge <= s[i].charge) {
      const f = (charge - s[i - 1].charge) / Math.max(s[i].charge - s[i - 1].charge, 1e-9);
      return value(s[i - 1]) + (value(s[i]) - value(s[i - 1])) * f;
    }
  }
  return value(s[s.length - 1]);
}

/** The calibrated ECU: the current one with its maps replaced on their own axes. */
export function assembleEcu(e: EngineConfig, boosts: BoostResult[], cells: CellResult[]): EcuConfig {
  const ecu: EcuConfig = JSON.parse(JSON.stringify(e.ecu));
  if (ecu.boost && boosts.length) ecu.boost = { x: [...ecu.boost.x], z: ecu.boost.x.map((r) => boosts.find((b) => b.rpm === r)?.boost ?? lookup1D(e.ecu!.boost!, r)) };
  // The rows of a map by charge go on, evenly, up to the highest charge the cells reach (more boost, or air
  // blown through to the exhaust): under it the full-pedal cells would be left out of their own map.
  const most = Math.max(...cells.map((c) => c.charge));
  const chargeRows = (y: number[]) => {
    const rows = [...y], step = y[y.length - 1] - y[y.length - 2];
    while (step > 0 && rows[rows.length - 1] < most) rows.push(hundredth(rows[rows.length - 1] + step));
    return rows;
  };
  const byCharge = (m: Map2D, among: CellResult[], value: (c: CellResult) => number, round: (v: number) => number): Map2D => {
    const y = chargeRows(m.y);
    return { x: [...m.x], y, z: y.map((charge, j) => m.x.map((r, i) => {
      const col = among.filter((c) => c.rpm === r);
      return col.length ? round(alongCharge(col, charge, value)) : m.z[Math.min(j, m.z.length - 1)][i];
    })) };
  };
  // Cams and EGR: maps by rpm × pedal, rows at the cells' pedals (and the old map's 0 row, idle).
  const byPedal = (m: Map2D, value: (c: CellResult) => number | undefined): Map2D => {
    const pedals = [...new Set([...(m.y[0] === 0 ? [0] : []), ...cells.filter((c) => value(c) !== undefined).map((c) => c.pedal)])].sort((a, b) => a - b);
    return { x: [...m.x], y: pedals, z: pedals.map((p) => m.x.map((r) => value(cells.find((c) => c.rpm === r && Math.abs(c.pedal - p) < 1e-9) ?? ({} as CellResult)) ?? lookup2D(m, r, p))) };
  };
  if (ecu.camIntake && cells.some((c) => c.camIntake !== undefined)) ecu.camIntake = byPedal(ecu.camIntake, (c) => c.camIntake);
  if (ecu.camExhaust && cells.some((c) => c.camExhaust !== undefined)) ecu.camExhaust = byPedal(ecu.camExhaust, (c) => c.camExhaust);
  if (ecu.egr && cells.some((c) => c.egr !== undefined)) ecu.egr = byPedal(ecu.egr, (c) => c.egr);
  if (isDieselConfig(e)) {
    if (ecu.injection) {
      const m = ecu.injection;
      // Full pedal, until its cell is calibrated: the start the boost was chosen with. On the
      // map's own start the new boost can be past the peak pressure, and the cell then had no
      // current value within the limits to keep when a richer one landed a hair past a margin
      // (the DW10's stage 1 at 2000 rpm and 2.17 bar went lean: 396 N·m where 470 fit).
      const withBoost = (r: number, p: number) => (p >= 0.999 ? boosts.find((b) => b.rpm === r)?.injection : undefined);
      ecu.injection = { x: [...m.x], y: [...m.y], z: m.y.map((p, j) => m.x.map((r, i) => cells.find((c) => c.rpm === r && Math.abs(c.pedal - p) < 1e-9)?.injection ?? withBoost(r, p) ?? m.z[j][i])) };
    }
    if (ecu.smoke) ecu.smoke = { x: [...ecu.smoke.x], z: ecu.smoke.x.map((r, i) => cells.find((c) => c.rpm === r && c.smoke !== undefined)?.smoke ?? ecu.smoke!.z[i]) };
  } else {
    if (ecu.spark) ecu.spark = byCharge(ecu.spark, cells, (c) => c.spark!, half);
    // A turbo with the pedal floored spools through the charges between the next cell down and its own.
    // The later spark holds on the way there: its heat is what spools it. Blended, the first eTSI's
    // stage 1 stayed at 244 N·m at 1500 rpm where its cell gives 304. The rows the next cell
    // reads by more than a quarter keep their blend, so that cell still runs as it was calibrated.
    if (ecu.spark && e.turbo?.enabled) {
      const { x, y, z } = ecu.spark;
      x.forEach((r, i) => {
        const [top, next] = cells.filter((c) => c.rpm === r).sort((a, b) => b.charge - a.charge);
        if (next && top.pedal >= 0.999) y.forEach((charge, j) => { if (j > 0 && next.charge <= y[j - 1] + (charge - y[j - 1]) / 4 && charge < top.charge) z[j][i] = Math.min(z[j][i], half(top.spark!)); });
      });
    }
    // Mixture: part pedal into the lambda map (by charge), full pedal into the enrichment map
    // (by rpm), so a rich full load does not leak into the part-load rows next to it.
    const full = (c: CellResult) => c.pedal >= 0.999;
    if (ecu.lambda) ecu.lambda = byCharge(ecu.lambda, cells.filter((c) => !full(c)), (c) => c.lambda!, hundredth);
    const fullCells = cells.filter(full);
    if (fullCells.length) {
      const x = ecu.lambda?.x ?? ecu.spark?.x ?? fullCells.map((c) => c.rpm);
      ecu.enrich = { x: [...x], z: x.map((r) => fullCells.find((c) => c.rpm === r)?.lambda ?? hundredth(mapLambda(e, r, 1, 9))) };
    }
  }
  return ecu;
}

/**
 * A cell run again with the assembled ECU: what applying it really gives there. The maps hold
 * the chosen values on their own grid (petrol: rows of charge), so between rows they blend.
 */
export function checkCell(e: EngineConfig, rpm: number, pedal: number, goal: CalibrationGoal): CellOutcome {
  const c = at(e, rpm, pedal);
  return outcome(c, inFull(c), limitsFor(goal));
}
