/// <reference lib="webworker" />
import { dynoSweep, handOn, pedalStep, runPoint, sparkSweep } from '../core/analysis';
import { drive, DriveSpec, fullLoadTorque } from '../core/drive';
import { cloneConfig, EngineConfig } from '../core/config';
import { lossLadder } from '../core/ideal';
import { backendName, createSimulator, withQuick } from '../core/backend';
import type { WarmStart } from '../core/simulator';
import { POINT_MAX_CYCLES } from '../core/settling';
import { calibrateBoost, calibrateCell, CalibrationGoal, checkCell } from '../core/calibrate';
import { initWasm } from '../core/wasmSim';
import wasmUrl from '../core/wasm/engine_core.wasm?url';
import { soundPoint } from './sound';
import { EngineMap, MapJob, runMapJob } from '../core/engineMap';
import { Vehicle } from '../core/drive';
import { buildRoute, RouteSpec } from '../core/routes';
import { SHIFT_STRATEGIES, simulateRoad } from '../core/roadSim';

/**
 * Every request may say quick (the app's quick mode) or not; maps, drive, lag, road and the ECU
 * calibration always run full. `from`: in the quick mode, the state of an earlier result to start
 * from (a sweep's, by speed); the full model never starts from one.
 */
export type WorkerRequest = WorkerJob & { quick?: boolean };
type WorkerJob =
  | { id: number; kind: 'point'; config: EngineConfig; from?: WarmStart }
  | { id: number; kind: 'stop' }
  | { id: number; kind: 'calBoost'; config: EngineConfig; rpm: number; goal: CalibrationGoal }
  | { id: number; kind: 'calCell'; config: EngineConfig; rpm: number; pedal: number; goal: CalibrationGoal }
  | { id: number; kind: 'calCheck'; config: EngineConfig; rpm: number; pedal: number; goal: CalibrationGoal }
  | { id: number; kind: 'result'; config: EngineConfig; from?: WarmStart }
  | { id: number; kind: 'sweep'; config: EngineConfig; rpms: number[]; from?: (WarmStart | undefined)[] }
  | { id: number; kind: 'spark'; config: EngineConfig; advances: number[] }
  | { id: number; kind: 'lag'; config: EngineConfig; from: number; seconds: number }
  | { id: number; kind: 'drive'; config: EngineConfig; spec: DriveSpec }
  | { id: number; kind: 'fullLoad'; config: EngineConfig; rpm: number }
  | { id: number; kind: 'diagPoint'; config: EngineConfig; rpm: number; /** Default 1: full pedal. */ throttle?: number }
  | { id: number; kind: 'mapJob'; config: EngineConfig; job: MapJob }
  | { id: number; kind: 'soundPoint'; config: EngineConfig; rpm: number }
  | { id: number; kind: 'road'; config: EngineConfig; map: EngineMap; vehicle: Vehicle; route: RouteSpec };

const post = (m: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

// The Rust simulator; if it cannot load, the TypeScript one runs (same numbers, slower).
const ready = initWasm(wasmUrl)
  .catch((err) => console.warn('engine-core wasm unavailable, using the TypeScript simulator', err))
  .then(() => post({ id: -1, kind: 'backend', name: backendName() }));

/** Jobs asked to stop where they are (the point being computed). */
const stopAsked = new Set<number>();

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  await ready;
  const req = ev.data;
  if (req.kind === 'stop') { stopAsked.add(req.id); return; }
  try {
    if (req.kind === 'point') {
      // A slow point (a turbo settling, or one that never does) reports how it goes and
      // keeps going, past the usual cycle limit, until it settles or the user stops it. It
      // runs a cycle at a time and lets messages in every so often, so a stop gets through.
      let sent = performance.now();
      const t0 = sent;
      const sim = withQuick(req.quick, () => createSimulator(req.config, {
        trace: true,
        maxCycles: POINT_MAX_CYCLES,
        warmStart: req.quick ? req.from : undefined,
        onCycle: (log) => {
          const now = performance.now();
          if (now - sent < 300) return;
          sent = now;
          post({ id: req.id, kind: 'progress', settling: log, seconds: (now - t0) / 1000 });
        },
      }));
      let result, state;
      try {
        sim.beginRun();
        let slice = performance.now();
        while (!sim.advanceRun(1)) {
          if (performance.now() - slice < 500) continue;
          await new Promise((r) => setTimeout(r, 0));
          slice = performance.now();
          if (stopAsked.has(req.id)) break;
        }
        stopAsked.delete(req.id);
        result = sim.finishRun();
        state = req.quick ? handOn(result, sim.stateSnapshot()) : undefined;
      } finally {
        sim.free?.();
      }
      const ladder = lossLadder(req.config, result);
      post({ id: req.id, kind: 'point', result, ladder, state });
    } else if (req.kind === 'calBoost') {
      post({ id: req.id, kind: 'calBoost', boost: calibrateBoost(req.config, req.rpm, req.goal) });
    } else if (req.kind === 'calCell') {
      post({ id: req.id, kind: 'calCell', cell: calibrateCell(req.config, req.rpm, req.pedal, req.goal) });
    } else if (req.kind === 'calCheck') {
      post({ id: req.id, kind: 'calCheck', outcome: checkCell(req.config, req.rpm, req.pedal, req.goal) });
    } else if (req.kind === 'result') {
      const warmStart = req.quick ? req.from : undefined;
      post({ id: req.id, kind: 'result', result: withQuick(req.quick, () => runPoint(req.config, { trace: false, warmStart })).result });
    } else if (req.kind === 'sweep') {
      const results = withQuick(req.quick, () => dynoSweep(
        req.config,
        req.rpms,
        (r, i, state) => post({ id: req.id, kind: 'progress', done: i + 1, point: { ...r, trace: undefined }, sound: soundPoint(r), state: req.quick ? state : undefined }),
        true,
        req.quick ? req.from : undefined,
      ));
      post({ id: req.id, kind: 'sweep', results: results.map((r) => ({ ...r, trace: undefined })) });
    } else if (req.kind === 'drive') {
      // Progress in batches: a message per cycle would flood the page.
      let batch: unknown[] = [];
      const t0 = performance.now();
      let first = true;
      let sent = performance.now();
      const res = drive(req.config, req.spec, (sample, r) => {
        batch.push({ sample, sound: soundPoint(r) });
        // The first cycle arrives once the starting point has settled.
        if (first) { first = false; post({ id: req.id, kind: 'progress', cycles: [], setupSeconds: (performance.now() - t0) / 1000 }); }
        if (performance.now() - sent > 250) {
          post({ id: req.id, kind: 'progress', cycles: batch });
          batch = [];
          sent = performance.now();
        }
      }, true, (plan) => post({ id: req.id, kind: 'progress', cycles: [], plan }));
      post({ id: req.id, kind: 'progress', cycles: batch });
      post({ id: req.id, kind: 'drive', shiftPlan: res.shiftPlan, stalled: res.stalled, computeSeconds: res.computeSeconds, setupSeconds: res.setupSeconds });
    } else if (req.kind === 'fullLoad') {
      post({ id: req.id, kind: 'fullLoad', rpm: req.rpm, torque: withQuick(req.quick, () => fullLoadTorque(req.config, req.rpm)).torque });
    } else if (req.kind === 'diagPoint') {
      const c = cloneConfig(req.config);
      c.operating = { rpm: req.rpm, throttle: req.throttle ?? 1 };
      post({ id: req.id, kind: 'diagPoint', rpm: req.rpm, result: withQuick(req.quick, () => runPoint(c, { trace: false })).result });
    } else if (req.kind === 'soundPoint') {
      // Full throttle with the cycle traced: the exhaust pulses the sound is made from.
      const c = cloneConfig(req.config);
      c.operating = { rpm: req.rpm, throttle: 1 };
      post({ id: req.id, kind: 'soundPoint', rpm: req.rpm, sound: soundPoint(withQuick(req.quick, () => runPoint(c, { trace: true })).result) });
    } else if (req.kind === 'mapJob') {
      post({ id: req.id, kind: 'mapJob', result: runMapJob(req.config, req.job, (work) => post({ id: req.id, kind: 'progress', work })) });
    } else if (req.kind === 'road') {
      const t0 = performance.now();
      // Every gear-change strategy, to compare them.
      const route = buildRoute(req.route);
      const results = Object.fromEntries(SHIFT_STRATEGIES.map((s) => [s, simulateRoad(req.config, req.map, req.vehicle, route, s)]));
      post({ id: req.id, kind: 'road', results, seconds: (performance.now() - t0) / 1000 });
    } else if (req.kind === 'lag') {
      const points = pedalStep(req.config, req.from, req.seconds, (p) => post({ id: req.id, kind: 'progress', point: p }));
      post({ id: req.id, kind: 'lag', points });
    } else {
      const out = withQuick(req.quick, () => sparkSweep(req.config, req.advances, (p) => post({ id: req.id, kind: 'progress', point: { advance: p.advance, result: { ...p.result, trace: undefined } } })));
      post({ id: req.id, kind: 'spark', mbt: out.mbt.advance, knockLimit: out.knockLimit?.advance, points: out.points.map((p) => ({ advance: p.advance, result: { ...p.result, trace: undefined } })) });
    }
  } catch (err) {
    post({ id: req.id, kind: 'error', message: String(err) });
  }
};
