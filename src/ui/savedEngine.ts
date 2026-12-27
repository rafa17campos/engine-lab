import { EngineConfig } from '../core/config';
import { dropFuelMaps } from '../core/ecu';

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
  return out;
}
