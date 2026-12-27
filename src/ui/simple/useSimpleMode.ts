import { useCallback, useEffect, useMemo, useState } from 'react';
import { PRESETS } from '../../core/engines/presets';
import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { mergeConfig } from '../savedEngine';
import { EXPERIMENTS, experimentAfter } from './experiments';
import { EMPTY, experimentStatus, isOwn, SimpleState, track } from './simpleState';

const MODE_STORAGE = 'engine-lab-mode';
const STATE_STORAGE = 'engine-lab-simple';

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode, or full */ } };

/** The mode chosen before; without one, the simple mode only for someone with no engine saved. */
export function startsSimple(chosen: string | null, engineSaved: boolean): boolean {
  return chosen === null ? !engineSaved : chosen === 'simple';
}

function loadSimple(): SimpleState {
  try {
    const s = JSON.parse(read(STATE_STORAGE) ?? 'null') as SimpleState | null;
    if (!s) return EMPTY;
    // Fields added since they were saved take the preset's values, as with the engine loaded.
    const own = (s.own ?? []).filter((x) => x.config && x.extras && PRESETS[x.presetId]).map((x) => ({ ...x, config: mergeConfig(PRESETS[x.presetId], x.config) }));
    return { own, open: s.open !== null && own[s.open] ? s.open : null, applied: s.applied ?? null };
  } catch {
    return EMPTY;
  }
}

/**
 * Whether the app shows the simple mode, and what its screen does to the engine loaded, which both
 * modes share. `engineStorage`: where the app saves that engine; looked at once, before it does.
 */
export function useSimpleMode(ui: UiState, setUi: (s: UiState) => void, engineStorage: string) {
  const [on, setOn] = useState(() => startsSimple(read(MODE_STORAGE), read(engineStorage) !== null));
  const [saved, setSaved] = useState(loadSimple);
  // Brought up to date as it is read, so no render shows the engine loaded against an old memory.
  const state = useMemo(() => (on ? track(saved, ui) : saved), [on, saved, ui]);
  useEffect(() => { if (state !== saved) setSaved(state); }, [state, saved]);
  useEffect(() => write(MODE_STORAGE, on ? 'simple' : 'complete'), [on]);
  useEffect(() => write(STATE_STORAGE, JSON.stringify(state)), [state]);

  const show = useCallback((simple: boolean) => { setOn(simple); window.scrollTo(0, 0); }, []);
  const pickEngine = useCallback((id: string) => setUi(originalEngine(id)), [setUi]);
  const pickOwn = useCallback((i: number) => setUi(state.own[i]), [setUi, state]);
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

  return { on, show, state, own: isOwn(ui, state.applied), experiment: experimentStatus(ui, state.applied), pickEngine, pickOwn, runExperiment, undoExperiment };
}
export type SimpleModeState = ReturnType<typeof useSimpleMode>;
