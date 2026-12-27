import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineConfig } from '../../core/config';
import type { EngineMap } from '../../core/engineMap';
import type { SoundPoint } from '../sound';
import type { useSimulation } from '../useSimulation';

/** Full-pedal cycles of the last engine listened to: they take the full model a while, once per engine. */
let kept: { key: string; points: SoundPoint[] } | null = null;
export const keptSoundPoints = (key: string): SoundPoint[] | null => (kept?.key === key ? kept.points : null);
export const keepSoundPoints = (key: string, points: SoundPoint[]) => { kept = { key, points }; };

/** What the driving panel needs to be heard: the engine's exhaust pulses, or how far they have got. */
export interface LiveSoundSource {
  points: SoundPoint[] | null;
  preparing: { done: number; total: number } | null;
  failed: boolean;
  prepare(): void;
}

/** The exhaust pulses of a mapped engine, from full-pedal cycles of the full model on the worker pool. */
export function useLiveSound(pool: ReturnType<typeof useSimulation>['sound'], engine: EngineConfig, map: EngineMap | null): LiveSoundSource {
  const key = map?.key ?? '';
  const [points, setPoints] = useState<SoundPoint[] | null>(() => keptSoundPoints(key));
  const [preparing, setPreparing] = useState<LiveSoundSource['preparing']>(null);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);

  const { run, cancel } = pool;
  useEffect(() => {
    setPoints(keptSoundPoints(key));
    setFailed(false);
    setPreparing(null);
    // Another engine, or the tab closed: what was being computed is of no use.
    return () => { if (running.current) { running.current = false; cancel(); } };
  }, [key, cancel]);

  const prepare = useCallback(() => {
    if (!map || running.current || keptSoundPoints(key)) return;
    const rpms = [...new Set(map.rpms)].sort((a, b) => a - b);
    const got: SoundPoint[] = [];
    running.current = true;
    setFailed(false);
    setPreparing({ done: 0, total: rpms.length });
    const end = (ok: boolean) => {
      running.current = false;
      setPreparing(null);
      setFailed(!ok);
    };
    run(
      rpms.map((rpm) => ({ kind: 'soundPoint' as const, config: engine, rpm })),
      (_i, m) => { if (m.sound) got.push(m.sound); setPreparing({ done: got.length, total: rpms.length }); },
      () => {
        if (!got.length) { end(false); return; }
        got.sort((a, b) => a.rpm - b.rpm);
        keepSoundPoints(key, got);
        setPoints(got);
        end(true);
      },
      () => end(false),
    );
  }, [run, engine, map, key]);

  return { points, preparing, failed, prepare };
}
