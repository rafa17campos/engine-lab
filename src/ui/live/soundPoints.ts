import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineConfig } from '../../core/config';
import type { EngineMap } from '../../core/engineMap';
import type { SoundPoint } from '../sound';
import type { useSimulation } from '../useSimulation';

type Pool = ReturnType<typeof useSimulation>['sound'];

/** Full-pedal cycles of the last engine listened to: they take the full model a while, once per engine. */
let kept: { key: string; points: SoundPoint[] } | null = null;
export const keptSoundPoints = (key: string): SoundPoint[] | null => (kept?.key === key ? kept.points : null);

export interface SoundPointsJob {
  progress(done: number, total: number): void;
  done(points: SoundPoint[]): void;
  /** No cycle came out, or the full model said why. */
  failed(message?: string): void;
}

/** Compute and keep an engine's full-pedal cycles at its map's speeds, on the worker pool. */
export function makeSoundPoints(run: Pool['run'], engine: EngineConfig, map: EngineMap, job: SoundPointsJob) {
  const rpms = [...new Set(map.rpms)].sort((a, b) => a - b);
  const got: SoundPoint[] = [];
  job.progress(0, rpms.length);
  run(
    rpms.map((rpm) => ({ kind: 'soundPoint' as const, config: engine, rpm })),
    (_i, m) => { if (m.sound) got.push(m.sound); job.progress(got.length, rpms.length); },
    () => {
      if (!got.length) { job.failed(); return; }
      got.sort((a, b) => a.rpm - b.rpm);
      kept = { key: map.key, points: got };
      job.done(got);
    },
    (message) => job.failed(message),
  );
}

/** What the driving panel needs to be heard: the engine's exhaust pulses, or how far they have got. */
export interface LiveSoundSource {
  points: SoundPoint[] | null;
  preparing: { done: number; total: number } | null;
  failed: boolean;
  prepare(): void;
}

/** The exhaust pulses of a mapped engine, from full-pedal cycles of the full model on the worker pool. */
export function useLiveSound(pool: Pool, engine: EngineConfig, map: EngineMap | null): LiveSoundSource {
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
    running.current = true;
    setFailed(false);
    const end = (points: SoundPoint[] | null) => {
      running.current = false;
      setPreparing(null);
      setPoints(points);
      setFailed(!points);
    };
    makeSoundPoints(run, engine, map, { progress: (done, total) => setPreparing({ done, total }), done: end, failed: () => end(null) });
  }, [run, engine, map, key]);

  return { points, preparing, failed, prepare };
}
