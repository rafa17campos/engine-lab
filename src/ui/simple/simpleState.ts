import { PRESETS } from '../../core/engines/presets';
import { originalEngine } from '../originalEngine';
import { type Loaded, type OtherFuel, PARAMS, type SelectDef, type UiState } from '../params';
import { openSaved, toSave } from '../savedEngine';
import { SIMPLE_ENGINES } from './engines';
import { EXPERIMENTS, experimentAfter } from './experiments';

/** An engine that is not one of the cards as it comes. */
export interface OwnEngine {
  id: number;
  /** Changes with the engine (not with where it runs): how a tab knows that another one has edited it. */
  rev: number;
  engine: Loaded;
  /** A preset without a card, as it comes. */
  stock: boolean;
  /** Saved before this mode took notes: nobody knows whether the visitor changed it, or a new version did. */
  old: boolean;
  /** Saved with damaged ECU maps, and opened with the ones it had to begin with; until it is changed. */
  ecuLost?: true;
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
  /** The ids of those taken off the list, for the other tabs that still have them on theirs. */
  removed: number[];
  /** The experiment whose change the engine carries, and the operating point to go back to. */
  applied: { id: string; from: { rpm: number; throttle: number } } | null;
  /**
   * The last engine loaded that was a preset as it comes, but for the change of `experiment`. An engine
   * saved that still matches `print` is that preset untouched, even if the preset has changed since.
   */
  stock: { print: string; experiment: string | null } | null;
  /** The engine found saved with none of these notes. */
  old: string | null;
  /**
   * Entries of the list this version cannot read (an engine of a preset it does not have: another version
   * wrote it), as they were saved. Neither shown nor loaded, only written back.
   */
  unread: unknown[];
}
/** How many of those are carried along, and how long each can be: an engine takes some 5000 characters. */
const MAX_UNREAD = 20, MAX_UNREAD_LENGTH = 50_000;

/** What of it is about the engine loaded, and so of the tab that has it. */
export type AboutLoaded = Pick<SimpleState, 'applied' | 'stock' | 'old'>;
export const aboutLoaded = ({ applied, stock, old }: SimpleState): AboutLoaded => ({ applied, stock, old });

export const EMPTY: SimpleState = { own: [], open: null, removed: [], applied: null, stock: null, old: null, unread: [] };

/** A number that no other tab comes up with. The first notes numbered the engines from one, tab by tab. */
const unique = () => 2 ** 32 + Math.floor(Math.random() * 2 ** 52);

const fuelType = PARAMS.find((p) => p.key === 'fuelType') as SelectDef;

/**
 * What an engine keeps for its other fuel that switching to it would not give anyway: the visitor's work,
 * though the engine may be as it comes with the fuel it has on.
 */
function workOnOtherFuel({ otherFuel, ...s }: UiState): OtherFuel | undefined {
  if (!otherFuel) return undefined;
  try {
    const switched: UiState = JSON.parse(JSON.stringify(s));
    fuelType.set(switched, otherFuel.fuel.id);
    const { fuel, diesel, ecu } = switched.config;
    return JSON.stringify({ fuel, diesel, ecu }) === JSON.stringify(otherFuel) ? undefined : otherFuel;
  } catch {
    return otherFuel; // Of a saved text not yet checked.
  }
}

/** The engine without where it is running. */
const print = (s: UiState) => {
  const other = workOnOtherFuel(s);
  return JSON.stringify([s.presetId, { ...s.config, operating: null }, s.extras, ...(other ? [other] : [])]);
};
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

/** An experiment put on, whatever other one was: the point to go back to is the one before the first. */
export function runExperiment(state: SimpleState, ui: Loaded, id: string): { state: SimpleState; ui: Loaded } {
  const x = EXPERIMENTS[ui.presetId].find((e) => e.id === id)!;
  return { state: { ...state, applied: { id, from: state.applied?.from ?? ui.config.operating } }, ui: experimentAfter(ui.presetId, x) };
}

/** Its change taken off, and the engine back to where it was running; null with none on. */
export function undoExperiment(state: SimpleState, ui: Loaded): { state: SimpleState; ui: Loaded } | null {
  if (!state.applied) return null;
  const before = originalEngine(ui.presetId);
  before.config.operating = { ...state.applied.from };
  return { state: { ...state, applied: null }, ui: before };
}

/** An engine that is none of the cards as it comes, nor one with an experiment on. */
export const isOwn = (ui: UiState, applied: SimpleState['applied']) => !isCard(ui) || !(isStock(ui) || experimentStatus(ui, applied));

/** Notes down an engine as it comes. */
function note(state: SimpleState, ui: UiState): SimpleState {
  const experiment = experimentStatus(ui, state.applied) ? state.applied!.id : null;
  if (!experiment && !isStock(ui)) return state;
  const now = print(ui);
  return state.stock?.print === now && state.stock.experiment === experiment ? state : { ...state, stock: { print: now, experiment } };
}

/** The list with one of its engines as it is now. */
function update(state: SimpleState, at: number, ui: Loaded): SimpleState {
  const o = state.own[at];
  if (o.engine === ui) return state;
  const same = sameEngine(o.engine, ui);
  const entry: OwnEngine = { id: o.id, rev: same ? o.rev : unique(), engine: ui, stock: isStock(ui), old: same ? o.old : print(ui) === state.old, ...(same && o.ecuLost ? { ecuLost: true } : {}) };
  return { ...state, own: state.own.map((x, i) => (i === at ? entry : x)) };
}

/** What is remembered while the complete mode is on: an engine as it comes, and the edits of one of the visitor's own. */
export function follow(before: SimpleState, ui: Loaded): SimpleState {
  const state = note(before, ui);
  const at = state.own.findIndex((o) => o.id === ui.mine);
  return at >= 0 && isOwn(ui, state.applied) ? update(state, at, ui) : state;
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
  if (at < 0) {
    const entry: OwnEngine = { id: unique(), rev: unique(), engine: ui, stock: isStock(ui), old: print(ui) === state.old };
    return { ...state, own: [entry, ...state.own], open: entry.id };
  }
  const now = update(state, at, ui), { id } = now.own[at];
  return now.open === id ? now : { ...now, open: id };
}

/** The notes brought up to date with the engine loaded, whichever the mode on. */
export const remember = (on: boolean, before: SimpleState, ui: Loaded): SimpleState => (on ? track : follow)(before, ui);

/** One of the visitor's own, to load: carrying its number, so that its edits are known as such. */
export const ownToLoad = (o: OwnEngine): Loaded => ({ ...o.engine, mine: o.id });

/** The simple mode's engine as the complete mode gets it: with its number if it is one of the visitor's own. */
export function toComplete(state: SimpleState, ui: Loaded): Loaded {
  const own = (id: number | null | undefined) => state.own.find((o) => o.id === id && sameEngine(o.engine, ui));
  const mine = (own(ui.mine) ?? own(state.open))?.id;
  if (ui.mine === mine) return ui;
  const { mine: _, ...engine } = ui;
  return mine === undefined ? engine : { ...engine, mine };
}

/** One of the visitor's own taken off the list, and where it was. */
export interface Removed { entry: OwnEngine; at: number; /** What goes on screen instead, if it was the one there. */ instead: Loaded | null }

export function removeOwn(state: SimpleState, id: number): { state: SimpleState; removed: Removed } | null {
  const at = state.own.findIndex((o) => o.id === id), gone = state.own[at];
  if (!gone) return null;
  const instead = state.open === id ? originalEngine(SIMPLE_ENGINES.find((e) => e.id === gone.engine.presetId)?.id ?? SIMPLE_ENGINES[0].id) : null;
  return {
    state: { ...state, own: state.own.filter((o) => o !== gone), removed: [...state.removed, id], open: instead ? null : state.open },
    // Under another number if it comes back: the other tabs take that one off their lists.
    removed: { entry: { ...gone, id: unique() }, at, instead },
  };
}

/**
 * The list with it back, and the engine to put on screen: that one, unless something else has been done
 * since. Another tab that had it on its screen may have put it back already: then it is that one.
 */
export function undoRemove(state: SimpleState, { entry, at, instead }: Removed, ui: Loaded): { state: SimpleState; ui: Loaded } {
  const there = state.own.find((o) => sameEngine(o.engine, entry.engine));
  const own = there ? state.own : [...state.own.slice(0, at), entry, ...state.own.slice(at)];
  return { state: there ? state : { ...state, own }, ui: instead === ui ? ownToLoad(there ?? entry) : ui };
}

const numberOf = (x: unknown): number | null => (isObject(x) && Number.isInteger(x.id) ? (x.id as number) : null);
const sameEntry = (a: unknown, b: unknown) => (numberOf(a) === null ? JSON.stringify(a) === JSON.stringify(b) : numberOf(a) === numberOf(b));

/** What `merge` makes of this tab's notes and those saved. */
export interface Merged {
  state: SimpleState;
  /** This tab's engines that are now another entry, by the number they had. */
  renumbered: Map<number, number>;
  /** Whether it has something that is not in those saved. */
  news: boolean;
}

/**
 * This tab's list brought together with the one saved, which another tab may have written since. `seen`:
 * the revisions this tab has read or written before, so any other is somebody else's work; `shown`: the
 * engine on this tab's screen. Nobody's engine is lost: one edited in both tabs, or edited in one and on
 * the screen of the other, becomes two, and only what a tab says it removed is taken off.
 */
export function merge(ours: SimpleState, saved: SimpleState, seen: ReadonlySet<number>, shown: number | null | undefined): Merged {
  const removed = [...new Set([...saved.removed, ...ours.removed])];
  const renumbered = new Map<number, number>();
  let news = removed.length > saved.removed.length;
  const own: OwnEngine[] = [];
  const apart = (o: OwnEngine): OwnEngine => {
    const entry = { ...o, id: unique(), rev: unique() };
    renumbered.set(o.id, entry.id);
    news = true;
    return entry;
  };
  for (const s of saved.own) {
    const o = ours.own.find((x) => x.id === s.id);
    if (ours.removed.includes(s.id)) {
      // Removed here. Edited there in the meantime, it stays, as another.
      if (seen.has(s.rev)) news = true;
      else own.push(apart(s));
    } else if (!o) own.push(s);
    else if (o.rev === s.rev) own.push(o.id === shown || JSON.stringify(o.engine.config.operating) === JSON.stringify(s.engine.config.operating) ? o : s);
    else if (seen.has(s.rev)) { own.push(o); news = true; }
    else if (seen.has(o.rev) && o.id !== shown) own.push(s);
    else own.push(apart(o), s);
  }
  ours.own.forEach((o, i) => {
    if (saved.own.some((s) => s.id === o.id)) return;
    const gone = saved.removed.includes(o.id);
    if (gone && seen.has(o.rev) && o.id !== shown) return;
    // Saved there under another number, as it was being edited when it was removed: it is that one.
    const twin = gone && own.find((x) => sameEngine(x.engine, o.engine));
    if (twin) { renumbered.set(o.id, twin.id); return; }
    news = true;
    // In its place: after the one it follows here.
    const last = ours.own[i - 1]?.id;
    own.splice(own.findIndex((x) => x.id === (renumbered.get(last) ?? last)) + 1, 0, gone ? apart(o) : o);
  });
  // Those neither of the two can read: the other's, and ours that it does not have, unless it could and removed them.
  const known = (x: unknown) => saved.unread.some((s) => sameEntry(s, x)) || [...own.map((o) => o.id), ...removed].includes(numberOf(x) ?? NaN);
  const unread = [...saved.unread, ...ours.unread.filter((x) => !known(x))].slice(0, MAX_UNREAD);
  if (unread.length > saved.unread.length) news = true;
  const same = JSON.stringify(unread) === JSON.stringify(ours.unread) && removed.length === ours.removed.length && own.length === ours.own.length && own.every((o, i) => o === ours.own[i]);
  return { state: same ? ours : { ...ours, own, removed, unread, open: renumbered.get(ours.open ?? NaN) ?? ours.open }, renumbered, news };
}

/** The engine loaded, under the number it has now. */
export const renumber = (ui: Loaded, renumbered: Merged['renumbered']): Loaded => {
  const mine = renumbered.get(ui.mine ?? NaN);
  return mine === undefined ? ui : { ...ui, mine };
};

/** What a tab knows of the notes saved, which all the tabs share. */
export interface Known {
  /** Their text, the last time this tab read or wrote them. */
  text: string | null;
  /** The state of this tab they were brought together with; null before the first time. */
  state: SimpleState | null;
  /** The revisions of engines read or written so far. */
  seen: ReadonlySet<number>;
}
export const firstKnown = (text: string | null, state: SimpleState): Known => ({ text, state: null, seen: new Set(state.own.map((o) => o.rev)) });

/**
 * One step of saving a tab's notes: what another tab has written since (`text`, as saved now) is brought
 * in before writing over it. `write`: what to save, null if nothing; `renumbered`: for the engine loaded.
 */
export function sync(known: Known, text: string | null, on: boolean, state: SimpleState, ui: Loaded): { known: Known; state: SimpleState; write: string | null; renumbered: Merged['renumbered'] } {
  const m = text === known.text ? null : merge(state, parseSimple(text), known.seen, on ? state.open : ui.mine);
  const now = m?.state ?? state;
  const write = state !== known.state || m?.news ? written(now) : null;
  return { known: { text: write ?? text, state: now, seen: new Set([...known.seen, ...now.own.map((o) => o.rev)]) }, state: now, write, renumbered: m?.renumbered ?? new Map() };
}

/** The ids of the visitor's engines that are not in the notes as they are saved, or not as they are now: they last as long as the page. */
export function notSaved(state: SimpleState, text: string | null): number[] {
  const saved = parseSimple(text).own;
  return state.own.filter((o) => !saved.some((s) => s.id === o.id && s.rev === o.rev)).map((o) => o.id);
}

/**
 * Changes to the engine that only count while the complete mode is on: what it left going (a guide, the
 * chat, a file being read) can finish with the simple one on screen.
 */
export const whileComplete = <T>(simple: () => boolean, set: (s: T) => void) => (s: T) => { if (!simple()) set(s); };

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

/** A saved engine, with what was added since from its preset; null if it is not one. `lostEcu`: as in `openSaved`. */
function engineOf(x: unknown, lostEcu: () => void): UiState | null {
  if (!isObject(x) || typeof x.presetId !== 'string' || !Object.hasOwn(PRESETS, x.presetId) || !isObject(x.config)) return null;
  try {
    const s = openSaved({ ...x, extras: isObject(x.extras) ? x.extras : {} } as unknown as UiState, lostEcu);
    if (s && !isPoint(s.config.operating)) s.config.operating = originalEngine(x.presetId).config.operating;
    return s ?? null;
  } catch {
    return null;
  }
}

function parseAbout(s: Record<string, unknown>): AboutLoaded {
  const a = s.applied, k = s.stock;
  return {
    applied: isObject(a) && typeof a.id === 'string' && isPoint(a.from) ? { id: a.id, from: { rpm: a.from.rpm, throttle: a.from.throttle } } : null,
    stock: isObject(k) && typeof k.print === 'string' ? { print: k.print, experiment: typeof k.experiment === 'string' ? k.experiment : null } : null,
    old: typeof s.old === 'string' ? s.old : null,
  };
}

/** An entry that cannot be read but has an engine in it. */
function isUnread(x: unknown): boolean {
  const e = isObject(x) && 'engine' in x ? x.engine : x;
  return isObject(e) && typeof e.presetId === 'string' && isObject(e.config) && JSON.stringify(x).length <= MAX_UNREAD_LENGTH;
}

const parsed = (text: string | null): unknown => { try { return JSON.parse(text ?? 'null'); } catch { return null; } };

/** The notes as they are saved: what could not be read goes back to the list, where a version that can will find it. */
export const written = ({ unread, ...state }: SimpleState): string => JSON.stringify({ ...state, own: [...state.own.map((o) => ({ ...o, engine: toSave(o.engine) })), ...unread] });

/** What was saved of the simple mode. Entry by entry: one that cannot be read does not take the rest with it. */
export function parseSimple(text: string | null): SimpleState {
  const s = parsed(text);
  if (!isObject(s)) return EMPTY;
  const own: OwnEngine[] = [], unread: unknown[] = [];
  let open: number | null = null;
  const list = Array.isArray(s.own) ? (s.own as unknown[]) : [];
  const ids = (x: unknown): number[] => (Array.isArray(x) ? x.filter((n) => Number.isInteger(n)) : []);
  // An entry without a number gets one here, not another's, and the same in every tab that reads it.
  let next = 1 + Math.max(0, ...ids(list.map((o) => isObject(o) && o.id)), ...ids(s.removed));
  list.forEach((o, i) => {
    // Before they had a number, the list was of engines, and `open` a place in it.
    const numbered = isObject(o) && Number.isInteger(o.id) && !own.some((x) => x.id === o.id);
    let ecuLost = isObject(o) && o.ecuLost === true;
    const engine = engineOf(isObject(o) && 'engine' in o ? o.engine : o, () => { ecuLost = true; });
    if (!engine) { if (unread.length < MAX_UNREAD && isUnread(o)) unread.push(o); return; }
    const id = numbered ? ((o as Record<string, unknown>).id as number) : next++;
    if (s.open === (numbered ? id : i)) open = id;
    const stock = isObject(o) && o.stock === true;
    own.push({ id, rev: isObject(o) && Number.isInteger(o.rev) ? (o.rev as number) : 0, engine: stock ? as(engine.presetId, engine) : engine, stock, old: isObject(o) && o.old === true, ...(ecuLost && !stock ? { ecuLost } : {}) });
  });
  return { own, open, removed: ids(s.removed), ...parseAbout(s), unread };
}

/** The mode chosen before; without one, the simple mode only for someone with no engine saved. */
export function startsSimple(chosen: string | null, engineSaved: boolean): boolean {
  return chosen === null ? !engineSaved : chosen === 'simple';
}

export interface Start { on: boolean; state: SimpleState; ui: Loaded; /** The notes as they were saved. */ notes: string | null }

/**
 * How the app opens, from what was saved: the mode chosen, the simple mode's notes and the engine, both
 * as text and as the app reads it (`ui`). The complete mode gets that engine and nothing else. The simple
 * one gets an engine nobody touched as its preset is today, so that a new version of the preset does not
 * turn it into one of the visitor's own. `about`: what was noted of the engine loaded, saved with it. The
 * notes have it too, but there it is of the last tab that wrote them; they count only without the other,
 * or if the engine saved is not the one that is about (a tab of an earlier version saves no `about`).
 */
export function resume(saved: { mode: string | null; notes: string | null; about: string | null; engine: string | null }, ui: Loaded): Start {
  const on = startsSimple(saved.mode, saved.engine !== null), { notes } = saved;
  let state = parseSimple(notes);
  const raw = parsed(saved.engine) as UiState | null;
  if (!raw?.config) return { on, state, ui, notes };
  // What the app filled in as it read it is not a change, of an engine as it comes or of any other.
  const was = print(raw);
  const kept = parsed(saved.about), about = isObject(kept) ? parseAbout(kept) : null;
  if (about && (about.stock?.print === was || about.old === was)) state = { ...state, ...about };
  if (state.old === was) state = { ...state, old: print(ui) };
  if (!state.stock) {
    // Nothing noted of this engine. The simple mode's first notes said at least when one was the visitor's.
    if (on && notes !== null && state.open === null && state.old === null && isCard(ui)) state = { ...state, stock: { print: was, experiment: state.applied?.id ?? null } };
    // Any other cannot be told from one changed by hand: it is kept, as it is.
    else if (notes === null && !isStock(ui)) return { on, state: { ...state, old: print(ui) }, ui, notes };
  }
  if (state.stock?.print !== was) return { on, state, ui, notes };
  const noted = { ...state, stock: { ...state.stock, print: print(ui) } };
  return { on, state: noted, ui: on ? asToday(noted, ui) : ui, notes };
}
