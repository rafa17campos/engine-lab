import { PRESETS } from '../../core/engines/presets';
import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { mergeConfig, mergeDefaults } from '../savedEngine';
import { SIMPLE_ENGINES } from './engines';
import { EXPERIMENTS, experimentAfter } from './experiments';

/**
 * The engine loaded, with the number of the visitor's own engine it is, once that has one. Every edit
 * carries it along, as it copies the engine it changes; what puts another engine in its place (a reset,
 * a preset, a file, a guide, a design) starts from a new one, without it. That is how the simple mode
 * tells a saved engine edited from another one, however alike.
 */
export type Loaded = UiState & { mine?: number };

/** An engine that is not one of the cards as it comes. */
export interface OwnEngine {
  id: number;
  engine: Loaded;
  /** A preset without a card, as it comes. */
  stock: boolean;
  /** Saved before this mode took notes: nobody knows whether the visitor changed it, or a new version did. */
  old: boolean;
}

/**
 * What the simple mode remembers besides the engine loaded (which is the app's): the engines of the
 * visitor's own, so that picking a card never loses one, and the experiment in place.
 */
export interface SimpleState {
  /** Newest first. */
  own: OwnEngine[];
  /** The one on screen, by its id. */
  open: number | null;
  /** The id for the next one: never one used before. */
  next: number;
  /** The experiment whose change the engine carries, and the operating point to go back to. */
  applied: { id: string; from: { rpm: number; throttle: number } } | null;
  /**
   * The last engine loaded that was a preset as it comes, but for the change of `experiment`. An engine
   * saved that still matches `print` is that preset untouched, even if the preset has changed since.
   */
  stock: { print: string; experiment: string | null } | null;
  /** The engine found saved with none of these notes. */
  old: string | null;
}

export const EMPTY: SimpleState = { own: [], open: null, next: 1, applied: null, stock: null, old: null };

/** The engine without where it is running. */
const print = (s: UiState) => JSON.stringify([s.presetId, { ...s.config, operating: null }, s.extras]);
export const sameEngine = (a: UiState, b: UiState) => print(a) === print(b);

const isCard = (s: UiState) => SIMPLE_ENGINES.some((e) => e.id === s.presetId);
const isStock = (s: UiState) => sameEngine(s, originalEngine(s.presetId));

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
export const isOwn = (ui: UiState, applied: SimpleState['applied']) => !isCard(ui) || !(isStock(ui) || experimentStatus(ui, applied));

/** Notes down an engine as it comes: all that is remembered while the complete mode is on. */
export function note(state: SimpleState, ui: UiState): SimpleState {
  const experiment = experimentStatus(ui, state.applied) ? state.applied!.id : null;
  if (!experiment && !isStock(ui)) return state;
  const now = print(ui);
  return state.stock?.print === now && state.stock.experiment === experiment ? state : { ...state, stock: { print: now, experiment } };
}

/**
 * Brings what is remembered up to date with the engine on the simple mode's screen: keeps one of the
 * visitor's own, forgets an experiment gone. A saved engine is replaced only by itself, edited.
 */
export function track(before: SimpleState, ui: Loaded): SimpleState {
  const noted = note(before, ui);
  const applied = experimentStatus(ui, noted.applied) ? noted.applied : null;
  const state = applied === noted.applied ? noted : { ...noted, applied };
  if (!isOwn(ui, applied)) return state.open === null ? state : { ...state, open: null };
  const itself = state.own.findIndex((o) => o.id === ui.mine);
  const at = itself >= 0 ? itself : state.own.findIndex((o) => sameEngine(o.engine, ui));
  if (at >= 0 && state.own[at].engine === ui) return state.open === state.own[at].id ? state : { ...state, open: state.own[at].id };
  const entry: OwnEngine = { id: at >= 0 ? state.own[at].id : state.next, engine: ui, stock: isStock(ui), old: print(ui) === state.old };
  if (at < 0) return { ...state, own: [entry, ...state.own], open: entry.id, next: state.next + 1 };
  return { ...state, own: state.own.map((o, i) => (i === at ? entry : o)), open: entry.id };
}

/** One of the visitor's own, to load: carrying its number, so that its edits are known as such. */
export const ownToLoad = (o: OwnEngine): Loaded => ({ ...o.engine, mine: o.id });

/** The engine on screen as the complete mode gets it: with its number if it is one of the visitor's own. */
export function toComplete(state: SimpleState, ui: Loaded): Loaded {
  if (ui.mine === (state.open ?? undefined)) return ui;
  const { mine: _, ...engine } = ui;
  return state.open === null ? engine : { ...engine, mine: state.open };
}

const as = (presetId: string, at: UiState, experiment: string | null = null): UiState => {
  const x = EXPERIMENTS[presetId]?.find((e) => e.id === experiment && e.change);
  const s = x ? experimentAfter(presetId, x) : originalEngine(presetId);
  s.config.operating = { ...at.config.operating };
  return s;
};

/** An engine that nobody has touched, as its preset is today, at the same point and with its experiment on; any other, as it is. */
export function asToday(state: SimpleState, ui: Loaded): Loaded {
  if (!state.stock || state.stock.print !== print(ui)) return ui;
  const today = as(ui.presetId, ui, state.stock.experiment);
  return sameEngine(today, ui) ? ui : today;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isPoint = (x: unknown): x is { rpm: number; throttle: number } => isObject(x) && Number.isFinite(x.rpm) && Number.isFinite(x.throttle);

/** A saved engine, with what was added since from its preset; null if it is not one. */
function engineOf(x: unknown): UiState | null {
  if (!isObject(x) || typeof x.presetId !== 'string' || !Object.hasOwn(PRESETS, x.presetId) || !isObject(x.config)) return null;
  const s = originalEngine(x.presetId);
  try {
    const config = mergeConfig(s.config, x.config as unknown as UiState['config']);
    if (!isPoint(config.operating)) config.operating = s.config.operating;
    return { presetId: x.presetId, config, extras: mergeDefaults(s.extras, (isObject(x.extras) ? x.extras : {}) as unknown as UiState['extras']) };
  } catch {
    return null;
  }
}

/** What was saved of the simple mode. Entry by entry: one that cannot be read does not take the rest with it. */
export function parseSimple(text: string | null): SimpleState {
  let s: unknown;
  try { s = JSON.parse(text ?? 'null'); } catch { return EMPTY; }
  if (!isObject(s)) return EMPTY;
  const own: OwnEngine[] = [];
  let open: number | null = null;
  const list = Array.isArray(s.own) ? (s.own as unknown[]) : [];
  // Numbers first, so that one given here to an entry without it is not another's.
  let next = 1;
  for (const o of list) if (isObject(o) && Number.isInteger(o.id)) next = Math.max(next, (o.id as number) + 1);
  if (Number.isInteger(s.next)) next = Math.max(next, s.next as number);
  list.forEach((o, i) => {
    // Before they had a number, the list was of engines, and `open` a place in it.
    const numbered = isObject(o) && Number.isInteger(o.id) && !own.some((x) => x.id === o.id);
    const engine = engineOf(isObject(o) && 'engine' in o ? o.engine : o);
    if (!engine) return;
    const id = numbered ? ((o as Record<string, unknown>).id as number) : next++;
    if (s.open === (numbered ? id : i)) open = id;
    const stock = isObject(o) && o.stock === true;
    own.push({ id, engine: stock ? as(engine.presetId, engine) : engine, stock, old: isObject(o) && o.old === true });
  });
  const a = s.applied, k = s.stock;
  return {
    own, open, next,
    applied: isObject(a) && typeof a.id === 'string' && isPoint(a.from) ? { id: a.id, from: { rpm: a.from.rpm, throttle: a.from.throttle } } : null,
    stock: isObject(k) && typeof k.print === 'string' ? { print: k.print, experiment: typeof k.experiment === 'string' ? k.experiment : null } : null,
    old: typeof s.old === 'string' ? s.old : null,
  };
}

/** The mode chosen before; without one, the simple mode only for someone with no engine saved. */
export function startsSimple(chosen: string | null, engineSaved: boolean): boolean {
  return chosen === null ? !engineSaved : chosen === 'simple';
}

export interface Start { on: boolean; state: SimpleState; ui: Loaded }

/**
 * How the app opens, from what was saved: the mode chosen, the simple mode's notes and the engine, both
 * as text and as the app reads it (`ui`). The complete mode gets that engine and nothing else. The simple
 * one gets an engine nobody touched as its preset is today, so that a new version of the preset does not
 * turn it into one of the visitor's own.
 */
export function resume(saved: { mode: string | null; notes: string | null; engine: string | null }, ui: Loaded): Start {
  const on = startsSimple(saved.mode, saved.engine !== null);
  let state = parseSimple(saved.notes);
  let raw: UiState | null = null;
  try { raw = JSON.parse(saved.engine ?? 'null') as UiState | null; } catch { /* the app starts afresh too */ }
  if (!raw?.config) return { on, state, ui };
  if (!state.stock) {
    // Nothing noted of this engine. The simple mode's first notes said at least when one was the visitor's.
    if (on && saved.notes !== null && state.open === null && isCard(ui)) state = { ...state, stock: { print: print(raw), experiment: state.applied?.id ?? null } };
    // Any other cannot be told from one changed by hand: it is kept, as it is.
    else if (saved.notes === null && !isStock(ui)) return { on, state: { ...state, old: print(ui) }, ui };
  }
  if (state.stock?.print !== print(raw)) return { on, state, ui };
  // What the app filled in as it read it is not a change either.
  const noted = { ...state, stock: { ...state.stock, print: print(ui) } };
  return { on, state: noted, ui: on ? asToday(noted, ui) : ui };
}
