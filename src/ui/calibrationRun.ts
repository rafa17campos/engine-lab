import type { EngineConfig } from '../core/config';
import type { EcuConfig } from '../core/ecu';
import { BoostResult, CALIBRATION_RULES, calibrationPedals, calibrationRpms, CalibrationGoal, CellResult, hasBoostPhase, isDieselConfig } from '../core/calibrate';
import { mapKey, physicsVersion } from '../core/engineMap';

/** A calibration under way or done: what it has found, how far it is and, saved, how to carry it on. */
export interface CalibrationRun {
  config: EngineConfig;
  goal: CalibrationGoal;
  /** Whether it searches in quick mode: the one the app was in when it started. */
  quick: boolean;
  /** 'before': with a turbo, the cells once more on the engine as it was. */
  phase: 'boost' | 'cells' | 'check' | 'before' | 'done';
  boosts: BoostResult[];
  cells: CellResult[];
  /** Cells (by index) already run in the check or before phase. */
  checked: number[];
  done: number;
  total: number;
  /** performance.now() when it started, moved back by the time spent before a reload. */
  startedAt: number;
  /** performance.now() when the last step finished: the pace is measured up to it. */
  lastAt?: number;
  ecu?: EcuConfig;
  error?: string;
  /** Calibrated ahead of time and shipped with the site (stock engines), with how long it took. */
  shipped?: number;
}

/** A run saved cell by cell, so a reload or a tab the browser threw away can pick it up where it was. */
interface SavedRun extends Omit<CalibrationRun, 'startedAt' | 'lastAt' | 'quick'> {
  version: 1;
  /** Seconds of work so far. */
  elapsed: number;
  /** Missing in the runs saved before there was a quick calibration: those are full. */
  quick?: boolean;
  /** Versions of the model and of the calibration's rules it was made with; missing in the runs saved before they were kept. */
  physics?: number;
  rules?: number;
}

/**
 * Which one to show for an engine (its `mapKey`) and a goal: the user's own while it is not finished or is
 * of that engine and goal; if not, the one shipped with the site; without one, the user's own again.
 */
export function shownRun(own: CalibrationRun | null, shipped: CalibrationRun | null, key: string, goal: CalibrationGoal): CalibrationRun | null {
  const fits = (r: CalibrationRun) => r.goal === goal && mapKey(r.config) === key;
  if (own && (own.phase !== 'done' || fits(own))) return own;
  return shipped && fits(shipped) ? shipped : own;
}

const STORE = 'engine-lab-calibration';

export function saveRun(r: CalibrationRun) {
  if (r.shipped !== undefined) return;
  const { startedAt, lastAt: _l, ...rest } = r;
  const saved: SavedRun = { ...rest, version: 1, physics: physicsVersion(r.config), rules: CALIBRATION_RULES, elapsed: (performance.now() - startedAt) / 1000 };
  try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* full or blocked: the run goes on, unsaved */ }
}

/**
 * Whether what it found still holds for the model and the rules of now. The runs saved before the
 * versions were kept are of physics 21 (petrol and diesel alike) and rules 2.
 */
function isCurrent({ config, physics = 21, rules = 2 }: SavedRun): boolean {
  return physics === physicsVersion(config) && rules === CALIBRATION_RULES;
}

export function restoreRun(): CalibrationRun | null {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? 'null') as SavedRun | null;
    if (!s || s.version !== 1 || !s.config || !isCurrent(s)) return null;
    const { elapsed, version: _v, physics: _p, rules: _r, ...rest } = s;
    const now = performance.now();
    return { ...rest, quick: !!rest.quick, checked: rest.checked ?? [], startedAt: now - elapsed * 1000, lastAt: now };
  } catch { return null; }
}

export const forgetRun = () => { try { localStorage.removeItem(STORE); } catch { /* nothing to do */ } };

/**
 * What each kind of step costs, relative to finding the values of one cell (measured on the presets):
 * a check runs the cell once, a boost search tries several pressures. Steps do not cost the same, so
 * the pace is measured in work, not in steps: otherwise the cheap checks at the end would make the
 * first estimates far too long. In quick the cells take less, and the boost and the checks the same.
 */
const checkCost = (run: CalibrationRun) => (run.quick ? 1 / 9 : 1 / 12); // full: 1/10 to 1/18, quick: 1/7 to 1/11 (1/19 without a turbo)
const boostCost = ({ config, quick }: CalibrationRun) => (isDieselConfig(config) ? (quick ? 2 : 1.2) : quick ? 0.75 : 0.45); // the diesel tries injection timings too

/** Fraction of the work done. */
export function workDone(run: CalibrationRun): number {
  const checks = run.done - run.boosts.length - run.cells.length;
  const turbo = hasBoostPhase(run.config);
  const rpms = calibrationRpms(run.config).length, n = rpms * calibrationPedals(run.config).length;
  const boost = boostCost(run), check = checkCost(run);
  const total = (turbo ? rpms * boost : 0) + n + (turbo ? 2 : 1) * n * check;
  const done = run.boosts.length * boost + run.cells.length + checks * check;
  return total > 0 ? Math.min(1, done / total) : 0;
}
