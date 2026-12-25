import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isQuick, usePrecision } from './precision';
import { EngineConfig, firingOffsets } from '../core/config';
import { LadderStep } from '../core/ideal';
import { CycleResult, SettleLog, WarmStart } from '../core/simulator';
import type { SoundPoint } from './sound';
import type { WorkerRequest } from './worker';

type Req = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

/** Which simulator the workers run ('wasm' = Rust, 'ts' = TypeScript), as they report it. */
let backend: 'wasm' | 'ts' | undefined;
const backendListeners = new Set<() => void>();

export function useBackend(): 'wasm' | 'ts' | undefined {
  return useSyncExternalStore(
    (cb) => { backendListeners.add(cb); return () => backendListeners.delete(cb); },
    () => backend,
  );
}

function makeWorker() {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  w.addEventListener('message', (ev) => {
    if (ev.data?.kind !== 'backend' || ev.data.name === backend) return;
    backend = ev.data.name;
    backendListeners.forEach((cb) => cb());
  });
  return w;
}

/** A worker that runs one job at a time; a new job cancels the previous one. */
function useJobWorker() {
  const worker = useRef<Worker | null>(null);
  const seq = useRef(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => () => worker.current?.terminate(), []);

  const run = useCallback((req: Req, onMessage: (m: any) => void) => {
    if (busyRef.current && worker.current) {
      worker.current.terminate();
      worker.current = null;
    }
    if (!worker.current) worker.current = makeWorker();
    const id = ++seq.current;
    setBusy(true);
    busyRef.current = true;
    worker.current.onmessage = (ev) => {
      if (ev.data.id !== id) return;
      if (ev.data.kind !== 'progress') { setBusy(false); busyRef.current = false; }
      onMessage(ev.data);
    };
    // Quick or full as the app is set when the job starts, unless the request says.
    worker.current.postMessage({ quick: isQuick(), ...req, id });
  }, []);

  const cancel = useCallback(() => {
    if (!busyRef.current) return;
    worker.current?.terminate();
    worker.current = null;
    busyRef.current = false;
    setBusy(false);
  }, []);

  /** Ask the job running to stop where it is and answer with what it has (the point). */
  const stop = useCallback(() => {
    if (busyRef.current) worker.current?.postMessage({ kind: 'stop', id: seq.current });
  }, []);

  return { run, busy, cancel, stop };
}

/**
 * Engines close enough for one to start from the state another settled in: the same one, changed or
 * not, with each cylinder at the same point of its cycle.
 */
const sameEngine = (e: EngineConfig) => [e.name, e.cylinders.count, e.fuel.id, ...firingOffsets(e)].join(' ');

/** How many workers a parallel sweep may use: all cores but one, at most 8. */
export const POOL_SIZE = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
/** Calibration runs for many minutes: it leaves two cores free so the rest of the app and the machine stay responsive. */
export const CALIBRATION_POOL_SIZE = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2));

/**
 * A pool of workers for the dyno sweep. The rpm list is cut into contiguous
 * chunks (each chunk keeps its warm start from one point to the next); idle
 * workers take the next chunk. A new sweep cancels the one running.
 */
function useSweepPool() {
  const workers = useRef<Worker[]>([]);
  /** Where each speed settled in the last quick sweeps of an engine: the next one starts there. */
  const settled = useRef<{ engine: string; states: Map<number, WarmStart> }>({ engine: '', states: new Map() });
  const [busy, setBusy] = useState(false);

  const cancel = useCallback(() => {
    workers.current.forEach((w) => w.terminate());
    workers.current = [];
    setBusy(false);
  }, []);
  useEffect(() => cancel, [cancel]);

  const run = useCallback(
    (config: EngineConfig, rpms: number[], onPoint: (r: CycleResult, sound?: SoundPoint) => void, onDone: (results: CycleResult[]) => void, onError: (msg: string) => void, quickRun = isQuick()) => {
      cancel();
      // Chunks of about a third of a worker's share: enough to balance the load,
      // long enough that the warm start pays off.
      const size = Math.max(3, Math.ceil(rpms.length / POOL_SIZE));
      const chunks: number[][] = [];
      for (let i = 0; i < rpms.length; i += size) chunks.push(rpms.slice(i, i + size));
      const results: CycleResult[] = [];
      let next = 0;
      let running = 0;
      setBusy(true);
      const quick = quickRun;
      if (settled.current.engine !== sameEngine(config)) settled.current = { engine: sameEngine(config), states: new Map() };
      const { states } = settled.current;
      const pool = Array.from({ length: Math.min(POOL_SIZE, chunks.length) }, () => makeWorker());
      workers.current = pool;
      const feed = (w: Worker) => {
        if (next >= chunks.length) {
          w.terminate();
          if (running === 0) {
            workers.current = [];
            setBusy(false);
            onDone(results.sort((a, b) => a.rpm - b.rpm));
          }
          return;
        }
        running++;
        const chunk = chunks[next];
        w.postMessage({ id: next++, kind: 'sweep', config, rpms: chunk, quick, from: quick ? chunk.map((rpm) => states.get(rpm)) : undefined });
      };
      pool.forEach((w) => {
        w.onmessage = (ev) => {
          if (workers.current !== pool) return;
          const m = ev.data;
          if (m.kind === 'backend') return;
          if (m.kind === 'progress') {
            results.push(m.point);
            if (m.state) states.set(m.point.rpm, m.state);
            else if (quick) states.delete(m.point.rpm);
            onPoint(m.point, m.sound);
          } else if (m.kind === 'error') {
            cancel();
            onError(m.message);
          } else {
            running--;
            feed(w);
          }
        };
        feed(w);
      });
    },
    [cancel],
  );

  return { run, cancel, busy };
}

/**
 * A pool of workers for a list of independent jobs (the engine map's learning): idle
 * workers take the next job. A new run cancels the one running.
 */
function useJobPool(size = POOL_SIZE) {
  const workers = useRef<Worker[]>([]);
  const [busy, setBusy] = useState(false);

  const cancel = useCallback(() => {
    workers.current.forEach((w) => w.terminate());
    workers.current = [];
    setBusy(false);
  }, []);
  useEffect(() => cancel, [cancel]);

  const run = useCallback(
    (requests: Req[], onResult: (i: number, m: any) => void, onDone: () => void, onError: (msg: string) => void, onProgress?: (i: number, m: any) => void) => {
      cancel();
      if (!requests.length) { onDone(); return; }
      let next = 0;
      let running = 0;
      setBusy(true);
      const quick = isQuick();
      const pool = Array.from({ length: Math.min(size, requests.length) }, () => makeWorker());
      workers.current = pool;
      const feed = (w: Worker) => {
        if (next >= requests.length) {
          w.terminate();
          if (running === 0) {
            workers.current = [];
            setBusy(false);
            onDone();
          }
          return;
        }
        running++;
        const i = next++;
        w.postMessage({ quick, ...requests[i], id: i });
      };
      pool.forEach((w) => {
        w.onmessage = (ev) => {
          if (workers.current !== pool) return;
          const m = ev.data;
          if (m.kind === 'backend') return;
          if (m.kind === 'progress') { onProgress?.(m.id, m); return; }
          if (m.kind === 'error') {
            cancel();
            onError(m.message);
            return;
          }
          running--;
          onResult(m.id, m);
          feed(w);
        };
        feed(w);
      });
    },
    [cancel, size],
  );

  return { run, cancel, busy };
}

export interface PointOutput {
  result: CycleResult;
  ladder: LadderStep[];
  /** The config this result was computed for. */
  config: EngineConfig;
  /** Settled to the quick mode's looser tolerance. */
  quick: boolean;
  /** Checked with the full model: the quick result it replaced, to show how far it was. */
  previous?: CycleResult;
}

export interface LivePoint {
  config: EngineConfig;
  settling: SettleLog;
  /** Time spent on it so far, s. */
  seconds: number;
}

export function useSimulation() {
  const point = useJobWorker();
  const analysis = useJobWorker();
  const reference = useJobWorker();
  const sweep = useSweepPool();
  const drive = useJobWorker();
  const learn = useJobPool();
  /** Preparation of the road test (full-pedal sweep for the change points), across the pool. */
  const prep = useJobPool();
  /** Diagnosis: full-pedal points across the speed range, across the pool. */
  const doctor = useJobPool();
  const repair = useJobPool();
  const design = useJobPool();
  const chat = useJobPool();
  const sound = useJobPool();
  const road = useJobWorker();
  /** ECU calibration: boost by rpm, then cells, across the pool. */
  const calibrate = useJobPool(CALIBRATION_POOL_SIZE);
  const [output, setOutput] = useState<PointOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The point being computed, cycle by cycle, while it takes a while. */
  const [live, setLive] = useState<LivePoint | null>(null);

  /** Where the last quick point settled: the next one, and the reference engine, start there. */
  const settled = useRef<{ engine: string; state?: WarmStart }>({ engine: '' });
  const settledFor = (config: EngineConfig) => (settled.current.engine === sameEngine(config) ? settled.current.state : undefined);

  const runPoint = useCallback(
    /** `quick` false: this one with the full model whatever the app's mode (to check a quick result). */
    (config: EngineConfig, quick = isQuick()) => {
      setLive(null);
      point.run({ kind: 'point', config, quick, from: quick ? settledFor(config) : undefined }, (m) => {
        if (m.kind === 'progress') { setLive({ config, settling: m.settling, seconds: m.seconds }); return; }
        setLive(null);
        if (quick) settled.current = { engine: sameEngine(config), state: m.state };
        if (m.kind === 'error') setError(m.message);
        else { setError(null); setOutput((prev) => ({ result: m.result, ladder: m.ladder, config, quick, previous: prev && JSON.stringify(prev.config) === JSON.stringify(config) && prev.quick && !quick ? prev.result : undefined })); }
      });
    },
    [point.run],
  );

  // The reference engine at the current operating point, cached by config.
  const [references, setReferences] = useState<Record<string, CycleResult>>({});
  // The reference results go with the mode they were computed in.
  const [precision] = usePrecision();
  useEffect(() => setReferences({}), [precision]);
  const runReference = useCallback(
    (config: EngineConfig) => {
      const key = JSON.stringify(config);
      reference.run({ kind: 'result', config, from: isQuick() ? settledFor(config) : undefined }, (m) => {
        if (m.kind === 'result') setReferences((r) => ({ ...r, [key]: m.result }));
      });
    },
    [reference.run],
  );

  return { output, error, live, runPoint, stopPoint: point.stop, pointBusy: point.busy, analysis, sweep, drive, prep, learn, doctor, repair, design, chat, sound, road, calibrate, references, runReference, referenceBusy: reference.busy };
}
