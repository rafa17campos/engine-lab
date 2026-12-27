import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import i18n from './i18n';
import { isQuick, usePrecision } from './precision';
import { EngineConfig } from '../core/config';
import { LadderStep } from '../core/ideal';
import { CycleResult, SettleLog } from '../core/simulator';
import { SettledStates } from './settledStates';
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

/** Why something could not be computed. `unloaded`: its worker could not even load (no network, a new version just published). */
export interface Failure { message: string; unloaded?: boolean }

/** A worker for the jobs below. `onFail`: it did not load or broke outside a job, so nothing more will come out of it. */
function makeWorker(onFail: (message: string, unloaded: boolean) => void) {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  w.addEventListener('message', (ev) => {
    if (ev.data?.kind !== 'backend' || ev.data.name === backend) return;
    backend = ev.data.name;
    backendListeners.forEach((cb) => cb());
  });
  w.addEventListener('error', (ev) => onFail(ev.message || i18n.t('app.workerFailed'), !ev.message));
  return w;
}

/** A worker that runs one job at a time; a new job cancels the previous one. */
function useJobWorker() {
  const worker = useRef<Worker | null>(null);
  const seq = useRef(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** Where the job running sends what comes out of it. */
  const listener = useRef<(m: any) => void>(() => {});

  useEffect(() => () => worker.current?.terminate(), []);

  const run = useCallback((req: Req, onMessage: (m: any) => void) => {
    if (busyRef.current && worker.current) {
      worker.current.terminate();
      worker.current = null;
    }
    const id = ++seq.current;
    listener.current = onMessage;
    if (!worker.current) {
      const w = makeWorker((message, unloaded) => {
        if (worker.current !== w) return;
        w.terminate();
        worker.current = null;
        if (!busyRef.current) return;
        busyRef.current = false;
        setBusy(false);
        listener.current({ id: seq.current, kind: 'error', message, unloaded });
      });
      worker.current = w;
    }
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
  const settled = useRef(new SettledStates<number>()).current;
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
      const failed = (message: string) => { if (workers.current === pool) { cancel(); onError(message); } };
      const pool: Worker[] = Array.from({ length: Math.min(POOL_SIZE, chunks.length) }, () => makeWorker(failed));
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
        w.postMessage({ id: next++, kind: 'sweep', config, rpms: chunk, quick, from: chunk.map((rpm) => settled.from(config, rpm, quick)) });
      };
      pool.forEach((w) => {
        w.onmessage = (ev) => {
          if (workers.current !== pool) return;
          const m = ev.data;
          if (m.kind === 'backend') return;
          if (m.kind === 'progress') {
            results.push(m.point);
            settled.keep(config, m.point.rpm, quick, m.state);
            onPoint(m.point, m.sound);
          } else if (m.kind === 'error') failed(m.message);
          else {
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
      const failed = (message: string) => { if (workers.current === pool) { cancel(); onError(message); } };
      const pool: Worker[] = Array.from({ length: Math.min(size, requests.length) }, () => makeWorker(failed));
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
          if (m.kind === 'error') { failed(m.message); return; }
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
  /** Computed from nothing, not from where the last one settled. */
  fresh: boolean;
  /** Checked with the full model: the quick result it replaced, to show how far it was. */
  previous?: CycleResult;
}

export interface LivePoint {
  config: EngineConfig;
  settling: SettleLog;
  /** Time spent on it so far, s. */
  seconds: number;
}

const referenceKey = (config: EngineConfig, quick: boolean, fresh: boolean) => `${quick ? 'quick' : 'full'}${fresh ? ' fresh' : ''} ${JSON.stringify(config)}`;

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
  const [error, setError] = useState<Failure | null>(null);
  /** The point being computed, cycle by cycle, while it takes a while. */
  const [live, setLive] = useState<LivePoint | null>(null);

  /** Where the last quick point settled: the next one, and the reference engine, start there. */
  const settled = useRef(new SettledStates<'point'>()).current;

  const runPoint = useCallback(
    /**
     * `quick` false: this one with the full model whatever the app's mode (to check a quick result).
     * `fresh`: from nothing and not from the last one, for figures to compare to the last digit.
     */
    (config: EngineConfig, quick = isQuick(), fresh = false) => {
      setLive(null);
      point.run({ kind: 'point', config, quick, from: fresh ? undefined : settled.from(config, 'point', quick) }, (m) => {
        if (m.kind === 'progress') { setLive({ config, settling: m.settling, seconds: m.seconds }); return; }
        setLive(null);
        settled.keep(config, 'point', quick, m.state);
        if (m.kind === 'error') setError({ message: m.message, unloaded: m.unloaded });
        else { setError(null); setOutput((prev) => ({ result: m.result, ladder: m.ladder, config, quick, fresh, previous: prev && JSON.stringify(prev.config) === JSON.stringify(config) && prev.quick && !quick ? prev.result : undefined })); }
      });
    },
    [point.run],
  );

  const cancelPoint = useCallback(() => { point.cancel(); setLive(null); }, [point.cancel]);

  // The reference engine at the current operating point, cached by the mode it was computed in and config.
  const [references, setReferences] = useState<Record<string, CycleResult>>({});
  const [precision] = usePrecision();
  const [referenceErrors, setReferenceErrors] = useState<Record<string, Failure>>({});
  /** Time spent on a `fresh` one so far, s. */
  const [referenceSeconds, setReferenceSeconds] = useState(0);
  /** `quick` and `fresh` as in `runPoint`. */
  const referenceFor = (config: EngineConfig, quick = precision === 'quick', fresh = false): CycleResult | undefined => references[referenceKey(config, quick, fresh)];
  const referenceError = (config: EngineConfig, quick: boolean, fresh: boolean): Failure | undefined => referenceErrors[referenceKey(config, quick, fresh)];
  const runReference = useCallback(
    (config: EngineConfig, quick = isQuick(), fresh = false) => {
      const key = referenceKey(config, quick, fresh);
      setReferenceSeconds(0);
      setReferenceErrors(({ [key]: _, ...others }) => others);
      // A fresh one is computed as the point it is compared with: with as long to settle, and it can be stopped.
      reference.run(fresh ? { kind: 'point', config, quick } : { kind: 'result', config, quick, from: settled.from(config, 'point', quick) }, (m) => {
        if (m.kind === 'progress') { setReferenceSeconds(m.seconds); return; }
        setReferenceSeconds(0);
        if (m.kind === 'error') setReferenceErrors((r) => ({ ...r, [key]: { message: m.message, unloaded: m.unloaded } }));
        else setReferences((r) => ({ ...r, [key]: { ...m.result, trace: undefined } }));
      });
    },
    [reference.run],
  );
  const cancelReference = useCallback(() => { reference.cancel(); setReferenceSeconds(0); }, [reference.cancel]);

  return { output, error, live, runPoint, stopPoint: point.stop, cancelPoint, pointBusy: point.busy, analysis, sweep, drive, prep, learn, doctor, repair, design, chat, sound, road, calibrate, references, referenceErrors, referenceFor, runReference, referenceBusy: reference.busy, referenceError, referenceSeconds, stopReference: reference.stop, cancelReference };
}
