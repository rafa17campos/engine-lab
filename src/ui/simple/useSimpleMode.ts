import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { EXPERIMENTS, experimentAfter } from './experiments';
import { asToday, experimentStatus, follow, isOwn, type Loaded, merge, ownToLoad, parseSimple, type Removed, removeOwn as takeOff, renumber, resume, type SimpleState, type Start, toComplete, track, undoRemove as putBack, whileComplete } from './simpleState';

const MODE_STORAGE = 'engine-lab-mode';
const STATE_STORAGE = 'engine-lab-simple';

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode, or full */ } };

/** The mode, its notes and the engine to open with. `ui`: the engine as the app reads it from `engineStorage`, before it saves it. */
export const startApp = (engineStorage: string, ui: UiState): Start => resume({ mode: read(MODE_STORAGE), notes: read(STATE_STORAGE), engine: read(engineStorage) }, ui);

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
    const state = on ? track(saved, ui) : follow(saved, ui);
    return { state, own: on && isOwn(ui, state.applied), experiment: on ? experimentStatus(ui, state.applied) : null };
  }, [on, saved, ui]);
  useEffect(() => { if (state !== saved) setSaved(state); }, [state, saved]);
  useEffect(() => write(MODE_STORAGE, on ? 'simple' : 'complete'), [on]);

  // Every tab of the app saves its notes in the same place. What another one has written is brought in
  // before writing over it, and as it is written, so that no tab loses an engine of another's.
  const [heard, setHeard] = useState(0);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === STATE_STORAGE || e.key === null) setHeard((n) => n + 1); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  /** What is saved as far as this tab knows, the state it goes with and the revisions read or written so far. */
  const known = useRef({ text: start.notes, state: null as SimpleState | null, seen: new Set(start.state.own.map((o) => o.rev)) });
  useEffect(() => {
    const k = known.current, text = read(STATE_STORAGE);
    const m = text === k.text ? null : merge(state, parseSimple(text), k.seen, on ? state.open : ui.mine);
    const now = m?.state ?? state;
    k.text = text;
    if (state !== k.state || m?.news) write(STATE_STORAGE, k.text = JSON.stringify(now));
    k.state = now;
    for (const o of now.own) k.seen.add(o.rev);
    if (now !== state) setSaved(now);
    if (m?.renumbered.size) setUi((s) => renumber(s, m.renumbered));
  }, [state, heard]); // eslint-disable-line react-hooks/exhaustive-deps

  // The mode as of now, for what finishes later than the render it was started in.
  const onNow = useRef(on);
  /** Changes the engine for the complete mode. */
  const fromComplete = useMemo(() => whileComplete((): boolean => onNow.current, setUi), [setUi]);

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
    // From the engine as it is by then: a change may still be on its way.
    setUi((now) => (simple ? asToday(state, now) : toComplete(state, now)));
    window.scrollTo(0, 0);
  }, [setUi, state]);

  const pickEngine = useCallback((id: string) => setUi(originalEngine(id)), [setUi]);
  const pickOwn = useCallback((id: number) => { const o = state.own.find((x) => x.id === id); if (o) setUi(ownToLoad(o)); }, [setUi, state]);
  const removeOwn = useCallback((id: number) => {
    const x = takeOff(state, id);
    if (!x) return;
    setRemoved(x.removed);
    setSaved(x.state);
    if (x.removed.instead) setUi(x.removed.instead);
  }, [setUi, state]);
  const undoRemove = useCallback(() => {
    if (!removed) return;
    const x = putBack(state, removed, ui);
    setSaved(x.state);
    setUi(x.ui);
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
