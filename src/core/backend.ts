/**
 * Which simulator runs: the Rust port compiled to WebAssembly once it is loaded
 * (`initWasm`/`initWasmSync`), the TypeScript reference otherwise. Both give the same
 * numbers bit for bit (tests/wasm.test.ts); the Wasm one is about three times faster.
 */
import type { EngineConfig } from './config';
import { CycleResult, EngineSimulator, SimulationOptions, WarmStart } from './simulator';
import { WasmEngineSimulator, wasmReady } from './wasmSim';

export interface Simulator {
  fuelCut: boolean;
  /** Torque intervention: spark retard from the map, degrees, and diesel fuel scale. */
  sparkRetard: number;
  fuelScale: number;
  setOperating(rpm: number, pedal: number): void;
  /** After `run`: cycles as they come from here on (`step`), the cylinders carrying on. */
  beginTransient(): void;
  run(): CycleResult;
  /** A run a few cycles at a time: start it, advance it (true once done), end it where it is. */
  beginRun(): void;
  advanceRun(cycles: number): boolean;
  readonly runCycles: number;
  finishRun(): CycleResult;
  step(trace?: boolean): CycleResult;
  stateSnapshot(): WarmStart;
  /** Release native memory now (Wasm); a no-op for the TypeScript simulator. */
  free?(): void;
}

let preferWasm = true;

/** Force the TypeScript simulator (comparisons, debugging). */
export function useWasm(on: boolean): void {
  preferWasm = on;
}

export function backendName(): 'wasm' | 'ts' {
  return preferWasm && wasmReady() ? 'wasm' : 'ts';
}

/**
 * The app's quick mode: a steady point counts as settled at 0.5 % instead of 0.1 % (about 1.7
 * times quicker, within 1 % of torque and fuel on the presets).
 */
export const QUICK_TOLERANCE = 5e-3;
let defaultTolerance: number | undefined;

/** Runs `f` with every simulator it creates settling to `tolerance` unless told otherwise. */
export function withTolerance<T>(tolerance: number | undefined, f: () => T): T {
  const before = defaultTolerance;
  defaultTolerance = tolerance;
  try {
    return f();
  } finally {
    defaultTolerance = before;
  }
}

export function createSimulator(config: EngineConfig, options?: SimulationOptions): Simulator {
  const opts = defaultTolerance !== undefined && options?.tolerance === undefined ? { ...options, tolerance: defaultTolerance } : options;
  return backendName() === 'wasm' ? new WasmEngineSimulator(config, opts) : new EngineSimulator(config, opts);
}

export function simulate(config: EngineConfig, options?: SimulationOptions): CycleResult {
  const sim = createSimulator(config, options);
  try {
    return sim.run();
  } finally {
    sim.free?.();
  }
}
