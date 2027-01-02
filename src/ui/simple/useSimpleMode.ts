import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { originalEngine } from '../originalEngine';
import type { Loaded, UiState } from '../params';
import { readStored, store } from '../storage';
import { useBackButton } from './backButton';
import type { Wheel } from './drive';
import { aboutLoaded, asToday, experimentStatus, firstKnown, isOwn, notSaved, ownToLoad, type Removed, remember, removeOwn as takeOff, renumber, resume, runExperiment as putOn, type SimpleState, type Start, sync, toComplete, undoExperiment as takeOffExperiment, undoRemove as putBack, whileComplete } from './simpleState';

const MODE_STORAGE = 'engine-lab-mode';
const STATE_STORAGE = 'engine-lab-simple';
/** What is noted of the engine loaded, saved whenever the app saves that engine. */
const ABOUT_STORAGE = 'engine-lab-simple-engine';

/** The mode, its notes and the engine to open with. `ui`: the engine as the app reads it from `engineStorage`, before it saves it. */
export const startApp = (engineStorage: string, ui: UiState): Start => resume({ mode: readStored(MODE_STORAGE), notes: readStored(STATE_STORAGE), about: readStored(ABOUT_STORAGE), engine: readStored(engineStorage) }, ui);

/**
 * Whether the app shows the simple mode, and what its screen does to the engine loaded, which both
 * modes share.
 */
export function useSimpleMode(start: Start, ui: Loaded, setUi: Dispatch<SetStateAction<Loaded>>, /** Another engine in its place. */ place: (engine: Loaded) => void) {
  const [on, setOn] = useState(start.on);
  const [saved, setSaved] = useState(start.state);
  const [removed, setRemoved] = useState<Removed | null>(null);
  // Brought up to date as it is read, so no render shows the engine loaded against an old memory.
  const { state, own, experiment } = useMemo(() => {
    const state = remember(on, saved, ui);
    return { state, own: on && isOwn(ui, state.applied), experiment: on ? experimentStatus(ui, state.applied) : null };
  }, [on, saved, ui]);
  useEffect(() => { if (state !== saved) setSaved(state); }, [state, saved]);
  useEffect(() => { store(MODE_STORAGE, on ? 'simple' : 'complete'); }, [on]);

  // Every tab of the app saves its notes in the same place. What another one has written is brought in
  // before writing over it, and as it is written, so that no tab loses an engine of another's.
  const [heard, setHeard] = useState(0);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === STATE_STORAGE || e.key === null) setHeard((n) => n + 1); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const known = useRef(firstKnown(start.notes, start.state));
  /** The visitor's engines that the browser could not save, with its storage full or blocked. */
  const [unsaved, setUnsaved] = useState<number[]>([]);
  useEffect(() => {
    const x = sync(known.current, readStored(STATE_STORAGE), on, state, ui);
    known.current = x.known;
    const kept = x.write === null || store(STATE_STORAGE, x.write);
    // Against what is really there: after a failure, the notes of the last time it could.
    if (!kept || unsaved.length) setUnsaved(notSaved(x.state, readStored(STATE_STORAGE)));
    if (x.state !== state) setSaved(x.state);
    if (x.renumbered.size) setUi((s) => renumber(s, x.renumbered));
  }, [state, heard]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only as the engine itself is saved: at any other time the one saved may be another tab's.
  useEffect(() => { store(ABOUT_STORAGE, JSON.stringify(aboutLoaded(state))); }, [ui]); // eslint-disable-line react-hooks/exhaustive-deps

  // The mode as of now, for what finishes later than the render it was started in.
  const onNow = useRef(on);
  /** Changes the engine for the complete mode. */
  const fromComplete = useMemo(() => whileComplete((): boolean => onNow.current, setUi), [setUi]);
  const placeFromComplete = useMemo(() => whileComplete((): boolean => onNow.current, place), [place]);

  /** Driving the engine on screen, in the place of the rest; null while not. */
  const [wheel, drive] = useState<Wheel | null>(null);
  useBackButton(wheel !== null, () => drive(null));

  // The button pressed is gone with its screen: the keyboard and the screen reader go to the title of the new one.
  const title = useRef<HTMLHeadingElement>(null);
  const switched = useRef(false);
  useEffect(() => { if (switched.current) title.current?.focus({ preventScroll: true }); }, [on]);
  const show = useCallback((simple: boolean) => {
    if (simple === onNow.current) return;
    onNow.current = simple;
    switched.current = true;
    setRemoved(null);
    drive(null);
    setOn(simple);
    // From the engine as it is by then: a change may still be on its way.
    setUi((now) => (simple ? asToday(state, now) : toComplete(state, now)));
    window.scrollTo(0, 0);
  }, [setUi, state]);

  const pickEngine = useCallback((id: string) => place(originalEngine(id)), [place]);
  const pickOwn = useCallback((id: number) => { const o = state.own.find((x) => x.id === id); if (o) place(ownToLoad(o)); }, [place, state]);
  const removeOwn = useCallback((id: number) => {
    const x = takeOff(state, id);
    if (!x) return;
    setRemoved(x.removed);
    setSaved(x.state);
    if (x.removed.instead) place(x.removed.instead);
  }, [place, state]);
  const undoRemove = useCallback(() => {
    if (!removed) return;
    const x = putBack(state, removed, ui);
    setSaved(x.state);
    if (x.ui !== ui) place(x.ui);
    setRemoved(null);
  }, [place, state, removed, ui]);

  const put = (x: { state: SimpleState; ui: Loaded } | null, set: (engine: Loaded) => void) => { if (x) { setSaved(x.state); set(x.ui); } };
  // On one of the visitor's own, it starts from the card: another engine.
  const runExperiment = (id: string) => put(putOn(state, ui, id), own ? place : setUi);
  const undoExperiment = () => put(takeOffExperiment(state, ui), setUi);

  return { on, show, title, wheel, drive, fromComplete, placeFromComplete, state, unsaved, own, experiment, removed, pickEngine, pickOwn, removeOwn, undoRemove, runExperiment, undoExperiment };
}
export type SimpleModeState = ReturnType<typeof useSimpleMode>;
