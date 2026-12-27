import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { SIMPLE_ENGINES } from './engines';
import { EXPERIMENTS, experimentAfter } from './experiments';
import { asToday, experimentStatus, isOwn, type Loaded, note, type OwnEngine, ownToLoad, resume, type Start, toComplete, track } from './simpleState';

const MODE_STORAGE = 'engine-lab-mode';
const STATE_STORAGE = 'engine-lab-simple';

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode, or full */ } };

/** The mode, its notes and the engine to open with. `ui`: the engine as the app reads it from `engineStorage`, before it saves it. */
export const startApp = (engineStorage: string, ui: UiState): Start => resume({ mode: read(MODE_STORAGE), notes: read(STATE_STORAGE), engine: read(engineStorage) }, ui);

/** One of the visitor's own taken off the list, and where it was. */
export interface Removed { entry: OwnEngine; at: number; /** What went on screen instead, if it was the one there. */ instead: Loaded | null }

/**
 * Whether the app shows the simple mode, and what its screen does to the engine loaded, which both
 * modes share.
 */
export function useSimpleMode(start: Start, ui: Loaded, setUi: Dispatch<SetStateAction<Loaded>>) {
  const [on, setOn] = useState(start.on);
  const [saved, setSaved] = useState(start.state);
  const [removed, setRemoved] = useState<Removed | null>(null);
  // Brought up to date as it is read, so no render shows the engine loaded against an old memory.
  const { state, own, experiment } = useMemo(() => {
    const state = on ? track(saved, ui) : note(saved, ui);
    return { state, own: on && isOwn(ui, state.applied), experiment: on ? experimentStatus(ui, state.applied) : null };
  }, [on, saved, ui]);
  useEffect(() => { if (state !== saved) setSaved(state); }, [state, saved]);
  useEffect(() => write(MODE_STORAGE, on ? 'simple' : 'complete'), [on]);
  useEffect(() => write(STATE_STORAGE, JSON.stringify(state)), [state]);

  // The mode as of now, for what finishes later than the render it was started in.
  const onNow = useRef(on);
  /** Changes the engine for the complete mode: what it left going (a guide, the chat, a file) no longer can once this one is on. */
  const fromComplete = useCallback((s: SetStateAction<Loaded>) => { if (!onNow.current) setUi(s); }, [setUi]);

  // The button pressed is gone with its screen: the keyboard and the screen reader go to the title of the new one.
  const title = useRef<HTMLHeadingElement>(null);
  const switched = useRef(false);
  useEffect(() => { if (switched.current) title.current?.focus({ preventScroll: true }); }, [on]);
  const show = useCallback((simple: boolean) => {
    if (simple === onNow.current) return;
    onNow.current = simple;
    switched.current = true;
    setRemoved(null);
    setOn(simple);
    setUi(simple ? asToday(state, ui) : toComplete(state, ui));
    window.scrollTo(0, 0);
  }, [setUi, state, ui]);

  const pickEngine = useCallback((id: string) => setUi(originalEngine(id)), [setUi]);
  const pickOwn = useCallback((id: number) => { const o = state.own.find((x) => x.id === id); if (o) setUi(ownToLoad(o)); }, [setUi, state]);
  const removeOwn = useCallback((id: number) => {
    const at = state.own.findIndex((o) => o.id === id), entry = state.own[at];
    if (!entry) return;
    const instead = state.open === id ? originalEngine(SIMPLE_ENGINES.find((e) => e.id === entry.engine.presetId)?.id ?? SIMPLE_ENGINES[0].id) : null;
    setRemoved({ entry, at, instead });
    setSaved({ ...state, own: state.own.filter((o) => o.id !== id), open: instead ? null : state.open });
    if (instead) setUi(instead);
  }, [setUi, state]);
  const undoRemove = useCallback(() => {
    if (!removed) return;
    const own = [...state.own];
    own.splice(removed.at, 0, removed.entry);
    setSaved({ ...state, own });
    // Back on screen too, unless something else has been done since.
    if (removed.instead === ui) setUi(ownToLoad(removed.entry));
    setRemoved(null);
  }, [setUi, state, removed, ui]);

  const runExperiment = useCallback((id: string) => {
    const x = EXPERIMENTS[ui.presetId].find((e) => e.id === id)!;
    setSaved({ ...state, applied: { id, from: state.applied?.from ?? ui.config.operating } });
    setUi(experimentAfter(ui.presetId, x));
  }, [setUi, state, ui]);
  /** Takes the experiment's change off and goes back to where the engine was running. */
  const undoExperiment = useCallback(() => {
    if (!state.applied) return;
    const s = originalEngine(ui.presetId);
    s.config.operating = { ...state.applied.from };
    setSaved({ ...state, applied: null });
    setUi(s);
  }, [setUi, state, ui.presetId]);

  return { on, show, title, fromComplete, state, own, experiment, removed, pickEngine, pickOwn, removeOwn, undoRemove, runExperiment, undoExperiment };
}
export type SimpleModeState = ReturnType<typeof useSimpleMode>;
