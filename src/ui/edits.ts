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

/** Whether two values of a part say different things: what only one of them has does not count. */
const differ = (a: unknown, b: unknown): boolean => {
  if (a === undefined || b === undefined) return false;
  if (typeof a === 'object' && typeof b === 'object') return Object.keys(a!).some((k) => differ((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  return !same(a as number, b as number);
};

/**
 * Maps and calibrations are found by the engine's text, and a setting put back does not always leave the
 * text as it was (a turbo switched off is not the turbo that never was, and millimetres there and back lose
 * a digit): a group of controls that would show the same with the preset's parts gets them. Of the groups
 * other than that of the control moved, only if nothing they have without a control is another.
 */
function tidy(s: UiState, original: UiState, moved: Group) {
  for (const group of Object.keys(PARTS) as Group[]) {
    const parts = PARTS[group]!;
    const config = { ...s.config };
    for (const k of parts) {
      if (original.config[k] === undefined) delete config[k];
      else Object.assign(config, { [k]: original.config[k] });
    }
    const asThePreset = { ...s, config };
    if (!PARAMS.every((q) => q.group !== group || same(q.get(s), q.get(asThePreset)))) continue;
    if (group !== moved && parts.some((k) => differ(s.config[k], original.config[k]))) continue;
    for (const k of parts) {
      if (config[k] === undefined) delete s.config[k];
      else Object.assign(s.config, { [k]: config[k] });
    }
  }
}

/** Set a parameter of this engine, as its control does. */
export function setParam(s: UiState, p: ParamDef, v: number | string): void {
  const option = p.get(s), moves = p.kind === 'select' && option !== v ? p.moves : undefined;
  const was = moves?.of(s.config);
  (p.set as (s: UiState, v: number | string) => void)(s, v);
  const original = originalEngine(s.presetId);
  if (moves) {
    const last = s.aside?.[p.key];
    // From one option to another and another: what there was before the first, while only they have moved it.
    const from = last && JSON.stringify(last.left) === JSON.stringify(was) ? last : { option: option as string, was: was! };
    const { [p.key]: _, ...others } = s.aside ?? {};
    if (from.option !== v) s.aside = { ...others, [p.key]: { option: from.option, was: from.was, left: moves.of(s.config) } };
    else {
      if (!moves.fits || moves.fits(s.config, original.config)) moves.put(s.config, from.was);
      s.aside = others;
    }
  }
  if (same(v, p.get(original))) tidy(s, original, p.group);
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
