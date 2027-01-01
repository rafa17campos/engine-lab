import { DEFAULT_DIESEL_INJECTION, EngineConfig } from '../core/config';
import { defaultEgrMap, defaultInjectionMap, dropFuelMaps, EcuConfig, EGR_MAP_PEDALS, INJECTION_MAP_PEDALS, Map2D } from '../core/ecu';
import { MAP_PHYSICS } from '../core/engineMap';
import { PRESETS } from '../core/engines/presets';
import { FUELS } from '../core/thermo/fuels';
import { originalEcu, type OtherFuel, type UiState } from './params';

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
 * the ECU maps of the preset's fuel in an engine switched to the other one, and that of the cylinder
 * layout, which goes when their number changes.
 */
export function mergeConfig(preset: EngineConfig, saved: EngineConfig): EngineConfig {
  const out = mergeDefaults(preset, saved);
  if (saved.intakeValve && !saved.intakeValve.cam) delete out.intakeValve.cam;
  if (saved.intakeValve && !saved.intakeValve.port) delete out.intakeValve.port;
  if (saved.fuel && saved.fuel.airShare === undefined) delete out.fuel.airShare;
  if (saved.intake && saved.intake.filterDrop === undefined) delete out.intake.filterDrop;
  if (saved.cylinders && !saved.cylinders.layout) delete out.cylinders.layout;
  if (out.ecu && saved.ecu && saved.fuel && saved.fuel.id !== preset.fuel.id) dropFuelMaps(out.ecu, saved.ecu);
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

/** An engine as it is saved, in the browser or in a file, with the version of the model it was saved with. */
export type Saved<T extends UiState = UiState> = T & { /** MAP_PHYSICS then; missing in what was saved before it was kept (up to 21). */ physics?: number };
export const toSave = <T extends UiState>({ aside: _, ...ui }: T): Saved<Omit<T, 'aside'> & UiState> => ({ ...ui, physics: MAP_PHYSICS });

/** The first version with a diesel's default EGR falling with speed. */
const EGR_BY_SPEED = 22;
/** A diesel's default EGR rates by pedal before that, the same at every speed. */
const OLD_DIESEL_EGR = [0, 0.35, 0.2, 0.05, 0];

/**
 * An ECU with a diesel's old default EGR map gets today's, on its own speeds: with the old one the DW10
 * misses injections at high speed and light pedal. A map that differs in anything is someone's own. Only
 * for what was saved with a version before: since then, those values are there because someone put them.
 */
function todaysEgr(fuelId: string, ecu: EcuConfig): EcuConfig {
  const m = ecu.egr;
  const old = !!FUELS[fuelId]?.compressionIgnition && !!m && isMap(m, true) && m.y.length === EGR_MAP_PEDALS.length
    && m.y.every((p, j) => p === EGR_MAP_PEDALS[j] && m.z[j].every((v) => v === OLD_DIESEL_EGR[j]));
  return old ? { ...ecu, egr: defaultEgrMap(m.x, true) } : ecu;
}

/** The first version with a diesel's default injection later at part load. */
const INJECTION_LATER = 23;

/**
 * The same for the start of injection: a map that is the old default of an engine with one of these starts
 * (the setting it is made from: the engine's own and its preset's) gets today's default for that start.
 */
function todaysInjection(fuelId: string, ecu: EcuConfig, starts: number[]): EcuConfig {
  const m = ecu.injection;
  if (!FUELS[fuelId]?.compressionIgnition || !m || !isMap(m, true)) return ecu;
  const never = INJECTION_MAP_PEDALS.map(() => 0);
  const same = (o: Map2D) => o.y.length === m.y.length && o.y.every((p, j) => p === m.y[j] && o.z[j].every((v, i) => v === m.z[j][i]));
  const start = starts.find((s) => same(defaultInjectionMap(m.x, s, never)));
  return start === undefined ? ecu : { ...ecu, injection: defaultInjectionMap(m.x, start) };
}

/**
 * An engine from a file or from the browser's storage; undefined if it is none. No engine runs on damaged
 * ECU maps: one with them gets the ones it had to begin with, and `lostEcu` is called to tell the visitor;
 * without `lostEcu`, undefined too. Fields added since it was saved take the preset's values, and what it
 * kept for the other fuel is left out if it is damaged.
 */
export function openSaved(s: Partial<Saved>, lostEcu?: () => void): UiState | undefined {
  if (!s.config || !s.presetId || !PRESETS[s.presetId]) return undefined;
  const before = (version: number) => !(s.physics! >= version);
  const preset = PRESETS[s.presetId].diesel;
  const today = <T extends OtherFuel>(x: T): T => {
    let ecu = x.ecu;
    if (ecu && before(EGR_BY_SPEED)) ecu = todaysEgr(x.fuel.id, ecu);
    if (ecu && before(INJECTION_LATER)) ecu = todaysInjection(x.fuel.id, ecu, [x.diesel, preset].map((d) => (d ?? DEFAULT_DIESEL_INJECTION).injectionStart));
    return ecu === x.ecu ? x : { ...x, ecu };
  };
  const config = mergeConfig(PRESETS[s.presetId], s.config), extras = mergeDefaults({ frictionScale: 1, altitude: 0 }, s.extras!);
  if (config.ecu && !isEcu(config.ecu)) {
    if (!lostEcu) return undefined;
    config.ecu = originalEcu({ presetId: s.presetId, config, extras });
    lostEcu();
  }
  return {
    presetId: s.presetId, config: today(config), extras,
    ...(isOtherFuel(s.otherFuel) ? { otherFuel: today(s.otherFuel) } : {}),
  };
}
