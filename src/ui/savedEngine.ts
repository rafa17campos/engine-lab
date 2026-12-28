import { EngineConfig } from '../core/config';
import { defaultEgrMap, dropFuelMaps, EcuConfig, EGR_MAP_PEDALS } from '../core/ecu';
import { PRESETS } from '../core/engines/presets';
import { FUELS } from '../core/thermo/fuels';
import type { OtherFuel, UiState } from './params';

/** Fill fields added after a state was saved with the preset's values. */
export function mergeDefaults<T>(base: T, saved: T): T {
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return saved === undefined ? base : saved;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries((saved ?? {}) as Record<string, unknown>)) {
    out[k] = mergeDefaults((base as Record<string, unknown>)[k], v);
  }
  return out as T;
}

/**
 * A saved engine on its preset. The racing breathing fields are left out when they were not
 * saved: their absence is a setting (road parts), not a gap to fill with the preset's. So is that of
 * the ECU maps of the preset's fuel in an engine switched to the other one.
 */
export function mergeConfig(preset: EngineConfig, saved: EngineConfig): EngineConfig {
  const out = mergeDefaults(preset, saved);
  if (saved.intakeValve && !saved.intakeValve.cam) delete out.intakeValve.cam;
  if (saved.intakeValve && !saved.intakeValve.port) delete out.intakeValve.port;
  if (saved.fuel && saved.fuel.airShare === undefined) delete out.fuel.airShare;
  if (saved.intake && saved.intake.filterDrop === undefined) delete out.intake.filterDrop;
  if (out.ecu && saved.ecu && saved.fuel && saved.fuel.id !== preset.fuel.id) dropFuelMaps(out.ecu, saved.ecu);
  if (out.ecu) out.ecu = todaysEgr(out.fuel.id, out.ecu);
  return out;
}

const isNumber = (v: unknown) => Number.isFinite(v);
const isOptional = (v: unknown) => v === undefined || isNumber(v);
const isRow = (v: unknown, length?: number) => Array.isArray(v) && v.length > 0 && (length === undefined || v.length === length) && v.every(isNumber);
const isMap = (m: { x?: unknown[]; y?: unknown[]; z?: unknown[] } | undefined, rows: boolean) => m === undefined
  || (isRow(m?.x) && (rows ? isRow(m.y) && Array.isArray(m.z) && m.z.length === m.y!.length && m.z.every((r) => isRow(r, m.x!.length)) : isRow(m.z, m.x!.length)));

function isEcu(ecu: EcuConfig): boolean {
  return typeof ecu?.enabled === 'boolean' && isNumber(ecu.revLimit)
    && [ecu.spark, ecu.lambda, ecu.egr, ecu.camIntake, ecu.camExhaust, ecu.injection].every((m) => isMap(m, true))
    && [ecu.enrich, ecu.boost, ecu.smoke].every((m) => isMap(m, false));
}

/** Whether what a saved state kept for its other fuel can be put in the engine (it goes in whole). */
function isOtherFuel(o: OtherFuel | undefined): o is OtherFuel {
  const f = o?.fuel, d = o?.diesel;
  return !!f && Object.hasOwn(FUELS, f.id) && isNumber(f.equivalenceRatio) && isNumber(f.octane) && isOptional(f.cetane) && isOptional(f.airShare)
    && (f.injection === undefined || ['vapour', 'port', 'direct'].includes(f.injection))
    && (d === undefined || (isNumber(d?.injectionStart) && isNumber(d?.railPressure)))
    && (o.ecu === undefined || isEcu(o.ecu));
}

/** A diesel's default EGR rates by pedal before MAP_PHYSICS 22, the same at every speed. */
const OLD_DIESEL_EGR = [0, 0.35, 0.2, 0.05, 0];

/**
 * An ECU with a diesel's old default EGR map gets today's, on its own speeds: with the old one the DW10
 * misses injections at high speed and light pedal. A map that differs in anything is someone's own.
 */
function todaysEgr(fuelId: string, ecu: EcuConfig): EcuConfig {
  const m = ecu.egr;
  const old = !!FUELS[fuelId]?.compressionIgnition && !!m && isMap(m, true) && m.y.length === EGR_MAP_PEDALS.length
    && m.y.every((p, j) => p === EGR_MAP_PEDALS[j] && m.z[j].every((v) => v === OLD_DIESEL_EGR[j]));
  return old ? { ...ecu, egr: defaultEgrMap(m.x, true) } : ecu;
}

/**
 * An engine from a file or from the browser's storage; undefined if it is none. Fields added since it was
 * saved take the preset's values, and what it kept for the other fuel is left out if it is damaged.
 */
export function openSaved(s: Partial<UiState>): UiState | undefined {
  if (!s.config || !s.presetId || !PRESETS[s.presetId]) return undefined;
  const other = isOtherFuel(s.otherFuel) ? s.otherFuel : undefined;
  return {
    presetId: s.presetId, config: mergeConfig(PRESETS[s.presetId], s.config), extras: mergeDefaults({ frictionScale: 1, altitude: 0 }, s.extras!),
    ...(other ? { otherFuel: other.ecu ? { ...other, ecu: todaysEgr(other.fuel.id, other.ecu) } : other } : {}),
  };
}
