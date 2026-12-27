import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { SIMPLE_ENGINES } from './engines';
import { EXPERIMENTS, experimentAfter } from './experiments';

/**
 * What the simple mode remembers besides the engine loaded (which is the app's): the engines of the
 * visitor's own, so that picking a card never loses one, and the experiment in place.
 */
export interface SimpleState {
  /** Engines that are not one of the cards as it comes, newest first. */
  own: UiState[];
  /** Which of them was last on screen here: what comes back changed from the complete mode replaces it. */
  open: number | null;
  /** The experiment whose change the engine carries, and the operating point to go back to. */
  applied: { id: string; from: { rpm: number; throttle: number } } | null;
}

export const EMPTY: SimpleState = { own: [], open: null, applied: null };

/** The engine without where it is running. */
const hardware = (s: UiState) => JSON.stringify([s.presetId, { ...s.config, operating: null }, s.extras]);
export const sameEngine = (a: UiState, b: UiState) => hardware(a) === hardware(b);

const isCard = (s: UiState) => SIMPLE_ENGINES.some((e) => e.id === s.presetId);

/**
 * How the experiment remembered stands: 'here' at the point its figures are for, 'moved' with its change
 * still on the engine at another point, null when it is gone (another engine, changed in the complete mode).
 */
export function experimentStatus(ui: UiState, applied: SimpleState['applied']): 'here' | 'moved' | null {
  const x = applied && EXPERIMENTS[ui.presetId]?.find((e) => e.id === applied.id);
  if (!x) return null;
  const after = experimentAfter(ui.presetId, x);
  if (!sameEngine(ui, after)) return null;
  if (ui.config.operating.rpm === after.config.operating.rpm && ui.config.operating.throttle === after.config.operating.throttle) return 'here';
  return x.change ? 'moved' : null;
}

/** An engine that is none of the cards as it comes, nor one with an experiment on. */
export const isOwn = (ui: UiState, applied: SimpleState['applied']) => !isCard(ui) || !(sameEngine(ui, originalEngine(ui.presetId)) || experimentStatus(ui, applied));

/** Brings what is remembered up to date with the engine loaded: keeps one of the visitor's own, forgets an experiment gone. */
export function track(state: SimpleState, ui: UiState): SimpleState {
  const applied = experimentStatus(ui, state.applied) ? state.applied : null;
  if (!isOwn(ui, applied)) return state.open === null && applied === state.applied ? state : { ...state, open: null, applied };
  const same = state.own.findIndex((s) => sameEngine(s, ui));
  const at = same >= 0 ? same : state.open !== null && state.own[state.open]?.presetId === ui.presetId ? state.open : -1;
  if (at < 0) return { own: [ui, ...state.own], open: 0, applied };
  if (state.own[at] === ui && state.open === at && applied === state.applied) return state;
  return { own: state.own.map((s, i) => (i === at ? ui : s)), open: at, applied };
}
