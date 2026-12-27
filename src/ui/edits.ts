import type { EngineConfig } from '../core/config';
import type { EcuConfig } from '../core/ecu';
import { replay } from '../core/repair';
import { originalEngine } from './originalEngine';
import type { ParamDef, UiState } from './params';
import type { Loaded } from './simple/simpleState';

// What the app does to the engine loaded. An edit copies it with everything in it, the number that
// makes it one of the visitor's own included; another engine in its place comes without one.

/** The engine with one of its parameters changed. */
export function changed(s: Loaded, p: ParamDef, v: number | string): Loaded {
  const n: Loaded = JSON.parse(JSON.stringify(s));
  (p.set as (s: UiState, v: number | string) => void)(n, v);
  return n;
}

export const withEcu = (s: Loaded, ecu: EcuConfig): Loaded => ({ ...s, config: { ...s.config, ecu } });

/** The changes of a repair, on the engine being edited (not the run copy with the app's conditions). */
export const repaired = (s: Loaded, remedies: string[]): Loaded => ({ ...s, config: replay(s.config, remedies) });

/** A finished design, on the preset it started from. */
export const designed = (template: string, config: EngineConfig): Loaded => ({ ...originalEngine(template), config });
