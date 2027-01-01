import type { EngineConfig } from '../core/config';
import type { EcuConfig } from '../core/ecu';
import { replay } from '../core/repair';
import { originalEngine } from './originalEngine';
import { type Group, type Loaded, type ParamDef, PARAMS, type UiState } from './params';

// What the app does to the engine loaded. An edit copies it with everything in it, the number that
// makes it one of the visitor's own included; another engine in its place comes without one.

/** The parts of the engine that each group of controls sets, in full. */
const PARTS: Partial<Record<Group, (keyof EngineConfig)[]>> = {
  block: ['cylinders'], breathing: ['intake', 'exhaust'], head: ['intakeValve', 'exhaustValve', 'vvt'], turbo: ['turbo'],
  aftertreatment: ['aftertreatment'], egr: ['egr'], model: ['heatTransfer', 'knock'],
};

const same = (a: number | string, b: number | string) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : a === b);

/**
 * Set a parameter of this engine. Maps and calibrations are found by the engine's text, and a setting put
 * back does not always leave the text as it was (a turbo switched off is not the turbo that never was, and
 * millimetres there and back lose a digit): a part whose controls all show what the preset has is the preset's.
 */
export function setParam(s: UiState, p: ParamDef, v: number | string): void {
  const before = p.get(s);
  (p.set as (s: UiState, v: number | string) => void)(s, v);
  const original = originalEngine(s.presetId);
  if (!same(v, p.get(original))) return;
  if (p.kind === 'select' && before !== v) p.restore?.(s, original.config);
  const parts = PARTS[p.group];
  if (!parts || !PARAMS.every((q) => q.group !== p.group || same(q.get(s), q.get(original)))) return;
  for (const k of parts) {
    if (original.config[k] === undefined) delete s.config[k];
    else Object.assign(s.config, { [k]: original.config[k] });
  }
}

/** The engine with one of its parameters changed. */
export function changed(s: Loaded, p: ParamDef, v: number | string): Loaded {
  const n: Loaded = JSON.parse(JSON.stringify(s));
  setParam(n, p, v);
  return n;
}

export const withEcu = (s: Loaded, ecu: EcuConfig): Loaded => ({ ...s, config: { ...s.config, ecu } });

/** The changes of a repair, on the engine being edited (not the run copy with the app's conditions). */
export const repaired = (s: Loaded, remedies: string[]): Loaded => ({ ...s, config: replay(s.config, remedies) });

/** A finished design, on the preset it started from. */
export const designed = (template: string, config: EngineConfig): Loaded => ({ ...originalEngine(template), config });

/** An engine whatever point it is at: what does not change with the speed and the pedal. */
export const engineKey = (e: EngineConfig) => JSON.stringify({ ...e, operating: undefined });

/** The next step of a guided experiment: these settings on the engine the last one left. Undefined if it is not that one any more. */
export function nextStep(now: Loaded, last: UiState, settings: readonly (readonly [string, number])[]): Loaded | undefined {
  if (engineKey(now.config) !== engineKey(last.config) || JSON.stringify(now.extras) !== JSON.stringify(last.extras)) return undefined;
  return settings.reduce((s, [key, v]) => changed(s, PARAMS.find((p) => p.key === key)!, v), now);
}
