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

/** Mean piston speed (m/s) and engine speed (rpm) that tell a racing engine: one that reaches both. */
const RACING_PISTON_SPEED = 20, RACING_SPEED = 9000;

/**
 * The app's quick mode: a steady point counts as settled at 0.5 % instead of 0.1 %, the accurate
 * step is half as long again and the intake runners have half the segments (not on engines that rev
 * past 9000 rpm: their runners' waves need them all, 4 % of torque off with half). A turbo's rotor
 * runs lighter: with the looser settling and all its inertia, a petrol turbo at low speed can pass
 * for settled before it spools (40 % of torque short); much lighter, a variable turbine hunts.
 */
export function quickOptions(e: EngineConfig): SimulationOptions {
  const racing = (RACING_PISTON_SPEED * 30) / e.cylinders.stroke > RACING_SPEED;
  return { tolerance: 5e-3, waveTravel: 0.6, rotorInertia: 0.6, ...(racing ? {} : { intakeSegments: 4 }) };
}

let quickRuns = false;

/** Runs `f` with every simulator it creates on the quick mode's options, unless told otherwise. */
export function withQuick<T>(quick: boolean | undefined, f: () => T): T {
  const before = quickRuns;
  quickRuns = !!quick;
  try {
    return f();
  } finally {
    quickRuns = before;
  }
}

export function createSimulator(config: EngineConfig, options?: SimulationOptions): Simulator {
  const opts = quickRuns ? { ...quickOptions(config), ...options } : options;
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
