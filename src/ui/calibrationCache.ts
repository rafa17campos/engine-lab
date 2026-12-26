/**
 * ECU calibrations shipped with the site (public/calibrations, from
 * scripts/calibrate-presets.ts) for the presets as they come, by goal. The file name is a
 * hash of the engine's map key, the goal and the calibration rules' version; the key itself
 * is checked on load.
 */
import { CALIBRATION_RULES } from '../core/calibrate';
import type { BoostResult, CalibrationGoal, CellResult } from '../core/calibrate';
import type { EcuConfig } from '../core/ecu';
import { mapHash } from './mapCache';

export interface ShippedCalibration {
  /** The engine it was made for (`mapKey`: config without the operating point, physics version). */
  key: string;
  goal: CalibrationGoal;
  presetId: string;
  boosts: BoostResult[];
  cells: CellResult[];
  ecu: EcuConfig;
  /** Time it took, s: its share of the batch, where the goals run together. */
  seconds: number;
  /** Searched in quick mode: only to compare, never served. */
  quick?: true;
}

export function calibrationHash(key: string, goal: CalibrationGoal): string {
  return mapHash(`${goal}|rules ${CALIBRATION_RULES}|${key}`);
}

let index: Promise<Set<string>> | null = null;

export async function loadCalibration(key: string, goal: CalibrationGoal): Promise<ShippedCalibration | null> {
  index ??= fetch('calibrations/index.json')
    .then((res) => (res.ok ? res.json() : []))
    .then((names: string[]) => new Set(names))
    .catch(() => new Set<string>());
  const hash = calibrationHash(key, goal);
  if (!(await index).has(hash)) return null;
  try {
    const res = await fetch(`calibrations/${hash}.json`);
    if (!res.ok) return null;
    const c = (await res.json()) as ShippedCalibration;
    return c.key === key && c.goal === goal && !c.quick ? c : null;
  } catch {
    return null;
  }
}
